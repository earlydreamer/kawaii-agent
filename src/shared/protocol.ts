import type { SessionModelLock } from "./model-lock";
import type { HermesModelCatalog } from "./model-options";
import type { SessionUsage } from "./session-usage";
import type { SessionListItem } from "./session-list";

export type ConnectionMode = "local-attach" | "remote";

export type ProfileRouting = "follow-active" | "pinned";

export type CloseBehavior = "tray" | "quit";

export type PersistedWindowRole = "character" | "activity" | "pet";

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  displayId?: number;
}

export const DEFAULT_CHARACTER_WINDOW_BOUNDS = { width: 460, height: 640 } as const;
export const DEFAULT_ACTIVITY_WINDOW_BOUNDS = { width: 560, height: 700 } as const;
export const DEFAULT_PET_WINDOW_BOUNDS = { width: 180, height: 220 } as const;

export type ProfileResolutionSource =
  | "desktop-preference"
  | "active-profile"
  | "fallback"
  | "pinned"
  | "remote";

export type ApprovalChoice = "once" | "session" | "always" | "deny";

export interface ConnectionProfile {
  baseUrl: string;
  transport?: "gateway";
  mode: ConnectionMode;
  routing: ProfileRouting;
  profileId?: string;
  sessionId?: string;
  sessionProfileId?: string;
  sessionBaseUrl?: string;
  sessionTargetId?: string;
  /** 공식 cron 출처만 보존한다. 쓰기 허용 판정은 저장하지 않는다. */
  sessionSource?: "cron";
}

export interface ConnectionDraft {
  baseUrl: string;
  mode: ConnectionMode;
  routing: ProfileRouting;
  profileId?: string;
  closeBehavior?: CloseBehavior;
}

export interface ResolvedConnection {
  baseUrl: string;
  profileId?: string;
  source: ProfileResolutionSource;
  localTargetId?: string;
}

export interface HermesCapabilities {
  object?: string;
  platform?: string;
  model?: string;
  auth?: {
    type?: string;
    required?: boolean;
  };
  runtime?: {
    mode?: string;
    tool_execution?: string;
    split_runtime?: boolean;
    description?: string;
  };
  features?: Record<string, unknown>;
  endpoints?: Record<string, { method: string; path: string }>;
}

export interface HermesMessage {
  images?: MessageImage[];
  role?: string;
  content?: unknown;
  [key: string]: unknown;
}

export interface HermesSkill {
  name: string;
  description?: string;
  category?: string;
}

export interface ToolsetSummary {
  name: string;
  label: string;
  description: string;
  enabled: boolean;
  configured: boolean;
  tools: string[];
  platform?: string;
}

export interface ToolsetToggleResult {
  ok: true;
  name: string;
  enabled: boolean;
  platform?: string;
  postSetupStarted?: string;
}

/** `GET /api/tools/toolsets/{name}/config`의 provider env var 행. 값 자체는 오지 않는다. */
export interface ToolsetProviderEnvVar {
  key: string;
  prompt: string;
  url?: string;
  default?: string;
  isSet: boolean;
}

/**
 * `GET /api/tools/toolsets/{name}/config`의 provider 행. `status`는 서버가
 * 계산한 readiness 문자열을 그대로 옮긴다. env 값(비밀)은 절대 오지 않는다.
 */
export interface ToolsetProviderRow {
  name: string;
  badge: string;
  tag: string;
  envVars: ToolsetProviderEnvVar[];
  /** 서버에 선언된 post-setup 키. 있으면 명시 실행 버튼을 노출할 수 있다. */
  postSetup?: string;
  requiresNousAuth: boolean;
  isActive: boolean;
  status: string;
  /** web 전용: 이 행이 매핑되는 백엔드 키. */
  webBackend?: string;
  /** web 전용: 이 백엔드가 처리할 수 있는 capability 목록. */
  capabilities?: string[];
  /** tts 전용: 선택 시 tts.provider에 기록되는 키. */
  ttsProvider?: string;
}

