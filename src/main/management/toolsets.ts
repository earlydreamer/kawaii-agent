import type {
  ConnectionSummary,
  McpActionStatus,
  ToolsetConfig,
  ToolsetEnvSaveResult,
  ToolsetModelCatalog,
  ToolsetModelEntry,
  ToolsetModelSelectResult,
  ToolsetPostSetupResult,
  ToolsetProviderEnvVar,
  ToolsetProviderRow,
  ToolsetProviderSelectResult,
  ToolsetSummary,
  ToolsetToggleResult,
} from "../../shared/protocol";
import { GatewayAuthError } from "../transport/gateway-auth";
import type { ManagementContext } from "./context";

/** 도구 묶음 활성화·provider·모델·환경 키 설정. */
export class ToolsetManagement {
  constructor(private readonly ctx: ManagementContext) {}

  async listToolsets(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ToolsetSummary[]> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 도구 구성을 다시 불러와주세요.");
    let value: unknown;
    try { value = await gateway!.listToolsets(this.ctx.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 도구 구성 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("도구 구성을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 도구 구성을 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("도구 구성을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    if (!Array.isArray(value)) throw new Error("도구 구성 응답 형식을 확인하지 못했어요.");
    const names = new Set<string>();
    return value.map((row: unknown): ToolsetSummary => {
      const item = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof item.name !== "string" || !item.name.trim() || names.has(item.name)
        || typeof item.label !== "string" || typeof item.description !== "string"
        || typeof item.enabled !== "boolean" || typeof item.configured !== "boolean"
        || !Array.isArray(item.tools) || item.tools.some((tool) => typeof tool !== "string" || !tool.trim())
        || (item.platform !== undefined && typeof item.platform !== "string")) throw new Error("도구 구성 응답 형식을 확인하지 못했어요.");
      names.add(item.name);
      return { name: item.name, label: item.label, description: item.description,
        enabled: item.enabled, configured: item.configured, tools: [...new Set(item.tools as string[])],
        ...(item.platform ? { platform: item.platform as string } : {}) };
    });
  }

  async setToolsetEnabled(
    name: string,
    enabled: boolean,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ToolsetToggleResult> {
    this.ctx.requireNoPendingChange();
    if (typeof name !== "string" || !name.trim()) throw new Error("도구 이름을 확인해주세요.");
    if (typeof enabled !== "boolean") throw new Error("도구 활성화 상태를 확인해주세요.");
    this.ctx.requireIdle();
    this.ctx.locks.toolsetChanging = true; this.ctx.publish();
    try {
      const { gateway, current } = this.ctx.capture(target);
      if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 도구 구성을 다시 불러와주세요.");
      let value: unknown;
      try { value = await gateway!.setToolsetEnabled(name, enabled, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404 || error.status === 405) throw new Error("이 서버는 도구 구성 변경을 지원하지 않아요.");
          if (error.status === 401 || error.status === 403) throw new Error("도구 구성을 변경할 권한이 없어요. Gateway 로그인을 확인해주세요.");
          if (error.status === 400 || error.status === 422) throw new Error("도구 이름이나 변경 형식을 서버가 거절했어요. 현재 서버의 도구 목록을 다시 확인해주세요.");
        }
        throw new Error("도구 구성 변경 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 도구 구성 조회로 상태를 확인해주세요.");
      }
      if (!current()) throw new Error("도구 구성 변경 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      const postSetupStarted = item.post_setup_started;
      if (item.ok !== true || item.name !== name || item.enabled !== enabled
        || (item.platform !== undefined && typeof item.platform !== "string")
        || (postSetupStarted !== undefined && postSetupStarted !== null
          && (typeof postSetupStarted !== "string" || !postSetupStarted.trim()))) {
        throw new Error("도구 구성 변경 응답 형식을 확인하지 못했어요.");
      }
      return {
        ok: true,
        name,
        enabled,
        ...(typeof item.platform === "string" ? { platform: item.platform } : {}),
        ...(typeof postSetupStarted === "string" ? { postSetupStarted } : {}),
      };
    } finally { this.ctx.locks.toolsetChanging = false; this.ctx.publish(); }
  }

  /** 도구 묶음의 provider 행렬·readiness·env is_set 상태. env 값(비밀)은 오지 않는다. */
  async getToolsetConfig(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ToolsetConfig> {
    if (typeof name !== "string" || !name.trim()) throw new Error("도구 이름을 확인해주세요.");
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 도구 구성을 다시 불러와주세요.");
    let value: unknown;
    try { value = await gateway!.getToolsetConfig(name.trim(), this.ctx.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 도구 상세 설정 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("도구 설정을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 400 || error.status === 404 || error.status === 422) throw new Error("서버가 이 도구 묶음을 알지 못해요. 도구 목록을 다시 불러와주세요.");
      }
      throw new Error("서버에서 도구 설정을 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("도구 설정을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.name !== name.trim() || typeof item.has_category !== "boolean" || !Array.isArray(item.providers)) {
      throw new Error("도구 설정 응답 형식을 확인하지 못했어요.");
    }
    const providerNames = new Set<string>();
    const providers = (item.providers as unknown[]).map((row: unknown): ToolsetProviderRow => {
      const p = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof p.name !== "string" || !p.name.trim() || providerNames.has(p.name)
        || typeof p.is_active !== "boolean" || typeof p.status !== "string"
        || !Array.isArray(p.env_vars)) throw new Error("도구 설정 응답 형식을 확인하지 못했어요.");
      providerNames.add(p.name);
      const envVars = (p.env_vars as unknown[]).map((e: unknown): ToolsetProviderEnvVar => {
        const ev = e && typeof e === "object" ? e as Record<string, unknown> : {};
        if (typeof ev.key !== "string" || !ev.key.trim() || typeof ev.is_set !== "boolean") {
          throw new Error("도구 설정 응답 형식을 확인하지 못했어요.");
        }
        return {
          key: ev.key,
          prompt: typeof ev.prompt === "string" && ev.prompt.trim() ? ev.prompt : ev.key,
          ...(typeof ev.url === "string" && ev.url.trim() ? { url: ev.url } : {}),
          ...(typeof ev.default === "string" ? { default: ev.default } : {}),
          isSet: ev.is_set,
        };
      });
      if (Array.isArray(p.capabilities) && p.capabilities.some((c) => typeof c !== "string" || !c.trim())) {
        throw new Error("도구 설정 응답 형식을 확인하지 못했어요.");
      }
      return {
        name: p.name,
        badge: typeof p.badge === "string" ? p.badge : "",
        tag: typeof p.tag === "string" ? p.tag : "",
        envVars,
        ...(typeof p.post_setup === "string" && p.post_setup.trim() ? { postSetup: p.post_setup } : {}),
        requiresNousAuth: p.requires_nous_auth === true,
        isActive: p.is_active,
        status: p.status,
        ...(typeof p.web_backend === "string" && p.web_backend.trim() ? { webBackend: p.web_backend } : {}),
        ...(Array.isArray(p.capabilities) ? { capabilities: p.capabilities as string[] } : {}),
        ...(typeof p.tts_provider === "string" && p.tts_provider.trim() ? { ttsProvider: p.tts_provider } : {}),
      };
    });
    const optStr = (v: unknown) => typeof v === "string" && v.trim() ? v : undefined;
    return {
      name: item.name,
      hasCategory: item.has_category,
      providers,
      activeProvider: optStr(item.active_provider),
      activeSearchBackend: optStr(item.active_search_backend),
      activeExtractBackend: optStr(item.active_extract_backend),
    };
  }

  /** 도구 묶음의 모델 카탈로그. 카탈로그 없는 묶음은 hasModels=false로 반환한다. */
  async getToolsetModels(
    name: string,
    provider: string | undefined,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ToolsetModelCatalog> {
    if (typeof name !== "string" || !name.trim()) throw new Error("도구 이름을 확인해주세요.");
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 모델 목록을 다시 불러와주세요.");
    let value: unknown;
    try {
      value = await gateway!.getToolsetModels(name.trim(), provider?.trim() || undefined, this.ctx.summary.profileId);
    } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 도구 모델 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("모델 목록을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 400 || error.status === 404 || error.status === 422) throw new Error("서버가 이 도구 묶음이나 provider를 알지 못해요. 도구 설정을 다시 불러와주세요.");
      }
      throw new Error("서버에서 모델 목록을 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("모델 목록을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.name !== name.trim() || typeof item.has_models !== "boolean" || !Array.isArray(item.models)) {
      throw new Error("모델 목록 응답 형식을 확인하지 못했어요.");
    }
    const modelIds = new Set<string>();
    const models = (item.models as unknown[]).map((row: unknown): ToolsetModelEntry => {
      const m = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof m.id !== "string" || !m.id.trim() || modelIds.has(m.id)) {
        throw new Error("모델 목록 응답 형식을 확인하지 못했어요.");
      }
      modelIds.add(m.id);
      const str = (v: unknown) => typeof v === "string" ? v : "";
      return { id: m.id, display: str(m.display) || m.id, speed: str(m.speed), strengths: str(m.strengths), price: str(m.price) };
    });
    const optStr = (v: unknown) => typeof v === "string" && v.trim() ? v : undefined;
    return {
      name: item.name,
      hasModels: item.has_models,
      provider: optStr(item.provider),
      plugin: optStr(item.plugin),
      models,
      current: optStr(item.current),
      default: optStr(item.default),
    };
  }

  /** provider 선택 기록. web만 capability('search'|'extract') 스코프를 허용한다. */
  async selectToolsetProvider(
    name: string,
    provider: string,
    capability: string | undefined,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ToolsetProviderSelectResult> {
    this.ctx.requireNoPendingChange();
    if (typeof name !== "string" || !name.trim() || typeof provider !== "string" || !provider.trim()) {
      throw new Error("도구와 provider를 확인해주세요.");
    }
    if (capability !== undefined && capability !== "search" && capability !== "extract") {
      throw new Error("capability는 search 또는 extract만 가능해요.");
    }
    this.ctx.requireIdle();
    this.ctx.locks.toolsetChanging = true; this.ctx.publish();
    try {
      const { gateway, current } = this.ctx.capture(target);
      if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 도구 구성을 다시 불러와주세요.");
      let value: unknown;
      try {
        value = await gateway!.selectToolsetProvider(name.trim(), provider.trim(), capability, target.profileId);
      } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 405) throw new Error("이 서버는 provider 변경을 지원하지 않아요.");
          if (error.status === 401 || error.status === 403) throw new Error("provider를 바꿀 권한이 없어요. Gateway 로그인을 확인해주세요.");
          if (error.status === 400 || error.status === 404 || error.status === 422) throw new Error("서버가 provider 선택을 거절했어요. 도구·provider·capability를 다시 확인해주세요.");
        }
        throw new Error("provider 변경 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 도구 설정을 다시 조회해 확인해주세요.");
      }
      if (!current()) throw new Error("provider 변경 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true || item.name !== name.trim() || item.provider !== provider.trim()) {
        throw new Error("provider 변경 응답 형식을 확인하지 못했어요.");
      }
      const optStr = (v: unknown) => typeof v === "string" && v.trim() ? v : undefined;
      return {
        ok: true,
        name: item.name,
        provider: item.provider,
        capability: optStr(item.capability),
        needsNousAuth: item.needs_nous_auth === true,
        feature: optStr(item.feature),
      };
    } finally { this.ctx.locks.toolsetChanging = false; this.ctx.publish(); }
  }

  /** 백엔드 모델 선택 기록. 카탈로그 밖 id는 서버가 400으로 거부한다. */
  async selectToolsetModel(
    name: string,
    model: string,
    provider: string | undefined,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ToolsetModelSelectResult> {
    this.ctx.requireNoPendingChange();
    if (typeof name !== "string" || !name.trim() || typeof model !== "string" || !model.trim()) {
      throw new Error("도구와 모델을 확인해주세요.");
    }
    this.ctx.requireIdle();
    this.ctx.locks.toolsetChanging = true; this.ctx.publish();
    try {
      const { gateway, current } = this.ctx.capture(target);
      if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 모델 목록을 다시 불러와주세요.");
      let value: unknown;
      try {
        value = await gateway!.selectToolsetModel(name.trim(), model.trim(), provider?.trim() || undefined, target.profileId);
      } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 405) throw new Error("이 서버는 모델 변경을 지원하지 않아요.");
          if (error.status === 401 || error.status === 403) throw new Error("모델을 바꿀 권한이 없어요. Gateway 로그인을 확인해주세요.");
          if (error.status === 400 || error.status === 404 || error.status === 422) throw new Error("서버가 모델 선택을 거절했어요. 카탈로그에 없는 모델이거나 모델 카탈로그가 없는 도구예요.");
        }
        throw new Error("모델 변경 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 모델 목록을 다시 조회해 확인해주세요.");
      }
      if (!current()) throw new Error("모델 변경 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true || item.name !== name.trim() || item.model !== model.trim()) {
        throw new Error("모델 변경 응답 형식을 확인하지 못했어요.");
      }
      return {
        ok: true,
        name: item.name,
        model: item.model,
        ...(typeof item.plugin === "string" && item.plugin.trim() ? { plugin: item.plugin } : {}),
      };
    } finally { this.ctx.locks.toolsetChanging = false; this.ctx.publish(); }
  }

  /**
   * provider post-setup 훅을 백그라운드 action으로 실행 접수한다.
   * 반환값의 ok는 "접수"일 뿐 완료가 아니다 — `getToolsetActionStatus`로
   * `tools-post-setup`의 종료를 확인한 뒤 설정을 다시 조회해야 한다.
   */
  async runToolsetPostSetup(
    name: string,
    key: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ToolsetPostSetupResult> {
    this.ctx.requireNoPendingChange();
    if (typeof name !== "string" || !name.trim() || typeof key !== "string" || !key.trim()) {
      throw new Error("도구와 post-setup 키를 확인해주세요.");
    }
    this.ctx.requireIdle();
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 도구 구성을 다시 불러와주세요.");
    let value: unknown;
    try { value = await gateway!.runToolsetPostSetup(name.trim(), key.trim(), target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 설치 후처리 실행을 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("설치 후처리를 실행할 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 400 || error.status === 404 || error.status === 422) throw new Error("서버가 설치 후처리를 거절했어요. 도구·키를 다시 확인해주세요.");
      }
      throw new Error("설치 후처리 시작 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 도구 설정을 다시 조회해 확인해주세요.");
    }
    if (!current()) throw new Error("설치 후처리 시작 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.ok !== true || item.name !== "tools-post-setup" || item.key !== key.trim()) {
      throw new Error("설치 후처리 응답 형식을 확인하지 못했어요.");
    }
    return {
      ok: true,
      name: item.name,
      key: item.key,
      ...(typeof item.pid === "number" && Number.isSafeInteger(item.pid) ? { pid: item.pid } : {}),
    };
  }

  /** `tools-post-setup` action의 진행 상태. 종료 코드 0은 프로세스 종료일 뿐 설정 반영 성공과는 다르다. */
  async getToolsetActionStatus(
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpActionStatus> {
    const action = "tools-post-setup";
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 설치 상태를 다시 조회해주세요.");
    let value: unknown;
    try { value = await gateway!.getActionStatus(action); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) return { name: action, running: false, exitCode: null };
        if (error.status === 405) throw new Error("이 서버는 설치 상태 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("설치 상태를 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("설치 상태를 확인하지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("설치 상태 조회 중 연결이 바뀌었어요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.name !== action || typeof item.running !== "boolean") {
      throw new Error("설치 상태 응답 형식을 확인하지 못했어요.");
    }
    const exitCode = typeof item.exit_code === "number" && Number.isSafeInteger(item.exit_code)
      ? item.exit_code : null;
    return { name: action, running: item.running, exitCode: item.running ? null : exitCode };
  }

  /** 도구 묶음 provider의 env 키 저장. 빈 값은 "변경 없음"으로 서버가 건너뛴다. */
  async setToolsetEnv(
    name: string,
    env: Record<string, string>,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ToolsetEnvSaveResult> {
    this.ctx.requireIdle();
    this.ctx.requireNoPendingChange();
    if (typeof name !== "string" || !name.trim() || !env || typeof env !== "object" || Array.isArray(env)) {
      throw new Error("도구와 저장할 키를 확인해주세요.");
    }
    const keys = Object.keys(env);
    if (!keys.length || keys.length > 20
      || keys.some((k) => typeof k !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
      || Object.values(env).some((v) => typeof v !== "string")) {
      throw new Error("저장할 환경 키와 값을 확인해주세요.");
    }
    this.ctx.requireIdle();
    return this.ctx.track(() => this.setToolsetEnvRequest(name, env, target));
  }

  private async setToolsetEnvRequest(
    name: string,
    env: Record<string, string>,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ToolsetEnvSaveResult> {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 도구 구성을 다시 불러와주세요.");
    let value: unknown;
    try { value = await gateway!.setToolsetEnv(name.trim(), env, target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 도구 키 저장을 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("키를 저장할 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 400 || error.status === 404 || error.status === 422) {
          throw new Error(error.detail ? `서버가 키 저장을 거절했어요: ${error.detail}` : "서버가 키 저장을 거절했어요. 도구에 속하지 않는 키일 수 있어요.");
        }
      }
      throw new Error("키 저장 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 도구 설정을 다시 조회해 확인해주세요.");
    }
    if (!current()) throw new Error("키 저장 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.ok !== true || item.name !== name.trim() || !Array.isArray(item.saved)
      || !Array.isArray(item.skipped) || !(item.is_set && typeof item.is_set === "object" && !Array.isArray(item.is_set))) {
      throw new Error("키 저장 응답 형식을 확인하지 못했어요.");
    }
    const isSet: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(item.is_set as Record<string, unknown>)) {
      if (typeof k === "string" && typeof v === "boolean") isSet[k] = v;
    }
    return {
      ok: true,
      name: item.name,
      saved: (item.saved as unknown[]).filter((k): k is string => typeof k === "string"),
      skipped: (item.skipped as unknown[]).filter((k): k is string => typeof k === "string"),
      isSet,
    };
  }
}
