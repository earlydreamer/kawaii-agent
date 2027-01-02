import type { ActionReference, SurfaceEvent, SurfaceSnapshot } from "./surface-state";
import type { SessionFilePreview, SessionFileSaveResult } from "./session-file-links";
import type { SessionMessagePage, SessionRequestDetail, SessionTimelinePage } from "./session-history";
import type { TailnetDiscoveryRequest, TailnetDiscoveryResult } from "./tailnet-discovery";
import type {
  ApprovalChoice,
  ConnectionDraft,
  ConnectionSummary,
  StoredSettings,
  HermesSkill,
  McpActionStatus,
  McpCatalogInstallInput,
  McpCatalogInstallResult,
  McpCatalogList,
  McpProbeResult,
  McpOAuthCancelResult,
  McpOAuthFlowSummary,
  McpServerCreateInput,
  McpServerList,
  McpServerMutationResult,
  McpServerToggleResult,
  ProfileCreateResult,
  ProfileDeleteResult,
  ProfileRenameResult,
  ProfileSkillList,
  SkillContent,
  SkillDeleteResult,
  SkillWriteResult,
  SkillHubAction,
  SkillHubPreview,
  SkillHubScan,
  SkillHubSearchResult,
  SkillHubSources,
  SkillToggleResult,
  CredentialValidation,
  CronDeliveryTarget,
  CronJobInput,
  CronJobMutationResult,
  CronJobRunList,
  CronJobSummary,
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
  ToolsetConfig,
  ToolsetEnvSaveResult,
  ToolsetModelCatalog,
  ToolsetModelSelectResult,
  ToolsetPostSetupResult,
  ToolsetProviderSelectResult,
  ToolsetSummary,
  ToolsetToggleResult,
  FileAttachment,
  ImageAttachment,
} from "./protocol";

export type ActivityWindowState = "hidden" | "visible" | "closed";
/** `session.steer` 접수 결과. 공식 계약의 `SteerStatus`와 같다. */
export type SteerResult = "queued" | "rejected";
/** main이 확정한 배치 예약 승인 카드의 선택 상태와 단조 증가 리비전. */
export interface ApprovalSelectionState {
  selectedJobs: number[];
  selectionVersion: number;
}

export interface PetAttachment {
  image?: ImageAttachment | ImageAttachment[];
  file?: FileAttachment | FileAttachment[];
  sessionId?: string;
  generation?: number;
  error?: string;
}

export interface UserTypingSignal {
  active: boolean;
  seq: number;
  caretRatio?: number;
}

