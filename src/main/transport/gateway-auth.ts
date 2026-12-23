import { app, BrowserWindow, safeStorage, session, type Cookie, type Session } from "electron";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export function gatewayBaseUrl(raw: string): string {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { throw new Error("Gateway URL이 올바르지 않아요."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Gateway 주소에는 http(s) URL만 입력할 수 있어요. 인증값·query·fragment는 빼주세요.");
  }
  return url.toString().replace(/\/+$/, "");
}

export function gatewaySocketUrl(baseUrl: string, kind: "token" | "ticket", secret: string): string {
  if (!secret) throw new Error("Gateway 인증이 필요해요.");
  const url = new URL(`${gatewayBaseUrl(baseUrl)}/api/ws`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set(kind, secret);
  return url.toString();
}

export class GatewayAuthError extends Error {
  /** 서버 오류 본문의 detail/message — 클라이언트 안내용으로만 쓰고 로그·영속에는 남기지 않는다. */
  constructor(readonly status: number, readonly detail?: string, readonly body?: Record<string, unknown>) {
    super(status === 401 || status === 403 ? "Hermes Gateway 로그인이 필요해요." : `Gateway 연결 확인 실패 (${status}).`);
  }
}

/** 로그인 창이 결과 없이 끝난 경우 — 취소·시간 초과·페이지 실패를 묶어 자동 재표시 억제에 쓴다. */
export class GatewayLoginError extends Error {}

const SESSION_COOKIE = /^(?:__Host-|__Secure-)?hermes_session_(?:at|rt|provider)$/;

/** Isolated, nonpersistent Chromium cookie jar. Persist only safeStorage ciphertext. */
export class GatewayAuth {
  readonly baseUrl: string;
  private readonly partition: Session;
  private readonly credentialPath: string;
  private initialized?: Promise<void>;
  private token?: string;
  private loginWindow?: BrowserWindow;
  private loginPending?: Promise<void>;

  constructor(baseUrl: string, profileId = "", runtimeToken?: string) {
    this.baseUrl = gatewayBaseUrl(baseUrl);
    const key = createHash("sha256").update(JSON.stringify([this.baseUrl, profileId])).digest("hex");
    this.partition = session.fromPartition(`gateway-${key}`);
    this.credentialPath = join(app.getPath("userData"), "gateway-auth", `${key}.bin`);
    this.partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    if (runtimeToken) { this.token = runtimeToken; this.initialized = Promise.resolve(); }
  }

  private initialize(): Promise<void> {
    this.initialized ??= (async () => {
      if (!safeStorage.isEncryptionAvailable()) return;
      let saved: { token?: string; cookies?: Cookie[] };
      try {
        saved = JSON.parse(safeStorage.decryptString(await readFile(this.credentialPath)));
      } catch { return; }
      if (typeof saved.token === "string") this.token = saved.token;
      for (const cookie of saved.cookies ?? []) {
        if (!SESSION_COOKIE.test(cookie.name)) continue;
        if (cookie.expirationDate && cookie.expirationDate <= Date.now() / 1000) continue;
        // Chromium validates cookie domain/security against this origin.
        const { hostOnly, session: _session, domain, ...details } = cookie;
        await this.partition.cookies.set({ ...details, ...(hostOnly ? {} : { domain }), url: `${this.baseUrl}/` });
      }
    })();
    return this.initialized;
  }

  async setToken(token: string): Promise<void> {
    await this.initialize();
    if (!token.trim()) throw new Error("Gateway 세션 토큰이 비어 있어요.");
    const previous = this.token;
    this.token = token.trim();
    try { await this.persist(); } catch (error) { this.token = previous; throw error; }
  }

  private async persist(): Promise<void> {
    if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === "basic_text") {
      throw new Error("운영체제 보안 저장소를 사용할 수 없어 Gateway 인증을 저장하지 않았어요.");
    }
    const cookies = (await this.partition.cookies.get({ url: `${this.baseUrl}/api/auth/ws-ticket` }))
      .filter((cookie) => SESSION_COOKIE.test(cookie.name));
    const encrypted = safeStorage.encryptString(JSON.stringify({ token: this.token, cookies }));
    await mkdir(join(app.getPath("userData"), "gateway-auth"), { recursive: true });
    await writeFile(this.credentialPath, encrypted);
  }

  async requestJson<T>(path: string, method = "GET", useToken = false, body?: unknown,
    timeoutMs = 10_000): Promise<T> {
    await this.initialize();
    if (!path.startsWith("/api/") && !(path === "/openapi.json" && method === "GET")) throw new Error("지원하지 않는 Gateway 경로예요.");
    let response: Response;
    try {
      const headers: Record<string, string> = {};
      if (useToken && this.token) headers["X-Hermes-Session-Token"] = this.token;
      const options: RequestInit = {
        method, redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      };
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        options.body = JSON.stringify(body);
      }
      if (Object.keys(headers).length > 0) options.headers = headers;
      response = await this.partition.fetch(`${this.baseUrl}${path}`, options);
    } catch { throw new Error("Gateway에 연결하지 못했어요. 주소와 네트워크를 확인해주세요."); }
    if (!response.ok) {
      let detail: string | undefined;
      let body: Record<string, unknown> | undefined;
      try {
        body = await response.json() as Record<string, unknown>;
        // 424처럼 detail이 문자열이 아니라 {error,job_saved,...} 객체로 오는 경우도 있다.
        const detailObj = body?.detail && typeof body.detail === "object"
          ? body.detail as Record<string, unknown> : undefined;
        const raw = typeof body?.detail === "string" ? body.detail
          : typeof detailObj?.error === "string" ? detailObj.error
          : typeof body?.message === "string" ? body.message
          : typeof body?.error === "string" ? body.error : undefined;
        if (raw && raw.trim()) detail = raw.trim().slice(0, 500);
      } catch { /* 본문이 JSON이 아니면 상태만으로 처리한다. */ }
      throw new GatewayAuthError(response.status, detail, body);
    }
    try { return await response.json() as T; } catch { throw new Error("Gateway 응답 형식이 올바르지 않아요."); }
  }

  /** 파일 다운로드처럼 본문을 JSON으로 읽지 않는 요청. 호출자가 response.body를 소비한다. */
  async requestFile(path: string, timeoutMs = 120_000): Promise<Response> {
    await this.initialize();
    if (!path.startsWith("/api/")) throw new Error("지원하지 않는 Gateway 경로예요.");
    let response: Response;
    try {
      const options: RequestInit = { method: "GET", redirect: "error", signal: AbortSignal.timeout(timeoutMs) };
      if (this.token) options.headers = { "X-Hermes-Session-Token": this.token };
      response = await this.partition.fetch(`${this.baseUrl}${path}`, options);
    } catch { throw new Error("Gateway에 연결하지 못했어요. 주소와 네트워크를 확인해주세요."); }
    if (!response.ok) {
      let detail: string | undefined;
      try {
        const body = await response.json() as Record<string, unknown>;
        const raw = typeof body?.detail === "string" ? body.detail
          : typeof body?.message === "string" ? body.message
          : typeof body?.error === "string" ? body.error : undefined;
        if (raw && raw.trim()) detail = raw.trim().slice(0, 500);
      } catch { /* 본문이 JSON이 아니면 상태만으로 처리한다. */ }
      throw new GatewayAuthError(response.status, detail);
    }
    return response;
  }

  /** Mint a fresh single-use ticket on every OAuth reconnect. Never cache it. */
  async socketUrl(): Promise<string> {
    const status = await this.requestJson<{ auth_required?: boolean }>("/api/status");
    if (status.auth_required === true) {
      const result = await this.requestJson<{ ticket?: unknown }>("/api/auth/ws-ticket", "POST");
      if (typeof result.ticket !== "string" || !result.ticket) throw new Error("Gateway WS ticket을 받지 못했어요.");
      await this.persist();
      return gatewaySocketUrl(this.baseUrl, "ticket", result.ticket);
    }
    if (status.auth_required !== false) throw new Error("Gateway 인증 방식을 확인하지 못했어요.");
    if (!this.token) throw new GatewayAuthError(401);
    return gatewaySocketUrl(this.baseUrl, "token", this.token);
  }

  /** Explicit user action, using the official server-rendered /login flow. */
  async login(): Promise<void> {
    await this.initialize();
    if (this.loginPending) return this.loginPending;
    this.loginPending = new Promise<void>((resolve, reject) => {
      let settled = false;
      let checking = false;
      const window = new BrowserWindow({
        width: 520, height: 720, title: "Hermes Gateway 로그인", autoHideMenuBar: true,
        webPreferences: { session: this.partition, contextIsolation: true, nodeIntegration: false, sandbox: true },
      });
      this.loginWindow = window;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.partition.cookies.removeListener("changed", check);
        if (!window.isDestroyed()) window.destroy();
        error ? reject(error) : resolve();
      };
      const check = async () => {
        if (checking || settled) return;
        checking = true;
        try {
          const cookies = await this.partition.cookies.get({ url: `${this.baseUrl}/api/auth/ws-ticket` });
          if (!cookies.some((cookie) => SESSION_COOKIE.test(cookie.name))) return;
          await this.socketUrl();
          finish();
        } catch (error) {
          if (!(error instanceof GatewayAuthError && (error.status === 401 || error.status === 403))) {
            finish(new GatewayLoginError("Gateway 로그인 확인에 실패했어요. 다시 연결해주세요."));
          }
        } finally { checking = false; }
      };
      const timer = setTimeout(() => finish(new GatewayLoginError("Gateway 로그인 시간이 초과됐어요.")), 5 * 60_000);
      this.partition.cookies.on("changed", check);
      window.on("closed", () => finish(new GatewayLoginError("Gateway 로그인을 취소했어요.")));
      window.webContents.on("did-navigate", check);
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      void window.loadURL(`${this.baseUrl}/login`).catch(() => finish(new GatewayLoginError("Gateway 로그인 페이지를 열지 못했어요.")));
    }).finally(() => { this.loginWindow = undefined; this.loginPending = undefined; });
    return this.loginPending;
  }

  cancelLogin(): void { this.loginWindow?.destroy(); }
}
