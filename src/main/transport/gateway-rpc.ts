import { approvalNamesNothing } from "../../shared/approval-target";

export interface GatewayEvent {
  type: string;
  session_id?: string;
  payload?: unknown;
  /** Transport request identity, distinct from an approval queue's request_id. */
  serverRequestId?: string;
}

/** The only server-request surfaces this app implements. Unknown methods fail closed. */
export function serverRequestEvent(value: unknown): GatewayEvent | undefined {
  if (!value || typeof value !== "object") return;
  const frame = value as Record<string, unknown>;
  const params = frame.params && typeof frame.params === "object" ? frame.params as Record<string, unknown> : {};
  if (typeof frame.id !== "string" || !frame.id || typeof params.session_id !== "string" || !params.session_id) return;
  if (frame.method !== "approval" && frame.method !== "clarify") return;
  if (frame.method === "approval" && (typeof params.request_id !== "string" || !params.request_id)) return;
  if (frame.method === "approval" && (!Array.isArray(params.choices)
    || !params.choices.some((choice) => ["once", "session", "always", "deny"].includes(choice)))) return;
  // A folder or site request that names no folder or site gets an error and no card (v0.23.4 contract).
  if (frame.method === "approval" && approvalNamesNothing(params)) return;
  if (frame.method === "clarify" && !Array.isArray(params.questions)) return;
  return { type: `${frame.method}.request`, session_id: params.session_id, serverRequestId: frame.id,
    payload: { ...params, request_id: frame.method === "approval" ? params.request_id : frame.id } };
}

/** A supported method with bad params is -32602; any other method is -32601. Live and restored requests alike. */
function refusedServerRequest(method: unknown): { code: number; message: string } {
  return method === "approval" || method === "clarify"
    ? { code: -32602, message: "Invalid server request" }
    : { code: -32601, message: "Unsupported server request" };
}

/** 서버가 `error.data.reason`으로 알리는 정적 식별자만 허용한다. 자유 텍스트는 받지 않는다. */
export type GatewayRpcReason = "SESSION_OWNER_BUSY" | "SESSION_OWNER_UNCONFIRMED" | "SESSION_NOT_OWNED";

export type GatewayRpcErrorData = { reason?: string; revision?: number; execution_generation?: number; fields?: string[]; confirm?: string };

function cleanErrorData(value: unknown): GatewayRpcErrorData | undefined {
  if (!value || typeof value !== "object") return undefined;
  const input = value as Record<string, unknown>;
  const data: GatewayRpcErrorData = {};
  if (typeof input.reason === "string" && /^(?:[a-z_]{1,64}|[A-Z_]{1,64})$/.test(input.reason)) data.reason = input.reason;
  if (Number.isSafeInteger(input.revision)) data.revision = input.revision as number;
  if (Number.isSafeInteger(input.execution_generation)) data.execution_generation = input.execution_generation as number;
  if (Array.isArray(input.fields) && input.fields.length <= 32 && input.fields.every((field) => typeof field === "string" && /^[a-zA-Z0-9_.-]{1,64}$/.test(field))) data.fields = [...input.fields];
  if (typeof input.confirm === "string") data.confirm = input.confirm;
  return Object.keys(data).length ? data : undefined;
}

export class GatewaySocketClosedError extends Error {
  readonly reason: string;
  constructor(readonly code: number | undefined, reason: string) {
    super("Gateway 연결이 종료됐어요.");
    this.reason = reason.slice(0, 123);
  }
}

const GATEWAY_RPC_REASONS = new Set<string>(["SESSION_OWNER_BUSY", "SESSION_OWNER_UNCONFIRMED", "SESSION_NOT_OWNED"]);

export class GatewayRpcError extends Error {
  constructor(readonly code: number | undefined, readonly serverMessage?: string, readonly reason?: GatewayRpcReason, readonly data?: GatewayRpcErrorData) {
    // Server messages may contain credentials, paths or submitted content.
    super(`Hermes Gateway 요청 실패${code === undefined ? "" : ` (${code})`}.`);
  }
}

/**
 * 서버 오류 문구를 클라이언트에 전달해도 안전한 코드만 허용한다.
 * 4090(동시 실행 상한)의 문구는 서버가 만든 정적 안내문이라 제출 내용을 담지 않는다.
 */