/** `GET /api/tools/toolsets/{name}/config` 응답. */
export interface ToolsetConfig {
  name: string;
  hasCategory: boolean;
  providers: ToolsetProviderRow[];
  activeProvider?: string;
  /** web 전용: 현재 검색/추출 capability가 실제로 탈 백엔드. */
  activeSearchBackend?: string;
  activeExtractBackend?: string;
}

/** `GET /api/tools/toolsets/{name}/models` 응답의 모델 항목. */
export interface ToolsetModelEntry {
  id: string;
  display: string;
  speed: string;
  strengths: string;
  price: string;
}

/** `GET /api/tools/toolsets/{name}/models` 응답. 카탈로그 없는 묶음은 hasModels=false다. */
export interface ToolsetModelCatalog {
  name: string;
  hasModels: boolean;
  provider?: string;
  plugin?: string;
  models: ToolsetModelEntry[];
  current?: string;
  default?: string;
}

/** `PUT /api/tools/toolsets/{name}/provider` 결과. needsNousAuth면 선택은 기록됐지만 활성화엔 Portal 로그인이 필요하다. */
export interface ToolsetProviderSelectResult {
  ok: true;
  name: string;
  provider: string;
  capability?: string;
  needsNousAuth?: boolean;
  feature?: string;
}

/** `PUT /api/tools/toolsets/{name}/model` 결과. */
export interface ToolsetModelSelectResult {
  ok: true;
  name: string;
  model: string;
  plugin?: string;
}

/** `POST /api/tools/toolsets/{name}/post-setup` 접수 결과. 완료가 아니다 — action status 폴링이 필요하다. */
export interface ToolsetPostSetupResult {
  ok: true;
  pid?: number;
  name: string;
  key: string;
}

/**
 * `GET /api/env`의 한 행. 공개 메타만 온다 — `redactedValue`는 head/tail 일부만
 * 남긴 표시용 문자열이고 원문은 절대 아니다. 원문은 `reveal` 경로뿐이다.
 */
export interface EnvVarRow {
  key: string;
  isSet: boolean;
  redactedValue?: string;
  description: string;
  url?: string;
  category: string;
  isPassword: boolean;
  tools: string[];
  advanced: boolean;
  /** Messaging 플랫폼 카드 소유 키 — Keys 표면에서는 숨긴다. */
  channelManaged: boolean;
  provider?: string;
  providerLabel?: string;
  /** 카탈로그에 없는 사용자 임의 .env 키. */
  custom: boolean;
}

/** `PUT /api/env` 결과. 값은 절대 돌아오지 않는다 — 정합된 config 경로 이름만. */
export interface EnvVarSaveResult {
  ok: true;
  key: string;
  configUpdates: string[];
}

/** `DELETE /api/env` 결과. 어느 저장소에서 제거됐는지만 담긴다. */
export interface EnvVarDeleteResult {
  ok: true;
  key: string;
  removed: boolean;
  poolPruned: string[];
  providers: string[];
  configScrubbed: string[];
}

/** `POST /api/env/reveal` 결과 — 원문이 renderer까지 오는 유일한 경로. */
export interface EnvVarRevealResult {
  key: string;
  value: string;
}

/**
 * `POST /api/providers/validate` 결과. `ok`는 provider가 키를 받아들였는지,
 * `reachable`은 probe가 실제로 실행됐는지다 — probe 없는 키는
 * `ok:true, reachable:false`(확인 불가, 차단하지 않음)로 온다.
 */
export interface CredentialValidation {
  ok: boolean;
  reachable: boolean;
  message: string;
  models?: string[];
}

/** `PUT /api/tools/toolsets/{name}/env` 결과. 빈 값은 skipped로 온다. */
export interface ToolsetEnvSaveResult {
  ok: true;
  name: string;
  saved: string[];
  skipped: string[];
  isSet: Record<string, boolean>;
}

/** `GET /api/providers/oauth`의 provider 상태. `tokenPreview`는 마지막 몇 자뿐이다. */
export interface OAuthProviderStatus {
  loggedIn: boolean;
  source?: string;
  sourceLabel?: string;
  tokenPreview?: string;
  expiresAt?: string;
  hasRefreshToken?: boolean;
}

