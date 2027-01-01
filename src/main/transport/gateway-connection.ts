import type { ConnectionProfile, ResolvedConnection } from "../../shared/protocol";
import { resolveLocalGatewayTarget, type LocalGatewayTarget } from "../profile-resolver";
import { GatewayAuth, GatewayAuthError, GatewayLoginError, gatewaySocketUrl } from "./gateway-auth";
import { GatewayProcess } from "./gateway-process";
import { GatewayRpc, type GatewayEvent } from "./gateway-rpc";

// cron trigger는 잡이 끝날 때까지 응답을 보류하는 동기 엔드포인트다 —
// 공식 Desktop의 CRON_TRIGGER_REQUEST_TIMEOUT_MS와 같은 24h를 이 호출에만 둔다.
const CRON_TRIGGER_REQUEST_TIMEOUT_MS = 24 * 60 * 60 * 1000;

/** Owns a local child independently of each socket generation. */
export class GatewayConnection {
  private owned?: GatewayProcess;
  private rpc?: GatewayRpc;
  private auth?: GatewayAuth;
  private connecting = false;
  private generation = 0;
  private cancelConnect?: () => void;
  private attachmentReady = false;
  private attachmentPromise?: Promise<void>;

  constructor(private readonly onEvent: (event: GatewayEvent) => void,
    private readonly onClose: () => void) {}

  get wireMode(): "canonical" | "legacy" { return this.rpc?.wireMode ?? "legacy"; }

  async connect(connection: ConnectionProfile, allowLogin = false, localTarget?: LocalGatewayTarget,
    options?: { initialRetry?: boolean }): Promise<ResolvedConnection> {
    if (this.connecting || this.rpc) throw new Error("기존 Gateway 연결을 먼저 종료해주세요.");
    this.connecting = true;
    const generation = ++this.generation;
    const cancelled = () => new Error("Gateway 연결이 취소됐어요.");
    const check = () => { if (generation !== this.generation) throw cancelled(); };
    let candidate: GatewayRpc | undefined;
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    let rejectAbort!: (error: Error) => void;
    const abort = new Promise<never>((_, reject) => { rejectAbort = reject; });
    void abort.catch(() => {});
    this.cancelConnect = () => {
      if (waitTimer) clearTimeout(waitTimer);
      const rpc = candidate; candidate = undefined; rpc?.close();
      rejectAbort(cancelled());
    };
    if (options?.initialRetry) deadlineTimer = setTimeout(() => {
      if (waitTimer) clearTimeout(waitTimer);
      const rpc = candidate; candidate = undefined; rpc?.close();
      rejectAbort(new Error("Gateway 초기 연결 시간이 초과됐어요."));
    }, 90_000);
    const race = <T>(promise: Promise<T>): Promise<T> => Promise.race([promise, abort]);
    try {
      let localUrl: string | undefined;
      let target: ResolvedConnection;
      if (connection.mode === "local-attach") {
        const resolved = localTarget ?? resolveLocalGatewayTarget(connection);
        if (this.owned && this.owned.current?.localTargetId !== resolved.targetId) {
          await race(this.owned.stop()); check(); this.owned = undefined;
        }
        if (!this.owned) {
          const owned = new GatewayProcess({ onExit: () => { if (this.owned === owned) this.rpc?.close(); } });
          this.owned = owned;
        }
        const local = this.owned.current ?? await race(this.owned.start(connection, resolved));
        check();
        target = { baseUrl: local.baseUrl, profileId: local.profileId, source: resolved.source, localTargetId: local.localTargetId };
        this.auth = new GatewayAuth(local.baseUrl, local.profileId, local.token);
        localUrl = gatewaySocketUrl(local.baseUrl, "token", local.token);
      } else {
        if (this.owned) { await race(this.owned.stop()); check(); this.owned = undefined; }
        this.auth = new GatewayAuth(connection.baseUrl, connection.profileId);
        target = { baseUrl: this.auth.baseUrl, profileId: connection.profileId, source: "remote" };
      }
      const auth = this.auth;
      const attempts = options?.initialRetry ? 8 : 1;
      let loggedIn = false;
      for (let attempt = 0; attempt < attempts; attempt++) {
        check();
        try {
          let url = localUrl;
          if (!url) {
            try { url = await race(auth.socketUrl()); }
            catch (error) {
              check();
              if (!allowLogin || loggedIn || !(error instanceof GatewayAuthError) || ![401, 403].includes(error.status)) throw error;
              loggedIn = true;
              await race(auth.login()); check();
              url = await race(auth.socketUrl());
            }
          }
          check();
          let candidateClosed = false;
          const rpc = new GatewayRpc({ onClose: () => {
            candidateClosed = true;
            if (this.rpc !== rpc || generation !== this.generation) return;
            this.rpc = undefined;
            this.attachmentReady = false;
            this.attachmentPromise = undefined;
            this.onClose();
          } });
          candidate = rpc;
          await race(rpc.connect(url));
          check();
          rpc.advertiseServerRequests();
          check();
          if (candidateClosed) throw new Error("Gateway 연결이 종료됐어요.");
          this.rpc = rpc;
          candidate = undefined;
          rpc.onEvent((event) => { if (this.rpc === rpc && generation === this.generation) this.onEvent(event); });
          if (rpc.wireMode === "canonical") void this.negotiateAttachments(rpc).catch(() => {});
          return target;
        } catch (error) {
          candidate?.close(); candidate = undefined;
          check();
          if (error instanceof GatewayLoginError || (error instanceof GatewayAuthError && [401, 403].includes(error.status)) || attempt === attempts - 1) throw error;
          check();
          await race(new Promise<void>((resolve) => { waitTimer = setTimeout(() => { waitTimer = undefined; resolve(); }, 3_000); }));
          check();
        }
      }
      throw new Error("Gateway 연결에 실패했어요.");
    } catch (error) {
      if (generation === this.generation) this.closeSocket();
      throw error;
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (waitTimer) clearTimeout(waitTimer);
      if (generation === this.generation) this.cancelConnect = undefined;
      this.connecting = false;
    }
  }

