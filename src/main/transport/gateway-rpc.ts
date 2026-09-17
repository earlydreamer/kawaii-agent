export interface GatewayEvent {
  type: string;
  session_id?: string;
  payload?: unknown;
}

export class GatewayRpcError extends Error {
  constructor(readonly code: number | undefined, readonly serverMessage?: string) {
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
  private rejectConnect?: (error: Error) => void;
  private heartbeat?: ReturnType<typeof setInterval>;
  private closed = false;
  private ready = false;
  private lastInbound = 0;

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
    if (this.socket || this.closed) throw new Error("새 Gateway 연결 객체가 필요해.");
    let socket: WebSocket;
    try { socket = (this.options.socketFactory ?? ((value) => new WebSocket(value)))(url); }
    catch { throw new Error("Gateway WebSocket을 열지 못했어."); }
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.close(), this.options.timeoutMs ?? 90_000);
      this.rejectConnect = (error) => { clearTimeout(timer); reject(error); };
      socket.addEventListener("error", () => this.close());
      socket.addEventListener("close", () => this.close());
      socket.addEventListener("message", (message) => {
        if (this.closed) return;
        this.lastInbound = Date.now();
        let frame;
        try { frame = JSON.parse(String(message.data)); } catch { this.close(); return; }
        if (!frame || typeof frame !== "object") { this.close(); return; }
        if (frame.method === "event" && typeof frame.params?.type === "string") {
          const event = frame.params as GatewayEvent;
          if (event.type === "gateway.ready" && !this.ready) {
            this.ready = true;
            clearTimeout(timer);
            this.rejectConnect = undefined;
            if ((event.payload as { heartbeat?: boolean } | undefined)?.heartbeat === true) {
              this.heartbeat = setInterval(() => {
                if (Date.now() - this.lastInbound >= 45_000) { this.close(); return; }
                try { socket.send(JSON.stringify({ jsonrpc: "2.0", id: "heartbeat", method: "gateway.ping", params: {} })); }
                catch { this.close(); }
              }, 15_000);
            }
            resolve();
          }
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
          pending.reject(new GatewayRpcError(code, message));
        } else if (Object.hasOwn(frame, "result")) {
          pending.resolve(frame.result);
        } else {
          pending.reject(new Error("Gateway 응답 형식이 올바르지 않아."));
        }
      });
    });
    if (this.closed || !this.ready) throw new Error("Gateway가 준비 직후 연결을 종료했어.");
  }

  request<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = this.options.timeoutMs ?? 120_000): Promise<T> {
    if (!this.ready || this.closed || this.socket?.readyState !== 1) {
      return Promise.reject(new Error("Hermes Gateway에 연결되어 있지 않아."));
    }
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Gateway 응답 시간이 초과됐어. 접수 여부를 확인한 뒤 다시 시도해."));
      }, timeoutMs);
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject, timer });
      try {
        this.socket!.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error("Gateway 전송에 실패했어. 자동으로 재전송하지 않았어."));
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    if (this.heartbeat) clearInterval(this.heartbeat);
    const error = new Error("Gateway 연결이 종료됐어. 진행 중 요청의 접수 상태를 다시 확인해야 해.");
    this.rejectConnect?.(error);
    this.rejectConnect = undefined;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.socket?.close();
    this.options.onClose?.();
  }
}