const SAFE_SERVER_MESSAGE_CODES = new Set([4090]);

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

/** One authenticated socket. Reconnection never replays requests. Main-only. */
export class GatewayRpc {
  private socket?: WebSocket;
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Set<(event: GatewayEvent) => void>();
  private readonly serverRequests = new Map<string, { sessionId: string; sent: boolean }>();
  private readonly cancelledRequests = new Set<string>();
  private rejectConnect?: (error: Error) => void;
  private heartbeat?: ReturnType<typeof setInterval>;
  private closed = false;
  private ready = false;
  private mode: "canonical" | "legacy" = "legacy";
  private errorTimer?: ReturnType<typeof setTimeout>;
  private lastInbound = 0;

  get wireMode(): "canonical" | "legacy" { return this.mode; }

  constructor(private readonly options: {
    socketFactory?: (url: string) => WebSocket;
    timeoutMs?: number;
    onClose?: () => void;
  } = {}) {}

  onEvent(listener: (event: GatewayEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async connect(url: string): Promise<void> {
    if (this.socket || this.closed) throw new Error("새 Gateway 연결 객체가 필요해요.");
    let socket: WebSocket;
    try { socket = (this.options.socketFactory ?? ((value) => new WebSocket(value)))(url); }
    catch { throw new Error("Gateway WebSocket을 열지 못했어요."); }
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.close(), this.options.timeoutMs ?? 90_000);
      this.rejectConnect = (error) => { clearTimeout(timer); reject(error); };
      socket.addEventListener("error", () => {
        if (this.ready) this.close();
        else if (!this.errorTimer) this.errorTimer = setTimeout(() => this.close(), 25);
      });
      socket.addEventListener("close", (event) => {
        const close = event as CloseEvent;
        this.close(new GatewaySocketClosedError(typeof close.code === "number" ? close.code : undefined,
          typeof close.reason === "string" ? close.reason : ""));
      });
      socket.addEventListener("message", (message) => {
        if (this.closed) return;
        this.lastInbound = Date.now();
        let frame;
        try { frame = JSON.parse(String(message.data)); } catch { this.close(); return; }
        if (!frame || typeof frame !== "object") { this.close(); return; }
        if (frame.method === "event" && typeof frame.params?.type === "string") {
          const event = frame.params as GatewayEvent;
          if (event.type === "request.cancel") {
            const cancel = event.payload as { id?: unknown; method?: unknown } | undefined;
            const id = cancel?.id;
            if (typeof id === "string" && typeof event.session_id === "string"
              && ["approval", "clarify"].includes(String(cancel?.method))
              && (!this.serverRequests.has(id) || this.serverRequests.get(id)?.sessionId === event.session_id)) {
              this.serverRequests.delete(id);
              this.cancelledRequests.add(id);
            }
          }
          if (event.type === "gateway.ready" && !this.ready) {
            if (this.errorTimer) { clearTimeout(this.errorTimer); this.errorTimer = undefined; }
            this.mode = (event.payload as { session_authority?: unknown } | undefined)?.session_authority === true ? "canonical" : "legacy";
            this.ready = true;
            clearTimeout(timer);
            this.rejectConnect = undefined;
            // heartbeat 광고 여부와 무관하게 감시한다. 미지원 서버의 -32601
            // 응답도 인바운드 프레임이라 lastInbound를 갱신해 생존을 증명한다.
            this.heartbeat = setInterval(() => {
              if (Date.now() - this.lastInbound >= 45_000) { this.close(); return; }
              try { socket.send(JSON.stringify({ jsonrpc: "2.0", id: "heartbeat", method: "gateway.ping", params: {} })); }
              catch { this.close(); }
            }, 15_000);
            resolve();
          }
          for (const listener of this.listeners) listener(event);
          return;
        }
        if (typeof frame.method === "string" && Object.hasOwn(frame, "id")) {
          const event = serverRequestEvent(frame);
          if (!event) {
            try { socket.send(JSON.stringify({ jsonrpc: "2.0", id: frame.id,
              error: refusedServerRequest(frame.method) })); } catch { this.close(); }
            return;
          }
          if (this.cancelledRequests.has(event.serverRequestId!) || this.serverRequests.has(event.serverRequestId!)) return;
          this.serverRequests.set(event.serverRequestId!, { sessionId: event.session_id!, sent: false });
          for (const listener of this.listeners) listener(event);
          return;
        }
        if (typeof frame.id !== "number") return;
        const pending = this.pending.get(frame.id);
        if (!pending) return;
        this.pending.delete(frame.id);
        clearTimeout(pending.timer);
        if (frame.error) {
          const code = typeof frame.error.code === "number" ? frame.error.code : undefined;
          const message = code !== undefined && SAFE_SERVER_MESSAGE_CODES.has(code)
            && typeof frame.error.message === "string" ? frame.error.message.slice(0, 300) : undefined;
          const reason = typeof frame.error.data?.reason === "string" && GATEWAY_RPC_REASONS.has(frame.error.data.reason)
            ? frame.error.data.reason as GatewayRpcReason : undefined;
          pending.reject(new GatewayRpcError(code, message, reason, cleanErrorData(frame.error.data)));
        } else if (Object.hasOwn(frame, "result")) {
          // A reconnect snapshot restores reply identities on this new socket. It does not
          // replay requests or publish cards; the conversation reconciles the snapshot.
          if (Array.isArray(frame.result?.open_requests)) {
            for (const value of frame.result.open_requests) {
              const event = serverRequestEvent(value);
              if (event && !this.cancelledRequests.has(event.serverRequestId!)) {
                this.serverRequests.set(event.serverRequestId!, { sessionId: event.session_id!, sent: false });
              } else if (!event && value && typeof value.id === "string") {
                // Unsupported prompts may have been created while disconnected. Do not
                // advertise support then strand those requests after a resume either.
                try { socket.send(JSON.stringify({ jsonrpc: "2.0", id: value.id,
                  error: refusedServerRequest(value.method) })); } catch { this.close(); }
              }
            }
          }
          pending.resolve(frame.result);
        } else {
          pending.reject(new Error("Gateway 응답 형식이 올바르지 않아요."));
        }
      });
    });
    if (this.closed || !this.ready) throw new Error("Gateway가 준비 직후 연결을 종료했어요.");
  }

  advertiseServerRequests(): void {
    if (!this.ready || this.closed) throw new Error("Gateway 연결이 필요해요.");
    // Separate from numeric client RPC IDs. Older servers may reject this declaration;
    // they retain their existing approval.request / approval.respond contract.
    this.socket!.send(JSON.stringify({ jsonrpc: "2.0", id: "client-capabilities",
      method: "client.capabilities", params: { server_requests: true } }));
  }

  respondToServerRequest(id: string, sessionId: string, result: Record<string, unknown>): void {
    const pending = this.serverRequests.get(id);
    if (!this.ready || this.closed || this.socket?.readyState !== 1 || !pending || pending.sessionId !== sessionId || pending.sent) {
      throw new Error("현재 연결의 대기 요청이 아니거나 이미 응답했어요. 다시 연결해서 확인해주세요.");
    }
    pending.sent = true; // Never replay an answer whose delivery is uncertain.
    this.socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }

  forgetServerRequest(id: string): void {
    this.serverRequests.delete(id);
    this.cancelledRequests.add(id);
  }

  request<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = this.options.timeoutMs ?? 120_000): Promise<T> {
    if (!this.ready || this.closed || this.socket?.readyState !== 1) {
      return Promise.reject(new Error("Hermes Gateway에 연결되어 있지 않아요."));
    }
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Gateway 응답 시간이 초과됐어요. 접수 여부를 확인한 뒤 다시 시도해주세요."));
      }, timeoutMs);
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject, timer });
      try {
        this.socket!.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error("Gateway 전송에 실패했어요. 자동으로 재전송하지 않았어요."));
      }
    });
  }

  close(connectError?: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    if (this.errorTimer) clearTimeout(this.errorTimer);
    if (this.heartbeat) clearInterval(this.heartbeat);
    const error = new Error("Gateway 연결이 종료됐어요. 진행 중 요청의 접수 상태를 다시 확인해야 해요.");
    this.rejectConnect?.(connectError ?? error);
    this.rejectConnect = undefined;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.serverRequests.clear();
    this.cancelledRequests.clear();
    this.socket?.close();
    this.options.onClose?.();
  }
}