  private negotiateAttachments(rpc: GatewayRpc): Promise<void> {
    if (this.attachmentPromise) return this.attachmentPromise;
    const pending = rpc.request("runtime.describe", {}).then(() => {
      if (this.rpc !== rpc) throw new Error("Gateway 연결이 변경됐어요.");
      this.attachmentReady = true;
    }).finally(() => { if (this.attachmentPromise === pending) this.attachmentPromise = undefined; });
    this.attachmentPromise = pending;
    return pending;
  }

  async ensureExplicitAttachments(): Promise<void> {
    const rpc = this.rpc;
    if (!rpc) throw new Error("Gateway 연결이 필요해요.");
    if (rpc.wireMode !== "canonical" || this.attachmentReady) return;
    if (this.attachmentPromise) {
      try { await this.attachmentPromise; } catch { /* Retry once after the initial negotiation. */ }
      if (this.rpc !== rpc) throw new Error("Gateway 연결이 변경됐어요.");
      if (this.attachmentReady) return;
    }
    try { await this.negotiateAttachments(rpc); }
    catch { throw new Error("첨부 파일 전송을 위한 Gateway 협상에 실패했어요. 다시 연결해서 시도해주세요."); }
  }

  request<T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    if (!this.rpc) return Promise.reject(new Error("Gateway 연결이 필요해요."));
    return this.rpc.request<T>(method, params, timeoutMs);
  }

  async respondToServerRequest(id: string, sessionId: string, result: Record<string, unknown>): Promise<void> {
    const rpc = this.rpc;
    if (!rpc) throw new Error("Gateway 연결이 필요해요.");
    rpc.respondToServerRequest(id, sessionId, result);
    // JSON-RPC responses have no acknowledgement. Confirm settlement from the server,
    // rather than treating a local socket.send() as acceptance or silently resending it.
    const snapshot = await rpc.request<{ open_requests?: Array<{ id?: unknown }> }>("session.events.since", {
      session_id: sessionId, last_seen: 0,
    });
    if (this.rpc !== rpc || !Array.isArray(snapshot.open_requests) || snapshot.open_requests.some((request) => request.id === id)) {
      throw new Error("응답 접수 여부를 확인하지 못했어요. 다시 연결해서 대기 요청을 확인해주세요.");
    }
    rpc.forgetServerRequest(id);
  }

  async readImage(path: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson(`/api/fs/read-data-url?path=${encodeURIComponent(path)}`, "GET", true);
  }

  async listProfiles(): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson("/api/profiles", "GET", true);
  }

  /**
   * 새 프로필 생성·복제. 서버 전역 대상이라 profile 쿼리를 붙이지 않는다.
   * clone_from은 설정·스킬·메모리·.env를 함께 복사한다 — 호출자가 고지한다.
   */
  async createProfile(name: string, opts: { cloneFrom?: string; description?: string }): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson("/api/profiles", "POST", true, {
      name,
      ...(opts.cloneFrom ? { clone_from: opts.cloneFrom } : {}),
      ...(opts.description ? { description: opts.description } : {}),
    });
  }

  /** 프로필 이름 변경. 서버가 디렉터리·wrapper·active_profile을 함께 갱신한다. */
  async renameProfile(name: string, newName: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson(`/api/profiles/${encodeURIComponent(name)}`, "PATCH", true, { new_name: newName });
  }

  /** 프로필 영구 삭제. 실행 중인 해당 프로필 gateway는 서버가 먼저 정지한다. */
  async deleteProfile(name: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson(`/api/profiles/${encodeURIComponent(name)}`, "DELETE", true);
  }

  async listToolsets(profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/tools/toolsets${query}`, "GET", true);
  }

  async setToolsetEnabled(name: string, enabled: boolean, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/tools/toolsets/${encodeURIComponent(name)}${query}`, "PUT", true, { enabled });
  }

  /** 도구 묶음의 provider 행렬·readiness·env is_set 상태. env 값 자체는 오지 않는다. */
  async getToolsetConfig(name: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/tools/toolsets/${encodeURIComponent(name)}/config${query}`, "GET", true);
  }

  /** 도구 묶음의 모델 카탈로그(image_gen·video_gen 등). 카탈로그 없으면 has_models=false다. */
  async getToolsetModels(name: string, provider?: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const params = [provider ? `provider=${encodeURIComponent(provider)}` : "", profileId ? `profile=${encodeURIComponent(profileId)}` : ""].filter(Boolean);
    const query = params.length ? `?${params.join("&")}` : "";
    return this.auth.requestJson(`/api/tools/toolsets/${encodeURIComponent(name)}/models${query}`, "GET", true);
  }

  /** provider 선택 기록. web은 capability('search'|'extract')로 per-capability 백엔드를 쓸 수 있다. */
  async selectToolsetProvider(name: string, provider: string, capability?: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson(`/api/tools/toolsets/${encodeURIComponent(name)}/provider`, "PUT", true, {
      provider,
      ...(capability ? { capability } : {}),
      ...(profileId ? { profile: profileId } : {}),
    });
  }

  /** 백엔드 모델 선택 기록(image_gen.model 등). 카탈로그에 없는 id는 400이다. */
  async selectToolsetModel(name: string, model: string, provider?: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson(`/api/tools/toolsets/${encodeURIComponent(name)}/model`, "PUT", true, {
      model,
      ...(provider ? { provider } : {}),
      ...(profileId ? { profile: profileId } : {}),
    });
  }

  /** provider post-setup 훅을 백그라운드 action으로 실행 접수. 완료는 action status 폴링으로 확인한다. */
  async runToolsetPostSetup(name: string, key: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson(`/api/tools/toolsets/${encodeURIComponent(name)}/post-setup`, "POST", true, {
      key,
      ...(profileId ? { profile: profileId } : {}),
    });
  }

  /** 도구 묶음 provider의 env 키를 저장한다. allowlist 밖 키는 서버가 400으로 거부한다. */
  async setToolsetEnv(name: string, env: Record<string, string>, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson(`/api/tools/toolsets/${encodeURIComponent(name)}/env`, "PUT", true, {
      env,
      ...(profileId ? { profile: profileId } : {}),
    });
  }

  /** `GET /api/env` — env var 목록. is_set·redacted_value 등 공개 메타만 온다. */
  async getEnvVars(profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/env${query}`, "GET", true);
  }

  /** `PUT /api/env` — .env 기록 + config.yaml 미러 정합. 값은 전송만 하고 어디에도 남기지 않는다. */
  async setEnvVar(key: string, value: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/env${query}`, "PUT", true, { key, value });
  }

  /** `DELETE /api/env` — 모든 저장소에서 제거(OAuth 자격은 보존). 404 = 어디에도 없음. */
  async deleteEnvVar(key: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/env${query}`, "DELETE", true, { key });
  }

  /** `POST /api/env/reveal` — 원문 조회(토큰 게이트 + rate limit). 유일한 평문 경로다. */
  async revealEnvVar(key: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/env/reveal${query}`, "POST", true, { key });
  }

  /** `POST /api/providers/validate` — 저장 전 라이브 probe. probe 없는 키는 reachable:false다. */
  async validateProviderCredential(key: string, value: string, apiKey?: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/providers/validate${query}`, "POST", true, {
      key, value, ...(apiKey ? { api_key: apiKey } : {}),
    });
  }

  /** `GET /api/providers/oauth` — OAuth-capable provider 목록과 로그인 상태. */
  async listOAuthProviders(profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/providers/oauth${query}`, "GET", true);
  }

  /** `POST /api/providers/oauth/{id}/start` — 토큰 게이트. external은 400+cli_command다. */
  async startOAuthLogin(providerId: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/providers/oauth/${encodeURIComponent(providerId)}/start${query}`, "POST", true);
  }

  /** `POST .../submit` — PKCE(anthropic) 코드 제출. */
  async submitOAuthCode(providerId: string, sessionId: string, code: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/providers/oauth/${encodeURIComponent(providerId)}/submit${query}`, "POST", true, {
      session_id: sessionId, code,
    });
  }

  /** `GET .../poll/{session}` — 인증 없는 읽기 전용 세션 상태. */
  async pollOAuthSession(providerId: string, sessionId: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/providers/oauth/${encodeURIComponent(providerId)}/poll/${encodeURIComponent(sessionId)}${query}`, "GET", true);
  }

  /** `DELETE .../sessions/{session}` — 진행 중 세션을 명시 취소한다. */
  async cancelOAuthSession(sessionId: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/providers/oauth/sessions/${encodeURIComponent(sessionId)}${query}`, "DELETE", true);
  }

  /** `DELETE /api/providers/oauth/{id}` — 자동 해제 불가 시 400+hint가 온다. */
  async disconnectOAuthProvider(providerId: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/providers/oauth/${encodeURIComponent(providerId)}${query}`, "DELETE", true);
  }

  /**
   * `GET /api/profiles/sessions` — 출처별 세션 목록. `profile`을 항상 명시한다:
   * 생략 시 `all`이 다른 프로필 스토어까지 읽는 집계라 이 앱의 프로필 격리 규칙에
   * 어긋난다. `source`/`excludeSources`로 슬라이스를 나눠 반복 실행이 대화 목록의
   * 조회 한도를 점유하지 않게 한다. 서버 페이지 상한(500)은 호출자가 처리한다.
   */
  async listSessionsRest(profileId: string, options: {
    source?: string; excludeSources?: string[]; limit?: number; offset?: number;
  } = {}): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const params = [
      `profile=${encodeURIComponent(profileId)}`,
      `limit=${options.limit ?? 200}`,
      options.offset ? `offset=${options.offset}` : "",
      options.source ? `source=${encodeURIComponent(options.source)}` : "",
      options.excludeSources?.length ? `exclude_sources=${encodeURIComponent(options.excludeSources.join(","))}` : "",
      "archived=exclude",
      "order=recent",
    ].filter(Boolean);
    return this.auth.requestJson(`/api/profiles/sessions?${params.join("&")}`, "GET", true);
  }

  /**
   * `GET /api/sessions/{id}?profile=` — 목록 윈도우 밖으로 밀린 고정 세션의
   * 제목·미리보기를 정확한 ID로 보강한다. 서버가 압축 계보를 해석해 주므로
   * tip id가 돌아올 수 있다. 404는 호출자가 구분한다.
   */
  async getSessionDetail(sessionId: string, profileId: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson(`/api/sessions/${encodeURIComponent(sessionId)}?profile=${encodeURIComponent(profileId)}`, "GET", true);
  }

  /**
   * `GET /api/sessions/{id}/timeline?profile=&limit=&after_row_id=` — 서버가 보존한
   * 사용자 요청 목차. 커서는 `after_row_id`다(`cursor` 등 다른 이름은 서버가 무시하고
   * 첫 페이지를 돌려준다 — 응답의 `next_cursor`를 그대로 다음 `after_row_id`에 쓴다).
   * 라우트가 없는 서버는 404(detail이 "Not Found")나 405로 응답한다.
   */
  async getSessionTimeline(sessionId: string, profileId: string, options: {
    limit?: number; afterRowId?: number;
  } = {}): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const params = [
      `profile=${encodeURIComponent(profileId)}`,
      `limit=${options.limit ?? 20}`,
      options.afterRowId !== undefined ? `after_row_id=${options.afterRowId}` : "",
    ].filter(Boolean);
    return this.auth.requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/timeline?${params.join("&")}`, "GET", true);
  }

  /**
   * `GET /api/sessions/{id}/messages/around?profile=&row_id=&limit=` — 요청 행부터
   * 앞으로 최대 limit개의 메시지. `before`/`after`/`window` 같은 파라미터는
   * 서버가 지원하지 않아 무시된다 — 범위 끝은 호출자가 다음 요청 행으로 자른다.
   */
  async getSessionMessagesAround(sessionId: string, profileId: string, rowId: number, options: {
    limit?: number;
  } = {}): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const params = [
      `profile=${encodeURIComponent(profileId)}`,
      `row_id=${rowId}`,
      `limit=${options.limit ?? 60}`,
    ];
    return this.auth.requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/messages/around?${params.join("&")}`, "GET", true);
  }

  /**
   * `GET /api/sessions/{id}/messages?profile=&limit=&order=` — 저장된 메시지 페이지.
   * 요청 목차를 지원하지 않는 서버의 읽기 폴백으로만 쓴다. 기본은 최신 페이지를
   * 시간순으로 돌려주는 서버 동작을 따른다.
   */
  async getSessionMessages(sessionId: string, profileId: string, options: {
    limit?: number; offset?: number; order?: "oldest" | "latest";
  } = {}): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const params = [
      `profile=${encodeURIComponent(profileId)}`,
      `limit=${options.limit ?? 60}`,
      options.offset ? `offset=${options.offset}` : "",
      options.order ? `order=${options.order}` : "",
    ].filter(Boolean);
    return this.auth.requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/messages?${params.join("&")}`, "GET", true);
  }

  /**
   * `GET /api/cron/jobs?profile=` — 예약 작업 목록. `?profile`을 항상 명시한다:
   * 생략 시 서버 기본 프로필로 해석되고 `all`은 다른 프로필 스토어까지 읽는
   * 집계라 이 앱의 프로필 격리 규칙에 어긋난다.
   */
  async listCronJobs(profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/cron/jobs${query}`, "GET", true);
  }

  /** 실제 연결 서버가 제공하는 공식 REST 입력 스키마. 버전 이름으로 필드를 추정하지 않는다. */
  async getApiSchema(): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson("/openapi.json", "GET", true);
  }

  /**
   * `GET /api/cron/jobs/{id}/runs?profile=&limit=` — 잡이 만든 실행 세션 이력.
   * agent 실행만 session row를 남긴다. `no_agent` 실행 이력은 잡의
   * `last_run_at`·`latest_execution`으로 확인한다.
   */
  async getCronJobRuns(jobId: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const params = [profileId ? `profile=${encodeURIComponent(profileId)}` : "", "limit=50"].filter(Boolean);
    return this.auth.requestJson(`/api/cron/jobs/${encodeURIComponent(jobId)}/runs?${params.join("&")}`, "GET", true);
  }

  /**
   * `POST /api/cron/jobs?profile=` — 잡 생성. 200 job / 400 검증 실패 /
   * 424 `CronSchedulerRegistrationError`({error,job_id,job_saved:true})를
   * 그대로 올린다 — 424는 저장된 잡이 있으니 재생성이 아니라 수정/resume으로
   * 재시도해야 한다.
   */
  async createCronJob(input: Record<string, unknown>, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/cron/jobs${query}`, "POST", true, input);
  }

  /** `PUT /api/cron/jobs/{id}?profile=` — `{updates:{...}}` 부분 갱신. */
  async updateCronJob(jobId: string, updates: Record<string, unknown>, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/cron/jobs/${encodeURIComponent(jobId)}${query}`, "PUT", true, { updates });
  }

  /** `POST /api/cron/jobs/{id}/pause?profile=` — enabled=false,state=paused. */
  async pauseCronJob(jobId: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/cron/jobs/${encodeURIComponent(jobId)}/pause${query}`, "POST", true, {});
  }

  /** `POST /api/cron/jobs/{id}/resume?profile=` — enabled=true + next_run_at 재계산. */
  async resumeCronJob(jobId: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/cron/jobs/${encodeURIComponent(jobId)}/resume${query}`, "POST", true, {});
  }

  /**
   * `POST /api/cron/jobs/{id}/trigger?profile=` — 동기 실행. 응답은 잡이
   * 끝난 뒤 돌아오므로 이 호출에만 24h 타임아웃을 둔다(공식 Desktop의
   * `CRON_TRIGGER_REQUEST_TIMEOUT_MS`와 동일 — 전체 timeout을 약화하지 않는다).
   * 이미 실행 중/다른 스케줄러가 claim → 409.
   */
  async triggerCronJob(jobId: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(
      `/api/cron/jobs/${encodeURIComponent(jobId)}/trigger${query}`,
      "POST", true, {}, CRON_TRIGGER_REQUEST_TIMEOUT_MS);
  }

  /** `DELETE /api/cron/jobs/{id}?profile=` — {ok:true} / 404. */
  async deleteCronJob(jobId: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/cron/jobs/${encodeURIComponent(jobId)}${query}`, "DELETE", true);
  }

  /**
   * `GET /api/cron/delivery-targets` — deliver 선택지. `local`은 항상 선두이며
   * `home_target_set:false`인 대상은 home channel 미설정으로 표시해야 한다.
   * 프로필 인자 없음.
   */
  async getCronDeliveryTargets(): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson("/api/cron/delivery-targets", "GET", true);
  }

  async listProfileSkills(profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/skills${query}`, "GET", true);
  }

  /** 설치된 스킬의 SKILL.md 원문을 읽는다. 읽기 전용 — 본문을 실행하거나 쓰지 않는다. */
  async getSkillContent(name: string, profileId?: string, path?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = `?name=${encodeURIComponent(name)}${profileId ? `&profile=${encodeURIComponent(profileId)}` : ""}${path ? `&path=${encodeURIComponent(path)}` : ""}`;
    return this.auth.requestJson(`/api/skills/content${query}`, "GET", true);
  }

  /** Skills Hub 출처 목록·featured·설치됨 식별자. 읽기 전용. */
  async listSkillHubSources(profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/skills/hub/sources${query}`, "GET", true);
  }

  /** Skills Hub 검색. 네트워크 fan-out이라 최대 30초+가 걸릴 수 있어 60초를 쓴다. */
  async searchSkillHub(q: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = `?q=${encodeURIComponent(q)}${profileId ? `&profile=${encodeURIComponent(profileId)}` : ""}`;
    return this.auth.requestJson(`/api/skills/hub/search${query}`, "GET", true, undefined, 60_000);
  }

  /** Hub 스킬의 SKILL.md·파일 목록을 설치 없이 읽는다. */
  async previewSkillHub(identifier: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = `?identifier=${encodeURIComponent(identifier)}${profileId ? `&profile=${encodeURIComponent(profileId)}` : ""}`;
    return this.auth.requestJson(`/api/skills/hub/preview${query}`, "GET", true, undefined, 60_000);
  }

  /** Hub 스킬에 설치 시 검사와 같은 스캔을 실행한다. 설치하지 않는다. */
  async scanSkillHub(identifier: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = `?identifier=${encodeURIComponent(identifier)}${profileId ? `&profile=${encodeURIComponent(profileId)}` : ""}`;
    return this.auth.requestJson(`/api/skills/hub/scan${query}`, "GET", true, undefined, 60_000);
  }

  /** Hub 스킬 설치를 백그라운드 action으로 접수한다. 완료가 아니라 {ok, pid, name}이 돌아온다. */
  async installSkillHub(identifier: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/skills/hub/install${query}`, "POST", true, { identifier });
  }

  /** 설치된 Hub 스킬 제거를 백그라운드 action으로 접수한다. 대상은 lock이 기록한 name이다. */
  async uninstallSkillHub(name: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/skills/hub/uninstall${query}`, "POST", true, { name });
  }

  /** 설치된 Hub 스킬 전체 업데이트를 백그라운드 action `skills-update`로 접수한다. */
  async updateSkillsHub(profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/skills/hub/update${query}`, "POST", true, {});
  }

  /** 새 스킬 생성. 서버가 frontmatter·이름·크기 검증과 보안 스캔을 수행한다. */
  async createSkill(name: string, content: string, category: string | undefined, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson("/api/skills", "POST", true,
      { name, content, ...(category ? { category } : {}), ...(profileId ? { profile: profileId } : {}) });
  }

  /** 기존 스킬의 SKILL.md 전체 교체. 대상 존재 여부·검증·스캔은 서버 권한이다. */
  async updateSkillContent(name: string, content: string, profileId?: string, path?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson("/api/skills/content", "PUT", true,
      { name, content, ...(profileId ? { profile: profileId } : {}), ...(path ? { path } : {}) });
  }

  /**
   * 스킬 삭제 = learning node 삭제. 서버는 영구 삭제가 아니라 아카이브를 수행하고
   * bundled·hub-installed·pinned·external 대상은 스스로 거부한다.
   */
  async deleteSkillNode(name: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson("/api/learning/node", "DELETE", true,
      { id: name, ...(profileId ? { profile: profileId } : {}) });
  }

  async setProfileSkillEnabled(name: string, enabled: boolean, profileId?: string, path?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/skills/toggle${query}`, "PUT", true, { name, enabled, ...(path ? { path } : {}) });
  }

  async listMcpServers(profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/mcp/servers${query}`, "GET", true);
  }

  async setMcpServerEnabled(name: string, enabled: boolean, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(
      `/api/mcp/servers/${encodeURIComponent(name)}/enabled${query}`, "PUT", true, { enabled });
  }

  /**
   * body는 이미 검증된 등록 페이로드다(MCPServerCreate). `bearer_token`이 들어 있을 수
   * 있으므로 이 메서드와 호출부는 body를 로그에 남기지 않는다.
   */
  async addMcpServer(body: Record<string, unknown>, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/mcp/servers${query}`, "POST", true, body);
  }

  async removeMcpServer(name: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/mcp/servers/${encodeURIComponent(name)}${query}`, "DELETE", true);
  }

  /**
   * MCP OAuth 흐름을 시작한다. 서버는 승인 URL 생성을 최대 30초 기다리므로
   * 공식 Desktop과 같은 60초를 쓴다. 응답의 `authorization_url`은 브라우저로 열
   * 주소이며 토큰이 아니다. `error` 원문은 renderer로 넘기지 않는다.
   */
  async startMcpOauth(name: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(
      `/api/mcp/servers/${encodeURIComponent(name)}/auth${query}`, "POST", true, undefined, 60_000);
  }

  /** 흐름은 시작 시 프로필에 묶이므로 상태 조회는 flowId만으로 식별한다. */
  async getMcpOauthFlow(flowId: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson(`/api/mcp/oauth/flows/${encodeURIComponent(flowId)}`, "GET", true);
  }

  /** 서버 측 흐름을 취소해 서버당 진행 슬롯을 즉시 비운다. 이미 끝난 흐름에도 ok를 돌려준다. */
  async cancelMcpOauthFlow(flowId: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson(`/api/mcp/oauth/flows/${encodeURIComponent(flowId)}`, "DELETE", true);
  }

  /** Nous 승인 카탈로그를 조회한다. 프로필은 installed/enabled 주석에만 쓰인다. */
  async listMcpCatalog(profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(`/api/mcp/catalog${query}`, "GET", true);
  }

  /**
   * 카탈로그 항목을 설치한다. body의 `env`에 사용자가 입력한 값이 들어 있을 수
   * 있으므로 이 메서드와 호출부는 body를 로그에 남기지 않는다. git bootstrap이
   * 필요한 항목은 서버가 `mcp-install-*` action으로 백그라운드 실행한다.
   */
  async installMcpCatalogEntry(body: Record<string, unknown>, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    // 동기 설치도 서버가 대상 MCP를 실제 probe하므로 외부 네트워크 왕복이 길어질 수 있다.
    return this.auth.requestJson(`/api/mcp/catalog/install${query}`, "POST", true, body, 60_000);
  }

  /** 백그라운드 action의 실행 여부·종료 코드·로그 꼬리를 조회한다. */
  async getActionStatus(name: string, lines = 50): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson(
      `/api/actions/${encodeURIComponent(name)}/status?lines=${lines}`, "GET", true);
  }

  /** 서버가 실제로 프로세스를 띄우거나 원격에 접속하므로 느리다. 공식 Desktop과 같은 60초를 쓴다. */
  async testMcpServer(name: string, profileId?: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    const query = profileId ? `?profile=${encodeURIComponent(profileId)}` : "";
    return this.auth.requestJson(
      `/api/mcp/servers/${encodeURIComponent(name)}/test${query}`, "POST", true, undefined, 60_000);
  }

  async readFile(path: string): Promise<unknown> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestJson(`/api/fs/read-text?path=${encodeURIComponent(path)}`, "GET", true);
  }

  /** `/api/files/download` — 호출자가 response.body를 스트리밍 소비한다. */
  async downloadFile(path: string): Promise<Response> {
    if (!this.rpc || !this.auth) throw new Error("Gateway 연결이 필요해요.");
    return this.auth.requestFile(`/api/files/download?path=${encodeURIComponent(path)}`);
  }

  closeSocket(): void {
    ++this.generation;
    const cancel = this.cancelConnect;
    this.cancelConnect = undefined;
    cancel?.();
    this.attachmentReady = false;
    this.attachmentPromise = undefined;
    this.auth?.cancelLogin();
    const rpc = this.rpc;
    this.rpc = undefined;
    rpc?.close();
    this.auth = undefined;
  }

  async disconnect(): Promise<void> {
    this.closeSocket();
    const owned = this.owned;
    await owned?.stop();
    if (this.owned === owned) this.owned = undefined;
  }
}