/** `GET /api/providers/oauth`의 provider 행. */
export interface OAuthProvider {
  id: string;
  name: string;
  flow: "pkce" | "device_code" | "external" | string;
  cliCommand?: string;
  docsUrl?: string;
  /** 자동 해제가 불가능할 때 서버가 주는 안내 문구. 있으면 해제 버튼 대신 표시한다. */
  disconnectHint?: string;
  disconnectCommand?: string;
  disconnectable: boolean;
  status: OAuthProviderStatus;
}

/**
 * `POST /api/providers/oauth/{id}/start` 결과. flow별로 다른 필드가 온다:
 * device_code는 userCode/verificationUrl/pollInterval, pkce는 authUrl.
 * 일부 device_code worker는 user_code를 poll을 통해 채운다 — 부재를 허용한다.
 */
export interface OAuthStartResult {
  sessionId: string;
  flow: string;
  userCode?: string;
  verificationUrl?: string;
  authUrl?: string;
  expiresIn?: number;
  pollInterval?: number;
}

/** `GET /api/providers/oauth/{id}/poll/{session}` 결과. `expiresAt`은 epoch(초)다. */
export interface OAuthPollResult {
  sessionId: string;
  status: "pending" | "approved" | "denied" | "expired" | "error" | string;
  errorMessage?: string;
  expiresAt?: number;
}

/** `POST .../submit` 결과. ok=false면 status/message에 사유가 온다. */
export interface OAuthSubmitResult {
  ok: boolean;
  status?: string;
  message?: string;
}

/** `DELETE .../sessions/{session}` 결과. 세션이 이미 없으면 ok=false+message다. */
export interface OAuthCancelResult {
  ok: boolean;
  sessionId?: string;
  message?: string;
}

/** `DELETE /api/providers/oauth/{id}` 결과. 해제 불가 provider는 400+detail로 온다. */
export interface OAuthDisconnectResult {
  ok: boolean;
  provider: string;
}

export interface ProfileSkillSummary {
  name: string;
  description: string;
  enabled: boolean;
  category?: string;
  provenance?: string;
  /** Hermes v1.1.1+: skill folder path used to disambiguate duplicate skill names. */
  path?: string;
  /** Hermes v1.1.1+: revocation notice when blocked from loading or enabling. */
  revoked?: string;
}

export interface ProfileSkillList {
  skills: ProfileSkillSummary[];
  /** 표시할 수 없는 형식이라 건너뛴 항목 수. 사용자에게 그대로 알린다. */
  skipped: number;
}

/**
 * `POST /api/profiles` 생성·복제 결과. 서버의 best-effort 부수 작업 결과를
 * 그대로 옮긴다. 활성 프로필은 바뀌지 않는다.
 */
export interface ProfileCreateResult {
  ok: true;
  name: string;
  /** 서버가 보고한 프로필 디렉터리 경로. */
  path?: string;
  modelSet: boolean;
  mcpWritten: number;
  skillsDisabled: number;
  hubInstalls: { identifier: string; pid?: number }[];
}

/** `PATCH /api/profiles/{name}` 결과. `default`는 display_name만 바뀌고 정본 id가 유지된다. */
export interface ProfileRenameResult {
  ok: true;
  /** 서버 정본 id. default 표시 이름 변경이면 "default"를 유지한다. */
  name: string;
  /** default 전용: 실제 id 대신 설정된 표시 이름. */
  displayName?: string;
  path?: string;
}

/** `DELETE /api/profiles/{name}` 결과. 영구 삭제다. */
export interface ProfileDeleteResult {
  ok: true;
  path?: string;
}

/**
 * Gateway `GET /api/skills/content` 응답을 renderer가 쓰는 형태로 옮긴다.
 * 본문은 표시용 데이터이며 실행 대상이 아니다. `path`는 서버가 보고한 SKILL.md
 * 위치로, 같은 이름의 스킬이 어느 출처에서 읽혔는지 확인하는 근거다.
 */
export interface SkillContent {
  name: string;
  content: string;
  path?: string;
}

export interface SkillToggleResult {
  ok: true;
  name: string;
  enabled: boolean;
}

