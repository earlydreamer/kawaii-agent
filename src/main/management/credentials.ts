import type {
  ConnectionSummary,
  CredentialValidation,
  EnvVarDeleteResult,
  EnvVarRevealResult,
  EnvVarRow,
  EnvVarSaveResult,
  OAuthCancelResult,
  OAuthDisconnectResult,
  OAuthPollResult,
  OAuthProvider,
  OAuthStartResult,
  OAuthSubmitResult,
} from "../../shared/protocol";
import { GatewayAuthError } from "../transport/gateway-auth";
import type { ManagementContext } from "./context";

/** 프로필 환경 키, provider 자격 증명 검증, OAuth 로그인. */
export class CredentialManagement {
  constructor(private readonly ctx: ManagementContext) {}

  /**
   * `GET /api/env` — 전체 env var 목록. 응답은 key-맵이며 각 행은 공개 메타만
   * 담는다(`redacted_value`는 head/tail 일부). 원문은 어떤 경로로도 오지 않는다.
   */
  async getEnvVars(
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<EnvVarRow[]> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 환경 설정을 다시 불러와주세요.");
    let value: unknown;
    try { value = await gateway!.getEnvVars(this.ctx.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 환경 설정 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("환경 설정을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 환경 설정을 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("환경 설정을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("환경 설정 응답 형식을 확인하지 못했어요.");
    }
    const rows: EnvVarRow[] = [];
    for (const [key, row] of Object.entries(value as Record<string, unknown>)) {
      if (typeof key !== "string" || !key.trim() || !row || typeof row !== "object" || Array.isArray(row)) {
        throw new Error("환경 설정 응답 형식을 확인하지 못했어요.");
      }
      const r = row as Record<string, unknown>;
      if (typeof r.is_set !== "boolean" || (r.tools !== undefined && !Array.isArray(r.tools))) {
        throw new Error("환경 설정 응답 형식을 확인하지 못했어요.");
      }
      rows.push({
        key,
        isSet: r.is_set,
        ...(typeof r.redacted_value === "string" && r.redacted_value ? { redactedValue: r.redacted_value } : {}),
        description: typeof r.description === "string" ? r.description : "",
        ...(typeof r.url === "string" && r.url.trim() ? { url: r.url } : {}),
        category: typeof r.category === "string" ? r.category : "",
        isPassword: r.is_password === true,
        tools: Array.isArray(r.tools) ? (r.tools as unknown[]).filter((t): t is string => typeof t === "string") : [],
        advanced: r.advanced === true,
        channelManaged: r.channel_managed === true,
        ...(typeof r.provider === "string" && r.provider.trim() ? { provider: r.provider } : {}),
        ...(typeof r.provider_label === "string" && r.provider_label.trim() ? { providerLabel: r.provider_label } : {}),
        custom: r.custom === true,
      });
    }
    rows.sort((a, b) => a.key.localeCompare(b.key));
    return rows;
  }

  /** `PUT /api/env` — .env 기록 + config.yaml 미러 정합. 값은 전송만 하고 응답에 없다. */
  async setEnvVar(
    key: string,
    value: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<EnvVarSaveResult> {
    this.ctx.requireNoPendingChange();
    if (typeof key !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key.trim())
      || typeof value !== "string" || !value.trim()) {
      throw new Error("저장할 키와 값을 확인해주세요.");
    }
    this.ctx.requireIdle();
    this.ctx.requireIdle();
    return this.ctx.track(() => this.setEnvVarRequest(key, value, target));
  }

  private async setEnvVarRequest(
    key: string,
    value: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<EnvVarSaveResult> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 환경 설정을 다시 불러와주세요.");
    let result: unknown;
    try { result = await gateway!.setEnvVar(key.trim(), value, target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 환경 키 저장을 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("키를 저장할 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 400 || error.status === 422) {
          throw new Error(error.detail ? `서버가 저장을 거절했어요: ${error.detail}` : "서버가 이 키를 저장하지 않았어요.");
        }
      }
      throw new Error("키 저장 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 환경 설정을 다시 조회해 확인해주세요.");
    }
    if (!current()) throw new Error("키 저장 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (item.ok !== true || item.key !== key.trim()) {
      throw new Error("키 저장 응답 형식을 확인하지 못했어요.");
    }
    return {
      ok: true,
      key: item.key,
      configUpdates: Array.isArray(item.config_updates)
        ? (item.config_updates as unknown[]).filter((u): u is string => typeof u === "string") : [],
    };
  }

  /** `DELETE /api/env` — 모든 저장소에서 제거. OAuth 자격은 서버가 보존한다. */
  async deleteEnvVar(
    key: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<EnvVarDeleteResult> {
    this.ctx.requireNoPendingChange();
    if (typeof key !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key.trim())) {
      throw new Error("삭제할 키를 확인해주세요.");
    }
    this.ctx.requireIdle();
    this.ctx.requireIdle();
    return this.ctx.track(() => this.deleteEnvVarRequest(key, target));
  }

  private async deleteEnvVarRequest(
    key: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<EnvVarDeleteResult> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 환경 설정을 다시 불러와주세요.");
    let result: unknown;
    try { result = await gateway!.deleteEnvVar(key.trim(), target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("이 키는 어떤 저장소에도 없어요. 목록을 다시 불러와주세요.");
        if (error.status === 405) throw new Error("이 서버는 환경 키 삭제를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("키를 삭제할 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 400 || error.status === 422) {
          throw new Error(error.detail ? `서버가 삭제를 거절했어요: ${error.detail}` : "서버가 이 키를 삭제하지 않았어요.");
        }
      }
      throw new Error("키 삭제 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 환경 설정을 다시 조회해 확인해주세요.");
    }
    if (!current()) throw new Error("키 삭제 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (item.ok !== true || item.key !== key.trim() || typeof item.removed !== "boolean") {
      throw new Error("키 삭제 응답 형식을 확인하지 못했어요.");
    }
    const strList = (v: unknown) => Array.isArray(v) ? (v as unknown[]).filter((x): x is string => typeof x === "string") : [];
    return {
      ok: true,
      key: item.key,
      removed: item.removed,
      poolPruned: strList(item.pool_pruned),
      providers: strList(item.providers),
      configScrubbed: strList(item.config_scrubbed),
    };
  }

  /**
   * `POST /api/env/reveal` — 유일한 평문 경로. 반환값은 IPC로 renderer에 전달되고
   * controller·로그·디스크 어느 곳에도 저장하지 않는다. 서버가 30초에 5회로 제한한다.
   */
  async revealEnvVar(
    key: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<EnvVarRevealResult> {
    if (typeof key !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key.trim())) {
      throw new Error("조회할 키를 확인해주세요.");
    }
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 환경 설정을 다시 불러와주세요.");
    let result: unknown;
    try { result = await gateway!.revealEnvVar(key.trim(), target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 429) throw new Error("조회 요청이 많아 잠시 제한됐어요. 잠시 뒤에 다시 시도해주세요.");
        if (error.status === 404) throw new Error("이 키는 설정돼 있지 않아요. 목록을 다시 불러와주세요.");
        if (error.status === 405) throw new Error("이 서버는 키 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("키를 볼 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("키를 조회하지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("키 조회 중 연결이 바뀌었어요.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (item.key !== key.trim() || typeof item.value !== "string") {
      throw new Error("키 조회 응답 형식을 확인하지 못했어요.");
    }
    return { key: item.key, value: item.value };
  }

  /**
   * `POST /api/providers/validate` — 저장 전 라이브 probe. `reachable:false`는
   * "확인 불가"이지 "유효"가 아니다 — UI는 경고로 표시하고 저장은 허용한다.
   */
  async validateProviderCredential(
    key: string,
    value: string,
    apiKey: string | undefined,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CredentialValidation> {
    if (typeof key !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key.trim())
      || typeof value !== "string" || !value.trim()) {
      throw new Error("검증할 키와 값을 확인해주세요.");
    }
    this.ctx.requireIdle();
    return this.ctx.track(() => this.validateProviderCredentialRequest(key, value, apiKey, target));
  }

  private async validateProviderCredentialRequest(
    key: string,
    value: string,
    apiKey: string | undefined,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CredentialValidation> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 환경 설정을 다시 불러와주세요.");
    let result: unknown;
    try {
      result = await gateway!.validateProviderCredential(key.trim(), value, apiKey?.trim() || undefined, target.profileId);
    } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 키 검증을 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("키를 검증할 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("키를 검증하지 못했어요. 검증 없이 저장하거나 다시 시도해주세요.");
    }
    if (!current()) throw new Error("키 검증 중 연결이 바뀌었어요.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (typeof item.ok !== "boolean" || typeof item.reachable !== "boolean") {
      throw new Error("키 검증 응답 형식을 확인하지 못했어요.");
    }
    return {
      ok: item.ok,
      reachable: item.reachable,
      message: typeof item.message === "string" ? item.message : "",
      ...(Array.isArray(item.models)
        ? { models: (item.models as unknown[]).filter((m): m is string => typeof m === "string") } : {}),
    };
  }

  /** `GET /api/providers/oauth` — OAuth-capable provider 목록과 로그인 상태. */
  async listOAuthProviders(
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<OAuthProvider[]> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 계정 목록을 다시 불러와주세요.");
    let value: unknown;
    try { value = await gateway!.listOAuthProviders(this.ctx.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 계정 목록 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("계정 목록을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 계정 목록을 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("계정 목록을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (!Array.isArray(item.providers)) throw new Error("계정 목록 응답 형식을 확인하지 못했어요.");
    const ids = new Set<string>();
    return (item.providers as unknown[]).map((row: unknown): OAuthProvider => {
      const p = row && typeof row === "object" ? row as Record<string, unknown> : {};
      const status = p.status && typeof p.status === "object" ? p.status as Record<string, unknown> : {};
      if (typeof p.id !== "string" || !p.id.trim() || ids.has(p.id) || typeof p.flow !== "string"
        || typeof status.logged_in !== "boolean") {
        throw new Error("계정 목록 응답 형식을 확인하지 못했어요.");
      }
      ids.add(p.id);
      const optStr = (v: unknown) => typeof v === "string" && v.trim() ? v : undefined;
      return {
        id: p.id,
        name: optStr(p.name) ?? p.id,
        flow: p.flow,
        cliCommand: optStr(p.cli_command),
        docsUrl: optStr(p.docs_url),
        disconnectHint: optStr(p.disconnect_hint),
        disconnectCommand: optStr(p.disconnect_command),
        disconnectable: p.disconnectable !== false,
        status: {
          loggedIn: status.logged_in,
          source: optStr(status.source),
          sourceLabel: optStr(status.source_label),
          tokenPreview: optStr(status.token_preview),
          expiresAt: optStr(status.expires_at),
          hasRefreshToken: status.has_refresh_token === true,
        },
      };
    });
  }

  /** `POST .../start` — device_code는 코드/URL을, pkce는 authUrl을 돌려준다. external은 400이다. */
  async startOAuthLogin(
    providerId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<OAuthStartResult> {
    this.ctx.requireIdle();
    if (typeof providerId !== "string" || !providerId.trim()) throw new Error("provider를 확인해주세요.");
    this.ctx.requireIdle();
    return this.ctx.track(() => this.startOAuthLoginRequest(providerId, target));
  }

  private async startOAuthLoginRequest(
    providerId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<OAuthStartResult> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 계정 목록을 다시 불러와주세요.");
    let result: unknown;
    try { result = await gateway!.startOAuthLogin(providerId.trim(), target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 OAuth 로그인을 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("로그인을 시작할 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 400 || error.status === 422) {
          throw new Error(error.detail ?? "이 provider는 앱에서 로그인을 시작할 수 없어요. 안내된 CLI 절차를 따라주세요.");
        }
        if (error.status === 501) throw new Error(error.detail ?? "이 서버는 이 provider의 로그인을 지원하지 않아요.");
      }
      throw new Error("로그인 시작 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("로그인 시작 중 연결이 바뀌었어요. 계정 목록을 다시 조회해주세요.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (typeof item.session_id !== "string" || !item.session_id.trim() || typeof item.flow !== "string") {
      throw new Error("로그인 시작 응답 형식을 확인하지 못했어요.");
    }
    const optStr = (v: unknown) => typeof v === "string" && v.trim() ? v : undefined;
    const optNum = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : undefined;
    return {
      sessionId: item.session_id,
      flow: item.flow,
      userCode: optStr(item.user_code),
      verificationUrl: optStr(item.verification_url),
      authUrl: optStr(item.auth_url),
      expiresIn: optNum(item.expires_in),
      pollInterval: optNum(item.poll_interval),
    };
  }

  /** `POST .../submit` — PKCE 코드 제출. ok=false면 message에 사유가 온다. */
  async submitOAuthCode(
    providerId: string,
    sessionId: string,
    code: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<OAuthSubmitResult> {
    this.ctx.requireIdle();
    if (typeof providerId !== "string" || !providerId.trim() || typeof sessionId !== "string"
      || !sessionId.trim() || typeof code !== "string" || !code.trim()) {
      throw new Error("provider·세션·코드를 확인해주세요.");
    }
    this.ctx.requireIdle();
    return this.ctx.track(() => this.submitOAuthCodeRequest(providerId, sessionId, code, target));
  }

  private async submitOAuthCodeRequest(
    providerId: string,
    sessionId: string,
    code: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<OAuthSubmitResult> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결이 바뀌었어요. 로그인을 처음부터 다시 시작해주세요.");
    let result: unknown;
    try {
      result = await gateway!.submitOAuthCode(providerId.trim(), sessionId.trim(), code.trim(), target.profileId);
    } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 코드 제출을 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("코드를 제출할 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 400 || error.status === 404 || error.status === 422) {
          throw new Error(error.detail ?? "서버가 코드 제출을 거절했어요. 세션이 만료됐을 수 있으니 로그인을 다시 시작해주세요.");
        }
      }
      throw new Error("코드 제출 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요.");
    }
    if (!current()) throw new Error("코드 제출 중 연결이 바뀌었어요. 계정 목록을 다시 조회해주세요.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (typeof item.ok !== "boolean") throw new Error("코드 제출 응답 형식을 확인하지 못했어요.");
    const optStr = (v: unknown) => typeof v === "string" && v.trim() ? v : undefined;
    return { ok: item.ok, status: optStr(item.status), message: optStr(item.message) };
  }

  /** `GET .../poll/{session}` — 서버 세션의 상태를 읽는다(인증 없는 읽기 전용). */
  async pollOAuthSession(
    providerId: string,
    sessionId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<OAuthPollResult> {
    if (typeof providerId !== "string" || !providerId.trim() || typeof sessionId !== "string" || !sessionId.trim()) {
      throw new Error("provider와 세션을 확인해주세요.");
    }
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결이 바뀌었어요. 진행 중인 로그인 상태는 다시 확인할 수 없어요.");
    let result: unknown;
    try { result = await gateway!.pollOAuthSession(providerId.trim(), sessionId.trim(), target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("로그인 세션이 만료되거나 없어요. 로그인을 다시 시작해주세요.");
        if (error.status === 400) throw new Error(error.detail ?? "세션과 provider가 맞지 않아요.");
        if (error.status === 405) throw new Error("이 서버는 로그인 상태 조회를 지원하지 않아요.");
      }
      throw new Error("로그인 상태를 확인하지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("로그인 상태 조회 중 연결이 바뀌었어요.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (item.session_id !== sessionId.trim() || typeof item.status !== "string" || !item.status) {
      throw new Error("로그인 상태 응답 형식을 확인하지 못했어요.");
    }
    const optStr = (v: unknown) => typeof v === "string" && v.trim() ? v : undefined;
    const optNum = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : undefined;
    return {
      sessionId: item.session_id,
      status: item.status,
      errorMessage: optStr(item.error_message),
      expiresAt: optNum(item.expires_at),
    };
  }

  /** `DELETE .../sessions/{session}` — 진행 중 세션을 명시 취소한다. */
  async cancelOAuthSession(
    sessionId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<OAuthCancelResult> {
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("취소할 세션을 확인해주세요.");
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결이 바뀌었어요. 취소 여부는 서버 세션 상태로 확인해주세요.");
    let result: unknown;
    try { result = await gateway!.cancelOAuthSession(sessionId.trim(), target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 로그인 취소를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("로그인을 취소할 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("로그인 취소 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요.");
    }
    if (!current()) throw new Error("로그인 취소 중 연결이 바뀌었어요.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (typeof item.ok !== "boolean") throw new Error("로그인 취소 응답 형식을 확인하지 못했어요.");
    const optStr = (v: unknown) => typeof v === "string" && v.trim() ? v : undefined;
    return { ok: item.ok, sessionId: optStr(item.session_id), message: optStr(item.message) };
  }

  /** `DELETE /api/providers/oauth/{id}` — 자동 해제 불가 provider는 400+안내다. */
  async disconnectOAuthProvider(
    providerId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<OAuthDisconnectResult> {
    this.ctx.requireIdle();
    if (typeof providerId !== "string" || !providerId.trim()) throw new Error("해제할 provider를 확인해주세요.");
    this.ctx.requireIdle();
    return this.ctx.track(() => this.disconnectOAuthProviderRequest(providerId, target));
  }

  private async disconnectOAuthProviderRequest(
    providerId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<OAuthDisconnectResult> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 계정 목록을 다시 불러와주세요.");
    let result: unknown;
    try { result = await gateway!.disconnectOAuthProvider(providerId.trim(), target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 계정 해제를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("계정을 해제할 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 400 || error.status === 422) {
          throw new Error(error.detail ?? "이 provider는 자동 해제할 수 없어요. 안내된 절차를 따라주세요.");
        }
      }
      throw new Error("계정 해제 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 계정 목록을 다시 조회해주세요.");
    }
    if (!current()) throw new Error("계정 해제 중 연결이 바뀌었어요. 계정 목록을 다시 조회해주세요.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (typeof item.ok !== "boolean" || item.provider !== providerId.trim()) {
      throw new Error("계정 해제 응답 형식을 확인하지 못했어요.");
    }
    return { ok: item.ok, provider: item.provider };
  }
}