export interface AgentClientApi {
  getSettings(): Promise<StoredSettings>;
  /** `<userData>/avatars` 아래의 아바타 팩 목록과 팩 루트 경로 */
  listAvatarPacks(): Promise<{ packs: import("./avatar-pack").AvatarPackInfo[]; directory: string; selected?: string }>;
  /** 팩의 검증된 avatar.json — 없거나 올바르지 않으면 undefined(내장 PNG 폴백) */
  getAvatarManifest(name: string): Promise<import("./avatar-pack").AvatarPackManifest | undefined>;
  /** 아바타 팩을 선택·해제(undefined면 내장 PNG)하고 설정에 저장한다 */
  selectAvatarPack(name?: string): Promise<StoredSettings>;
  getRecentEvents(): Promise<SurfaceEvent[]>;
  getSurfaceSnapshot(): Promise<SurfaceSnapshot>;
  /** 앱이 수집한 최근 활동 기록. 파일 끝의 제한된 범위만 읽고, 권한·IO 실패는 reject한다(빈 기록과 구분). */
  getActivityLog(sessionId?: string): Promise<import("./activity-log").ActivityLogSnapshot>;
  saveConnection(connection: ConnectionDraft, apiKey?: string): Promise<void>;
  /** 로컬 Tailscale CLI로 온라인 피어를 조회하고 비인증 /api/status로 Hermes 서버를 찾는다. */
  discoverTailnetServers(request?: TailnetDiscoveryRequest): Promise<TailnetDiscoveryResult>;
  getConnectionSummary(): Promise<ConnectionSummary>;
  getSkills(): Promise<HermesSkill[]>;
  getProfiles(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<string[]>;
  getToolsets(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ToolsetSummary[]>;
  setToolsetEnabled(name: string, enabled: boolean, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ToolsetToggleResult>;
  getToolsetConfig(name: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ToolsetConfig>;
  getToolsetModels(name: string, provider: string | undefined, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ToolsetModelCatalog>;
  selectToolsetProvider(name: string, provider: string, capability: string | undefined, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ToolsetProviderSelectResult>;
  selectToolsetModel(name: string, model: string, provider: string | undefined, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ToolsetModelSelectResult>;
  runToolsetPostSetup(name: string, key: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ToolsetPostSetupResult>;
  getToolsetActionStatus(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpActionStatus>;
  setToolsetEnv(name: string, env: Record<string, string>, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ToolsetEnvSaveResult>;
  getEnvVars(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<EnvVarRow[]>;
  setEnvVar(key: string, value: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<EnvVarSaveResult>;
  deleteEnvVar(key: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<EnvVarDeleteResult>;
  /** 유일하게 원문을 반환하는 경로. 반환값은 화면 표시에만 쓰고 state·로그·디스크에 저장하지 않는다. */
  revealEnvVar(key: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<EnvVarRevealResult>;
  validateProviderCredential(key: string, value: string, apiKey: string | undefined, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<CredentialValidation>;
  listOAuthProviders(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<OAuthProvider[]>;
  startOAuthLogin(providerId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<OAuthStartResult>;
  submitOAuthCode(providerId: string, sessionId: string, code: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<OAuthSubmitResult>;
  pollOAuthSession(providerId: string, sessionId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<OAuthPollResult>;
  cancelOAuthSession(sessionId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<OAuthCancelResult>;
  disconnectOAuthProvider(providerId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<OAuthDisconnectResult>;
  /** 연결된 프로필의 예약 작업 목록. `state`는 서버의 effective state다. */
  getCronJobs(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<CronJobSummary[]>;
  getCronEditorOptions(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<import("./protocol").CronEditorOptions>;
  /** 잡의 agent 실행 세션 이력. `no_agent` 실행은 목록에 나타나지 않는다. */
  getCronJobRuns(jobId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<CronJobRunList>;
  /** 잡 생성. `jobSaved:true`면 저장은 됐지만 스케줄러 등록 실패 — 재생성 금지. */
  createCronJob(input: CronJobInput, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<CronJobMutationResult>;
  /** 잡 부분 갱신 — 보낸 키만 서버에 전달된다. */
  updateCronJob(jobId: string, input: CronJobInput, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<CronJobMutationResult>;
  /** 잡 일시정지(paused=true)·재개(paused=false). terminal 잡은 서버가 거절한다. */
  setCronJobPaused(jobId: string, paused: boolean, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<CronJobMutationResult>;
  /**
   * 수동 실행 — 동기 호출이라 반환 시점에 실행이 끝나 있다. `alreadyRunning`은
   * 409(실행 중/다른 스케줄러 claim), `outcomeUnknown`은 응답 미수신(서버 실행은
   * 계속됐을 수 있음 — 재조회로 회수)을 뜻한다.
   */
  triggerCronJob(jobId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<CronJobMutationResult>;
  /** 잡 삭제 — 되돌릴 수 없다. */
  deleteCronJob(jobId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<CronJobMutationResult>;
  /** deliver 선택지 — `local` + 게이트웨이가 설정한 플랫폼 대상. */
  getCronDeliveryTargets(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<CronDeliveryTarget[]>;
  getProfileSkills(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ProfileSkillList>;
  setProfileSkillEnabled(name: string, enabled: boolean, target: Pick<ConnectionSummary, "baseUrl" | "profileId">, path?: string): Promise<SkillToggleResult>;
  getSkillContent(name: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">, path?: string): Promise<SkillContent>;
  createProfile(name: string, opts: { cloneFrom?: string; description?: string }, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ProfileCreateResult>;
  renameProfile(name: string, newName: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ProfileRenameResult>;
  deleteProfile(name: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ProfileDeleteResult>;
  createProfileSkill(name: string, content: string, category: string | undefined, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<SkillWriteResult>;
  updateProfileSkillContent(name: string, content: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">, path?: string): Promise<SkillWriteResult>;
  deleteProfileSkill(name: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<SkillDeleteResult>;
  listSkillHubSources(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<SkillHubSources>;
  searchSkillHub(q: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<SkillHubSearchResult>;
  previewSkillHub(identifier: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<SkillHubPreview>;
  scanSkillHub(identifier: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<SkillHubScan>;
  installSkillHub(identifier: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<SkillHubAction>;
  uninstallSkillHub(name: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<SkillHubAction>;
  updateSkillsHub(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<SkillHubAction>;
  getSkillHubActionStatus(action: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpActionStatus>;
  getMcpServers(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpServerList>;
  setMcpServerEnabled(name: string, enabled: boolean, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpServerToggleResult>;
  addMcpServer(input: McpServerCreateInput, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpServerMutationResult>;
  removeMcpServer(name: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpServerMutationResult>;
  startMcpOauth(name: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpOAuthFlowSummary>;
  getMcpOauthFlow(flowId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpOAuthFlowSummary>;
  cancelMcpOauthFlow(flowId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpOAuthCancelResult>;
  listMcpCatalog(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpCatalogList>;
  installMcpCatalogEntry(input: McpCatalogInstallInput, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpCatalogInstallResult>;
  getMcpActionStatus(action: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpActionStatus>;
  /** 관리 창이 닫혀(숨겨져) renderer가 언마운트되지 않아도 진행 중 작업을 정리할 수 있게 한다. */
  onManagementWindowHidden(handler: () => void): () => void;
  testMcpServer(name: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpProbeResult>;
  refreshAccountUsage(): Promise<void>;
  selectModel(value: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<void>;
  refreshSessionModelSettings(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<void>;
  refreshSessionProgress(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<void>;
  undoLastTurn(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<void>;
  compressSession(focusTopic: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<void>;
  executeSessionCommand(text: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<import("./session-commands").SessionCommandResult>;
  regenerateLastReply(rowId: number, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<{ runId: string } | void>;
  setSessionModelOption(key: import("./model-options").SessionOptionKey, value: string,
    target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<void>;
  refreshModels(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void>;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  sendMessage(text: string, image?: ImageAttachment | ImageAttachment[], sessionId?: string, file?: FileAttachment | FileAttachment[]): Promise<{ runId: string } | void>;
  /** `<input type=file>`의 File 객체에서 로컬 절대경로를 읽는다. 로컬 연결의 file.attach path 파라미터용. */
  getFilePath(file: File): string;
  readSessionImage(path: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<string>;
  readSessionFile(path: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<SessionFilePreview>;
  /** 현재 대화가 참조한 서버 파일을 사용자가 OS 대화상자로 고른 로컬 경로에 저장한다. 취소면 {saved:false}. */
  saveSessionFile(path: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<SessionFileSaveResult>;
  createSession(): Promise<void>;
  switchSession(sessionId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<void>;
  /** 탐색 표면의 '대화 이어가기' — 목록 윈도우 밖 세션도 명시적 선택으로 열어본다. */
  openStoredSession(sessionId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<void>;
  /** 현재 연결 스코프의 로컬 세션 고정 토글. 서버 pinned와 별개다. meta는 목록에 없는 세션을 고정할 때의 표시용 제목·미리보기다. */
  setSessionPinned(sessionId: string, pinned: boolean, target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
    meta?: { title?: string; preview?: string }): Promise<void>;
  /** 세션의 요청 목차 한 페이지. `afterRowId`는 이전 응답의 `nextCursor`다. 라우트가 없는 서버는 supported:false를 돌려준다. */
  getSessionTimeline(sessionId: string, afterRowId: number | undefined,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<SessionTimelinePage>;
  /** 요청 한 건의 상세 — 선택 시에만 불러오는 지연 조회. `nextRowId`는 목차의 다음 요청 행이다. */
  getSessionRequestDetail(sessionId: string, rowId: number, nextRowId: number | undefined,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<SessionRequestDetail>;
  /** 요청 목차를 지원하지 않는 서버의 대화 읽기 폴백 — 최신 페이지를 돌려준다. */
  getSessionMessages(sessionId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<SessionMessagePage>;
  refreshSessions(includeHidden?: boolean): Promise<void>;
  /** 목록이 limit만큼 찼을 때 limit을 한 단계 늘려 같은 연결의 목록을 다시 조회한다 */
  loadMoreSessions(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<void>;
  deleteSession(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void>;
  setSessionHidden(hidden: boolean, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void>;
  renameSession(title: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void>;
  forkSession(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void>;
  stopActiveRun(sessionId?: string): Promise<void>;
  /** `rejected`: 서버에 실행 중인 턴이 없어 지시가 전달되지 않았다. 입력은 호출자가 보관한다. */
  steerActiveRun(input: string, sessionId?: string): Promise<SteerResult>;
  resolveApproval(choice: ApprovalChoice, action: ActionReference, include?: number[]): Promise<void>;
  toggleApprovalJob(action: ActionReference, jobIndex: number, selected: boolean): Promise<ApprovalSelectionState>;
  resolveClarify(action: ActionReference, answers: Record<string, string>): Promise<void>;
  openExternal(url: string): Promise<void>;
  getActivityWindowState(): Promise<ActivityWindowState>;
  toggleActivityWindow(): Promise<void>;
  showHistoryWindow(): Promise<void>;
  showManagementWindow(): Promise<void>;
  onActivityWindowStateChanged(listener: (state: ActivityWindowState) => void): () => void;
  closeCurrentWindow(): Promise<void>;
  setClickThrough(enabled: boolean): Promise<void>;
  setAlwaysOnTop(enabled: boolean): Promise<void>;
  /** 컴패니언 분리 모드 전환 — 켜면 펫 창이 뜨고 대화 창은 대화 전용이 된다. */
  setCompanionDetached(detached: boolean): Promise<void>;
  /** 펫 클릭 — 대화 창을 열거나 숨긴다. */
  toggleCharacterWindow(): Promise<void>;
  showCharacterWindow(): Promise<void>;
  /** 펫 드래그 중 호출 — 커서 화면 좌표와 눌렀을 때의 창 안 지점으로 창을 옮긴다. */
  petDragTo(position: { screenX: number; screenY: number; offsetX: number; offsetY: number }): Promise<void>;
  hidePetWindow(): Promise<void>;
  /** 대기 중인 요청을 여는 창 — 현재 대화 세션이면 대화 창(도킹 카드), 다른 세션이면 조치 창. */
  openPendingActionTarget(): Promise<void>;
  /** 펫 위에 끌어 놓은 파일을 대화 창 입력창의 첨부로 넘긴다. sessionId는 드롭 시점의 세션 — 전환됐으면 버린다. */
  attachPetFiles(attachment: PetAttachment): Promise<void>;
  onPetAttach(listener: (payload: PetAttachment) => void): () => void;
  notifyUserTyping?(payload: UserTypingSignal): void;
  onUserTyping?(listener: (payload: UserTypingSignal) => void): () => void;
  onHarnessEvent(listener: (event: SurfaceEvent) => void): () => void;
}

declare global {
  interface Window {
    agentClient: AgentClientApi;
  }
}