/** 스킬 생성·본문 교체의 공통 결과. 서버의 검증·스캔·lint 결과를 그대로 옮긴다. */
export interface SkillWriteResult {
  ok: true;
  name: string;
  /** 서버가 보고한 완료 메시지. 사용자에게 그대로 보인다. */
  message: string;
  /** 서버가 보고한 SKILL.md 위치. */
  path?: string;
  /** advisory lint 결과. 차단이 아니라 참고용이다. */
  lintWarnings?: string[];
}

/**
 * 사용자 지시 스킬 삭제 결과. 서버는 영구 삭제가 아니라 아카이브(복구 가능)를
 * 수행하며, `message`에 복구 방법이 담긴다.
 */
export interface SkillDeleteResult {
  ok: true;
  name: string;
  message: string;
}

/**
 * `mcp_servers.<name>.tools` 필터. 항목은 정확한 이름이거나 fnmatch glob이며
 * `include`가 `exclude`보다 우선한다. 둘 다 없으면 서버의 모든 도구를 등록한다.
 */
export interface McpToolFilter {
  include?: string[];
  exclude?: string[];
  /**
   * 실제로 표시되는 목록(`include`가 있으면 `include`, 없으면 `exclude`)에 문자열이 아닌
   * 항목이 있어 앱이 텍스트로 바꿨다. JSON 파싱으로 정수와 실수의 원래 표기가 사라지므로
   * 숫자도 포함한다. 서버 패턴의 표기나 개수가 앱 표시와 같음을 보장하지 않는다.
   * 필터 유무 판정에는 영향이 없고 표시에만 붙이는 경고다.
   */
  coerced?: true;
}

export interface McpServerSummary {
  name: string;
  /** 서버가 판정한 전송 방식. `http`·`stdio`·`unknown` 외 값도 그대로 표시한다. */
  transport: string;
  enabled: boolean;
  /** 인증 방식 표시용. 없으면 서버가 인증 설정을 보고하지 않은 것이다. */
  auth?: string;
  /** 도구 필터. 없으면 필터가 걸려 있지 않다는 뜻이다. */
  toolFilter?: McpToolFilter;
}

export interface McpServerList {
  servers: McpServerSummary[];
  /** 이름이나 활성화 상태를 읽지 못해 건너뛴 항목 수. 사용자에게 그대로 알린다. */
  skipped: number;
}

export interface McpProbeTool {
  name: string;
}

export interface McpProbeResult {
  ok: boolean;
  tools: McpProbeTool[];
  /** 서버가 보고한 prompt·resource 개수. 응답에 없으면 0으로 본다. */
  prompts: number;
  resources: number;
}

export interface McpServerToggleResult {
  ok: true;
  name: string;
  enabled: boolean;
}

/**
 * MCP 서버 등록 입력. 공식 `MCPServerCreate` 계약을 그대로 옮긴다:
 * `transport === "http"`는 `url`만, `transport === "stdio"`는 `command`/`args`/`env`만
 * 가진다. `bearerToken`은 http + `auth === "header"`일 때만 허용되며 서버가 프로필
 * `.env`에 저장하고 config에는 남지 않는다. 앱은 이 값을 로그·결과·오류에 담지 않는다.
 */
