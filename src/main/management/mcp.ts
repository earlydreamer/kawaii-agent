import type {
  ConnectionSummary,
  McpActionStatus,
  McpCatalogEntry,
  McpCatalogInstallInput,
  McpCatalogInstallResult,
  McpCatalogList,
  McpCatalogRequiredEnv,
  McpProbeResult,
  McpProbeTool,
  McpOAuthCancelResult,
  McpOAuthFlowSummary,
  McpServerCreateInput,
  McpServerList,
  McpServerMutationResult,
  McpServerSummary,
  McpToolFilter,
  McpServerToggleResult,
} from "../../shared/protocol";
import { GatewayAuthError } from "../transport/gateway-auth";
import type { ManagementContext } from "./context";

/** MCP 서버 목록·활성화·등록·삭제·연결 테스트, OAuth 흐름, 카탈로그 설치. */
export class McpManagement {
  /** 이 프로세스가 시작한 진행 중 OAuth 흐름. 연결 해제·대상 전환 때 서버 측 정리에 쓴다. */
  private readonly mcpOauthFlows = new Map<string, { serverName: string }>();

  constructor(private readonly ctx: ManagementContext) {}

  async listMcpServers(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpServerList> {
    if (this.ctx.locks.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해주세요.");
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 MCP 서버 목록을 다시 불러와주세요.");
    let value: unknown;
    try { value = await gateway!.listMcpServers(this.ctx.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 MCP 서버 목록 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("MCP 서버 목록을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 MCP 서버 목록을 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("MCP 서버 목록을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    const rows = value && typeof value === "object" ? (value as { servers?: unknown }).servers : undefined;
    if (!Array.isArray(rows)) throw new Error("MCP 서버 목록 응답 형식을 확인하지 못했어요.");
    // 응답에는 url·command·args·env 같은 연결 설정값도 들어 있다. 서버가 env를 가려도
    // 목록·활성화에 필요 없는 값은 renderer로 넘기지 않는다. 이름이나 활성화 상태를 읽지 못한
    // 항목만 건너뛰고 그 수를 알린다.
    const names = new Set<string>();
    const servers: McpServerSummary[] = [];
    let skipped = 0;
    for (const row of rows) {
      const item = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof item.name !== "string" || !item.name.trim() || names.has(item.name)
        || typeof item.enabled !== "boolean") { ++skipped; continue; }
      names.add(item.name);
      const toolFilter = readMcpToolFilter(item.tools);
      servers.push({
        name: item.name,
        transport: typeof item.transport === "string" && item.transport.trim() ? item.transport : "unknown",
        enabled: item.enabled,
        ...(typeof item.auth === "string" && item.auth.trim() ? { auth: item.auth } : {}),
        ...(toolFilter ? { toolFilter } : {}),
      });
    }
    return { servers, skipped };
  }

  async setMcpServerEnabled(
    name: string,
    enabled: boolean,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpServerToggleResult> {
    this.ctx.requireNoPendingChange();
    if (this.ctx.locks.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해주세요.");
    if (typeof name !== "string" || !name.trim()) throw new Error("MCP 서버 이름을 확인해주세요.");
    if (typeof enabled !== "boolean") throw new Error("MCP 서버 활성화 상태를 확인해주세요.");
    this.ctx.requireIdle();
    this.ctx.locks.mcpServerChanging = true; this.ctx.publish();
    try {
      const { gateway, current } = this.ctx.capture(target);
      if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 MCP 서버 목록을 다시 불러와주세요.");
      let value: unknown;
      try { value = await gateway!.setMcpServerEnabled(name, enabled, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 405) throw new Error("이 서버는 MCP 서버 변경을 지원하지 않아요.");
          if (error.status === 404) throw new Error("서버가 이 MCP 서버를 찾지 못했어요. 목록을 다시 불러와주세요.");
          if (error.status === 401 || error.status === 403) throw new Error("MCP 서버를 변경할 권한이 없어요. Gateway 로그인을 확인해주세요.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 이 MCP 서버 설정을 거절했어요. 서버 쪽 설정을 확인해주세요.");
        }
        throw new Error("MCP 서버 변경 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 목록 조회로 상태를 확인해주세요.");
      }
      if (!current()) throw new Error("MCP 서버 변경 중 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true || item.name !== name || item.enabled !== enabled) {
        throw new Error("MCP 서버 변경 응답 형식을 확인하지 못했어요.");
      }
      return { ok: true, name, enabled };
    } finally { this.ctx.locks.mcpServerChanging = false; this.ctx.publish(); }
  }

  /**
   * 공식 `MCPServerCreate` 계약으로 등록 페이로드를 만든다. http는 url·auth만,
   * stdio는 command·args·env만 남긴다. `bearerToken`은 http+header에서만 허용하고
   * 반환 body의 `bearer_token`으로만 실어 보낸다 — 어디에도 로그·보존하지 않는다.
   */
  private static normalizeMcpCreate(input: McpServerCreateInput): {
    name: string;
    body: Record<string, unknown>;
  } {
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    if (!name) throw new Error("MCP 서버 이름을 입력해주세요.");
    if (input.transport === "http") {
      const url = typeof input.url === "string" ? input.url.trim() : "";
      if (!url) throw new Error("HTTP MCP 서버 주소를 입력해주세요.");
      if (input.command || input.args?.length || (input.env && Object.keys(input.env).length > 0)) {
        throw new Error("실행 명령·인자·환경변수는 로컬 프로세스 서버에만 사용해주세요.");
      }
      const auth = input.auth ?? "none";
      if (auth !== "none" && auth !== "header" && auth !== "oauth") {
        throw new Error("지원하지 않는 인증 방식이에요.");
      }
      const body: Record<string, unknown> = { name, url };
      if (auth === "header") {
        const token = typeof input.bearerToken === "string" ? input.bearerToken.trim() : "";
        if (!token) throw new Error("헤더 인증에는 Bearer 토큰이 필요해요.");
        body.auth = "header";
        body.bearer_token = token;
      } else if (auth === "oauth") {
        body.auth = "oauth";
      }
      return { name, body };
    }
    if (input.transport === "stdio") {
      const command = typeof input.command === "string" ? input.command.trim() : "";
      if (!command) throw new Error("실행할 명령을 입력해주세요.");
      if (input.url || (input.auth && input.auth !== "none") || input.bearerToken) {
        throw new Error("HTTP 인증·주소는 로컬 프로세스 서버에 사용할 수 없어요.");
      }
      const body: Record<string, unknown> = { name, command };
      if (input.args !== undefined) {
        if (!Array.isArray(input.args) || input.args.some((arg) => typeof arg !== "string")) {
          throw new Error("인자는 문자열 목록이어야 해요.");
        }
        if (input.args.length > 0) body.args = input.args;
      }
      if (input.env !== undefined) {
        if (typeof input.env !== "object" || input.env === null
          || Object.entries(input.env).some(([key, value]) => !key || typeof value !== "string")) {
          throw new Error("환경변수는 KEY=문자열 목록이어야 해요.");
        }
        if (Object.keys(input.env).length > 0) body.env = input.env;
      }
      return { name, body };
    }
    throw new Error("MCP 서버 전송 방식을 선택해주세요.");
  }

  private requireMcpMutationTarget(target: Pick<ConnectionSummary, "baseUrl" | "profileId">) {
    this.ctx.requireNoPendingChange();
    if (this.ctx.locks.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해주세요.");
    this.ctx.requireIdle();
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 MCP 서버 목록을 다시 불러와주세요.");
    return { gateway: gateway!, current };
  }

  async addMcpServer(
    input: McpServerCreateInput,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpServerMutationResult> {
    const { name, body } = McpManagement.normalizeMcpCreate(input);
    const { gateway, current } = this.requireMcpMutationTarget(target);
    this.ctx.locks.mcpServerChanging = true; this.ctx.publish();
    try {
      let value: unknown;
      try { value = await gateway.addMcpServer(body, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 409) throw new Error("같은 이름의 MCP 서버가 이미 있어요. 다른 이름을 쓰거나 기존 서버를 먼저 삭제해주세요.");
          if (error.status === 405) throw new Error("이 서버는 MCP 서버 추가를 지원하지 않아요.");
          if (error.status === 401 || error.status === 403) throw new Error("MCP 서버를 추가할 권한이 없어요. Gateway 로그인을 확인해주세요.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 이 MCP 서버 설정을 거절했어요. 이름·주소·명령을 확인해주세요.");
        }
        throw new Error("MCP 서버 추가 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 목록 조회로 상태를 확인해주세요.");
      }
      if (!current()) throw new Error("MCP 서버 추가 중 연결이 바뀌었어요. 목록을 다시 조회해 상태를 확인해주세요.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.name !== name) throw new Error("MCP 서버 추가 응답 형식을 확인하지 못했어요.");
      return { ok: true, name };
    } finally { this.ctx.locks.mcpServerChanging = false; this.ctx.publish(); }
  }

  async removeMcpServer(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpServerMutationResult> {
    if (typeof name !== "string" || !name.trim()) throw new Error("MCP 서버 이름을 확인해주세요.");
    const { gateway, current } = this.requireMcpMutationTarget(target);
    this.ctx.locks.mcpServerChanging = true; this.ctx.publish();
    try {
      let value: unknown;
      try { value = await gateway.removeMcpServer(name, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404) throw new Error("서버가 이 MCP 서버를 찾지 못했어요. 목록을 다시 불러와주세요.");
          if (error.status === 405) throw new Error("이 서버는 MCP 서버 삭제를 지원하지 않아요.");
          if (error.status === 401 || error.status === 403) throw new Error("MCP 서버를 삭제할 권한이 없어요. Gateway 로그인을 확인해주세요.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 이 MCP 서버 삭제를 거절했어요.");
        }
        throw new Error("MCP 서버 삭제 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 목록 조회로 상태를 확인해주세요.");
      }
      if (!current()) throw new Error("MCP 서버 삭제 중 연결이 바뀌었어요. 목록을 다시 조회해 상태를 확인해주세요.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true) throw new Error("MCP 서버 삭제 응답 형식을 확인하지 못했어요.");
      return { ok: true, name };
    } finally { this.ctx.locks.mcpServerChanging = false; this.ctx.publish(); }
  }

  async testMcpServer(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpProbeResult> {
    this.ctx.requireNoPendingChange();
    if (this.ctx.locks.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해주세요.");
    if (typeof name !== "string" || !name.trim()) throw new Error("MCP 서버 이름을 확인해주세요.");
    this.ctx.requireIdle();
    this.ctx.locks.mcpServerTesting = true; this.ctx.publish();
    try {
      const { gateway, current } = this.ctx.capture(target);
      if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 MCP 서버 목록을 다시 불러와주세요.");
      let value: unknown;
      try { value = await gateway!.testMcpServer(name, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 405) throw new Error("이 서버는 MCP 연결 테스트를 지원하지 않아요.");
          if (error.status === 404) throw new Error("MCP 서버 또는 연결 테스트 경로를 찾지 못했어요. 목록과 Gateway 지원 여부를 확인해주세요.");
          if (error.status === 401 || error.status === 403) throw new Error("MCP 연결 테스트를 할 권한이 없어요. Gateway 로그인을 확인해주세요.");
        }
        throw new Error("연결 테스트를 마치지 못했어요. 연결 상태와 MCP 서버 설정을 확인해주세요.");
      }
      if (!current()) throw new Error("연결 테스트 중 연결이 바뀌었어요. 다시 시도해주세요.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (typeof item.ok !== "boolean") throw new Error("연결 테스트 응답 형식을 확인하지 못했어요.");
      // 실패 응답의 `error`는 서버의 `str(exc)`이며 실행 명령이나 주소가 섞일 수 있다.
      // renderer로 넘기지 않고 고정 문구로만 알린다. `schema_chars`도 넘기지 않는다.
      if (!item.ok) return { ok: false, tools: [], prompts: 0, resources: 0 };
      const rows = Array.isArray(item.tools) ? item.tools : undefined;
      if (!rows) throw new Error("연결 테스트 응답 형식을 확인하지 못했어요.");
      const tools: McpProbeTool[] = [];
      for (const row of rows) {
        const tool = row && typeof row === "object" ? row as Record<string, unknown> : {};
        if (typeof tool.name !== "string" || !tool.name.trim()) continue;
        tools.push({ name: tool.name });
      }
      const count = (raw: unknown) =>
        typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
      return { ok: true, tools, prompts: count(item.prompts), resources: count(item.resources) };
    } finally { this.ctx.locks.mcpServerTesting = false; this.ctx.publish(); }
  }

  /**
   * Gateway `DashboardOAuthFlow.snapshot()`을 검증·정제한다. 백엔드 `error` 원문에는
   * 프로바이더 응답이나 명령 문자열이 섞일 수 있으므로 status가 error일 때 고정 문구만
   * 채운다. tools는 이름만 남긴다(설명에도 서버 제공 문자열이 들어간다).
   */
  private static readOauthSnapshot(value: unknown, expectedFlowId?: string): McpOAuthFlowSummary {
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const flowId = typeof item.flow_id === "string" ? item.flow_id : "";
    const status = item.status;
    if (!flowId || !["starting", "authorization_required", "approved", "error"].includes(status as string)) {
      throw new Error("OAuth 흐름 응답 형식을 확인하지 못했어요.");
    }
    if (expectedFlowId && flowId !== expectedFlowId) throw new Error("OAuth 흐름 응답 형식을 확인하지 못했어요.");
    const summary: McpOAuthFlowSummary = {
      flowId,
      serverName: typeof item.server_name === "string" ? item.server_name : "",
      status: status as McpOAuthFlowSummary["status"],
    };
    if (typeof item.authorization_url === "string" && item.authorization_url) {
      summary.authorizationUrl = item.authorization_url;
    }
    if (status === "error") summary.error = "OAuth 인증이 완료되지 않았어요. 서버 설정과 브라우저 응답을 확인해주세요.";
    if (Array.isArray(item.tools)) {
      summary.tools = item.tools
        .map((tool) => tool && typeof tool === "object" ? (tool as Record<string, unknown>).name : undefined)
        .filter((name): name is string => typeof name === "string" && !!name.trim())
        .map((name) => ({ name }));
    }
    return summary;
  }

  /**
   * 이 프로세스가 시작해 아직 끝나지 않은 OAuth 흐름을 현재 연결에서 모두 취소한다.
   * 관리 창 닫기(숨김)·연결 해제·대상 전환에서 호출한다. 개별 취소 실패는 무시한다 —
   * 흐름은 서버 측 콜백 타임아웃(300s)으로도 끝난다.
   */
  async cancelPendingMcpOauthFlows(): Promise<void> {
    const gateway = this.ctx.gateway();
    const pendingFlows = [...this.mcpOauthFlows.keys()];
    this.mcpOauthFlows.clear();
    if (gateway && pendingFlows.length > 0) {
      await Promise.allSettled(pendingFlows.map((flowId) => gateway.cancelMcpOauthFlow(flowId)));
    }
  }

  private requireOauthFlowTarget(target: Pick<ConnectionSummary, "baseUrl" | "profileId">) {
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("인증을 시작한 서버·프로필과 연결이 달라졌어요. MCP 서버 목록을 다시 불러와주세요.");
    return { gateway: gateway!, current };
  }

  /** 등록된 서버의 OAuth 흐름을 시작하고 승인 URL을 돌려준다. 흐름은 서버 측에서 프로필에 묶인다. */
  async startMcpOauth(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpOAuthFlowSummary> {
    if (typeof name !== "string" || !name.trim()) throw new Error("MCP 서버 이름을 확인해주세요.");
    const { gateway, current } = this.requireMcpMutationTarget(target);
    let value: unknown;
    try { value = await gateway.startMcpOauth(name, target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("서버가 이 MCP 서버를 찾지 못했어요. 목록을 다시 불러와주세요.");
        if (error.status === 409) throw new Error("이 MCP 서버의 OAuth 인증이 이미 진행 중이에요. 끝나거나 취소된 뒤 다시 시도해주세요.");
        if (error.status === 429) throw new Error("진행 중인 OAuth 인증이 많아요. 다른 인증이 끝난 뒤 다시 시도해주세요.");
        if (error.status === 400) throw new Error("이 MCP 서버는 OAuth 인증을 지원하지 않아요. 로컬 프로세스·헤더 인증 서버는 OAuth를 쓰지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("OAuth 인증을 시작할 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("OAuth 인증을 시작하지 못했어요. 자동으로 다시 보내지 않았어요. 연결 상태를 확인해주세요.");
    }
    if (!current()) throw new Error("OAuth 인증 시작 중 연결이 바뀌었어요. 서버에 흐름이 남았을 수 있으니 목록을 다시 조회해주세요.");
    const summary = McpManagement.readOauthSnapshot(value);
    if (summary.serverName !== name) throw new Error("OAuth 흐름 응답 형식을 확인하지 못했어요.");
    if (summary.status !== "approved" && summary.status !== "error") {
      this.mcpOauthFlows.set(summary.flowId, { serverName: summary.serverName });
    }
    return summary;
  }

  async getMcpOauthFlow(
    flowId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpOAuthFlowSummary> {
    if (typeof flowId !== "string" || !flowId.trim()) throw new Error("OAuth 흐름을 확인하지 못했어요.");
    const { gateway, current } = this.requireOauthFlowTarget(target);
    let value: unknown;
    try { value = await gateway.getMcpOauthFlow(flowId); } catch (error) {
      // 서버가 흐름을 지웠다(GC·타임아웃)면 expired로 표시해 renderer가 종료 상태로 처리한다.
      if (error instanceof GatewayAuthError && error.status === 404) {
        this.mcpOauthFlows.delete(flowId);
        return { flowId, serverName: "", status: "expired", error: "OAuth 인증 흐름이 만료됐어요. 다시 시도해주세요." };
      }
      if (error instanceof GatewayAuthError && (error.status === 401 || error.status === 403)) {
        throw new Error("OAuth 흐름을 조회할 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("OAuth 흐름 상태를 확인하지 못했어요.");
    }
    if (!current()) throw new Error("OAuth 흐름 조회 중 연결이 바뀌었어요.");
    const summary = McpManagement.readOauthSnapshot(value, flowId);
    if (summary.status === "approved" || summary.status === "error") this.mcpOauthFlows.delete(flowId);
    return summary;
  }

  /** 진행 중 흐름을 서버 측에서 취소한다. 이미 만료된 흐름도 ok로 돌아오는 멱등 동작이다. */
  async cancelMcpOauthFlow(
    flowId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpOAuthCancelResult> {
    if (typeof flowId !== "string" || !flowId.trim()) throw new Error("OAuth 흐름을 확인하지 못했어요.");
    const { gateway, current } = this.requireOauthFlowTarget(target);
    let value: unknown;
    try { value = await gateway.cancelMcpOauthFlow(flowId); } catch (error) {
      if (error instanceof GatewayAuthError && (error.status === 401 || error.status === 403)) {
        throw new Error("OAuth 흐름을 취소할 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("OAuth 흐름 취소를 확인하지 못했어요.");
    }
    this.mcpOauthFlows.delete(flowId);
    if (!current()) throw new Error("OAuth 흐름 취소 중 연결이 바뀌었어요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.ok !== true) throw new Error("OAuth 흐름 취소 응답 형식을 확인하지 못했어요.");
    return { ok: true, status: typeof item.status === "string" ? item.status : "" };
  }

  /**
   * 카탈로그 응답을 검증·정제한다. `required_env`는 이름·안내문만 남기고, 설치 전
   * 검사용 신뢰 정보(command·args·url·bootstrap)는 매니페스트 원문을 유지한다.
   * 읽지 못한 항목은 건너뛰고 수를 센다. 조회 자체가 설치를 시작하지는 않는다.
   */
  async listMcpCatalog(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpCatalogList> {
    if (this.ctx.locks.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해주세요.");
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 카탈로그를 다시 불러와주세요.");
    let value: unknown;
    try { value = await gateway!.listMcpCatalog(this.ctx.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 MCP 카탈로그 조회를 지원하지 않아요.");
        if (error.status === 410) throw new Error("이 서버에서는 MCP 카탈로그가 제거됐어요. 위 'MCP 서버 추가'에서 직접 서버를 등록해주세요.");
        if (error.status === 401 || error.status === 403) throw new Error("MCP 카탈로그를 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 MCP 카탈로그를 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("MCP 카탈로그를 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    const rows = value && typeof value === "object" ? (value as { entries?: unknown }).entries : undefined;
    if (!Array.isArray(rows)) throw new Error("MCP 카탈로그 응답 형식을 확인하지 못했어요.");
    const names = new Set<string>();
    const entries: McpCatalogEntry[] = [];
    let skipped = 0;
    for (const row of rows) {
      const item = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof item.name !== "string" || !item.name.trim() || names.has(item.name)
        || typeof item.installed !== "boolean" || typeof item.enabled !== "boolean") { ++skipped; continue; }
      names.add(item.name);
      const envRows = Array.isArray(item.required_env) ? item.required_env : [];
      const requiredEnv: McpCatalogRequiredEnv[] = [];
      for (const envRow of envRows) {
        const env = envRow && typeof envRow === "object" ? envRow as Record<string, unknown> : {};
        if (typeof env.name !== "string" || !env.name.trim()) continue;
        requiredEnv.push({
          name: env.name,
          prompt: typeof env.prompt === "string" ? env.prompt : "",
          required: env.required !== false,
        });
      }
      const text = (v: unknown) => typeof v === "string" && v.trim() ? v : undefined;
      const list = (v: unknown) => Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
      entries.push({
        name: item.name,
        description: typeof item.description === "string" ? item.description : "",
        transport: text(item.transport) ?? "unknown",
        authType: text(item.auth_type) ?? "none",
        requiredEnv,
        ...(text(item.command) ? { command: text(item.command) } : {}),
        args: list(item.args),
        ...(text(item.url) ? { url: text(item.url) } : {}),
        ...(text(item.install_url) ? { installUrl: text(item.install_url) } : {}),
        ...(text(item.install_ref) ? { installRef: text(item.install_ref) } : {}),
        bootstrap: list(item.bootstrap),
        defaultEnabled: Array.isArray(item.default_enabled) ? list(item.default_enabled) : null,
        postInstall: typeof item.post_install === "string" ? item.post_install : "",
        needsInstall: item.needs_install === true,
        installed: item.installed,
        enabled: item.enabled,
      });
    }
    return { entries, skipped };
  }

  /**
   * 사용자가 선택한 카탈로그 항목만 설치한다. `env` 값은 그대로 Gateway로내며
   * 로그·결과에 남기지 않는다. `background:true`면 서버가 action으로 접수한 것이고
   * 완료가 아니다 — 호출부가 `getMcpActionStatus`로 종료를 확인한 뒤 목록을 재조회한다.
   */
  async installMcpCatalogEntry(
    input: McpCatalogInstallInput,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpCatalogInstallResult> {
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    if (!name) throw new Error("카탈로그 항목 이름을 확인해주세요.");
    const body: Record<string, unknown> = { name };
    if (input.enable === false) body.enable = false;
    if (input.env !== undefined) {
      if (typeof input.env !== "object" || input.env === null
        || Object.entries(input.env).some(([key, value]) => !key || typeof value !== "string")) {
        throw new Error("환경변수는 KEY=문자열 목록이어야 해요.");
      }
      const env = Object.fromEntries(Object.entries(input.env).filter(([, value]) => value !== ""));
      if (Object.keys(env).length > 0) body.env = env;
    }
    const { gateway, current } = this.requireMcpMutationTarget(target);
    this.ctx.locks.mcpServerChanging = true; this.ctx.publish();
    try {
      let value: unknown;
      try { value = await gateway.installMcpCatalogEntry(body, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404) throw new Error("카탈로그에서 이 항목을 찾지 못했어요. 목록을 다시 불러와주세요.");
          if (error.status === 405) throw new Error("이 서버는 MCP 카탈로그 설치를 지원하지 않아요.");
          if (error.status === 410) throw new Error("이 서버에서는 MCP 카탈로그가 제거됐어요. 위 'MCP 서버 추가'에서 직접 서버를 등록해주세요.");
          if (error.status === 401 || error.status === 403) throw new Error("MCP 카탈로그 설치 권한이 없어요. Gateway 로그인을 확인해주세요.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 이 카탈로그 설치를 거절했어요. 항목과 입력값을 확인해주세요.");
        }
        throw new Error("카탈로그 설치 여부를 확인하지 못했어요. 자동으로 다시 보내지 않았어요. 목록 조회로 상태를 확인해주세요.");
      }
      if (!current()) throw new Error("카탈로그 설치 중 연결이 바뀌었어요. 설치가 계속됐을 수 있으니 목록을 다시 조회해주세요.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true || item.name !== name || typeof item.background !== "boolean") {
        throw new Error("카탈로그 설치 응답 형식을 확인하지 못했어요.");
      }
      const action = typeof item.action === "string" && item.action ? item.action : undefined;
      if (item.background && !action) throw new Error("백그라운드 설치의 추적 이름을 확인하지 못했어요.");
      return { ok: true, name, background: item.background, ...(action ? { action } : {}) };
    } finally { this.ctx.locks.mcpServerChanging = false; this.ctx.publish(); }
  }

  /**
   * `mcp-install-*` action의 실행 상태를 요약해 돌려준다. 로그 꼬리는 renderer로
   * 넘기지 않는다. 서버가 action을 모르면(재시작 등) 종료됐지만 결과 불명으로 본다.
   */
  async getMcpActionStatus(
    action: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpActionStatus> {
    if (typeof action !== "string" || !/^mcp-install-[\w-]+$/.test(action)) {
      throw new Error("설치 작업 이름을 확인하지 못했어요.");
    }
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
}

/**
 * `mcp_servers.<name>.tools`를 읽는다. 공식 서버는 이 값을 가공 없이 그대로 돌려주고
 * `_mcp_server_summary`의 "list of enabled tool names" 주석은 stale하다. 실제 스키마는
 * `{ include?, exclude? }` 매핑이며 항목은 이름 또는 fnmatch glob이다.
 *
 * 값 해석은 런타임의 `_normalize_name_filter`를 그대로 따른다. 문자열 하나도 패턴 하나로
 * 받아들이고, 배열 항목은 문자열이 아니어도 `str()`로 바꿔 패턴으로 남긴다. 그 외 타입만
 * 경고 후 무시한다. 앱이 더 엄격하게 걸러 비우면 서버는 도구를 제한하는데 화면은 "전부
 * 사용"으로 반대 표시된다. `include: [123]`처럼 아무 도구도 못 맞추는 필터가 특히 그렇다.
 */
function readMcpToolFilter(value: unknown): McpToolFilter | undefined {
  // 서버는 `config.get("tools") or {}`를 쓴다. falsy 비매핑(`[]`, `""`, `0`, `null`)은
  // `{}`로 대체돼 정상적으로 필터가 없다. 비어 있지 않은 비매핑만 `tools_filter.get(...)`
  // 에서 AttributeError를 내고, `_discover_all`의 `return_exceptions=True`가 삼켜 그 서버는
  // 도구를 0개 등록한다. 필터가 없는 것과는 다르지만 앱은 런타임 연결 상태를 표시하지
  // 않으므로 여기서는 구분하지 않는다. 구조화된 쓰기 경로는 이 형태를 만들지 않지만
  // 대시보드의 raw JSON 편집기(`PUT /api/mcp/servers`)는 `tools` 형태를 검사하지 않는다.
  // REST와 런타임의 해석이 갈리는 지점은 legacy#174에 근거와 함께 기록했다.
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  // JSON 파싱 후에는 1과 1.0을 구분할 수 없다. 비문자열 항목은 모두 변환을 표시한다.
  const patterns = (entry: unknown): { names: string[]; coerced: boolean } | undefined => {
    if (typeof entry === "string") return { names: [entry], coerced: false };
    if (!Array.isArray(entry)) return undefined;
    let coerced = false;
    const names = [...new Set(entry.map((name) => {
      if (typeof name === "string") return name;
      coerced = true;
      return String(name);
    }))];
    return names.length > 0 ? { names, coerced } : undefined;
  };
  const source = value as Record<string, unknown>;
  const include = patterns(source.include);
  const exclude = patterns(source.exclude);
  if (!include && !exclude) return undefined;
  // `include`가 있으면 서버가 `exclude`를 무시하고 화면도 `include`만 보여준다.
  const shown = include ?? exclude!;
  return { ...(include ? { include: include.names } : {}), ...(exclude ? { exclude: exclude.names } : {}),
    ...(shown.coerced ? { coerced: true as const } : {}) };
}