export interface McpServerCreateInput {
  name: string;
  transport: "http" | "stdio";
  url?: string;
  auth?: "none" | "header" | "oauth";
  bearerToken?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface McpServerMutationResult {
  ok: true;
  name: string;
}

/**
 * Gateway `DashboardOAuthFlow.snapshot()` 계약을 renderer가 쓰는 형태로 옮긴다.
 * `expired`는 앱이 붙이는 상태다 — Gateway는 만료·GC된 흐름 조회에 404를 돌려주므로
 * controller가 이 값으로 바꿔 전달한다.
 * `error`는 정제된 사용자 문구다. 백엔드 원문 오류(명령·토큰이 섞일 수 있는
 * `str(exc)`)는 renderer로 보내지 않는다.
 */
export type McpOAuthFlowStatus = "starting" | "authorization_required" | "approved" | "error" | "expired";

export interface McpOAuthFlowSummary {
  flowId: string;
  serverName: string;
  status: McpOAuthFlowStatus;
  /** 브라우저로 열 승인 주소. OAuth state가 실려 있지만 토큰은 아니다. */
  authorizationUrl?: string;
  error?: string;
  tools?: McpProbeTool[];
}

export interface McpOAuthCancelResult {
  ok: boolean;
  status: string;
}

/** 카탈로그 항목이 요구하는 환경변수의 이름·안내문만 담는다. 값은 이 타입에 없다. */
export interface McpCatalogRequiredEnv {
  name: string;
  prompt: string;
  required: boolean;
}

/**
 * Gateway `GET /api/mcp/catalog` 항목을 renderer가 쓰는 형태로 옮긴다.
 * `command`/`args`/`url`/`bootstrap`은 사용자가 설치 전에 검사하는 신뢰 정보이며
 * 서버 매니페스트가 적은 문자열이다. env의 "값"은 카탈로그에 없으므로 여기에도 없다.
 */
export interface McpCatalogEntry {
  name: string;
  description: string;
  transport: string;
  authType: string;
  requiredEnv: McpCatalogRequiredEnv[];
  command?: string;
  args: string[];
  url?: string;
  installUrl?: string;
  installRef?: string;
  bootstrap: string[];
  defaultEnabled: string[] | null;
  postInstall: string;
  /** git clone·빌드가 필요한 항목이면 true — 설치가 백그라운드 action으로 접수된다. */
  needsInstall: boolean;
  installed: boolean;
  enabled: boolean;
}

export interface McpCatalogList {
  entries: McpCatalogEntry[];
  /** 읽지 못해 건너뛴 항목 수. 사용자에게 그대로 알린다. */
  skipped: number;
}

/** 카탈로그 설치 입력. `env` 값은 프로필 `.env`로만 전달되며 결과·로그에 담지 않는다. */
export interface McpCatalogInstallInput {
  name: string;
  env?: Record<string, string>;
  enable?: boolean;
}

export interface McpCatalogInstallResult {
  ok: true;
  name: string;
  /**
   * true면 서버가 `mcp-install-*` action으로 백그라운드 설치를 접수한 것이다.
   * 접수·pid만으로 설치 완료를 뜻하지 않는다 — `installStatus`로 종료를 확인하고
   * 종료 코드가 0이어도 목록을 다시 조회해 실제 반영을 확인한다.
   */
  background: boolean;
  action?: string;
}

/**
 * Gateway `GET /api/actions/{name}/status`의 요약. 로그 꼬리(`lines`)는 명령 출력과
 * env 값이 섞일 수 있어 renderer로 넘기지 않는다 — 실행 여부와 종료 코드만 본다.
 */
export interface McpActionStatus {
  name: string;
  running: boolean;
  /** 종료 전이면 null. 0이어도 프로세스 종료일 뿐 설정 반영 성공과는 다르다. */
  exitCode: number | null;
}

/** Skills Hub 검색·미리보기의 공통 항목 메타데이터. 설치 동작은 포함하지 않는다. */
export interface SkillHubItem {
  name: string;
  description: string;
  source: string;
  identifier: string;
  trustLevel: string;
  repo?: string;
  tags: string[];
}

/** GET /api/skills/hub/sources — 구성된 허브 출처와 featured·설치됨 표시. */
export interface SkillHubSource {
  id: string;
  label: string;
  searchable: boolean;
  available?: boolean;
  rateLimited?: boolean;
}

/** 설치된 Hub 스킬의 잠금(lock) 항목 참조. 제거에는 서버가 아는 `name`이 필요하다. */
export interface SkillHubInstallRef {
  identifier: string;
  /** 잠금 항목이 기록한 설치 이름. 없으면 이 경로로 제거할 수 없다. */
  name?: string;
}

export interface SkillHubSources {
  sources: SkillHubSource[];
  indexAvailable: boolean;
  featured: SkillHubItem[];
  /** 이미 설치된 hub identifier → 잠금 항목 참조. */
  installed: SkillHubInstallRef[];
}

export interface SkillHubSearchResult {
  results: SkillHubItem[];
  /** 출처별 결과 수. */
  sourceCounts: Record<string, number>;
  /** 시간 안에 응답하지 못한 출처 id. */
  timedOut: string[];
  installed: SkillHubInstallRef[];
}

/** POST /api/skills/hub/install·uninstall·update 접수. 완료가 아니라 백그라운드 action 이름이다. */
export interface SkillHubAction {
  /** 서버가 등록한 action 이름(`skills-install-…` 등). 종료 확인은 action status로 한다. */
  action: string;
}

/** GET /api/skills/hub/preview — 설치 없이 읽는 SKILL.md와 파일 목록. */
export interface SkillHubPreview {
  name: string;
  description: string;
  source: string;
  identifier: string;
  trustLevel: string;
  repo?: string;
  tags: string[];
  skillMd: string;
  files: string[];
}

export interface SkillHubScanFinding {
  severity: string;
  category: string;
  file?: string;
  line?: number;
  description: string;
}

/**
 * GET /api/skills/hub/scan — 설치 시 검사와 같은 파이프라인의 결과.
 * `verdict`·`policy`는 서버 정책 평가이지 절대적 안전 보장이 아니며,
 * UI는 그 경계를 그대로 표시한다.
 */
export interface SkillHubScan {
  name: string;
  identifier: string;
  source: string;
  trustLevel: string;
  verdict: string;
  summary: string;
  policy: string;
  policyReason: string;
  findings: SkillHubScanFinding[];
  severityCounts: Record<string, number>;
}

/**
 * `cron/executions.db`의 한 실행 행 — 잡 목록의 `latest_execution`으로 딸려 온다.
 * `claimed`/`running`만 "지금 실행 중"으로 볼 수 있다. `unknown`은 owner 프로세스가
 * 죽어 결과를 확인할 수 없는 중단 실행이며 자동 재시도되지 않는다.
 */
export interface CronJobExecution {
  id: string;
  source: string;
  status: string;
  claimedAt?: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
}

/**
 * `GET /api/cron/jobs`의 한 행. `state`는 서버의 `effective_job_state`
 * (`scheduled`/`paused`/`completed`/`error`)를 그대로 옮긴다 — `enabled=true`인 잡은
 * 절대 paused로 표시하지 않는다. 시각 필드는 서버 설정 타임존이 anchor된 ISO 문자열.
 */
export interface CronJobSummary {
  id: string;
  name: string;
  prompt: string;
  scheduleDisplay?: string;
  scheduleKind?: string;
  enabled: boolean;
  state: string;
  pausedAt?: string;
  nextRunAt?: string;
  lastRunAt?: string;
  lastStatus?: string;
  lastError?: string;
  lastDeliveryError?: string;
  failureStreak: number;
  deliver?: string;
  noAgent: boolean;
  script?: string;
  model?: string;
  provider?: string;
  skills?: string[];
  workdir?: string;
  repeat?: { times: number | null; completed: number };
  enabledToolsets?: string[];
  contextFrom?: string[];
  createdAt?: string;
  /** 서버가 주석으로 붙이는 소유 프로필 — 응답이 다른 프로필 스토어를 가리키는지 검증용. */
  profile: string;
  isDefaultProfile: boolean;
  latestExecution?: CronJobExecution;
}

/**
 * `GET /api/cron/jobs/{id}/runs`의 한 행. source=cron_output은 backing session이
 * 없는 출력 미리보기다. 일반 실행의 쓰기는 schedulerOwned/endedAt을 우선한다.
 * 빈 이력만으로 실행된 적 없다고 판단하지 않는다. 시각은 epoch 초다.
 */
export interface CronJobRun {
  id: string;
  title?: string;
  preview?: string;
  model?: string;
  source?: string;
  startedAt: number;
  lastActive?: number;
  endedAt?: number;
  schedulerOwned?: boolean;
  isActive?: boolean;
  archived: boolean;
  messageCount?: number;
  profile?: string;
}

export interface CronJobRunList {
  runs: CronJobRun[];
  limit: number;
}

/**
 * `POST /api/cron/jobs`·`PUT /{id}`의 생성·편집 입력 — C01에서 확정한 필드만.
 * `schedule`은 서버가 재파싱해 `next_run_at`을 계산하는 문자열
 * ("every 1h", "30 9 * * *", "at …" 등). `noAgent`일 때는 `prompt` 대신
 * `script`가 필요하다(프로필 `scripts/` 아래 파일명).
 */
export interface CronJobInput {
  name?: string;
  prompt?: string;
  schedule?: string;
  deliver?: string;
  script?: string;
  noAgent?: boolean;
  model?: string | null;
  provider?: string | null;
  skills?: string[];
  workdir?: string | null;
  repeat?: number | null;
  enabledToolsets?: string[] | null;
  contextFrom?: string[];
}

export interface CronEditorOptions {
  fields: string[];
  models: import("./model-options").HermesModelOption[];
}

/**
 * create/update/pause/resume 결과. `job`은 정규화한 서버 응답 행.
 * `jobSaved`는 저장 뒤 등록/고급 설정 확인 실패: 재생성하지 말고
 * error와 실제 목록을 확인해야 한다. 유한 횟수는 확인 전 paused 생성한다.
 */
export interface CronJobMutationResult {
  ok: boolean;
  job?: CronJobSummary;
  jobSaved?: boolean;
  jobId?: string;
  /** 409 — claim 또는 실행 조건 충돌. 실행 중이라는 증거는 아니다. */
  conflict?: boolean;
  /** 응답을 받지 못함 — 서버 측 실행은 계속됐을 수 있으니 재조회로 회수해야 한다. */
  outcomeUnknown?: boolean;
  error?: string;
}

/** `GET /api/cron/delivery-targets`의 한 행 — `local`은 항상 선두. */
export interface CronDeliveryTarget {
  id: string;
  name?: string;
  homeTargetSet?: boolean;
}

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_TOTAL_BYTES = MAX_IMAGE_BYTES + MAX_FILE_BYTES;
export const SUPPORTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type SupportedImageType = (typeof SUPPORTED_IMAGE_TYPES)[number];

export interface ImageAttachment {
  name: string;
  mimeType: SupportedImageType;
  dataUrl: string;
  size: number;
  previewDataUrl?: string;
}

/**
 * 비이미지 파일 첨부. `file.attach`는 MIME을 제한하지 않으므로 mimeType은
 * 표시·힌트 용도다. `path`는 서버가 resolve할 수 있는 클라이언트 경로(로컬
 * 연결)이며, `dataUrl`은 원격 연결의 바이트 업로드다 — 둘 중 하나는 있어야 한다.
 */
export interface FileAttachment {
  name: string;
  mimeType: string;
  dataUrl?: string;
  size: number;
  path?: string;
}

export interface MessageImage {
  path: string;
  name: string;
  previewUrl?: string;
}

export function isSupportedImageType(value: string): value is SupportedImageType {
  return (SUPPORTED_IMAGE_TYPES as readonly string[]).includes(value);
}

/** Getter와 connection.changed가 전달하는 전체 스냅샷. 생략한 값은 이전 값을 지운다. */
export interface ConnectionSummary {
  state: "disconnected" | "connecting" | "connected" | "reconnecting" | "error";
  /** 같은 URL로 재연결해도 이전 관리 요청 결과를 다시 표시하지 않는다. */
  generation?: number;
  baseUrl?: string;
  /** 로컬 Gateway가 다른 포트로 다시 떠도 유지되는 설치·프로필 식별자. */
  localTargetId?: string;
  mode?: ConnectionMode;
  routing?: ProfileRouting;
  profileId?: string;
  /** 서버가 session.info로 보고한 실제 프로필 — 고정 profileId 라벨과 다를 수 있다 */
  serverProfile?: string;
  profileSource?: ProfileResolutionSource;
  model?: string;
  executionHost?: string;
  message?: string;
  capabilities?: HermesCapabilities;
  modelOptions?: HermesModelCatalog;
  modelOptionsError?: string;
  modelSettings?: import("./model-options").HermesSessionModelSettings;
  /** main이 관리 설정 변경에 적용하는 실행 상태 가드. 조회에는 적용하지 않는다. */
  managementBlockReason?: string;
  usage?: SessionUsage;
  accountUsage?: import("./session-usage").AccountUsage;
  sessions?: SessionListItem[];
  sessionListIncludesHidden?: boolean;
  /** 현재 목록을 받을 때 요청한 limit */
  sessionListLimit?: number;
  /** 서버가 요청한 limit만큼 돌려줘 더 오래된 세션이 있을 수 있음 */
  sessionListMayHaveMore?: boolean;
  /** REST 목록의 프로필당 500행 상한에 닿아 더 오래된 세션을 이 경로로 조회할 수 없음 */
  sessionListServerCapped?: boolean;
  sessionListLoading?: boolean;
  sessionListError?: string;
  sessionId?: string;
  /** 예약 실행의 쓰기 권한이 확인되지 않아 기록만 열어 둔 상태. */
  sessionReadOnly?: boolean;
  /** 현재 연결 스코프에 고정된 세션 — 사용자 고정 순서. 목록 밖 항목은 서버 보강 결과를 담는다. */
  pinnedSessions?: SessionPin[];
  /** 이 프로세스가 소유한 live 세션 중 run이 진행 중인 수 */
  runningCount?: number;
  /** 서버가 session.active_list를 지원하지 않아 외부 활성 세션을 대조할 수 없음 */
  activeSessionsUnsupported?: boolean;
}

/** 연결 스코프(baseUrl+profileId 또는 로컬 대상)에 저장되는 로컬 고정 항목. 서버 pinned와 별개다. */
export interface SessionPin {
  id: string;
  source?: "cron";
  title?: string;
  preview?: string;
  /** 고정한 시각 epoch ms */
  pinnedAt: number;
  /** 최근 정확한 ID 조회에서 서버가 세션을 찾지 못함 — 항목을 지우지 않고 표시만 둔다. */
  missing?: boolean;
}

export interface StoredSettings {
  connection: ConnectionProfile;
  closeBehavior: CloseBehavior;
  alwaysOnTop: boolean;
  clickThrough: boolean;
  characterState: string;
  /** `<userData>/avatars/<팩>`의 선택 아바타 팩 — 미설정이면 내장 PNG */
  avatarPack?: string;
  preferredRunModel?: string;
  preferredRunProvider?: string;
  lockCurrentSessionModel?: boolean;
  /** 이전 HTTP 클라이언트가 남긴 세션 모델 잠금. 실행에는 쓰지 않고 기존 설정 보존용으로만 유지한다. */
  sessionModelLock?: SessionModelLock;
  windowBounds?: WindowBounds;
  activityWindowBounds?: WindowBounds;
  /** 컴패니언 분리 모드 — 캐릭터는 펫 창, 캐릭터 창은 대화 전용이 된다. */
  companionDetached?: boolean;
  petWindowBounds?: WindowBounds;
  /** 연결 스코프별 로컬 세션 고정 목록 — 키는 connectionScope 직렬화 값 */
  pinnedSessions?: Record<string, SessionPin[]>;
}

export const UNSUPPORTED_HERMES_FEATURE_HINT = "이 Hermes 버전 미지원";
export const UNKNOWN_HERMES_FEATURE_HINT = "기능 지원 여부를 아직 확인하지 못했어요.";
export type HermesFeatureSupport = "unknown" | "supported" | "unsupported";

export function getHermesFeatureSupport(
  capabilities: HermesCapabilities | undefined,
  feature: string,
): HermesFeatureSupport {
  const value = capabilities?.features?.[feature];
  return value === true ? "supported" : value === false ? "unsupported" : "unknown";
}

export function isHermesFeatureEnabled(
  capabilities: HermesCapabilities | undefined,
  feature: string,
): boolean {
  return capabilities?.features?.[feature] === true;
}

export function withConnectionCapabilities(
  summary: ConnectionSummary,
  capabilities?: HermesCapabilities,
): ConnectionSummary {
  if (summary.state === "connected" && capabilities) {
    return { ...summary, capabilities };
  }
  const next = { ...summary };
  delete next.capabilities;
  delete next.modelOptions;
  delete next.modelOptionsError;
  delete next.modelSettings;
  delete next.managementBlockReason;
  delete next.usage;
  delete next.accountUsage;
  delete next.sessions;
  delete next.pinnedSessions;
  delete next.sessionId;
  delete next.serverProfile;
  delete next.runningCount;
  delete next.activeSessionsUnsupported;
  return next;
}
