import { CanonicalFenceStore, parseCanonicalRefusal } from "../shared/canonical-protocol";
import { normalizeApprovalInclude, type ApprovalJob } from "../shared/approval-target";
import type { ActionReference, PendingAction, SurfaceRuntime, SurfaceSnapshot } from "../shared/surface-state";
import type { HarnessEvent } from "../shared/events";
import type { SteerResult } from "../shared/ipc";
import { compressionIsBusy, updateNotices, type GatewayNotice } from "../shared/session-progress";
import type {
  ApprovalChoice,
  ConnectionDraft,
  ConnectionSummary,
  HermesCapabilities,
  FileAttachment,
  ImageAttachment,
  PersistedWindowRole,
  ResolvedConnection,
  SessionPin,
  StoredSettings,
  WindowBounds,
} from "../shared/protocol";
import { withConnectionCapabilities, MAX_ATTACHMENTS, MAX_ATTACHMENT_TOTAL_BYTES, MAX_IMAGE_BYTES, isSupportedImageType } from "../shared/protocol";
import { parseModelChoice, parseHermesModelOptions, currentModelOption, offeredReasoningEfforts, REASONING_EFFORTS, FAST_MODES, fastReportMatches,
  type HermesSessionModelSettings, type SessionOptionKey, type ReasoningEffort, type FastMode } from "../shared/model-options";
import { parseSessionCommand, type SessionCommandResult } from "../shared/session-commands";
import { isCronRunSessionId, isResumableCronRun, isSyntheticCronOutput } from "../shared/cron-run";
import { readGatewaySessionUsage, readGatewayAccountUsage } from "../shared/session-usage";
import { parseGatewaySessionList, parseProfilesSessionList, SESSION_LIST_CRON_SOURCE, SESSION_LIST_INTERNAL_SOURCES,
  SESSION_LIST_MAX, SESSION_LIST_REST_MAX, SESSION_LIST_STEP, type SessionListItem } from "../shared/session-list";
import type { SessionFilePreview, SessionFileSaveResult } from "../shared/session-file-links";
import { randomUUID } from "node:crypto";
import { chmod, open, rename, rm, stat, type FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { app } from "electron";
import { dirname, join } from "node:path";
import { AvatarPackStore } from "./avatar-pack";
import { getBuiltinAvatarsRoot } from "./keshin-runtime";
import { activityConnectionLabel } from "./activity-log";
import {
  BUILTIN_CLASSIC_2D_AVATAR_PACK,
  BUILTIN_KESHIN_AVATAR_PACK,
  type AvatarPackInfo,
  type AvatarPackManifest,
} from "../shared/avatar-pack";
import { GatewayConnection } from "./transport/gateway-connection";
import { GatewayRpcError, type GatewayEvent } from "./transport/gateway-rpc";
import { GatewayConversation, type ConversationIdentity, type CompressionResume } from "./transport/gateway-conversation";
import { canonicalDeleteError, canonicalMutate, ModelConfirmations, type DesktopCanonicalContext } from "./transport/gateway-canonical";
import { prepareGatewayImage } from "./transport/gateway-image";
import { prepareGatewayFile } from "./transport/gateway-file";
import { gatewaySkills, skillInvocation, dispatchSkill } from "./transport/gateway-skills";
import { gatewayBaseUrl, GatewayAuthError, GatewayLoginError } from "./transport/gateway-auth";
import { HermesProfileResolver, resolveLocalGatewayTarget, type LocalGatewayTarget } from "./profile-resolver";
import { PINNED_SESSIONS_PER_SCOPE, SettingsStore, defaultSettings, normalizeCloseBehavior } from "./settings";
import { ManagementContext } from "./management/context";
import { ProfileManagement } from "./management/profiles";
import { ToolsetManagement } from "./management/toolsets";
import { CredentialManagement } from "./management/credentials";
import { CronManagement } from "./management/cron";
import { SessionHistoryManagement } from "./management/session-history";
import { SkillManagement } from "./management/skills";
import { McpManagement } from "./management/mcp";

type Broadcast = (event: HarnessEvent) => void;
type SessionModelState = Pick<HermesSessionModelSettings, "configuredReasoning" | "configuredFast" | "reasoningPending" | "speedPending" | "modelPending" | "error">
  & { liveId: string; requestedReasoning?: ReasoningEffort; requestedFast?: FastMode;
    reasoningReport?: { effort: string }; speedReport?: { tier: string; fast: boolean } };

interface ActiveRun {
  runId: string;
  sessionId: string;
}

export class AgentController {
  private gatewayNotices: { generation: number; items: GatewayNotice[] } = { generation: -1, items: [] };
  private readonly settingsStore = new SettingsStore();
  private gateway?: GatewayConnection;
  private readonly canonicalFences = new CanonicalFenceStore();
  /** Connection target the fences belong to: runtime ids are only unique per server. */
  private canonicalFenceScope?: string;
  private readonly modelConfirmations = new ModelConfirmations();
  /** liveId → conversation. 각 세션이 자기 run·승인·이벤트를 소유한다. */
  private readonly conversations = new Map<string, GatewayConversation>();
  /** Ownership begins before create/resume sends its first request. */
  private readonly ownedConversations = new Set<GatewayConversation>();
  private actionSequence = 0;
  /** 현재 포커스된 세션. 선택만 바뀌고 백그라운드 세션의 실행은 그대로 둔다. */
  private selected?: GatewayConversation;
  /** 직전 연결 세대의 세션 스냅샷 — 같은 대상 재접속 때 병렬 resume에 쓴다. */
  private resumeSnapshot?: { scope: string; sessions: Array<{ storedId: string; running: boolean; source?: "cron"; compression?: CompressionResume }> };
  /** 이번 연결 세대에서 재개에 실패한 storedId — 목록 행의 상태 배지로 표시한다. */
  private readonly resumeFailures = new Set<string>();
  /** 서버 active_list에는 있으나 이 프로세스가 소유하지 않는 세션의 storedId. */
  private readonly externalActiveStoredIds = new Set<string>();
  /** 같은 연결 세대에서 공식 row로 확인한 cron 읽기 전용 판정. */
  private readonly cronReadOnly = new Map<string, boolean>();
  /** 목록에서 처음 본 압축 후 ID도 출처만 보존하고 쓰기 허용은 추정하지 않는다. */
  private readonly cronProvenance = new Set<string>();
  /** 클라이언트 조회 순서이며 서버 revision을 대신하지 않는다. */
  private cronAuthorityRequest = 0;
  private readonly cronAuthorityRevision = new Map<string, number>();
  private sessionOpenRequest = 0;
  private activeSessionsUnsupported = false;
  private currentPendingImages?: Map<string, string[] | undefined>;
  private connectionTask?: Promise<void>;
  private connectionGeneration = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnectAttempt = 0;
  private reconnectDeadline = 0;
  private static readonly reconnectDelaysMs = [2_000, 4_000, 8_000, 16_000, 30_000];
  private static readonly reconnectWindowMs = 5 * 60_000;
  private quitting = false;
  private readonly profileResolver = new HermesProfileResolver();
  private settings: StoredSettings = structuredClone(defaultSettings);
  private persistedSessionIdentity?: string;
  private modelChanging = false;
  private historyChanging = false;
  private settingsSaving = false;
  private settingsSaveTask?: Promise<void>;
  private settingsMutationTail?: Promise<void>;
  private sessionListRequest = 0;
  /** 이번 연결에서 세션 목록에 요청할 limit. 더 불러오기로만 늘고 연결이 바뀌면 되돌린다. */
  private sessionListLimit = SESSION_LIST_STEP;
  /** REST 세션 목록 라우트가 없다고 확인된 Gateway 연결. 이 연결에서는 WS 목록을 쓴다. */
  private sessionListRestUnavailable?: GatewayConnection;
  private modelOptionsRequest = 0;
  private sessionOptionRequest = 0;
  private readonly sessionModelState = new WeakMap<GatewayConversation, SessionModelState>();
  private titleChanging = false;
  private visibilityChanging = false;
  private sessionDeleting = false;
  private deletingLiveId?: string;
  private capabilities?: HermesCapabilities;
  private resolvedConnection?: ResolvedConnection;
  private summary: ConnectionSummary = { state: "disconnected" };
  private autoConnect = false;
  /** 자동 표시된 로그인 창이 결과 없이 닫힌 뒤 재연결 루프에서 다시 띄우지 않는다. 사용자 연결·대상 변경·로그인 성공 시 해제. */
  private autoLoginSuppressed = false;
  private readonly pendingImages = new Map<string, Map<string, string[] | undefined>>();
  /** Shared job selection for batched schedule approval cards across windows (keyed by sessionId + actionId). */
  private readonly scheduleSelections = new Map<string, { jobs: number[]; version: number }>();
  /** Server-request approval selections retained until server settlement or reconnect snapshot drop. */
  private readonly heldServerRequestSelections = new Map<string, { sessionId: string; actionId: string; serverRequestId: string }>();
  private scheduleSelectionVersion = 0;
  private scheduleSelectionScope?: string;
  /** `<userData>/avatars`의 사용자 소유 팩과 번들된 내장 팩 저장소. */
  private readonly avatarPacks = new AvatarPackStore(join(app.getPath("userData"), "avatars"), getBuiltinAvatarsRoot());
  private avatarSelectVersion = 0;

  /** 관리 도메인이 공유하는 대상·세대·잠금 context. 세션 내부 상태는 host 콜백으로만 노출한다. */
  readonly management = new ManagementContext({
    gateway: () => this.gateway,
    generation: () => this.connectionGeneration,
    summary: () => this.summary,
    coreOperationBlockReason: () => this.coreOperationBlockReason(),
    runBusyOrUncertain: () => this.anyBusyOrUncertain(),
    profileInUse: (name) => [...this.ownedConversations].some((conversation) => conversation.identity?.info.profile_name === name),
    publish: () => this.publishManagementState(),
  });
  readonly profiles = new ProfileManagement(this.management);
  readonly toolsets = new ToolsetManagement(this.management);
  readonly credentials = new CredentialManagement(this.management);
  readonly cron = new CronManagement(this.management, (runs, request) => {
    // 공식 Desktop의 reconcileCronRunVerdicts: 새 목록은 이미 확인한 판정만 갱신한다.
    for (const run of runs) {
      if (run.source === "cron") this.cronProvenance.add(run.id);
      if ((this.cronReadOnly.has(run.id) || this.cronAuthorityRevision.has(run.id))
        && request >= (this.cronAuthorityRevision.get(run.id) ?? 0)) {
        this.cronAuthorityRevision.set(run.id, request);
        this.cronReadOnly.set(run.id, isSyntheticCronOutput(run.id, run.source) || !isResumableCronRun(run));
      }
    }
  }, () => ++this.cronAuthorityRequest);
  readonly history = new SessionHistoryManagement(this.management);
  readonly skills = new SkillManagement(this.management);
  readonly mcp = new McpManagement(this.management);

  constructor(
    private readonly broadcast: Broadcast,
    /** OS 저장 대화상자 — 사용자가 고른 로컬 경로만 반환하고 취소면 undefined. main.ts가 주입한다. */
    private readonly pickSavePath?: (suggestedName: string) => Promise<string | undefined>,
    private readonly confirmModelSwitch?: (message: string, model: string) => Promise<boolean>,
    private readonly confirmRegenerate?: () => Promise<boolean>,
  ) {}

  async initialize(): Promise<void> {
    this.settings = await this.settingsStore.load();
    this.persistedSessionIdentity = JSON.stringify([this.settings.connection.sessionId,
      this.settings.connection.sessionProfileId, this.settings.connection.sessionBaseUrl, this.settings.connection.sessionTargetId,
      this.settings.connection.sessionSource]);

    try {
      this.resolvedConnection = this.resolveConnection();
      this.summary = this.buildSummary("disconnected", this.resolvedConnection);
      this.autoConnect = true;
    } catch (error) {
      this.summary = {
        state: "disconnected",
        mode: this.settings.connection.mode,
        routing: this.settings.connection.routing,
        message: toUserError(error),
      };
    }
  }

  getSettings(): StoredSettings {
    return structuredClone(this.settings);
  }

  async listAvatarPacks(): Promise<{ packs: AvatarPackInfo[]; directory: string; selected?: string }> {
    await this.avatarPacks.ensureRoot();
    return {
      packs: await this.avatarPacks.list(),
      directory: this.avatarPacks.root,
      ...(this.settings.avatarPack ? { selected: this.settings.avatarPack } : {}),
    };
  }

  private enqueueSettingsMutation<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.settingsMutationTail;
    let run: Promise<T>;
    if (previous) {
      run = previous.then(fn, fn);
    } else {
      try {
        run = fn();
      } catch (error) {
        run = Promise.reject(error);
      }
    }
    const settled = run.then(() => undefined, () => undefined);
    this.settingsMutationTail = settled;
    void settled.then(() => {
      if (this.settingsMutationTail === settled) this.settingsMutationTail = undefined;
    });
    return run;
  }

  /**
   * 아바타 팩을 선택·해제한다. 선택은 유효한 매니페스트가 있을 때만 저장되고,
   * 기본값 해제(undefined)와 내장 2D 폴백(BUILTIN_CLASSIC_2D_AVATAR_PACK)은 파일 검증 없이 언제나 허용된다.
   */
  async selectAvatarPack(name?: string): Promise<StoredSettings> {
    const version = ++this.avatarSelectVersion;
    if (name !== undefined && name !== BUILTIN_CLASSIC_2D_AVATAR_PACK) {
      try {
        const manifest = await this.avatarPacks.manifest(name);
        if (!manifest) throw new Error("avatar.json 또는 model.json을 읽지 못했어요.");
      } catch (error) {
        if (version !== this.avatarSelectVersion) return structuredClone(this.settings);
        const detail = error instanceof Error ? error.message : "알 수 없는 오류";
        throw new Error(`아바타 팩을 적용하지 못했어요. ${detail}`);
      }
    }
    if (version !== this.avatarSelectVersion) return structuredClone(this.settings);
    return this.enqueueSettingsMutation(async () => {
      if (version !== this.avatarSelectVersion) return structuredClone(this.settings);
      const targetPack = name === undefined || name === BUILTIN_KESHIN_AVATAR_PACK ? undefined : name;
      const baselineWithoutBounds = settingsSnapshotWithoutBounds(this.settings);
      const next = structuredClone(this.settings);
      if (targetPack === undefined) delete next.avatarPack;
      else next.avatarPack = targetPack;
      await this.settingsStore.save(next);
      // Once persisted, reconcile memory and notify even if a newer request started (e.g., later failed validation).
      const changedOutside = settingsSnapshotWithoutBounds(this.settings) !== baselineWithoutBounds;
      // Apply only avatarPack to the latest settings so concurrent writers are preserved.
      if (targetPack === undefined) delete this.settings.avatarPack;
      else this.settings.avatarPack = targetPack;
      if (changedOutside) {
        await this.settingsStore.save(structuredClone(this.settings));
      }
      this.broadcast({ type: "settings.changed" });
      return structuredClone(this.settings);
    });
  }

  /** avatar:// 프로토콜 핸들러용 — 팩 안의 파일만 안전한 절대 경로로 해석한다. */
  resolveAvatarAsset(pack: string, rel: string): Promise<string | undefined> {
    return this.avatarPacks.resolveAsset(pack, rel);
  }

  /** Keshin2D 호환 프로토콜용 — 팩에 매칭되는 벤더 런타임 종류를 돌려준다. */
  resolveKeshinRuntime(pack: string) {
    return this.avatarPacks.resolveKeshinRuntime(pack);
  }

  /** Keshin2D 호환 프로토콜용 — 정규화된 model.json 문자열을 돌려준다. */
  readNormalizedKeshinModel(pack: string): Promise<string | undefined> {
    return this.avatarPacks.readNormalizedKeshinModel(pack);
  }

  /** Keshin2D 호환 프로토콜용 — 팩의 parts/*.png만 안전한 절대 경로로 해석한다. */
  resolveKeshinPart(pack: string, rel: string): Promise<string | undefined> {
    return this.avatarPacks.resolveKeshinPart(pack, rel);
  }

  /** 본가 Keshin2D 프로토콜용 — 정규화된 hands/hands.json 문자열을 돌려준다. */
  readNormalizedKeshinHands(pack: string): Promise<string | undefined> {
    return this.avatarPacks.readNormalizedKeshinHands(pack);
  }

  /** 본가 Keshin2D 프로토콜용 — 팩의 hands/*.png만 안전한 절대 경로로 해석한다. */
  resolveKeshinHandsAsset(pack: string, rel: string): Promise<string | undefined> {
    return this.avatarPacks.resolveKeshinHandsAsset(pack, rel);
  }

  /** 본가 Keshin2D 프로토콜용 — 검증된 twin 자식 model.json 문자열을 돌려준다. */
  readNormalizedKeshinTwinModel(pack: string): Promise<string | undefined> {
    return this.avatarPacks.readNormalizedKeshinTwinModel(pack);
  }

  /** 본가 Keshin2D 프로토콜용 — twin 자식 모델의 parts/*.png만 안전한 절대 경로로 해석한다. */
  resolveKeshinTwinPart(pack: string, rel: string): Promise<string | undefined> {
    return this.avatarPacks.resolveKeshinTwinPart(pack, rel);
  }

  /** renderer의 팩 매니페스트 조회 — 실패는 undefined로 내려 내장 PNG 폴백을 유도한다. */
  async getAvatarManifest(name: string): Promise<AvatarPackManifest | undefined> {
    try {
      return await this.avatarPacks.manifest(name);
    } catch {
      return undefined;
    }
  }

  getConnectionSummary(): ConnectionSummary {
    return { ...this.summary, sessions: this.summary.sessions ? this.withRuntimeFlags(this.summary.sessions) : undefined,
      ...(this.isSessionReadOnly(this.summary.sessionId) ? { sessionReadOnly: true } : {}),
      pinnedSessions: this.pinnedForCurrentScope(),
      runningCount: this.activeRuns().length, generation: this.connectionGeneration,
      managementBlockReason: this.managementBlockReason() };
  }

  /** 현재 연결 스코프의 고정 목록. 목록에 있는 행은 최신 제목·미리보기로 갱신해보낸다. */
  private pinnedForCurrentScope(): SessionPin[] | undefined {
    const target = this.resolvedConnection;
    if (!target || this.summary.state !== "connected") return undefined;
    const pins = this.settings.pinnedSessions?.[connectionScope(target)];
    if (!pins?.length) return undefined;
    const rows = new Map((this.summary.sessions ?? []).map((session) => [session.id, session]));
    return pins.map((pin) => {
      const row = rows.get(pin.id);
      return row ? { ...pin, title: row.title ?? pin.title, preview: row.preview ?? pin.preview, missing: undefined } : pin;
    });
  }

  /** 활동 기록에 남길 현재 연결 범위(R3)와 표시 이름. 연결된 상태가 아니면 undefined다. */
  getActivityConnection(): { scope: string; label: string } | undefined {
    const target = this.resolvedConnection;
    return target && this.summary.state === "connected"
      ? { scope: connectionScope(target), label: activityConnectionLabel(target) }
      : undefined;
  }

  private currentScheduleSelectionEntry(sessionId: string, actionId: string, jobs: readonly ApprovalJob[]): { jobs: number[]; version: number } {
    const stored = this.scheduleSelections.get(scheduleSelectionKey(sessionId, actionId));
    const all = jobs.map((job) => job.index);
    return stored
      ? { jobs: all.filter((index) => stored.jobs.includes(index)), version: stored.version }
      : { jobs: all, version: 0 };
  }

  getPendingActions(): PendingAction[] {
    return [...this.ownedConversations].flatMap((conversation) => conversation.getPendingActions())
      .sort((a, b) => a.order - b.order)
      .map(({ order: _order, ...action }) => {
        if (!action.jobs?.length) return { ...action, generation: this.connectionGeneration };
        const selection = this.currentScheduleSelectionEntry(action.sessionId, action.actionId, action.jobs);
        return {
          ...action,
          generation: this.connectionGeneration,
          selectedJobs: selection.jobs,
          selectionVersion: selection.version,
        };
      });
  }

  getSurfaceRuntime(): SurfaceRuntime {
    return { generation: this.connectionGeneration, connection: this.getConnectionSummary(),
      activeRuns: this.activeRuns(), pendingActions: this.getPendingActions(),
      progress: this.selected?.identity?.storedId === this.summary.sessionId ? this.selected?.getProgress() : undefined,
      notices: this.gatewayNotices.generation === this.connectionGeneration ? this.gatewayNotices.items : [] };
  }

  getSurfaceState(): Omit<SurfaceSnapshot, "revision"> {
    const runtime = this.getSurfaceRuntime();
    const display = this.selected?.getDisplay();
    return { ...runtime, display: display?.sessionId === runtime.connection.sessionId ? display : undefined };
  }

  shouldAutoConnect(): boolean {
    return this.autoConnect;
  }

  async saveConnection(draft: ConnectionDraft, apiKey?: string): Promise<void> {
    this.requireModelChangeComplete();
    if (this.connectionTask || this.anyOpening()) throw new Error("세션 연결이 끝난 뒤 설정을 저장해주세요.");
    const mode = draft.mode === "remote" ? "remote" : "local-attach";
    if (mode === "remote" && !draft.baseUrl?.trim()) throw new Error("확인한 Gateway 주소를 입력해주세요.");
    const routing = mode === "remote" ? "pinned" : draft.routing;
    const normalized = gatewayBaseUrl(draft.baseUrl || this.settings.connection.baseUrl);
    const nextProfileId = routing === "pinned" && draft.profileId?.trim()
      ? draft.profileId.trim()
      : undefined;
    if (apiKey !== undefined) {
      throw new Error("Gateway 인증은 서버 로그인 창에서 진행해주세요. 기존 API key는 사용하지 않아요.");
    }
    const connectionChanged = (mode === "remote" && this.settings.connection.transport !== "gateway") || this.didConnectionTargetChange(
      normalized,
      mode,
      routing,
      nextProfileId,
    );
    if (this.anyBusyOrUncertain()) {
      if (connectionChanged) {
        this.requireManagementIdle();
      }
      if (draft.closeBehavior !== undefined) {
        this.settingsSaving = true; this.publishManagementState();
        try {
          this.settingsSaveTask = this.enqueueSettingsMutation(() => this.saveSettingsWithCloseBehavior(draft.closeBehavior));
          await this.settingsSaveTask;
          this.setSummary({ ...this.summary });
        } finally { this.settingsSaving = false; this.publishManagementState(); this.settingsSaveTask = undefined; }
      }
      return;
    }

    this.settingsSaving = true; this.publishManagementState();
    try {
      this.settingsSaveTask = this.enqueueSettingsMutation(async () => {
        const next = structuredClone(this.settings);
        next.connection = { ...next.connection, baseUrl: normalized, transport: "gateway", mode, routing };
        if (nextProfileId) {
          next.connection.profileId = nextProfileId;
        } else {
          delete next.connection.profileId;
        }
        next.closeBehavior = draft.closeBehavior === undefined ? next.closeBehavior : normalizeCloseBehavior(draft.closeBehavior);
        if (connectionChanged) {
          delete next.connection.sessionId;
          delete next.connection.sessionSource;
          delete next.connection.sessionProfileId;
          delete next.connection.sessionBaseUrl;
          delete next.connection.sessionTargetId;
          // 새 연결 대상에는 로그인 창 자동 표시 억제가 이어지지 않는다.
          this.autoLoginSuppressed = false;
        }
        await this.settingsStore.save(next);
        this.settings = {
          ...next,
          windowBounds: this.settings.windowBounds,
          petWindowBounds: this.settings.petWindowBounds,
          activityWindowBounds: this.settings.activityWindowBounds,
        };
        if (connectionChanged) {
          this.resolvedConnection = undefined;
          await this.disconnect();
        } else {
          this.setSummary({ ...this.summary });
        }
      });
      await this.settingsSaveTask;
    } finally { this.settingsSaving = false; this.publishManagementState(); this.settingsSaveTask = undefined; }
  }

  connect(interactive = false): Promise<void> {
    if (this.settingsSaving) return Promise.reject(new Error("설정 저장이 끝난 뒤 연결해주세요."));
    // 사용자가 다시 연결을 눌렀다는 뜻 — 닫힌 로그인 창의 자동 표시 억제를 푼다.
    if (interactive) this.autoLoginSuppressed = false;
    if (this.connectionTask) return this.connectionTask;
    this.connectionTask = this.openGateway(interactive).finally(() => { this.connectionTask = undefined; });
    return this.connectionTask;
  }

  private async openGateway(interactive: boolean): Promise<void> {
    if (this.quitting) return;
    let resolved: ResolvedConnection & { localTarget?: LocalGatewayTarget };
    try { resolved = this.resolveConnection(); } catch (error) {
      this.setSummary({ state: "error", message: toUserError(error) });
      throw error;
    }
    if (this.gateway && this.summary.state === "connected" && this.isSameConnection(resolved)) {
      const selected = this.selected;
      for (const conversation of this.conversations.values()) {
        if (conversation === selected || !conversation.uncertain || !conversation.identity) continue;
        void conversation.open(conversation.identity.storedId).catch(() => undefined);
      }
      if (selected?.uncertain && selected.identity) await selected.open(selected.identity.storedId);
      return;
    }
    if (this.hasActiveRun() || (!this.isSameConnection(resolved) && this.getActiveWorkSessionIds().length > 0)) throw new Error("실행·압축 결과 확인 중에는 활성 프로필을 바꿀 수 없어요.");
    const generation = this.connectionGeneration + 1;
    await this.teardownConnection(Boolean(this.gateway && this.isSameConnection(resolved)));
    if (this.quitting || generation !== this.connectionGeneration) return;
    this.resolvedConnection = resolved;
    this.setSummary(withConnectionCapabilities(this.buildSummary("connecting", resolved)));
    const gateway: GatewayConnection = this.gateway ?? new GatewayConnection(
      (event) => {
        if (gateway === this.gateway && !this.quitting) this.routeGatewayEvent(event);
      },
      () => {
        if (gateway !== this.gateway || this.quitting) return;
        this.canonicalFences.clearConnectionState();
        this.modelConfirmations.clearConnectionState();
        this.detachAllConversations();
        this.scheduleReconnect();
      },
    );
    this.gateway = gateway;
    try {
      // 원격 연결에서 인증이 필요하면 로그인 창을 연다 — 사용자 동작뿐 아니라 자동 연결·재연결에서도.
      // 사용자가 창을 닫아 로그인이 실패한 뒤에는 재연결 루프에서 다시 띄우지 않는다.
      const allowLogin = interactive || (this.settings.connection.mode === "remote" && !this.autoLoginSuppressed);
      const target = await gateway.connect(this.settings.connection, allowLogin, resolved.localTarget, { initialRetry: !this.reconnectDeadline });
      this.autoLoginSuppressed = false;
      if (generation !== this.connectionGeneration || this.quitting) return;
      this.resolvedConnection = target;
      const fenceScope = JSON.stringify([target.baseUrl, target.localTargetId ?? null, target.profileId ?? null]);
      if (this.canonicalFenceScope !== fenceScope) {
        this.canonicalFences.clear();
        this.modelConfirmations.clearConnectionState();
        this.canonicalFenceScope = fenceScope;
      }
      const selectionScope = connectionScope(target);
      if (this.scheduleSelectionScope !== selectionScope) {
        this.scheduleSelections.clear();
        this.heldServerRequestSelections.clear();
        this.scheduleSelectionScope = selectionScope;
      }
      this.capabilities = { features: {
        run_submission: true, run_stop: true, run_steer: true, run_approval_response: true,
        session_resources: true, skills_api: true, session_fork: true,
      } };
      this.setSummary(withConnectionCapabilities({
        ...this.buildSummary("connected", target),
        message: "대화 기록을 불러오는 중이에요.",
      }, { features: { run_submission: false } }));
      const imageScope = JSON.stringify([target.baseUrl, target.profileId]);
      const pendingImages = this.pendingImages.get(imageScope) ?? new Map<string, string[] | undefined>();
      this.pendingImages.set(imageScope, pendingImages);
      this.currentPendingImages = pendingImages;
      this.activeSessionsUnsupported = false;
      this.externalActiveStoredIds.clear();
      this.cronReadOnly.clear();
      this.cronProvenance.clear();
      this.cronAuthorityRevision.clear();
      this.resumeFailures.clear();

      // 같은 대상 재접속이면 직전 세대의 세션을 모두 재개한다. orphan reap의
      // 유예 시간 안에 시작해야 백그라운드 실행이 서버에 남는다. 순서는
      // 마지막 선택 세션 → 직전에 실행 중이던 세션 → 나머지다.
      const stored = this.settings.connection;
      const sameProfile = (stored.sessionProfileId ?? "") === (target.profileId ?? "");
      const sameEndpoint = stored.mode === "local-attach"
        ? Boolean(target.localTargetId && stored.sessionTargetId === target.localTargetId)
        : stored.sessionBaseUrl === target.baseUrl;
      const preferred = sameProfile && sameEndpoint ? stored.sessionId : undefined;
      const tracked = this.resumeSnapshot?.scope === connectionScope(target) ? this.resumeSnapshot.sessions : [];
      if (preferred && stored.sessionSource === "cron") this.cronProvenance.add(preferred);
      for (const entry of tracked) if (entry.source === "cron") this.cronProvenance.add(entry.storedId);
      this.resumeSnapshot = undefined;
      const ordered: Array<{ storedId?: string; running: boolean; compression?: CompressionResume }> = [
        ...(preferred ? [{ storedId: preferred, running: tracked.some((s) => s.storedId === preferred && s.running),
          compression: tracked.find(s => s.storedId === preferred)?.compression }] : []),
        ...tracked.filter((s) => s.storedId !== preferred && s.running),
        ...tracked.filter((s) => s.storedId !== preferred && !s.running),
      ];
      if (!ordered.length) ordered.push({ storedId: undefined, running: false });
      // Keep every stored ID even if the socket drops before its resume reply.
      for (const entry of ordered) if (entry.storedId) this.resumeFailures.add(entry.storedId);
      const attempts = ordered.map((entry) => ({
        entry,
        conversation: this.createConversation(gateway, generation, target, pendingImages),
      }));
      for (const attempt of attempts) if (attempt.entry.compression) attempt.conversation.restoreCompression(attempt.entry.compression);
      this.selected = attempts[0].conversation;
      try {
        await this.resumeConversation(attempts[0].conversation, attempts[0].entry.storedId, generation);
        if (generation !== this.connectionGeneration || this.quitting) return;
        if (attempts[0].entry.storedId) this.resumeFailures.delete(attempts[0].entry.storedId);
        this.setSummary(withConnectionCapabilities({ ...this.summary, message: undefined }, this.capabilities));
      } catch (error) {
        if (generation !== this.connectionGeneration || this.quitting) return;
        if (this.selected === attempts[0].conversation) this.selected = undefined;
        if (!attempts[0].entry.storedId || !(error instanceof GatewayRpcError)) {
          // 새 세션 생성 실패나 전송 계층 오류는 연결 실패로 격상한다.
          this.setSummary(withConnectionCapabilities({ ...this.summary, sessionId: undefined }, this.capabilities));
          throw error;
        }
        this.resumeFailures.add(attempts[0].entry.storedId);
        this.setSummary(withConnectionCapabilities({ ...this.summary, sessionId: undefined,
          message: "마지막 대화를 다시 열지 못했어요. 목록에서 세션을 다시 선택해주세요." }, this.capabilities));
      }
      for (const attempt of attempts.slice(1)) {
        const storedId = attempt.entry.storedId!;
        void this.resumeConversation(attempt.conversation, storedId, generation)
          .then(() => {
            if (generation === this.connectionGeneration && !this.quitting) this.resumeFailures.delete(storedId);
          })
          .catch(() => {
            if (generation === this.connectionGeneration && !this.quitting) this.resumeFailures.add(storedId);
          })
          .finally(() => {
            if (generation === this.connectionGeneration && !this.quitting) this.syncSessionRuntimeFlags();
          });
      }
      await this.refreshActiveSessions();
      await this.refreshGatewayModels();
      await this.refreshGatewaySessions();
    } catch (error) {
      // 자동 재연결 중엔 시도 실패를 error 상태로 노출하지 않는다.
      // 렌더러가 마지막 error 메시지를 끈적하게 보관하므로, reconnecting
      // 표시 옆에 지난 실패 문구가 계속 남는 것을 막는다(legacy#251).
      if (generation === this.connectionGeneration && !this.quitting && !this.reconnectDeadline) {
        this.setSummary(withConnectionCapabilities({
          ...this.buildSummary("error", resolved), message: toUserError(error),
        }));
      }
      // 자동으로 띄운 로그인 창이 결과 없이 닫히면 자동 재표시를 멈춘다 — 배너로 남긴다.
      // 구 세대(대상 변경으로 파괴된 로그인 창)의 오류는 새 대상의 억제 해제를 덮지 않는다.
      if (generation === this.connectionGeneration && error instanceof GatewayLoginError) {
        this.autoLoginSuppressed = true;
      }
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    this.clearReconnect();
    await this.teardownConnection();
  }

  private async teardownConnection(preserveProcess = false): Promise<void> {
    const generation = ++this.connectionGeneration;
    ++this.sessionListRequest;
    this.sessionListLimit = SESSION_LIST_STEP;
    this.canonicalFences.clearConnectionState();
    this.modelConfirmations.clearConnectionState();
    this.detachAllConversations();
    this.currentPendingImages = undefined;
    this.resumeFailures.clear();
    this.externalActiveStoredIds.clear();
    this.cronReadOnly.clear();
    this.cronProvenance.clear();
    this.cronAuthorityRevision.clear();
    this.activeSessionsUnsupported = false;
    this.capabilities = undefined;
    // 연결이 바뀌면 이전 대상의 진행 중 OAuth 흐름을 서버 측에서 정리한다.
    // 두고 가면 서버당 진행 슬롯이 최대 5분간 점유돼 재시도가 409로 막힌다.
    await this.mcp.cancelPendingMcpOauthFlows();
    // Retain ownership until shutdown succeeds so a failed stop can be retried.
    const gateway = this.gateway;
    if (preserveProcess) gateway?.closeSocket();
    else {
      await gateway?.disconnect();
      if (this.gateway === gateway) this.gateway = undefined;
    }
    if (generation === this.connectionGeneration) {
      this.setSummary(withConnectionCapabilities(this.buildSummary("disconnected", this.tryResolveConnection())));
    }
  }

  /**
   * 예기치 않은 소켓 단절 — 백오프로 자동 재연결을 시도한다(legacy#251).
   * 진행 중 요청은 재전송하지 않고, 성공 시 openGateway가 세션 재개까지 처리한다.
   * 수동 disconnect·설정 변경·종료가 중단한다.
   */
  private scheduleReconnect(): void {
    if (this.quitting) return;
    if (!this.reconnectDeadline) {
      this.reconnectDeadline = Date.now() + AgentController.reconnectWindowMs;
      this.reconnectAttempt = 0;
    }
    this.setSummary(withConnectionCapabilities({
      ...this.buildSummary("reconnecting", this.resolvedConnection),
      message: "연결이 끊겼어요. 자동으로 다시 연결하고 있어요…",
    }));
    if (!this.reconnectTimer) this.queueReconnectAttempt();
  }

  private queueReconnectAttempt(): void {
    const delays = AgentController.reconnectDelaysMs;
    const delay = delays[Math.min(this.reconnectAttempt, delays.length - 1)];
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.attemptReconnect();
    }, delay);
  }

  private async attemptReconnect(): Promise<void> {
    if (this.quitting || !this.reconnectDeadline) return;
    if (this.isConnected()) {
      this.clearReconnect();
      return;
    }
    if (this.connectionTask) {
      // 수동 연결이 진행 중이면 그 결과를 기다린 뒤 상태를 다시 판단한다.
      try { await this.connectionTask; } catch { /* 아래에서 상태로 판단한다 */ }
      if (this.quitting || !this.reconnectDeadline) return;
      if (this.isConnected()) {
        this.clearReconnect();
        return;
      }
    }
    if (Date.now() >= this.reconnectDeadline) {
      this.giveUpReconnect();
      return;
    }
    ++this.reconnectAttempt;
    try {
      await this.connect();
      // The socket can close again while post-resume metadata is still loading.
      // That close owns the next timer; finishing this older attempt must not cancel it.
      if (this.isConnected()) this.clearReconnect();
    } catch {
      if (this.quitting || !this.reconnectDeadline) return;
      if (Date.now() >= this.reconnectDeadline) {
        this.giveUpReconnect();
        return;
      }
      this.setSummary(withConnectionCapabilities({
        ...this.buildSummary("reconnecting", this.resolvedConnection),
        message: "연결이 끊겼어요. 자동으로 다시 연결하고 있어요…",
      }));
      if (!this.reconnectTimer) this.queueReconnectAttempt();
    }
  }

  private isConnected(): boolean {
    return this.summary.state === "connected";
  }

  private giveUpReconnect(): void {
    this.clearReconnect();
    this.setSummary(withConnectionCapabilities({
      ...this.buildSummary("error", this.resolvedConnection),
      message: "Hermes Gateway 연결이 종료됐어요. 다시 연결해주세요.",
    }));
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.reconnectDeadline = 0;
    this.reconnectAttempt = 0;
  }

  async createSession(): Promise<void> {
    this.requireModelChangeComplete();
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    const gateway = this.gateway;
    const generation = this.connectionGeneration;
    const resolved = this.resolvedConnection;
    const pendingImages = this.currentPendingImages;
    if (!gateway || !resolved || !pendingImages || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어요.");
    const previous = this.selected;
    const conversation = this.createConversation(gateway, generation, resolved, pendingImages);
    this.selected = conversation;
    try { await conversation.open(); }
    catch (error) {
      this.revertSelected(previous, conversation);
      throw error;
    }
    if (this.selected !== conversation || this.summary.state !== "connected") throw new Error("연결이 바뀌었어요. 다시 시도해주세요.");
    this.settings.connection.sessionId = undefined;
    this.settings.connection.sessionSource = undefined;
    await this.settingsStore.save(this.settings);
    await this.refreshGatewayModels();
    await this.refreshGatewaySessions();
  }

  async forkSession(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void> {
    this.requireModelChangeComplete();
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    const conversation = this.selected;
    if (!conversation || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어요.");
    if (!target || target.sessionId !== conversation.identity?.storedId || target.baseUrl !== this.summary.baseUrl
      || target.profileId !== this.summary.profileId) throw new Error("현재 연결과 세션을 확인한 뒤 다시 포크해주세요.");
    try { await conversation.fork(); }
    catch (error) {
      if (error instanceof GatewayRpcError && error.code === -32601) throw new Error("이 서버는 세션 포크를 지원하지 않아요.");
      if (conversation === this.selected && this.summary.state === "connected") await this.refreshGatewaySessions();
      throw error;
    }
    if (conversation !== this.selected || this.summary.state !== "connected") throw new Error("연결이 바뀌었어요. 목록에서 포크 결과를 확인해주세요.");
    await this.refreshGatewayModels();
    await this.refreshGatewaySessions();
  }

  async renameSession(title: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void> {
    this.requireSessionEditable();
    this.requireModelChangeComplete();
    if (typeof title !== "string" || !title.trim() || title.trim().length > 120) throw new Error("제목은 1~120자로 입력해주세요.");
    if (this.titleChanging) throw new Error("제목 저장이 끝난 뒤 다시 시도해주세요.");
    this.titleChanging = true;
    try {
      await this.ensureConnectionCurrent();
      this.requireModelChangeComplete();
      const gateway = this.gateway;
      const conversation = this.selected;
      const identity = conversation?.identity;
      if (!gateway || !identity || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어요.");
      if (conversation.busy || conversation.uncertain) throw new Error("현재 실행이 끝난 뒤 제목을 바꿔주세요.");
      if (!target || target.sessionId !== identity.storedId || target.baseUrl !== this.summary.baseUrl
        || target.profileId !== this.summary.profileId) throw new Error("현재 연결과 세션을 확인한 뒤 제목을 바꿔주세요.");
      const { liveId, storedId } = identity;
      const result = gateway.wireMode === "canonical"
        ? await canonicalMutate(this.canonicalContext(gateway), gateway.request.bind(gateway), { profile: this.summary.profileId, sessionId: storedId, operation: "rename", payload: { title: title.trim() } }).then((res) => ({ ...res, title: typeof res.title === "string" ? res.title : title.trim(), pending: false }))
        : await gateway.request<{ title?: string; pending?: boolean }>("session.title", { session_id: liveId, title: title.trim() });
      if (gateway !== this.gateway || conversation !== this.selected || conversation.identity?.liveId !== liveId
        || conversation.identity?.storedId !== storedId || this.summary.state !== "connected") throw new Error("선택한 연결이나 세션이 바뀌었어요. 목록에서 제목을 확인해주세요.");
      if (result.pending !== false || typeof result.title !== "string" || !result.title.trim()) throw new Error("서버의 제목 저장 완료를 확인하지 못했어요. 메시지를 보낸 뒤 목록을 새로고침해주세요.");
      // Invalidate any older list reply before broadcasting the confirmed title.
      ++this.sessionListRequest;
      this.setSummary({ ...this.summary, sessions: (this.summary.sessions ?? []).map((session) =>
        session.id === storedId ? { ...session, title: result.title } : session) });
      await this.refreshGatewaySessions();
    } catch (error) {
      if (error instanceof GatewayRpcError && error.code === -32601) throw new Error("이 서버는 세션 이름 변경을 지원하지 않아요.");
      throw error;
    } finally { this.titleChanging = false; }
  }

  async setSessionHidden(hidden: boolean, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void> {
    this.requireSessionEditable();
    this.requireModelChangeComplete();
    if (typeof hidden !== "boolean") throw new Error("숨김 상태를 확인해주세요.");
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    const gateway = this.gateway;
    const conversation = this.selected;
    const identity = conversation?.identity;
    if (!gateway || !identity || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어요.");
    if (this.titleChanging || conversation.busy || conversation.uncertain) throw new Error("현재 작업이 끝난 뒤 숨김 상태를 바꿔주세요.");
    if (!target || !identity.storedId || target.sessionId !== identity.storedId || target.baseUrl !== this.summary.baseUrl
      || target.profileId !== this.summary.profileId || !this.summary.sessions?.some((session) => session.id === identity.storedId)) {
      throw new Error("현재 연결의 저장된 세션을 선택해주세요.");
    }
    this.visibilityChanging = true; this.publishManagementState();
    const { liveId, storedId } = identity;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway === this.gateway && conversation === this.selected
      && conversation.identity?.liveId === liveId && conversation.identity?.storedId === storedId && this.summary.state === "connected";
    try {
      const result = gateway.wireMode === "canonical"
        ? await canonicalMutate(this.canonicalContext(gateway), gateway.request.bind(gateway), { profile: this.summary.profileId, sessionId: storedId, operation: "sidebar", payload: { hidden } }).then((res) => ({ ...res, hidden: res.hidden ?? hidden, session_key: res.session_id }))
        : await gateway.request<{ hidden?: boolean; session_key?: string }>("session.set_hidden", { session_id: liveId, hidden });
      if (!current()) throw new Error("연결이나 선택이 바뀌었어요. 목록을 새로고침해서 숨김 상태를 확인해주세요.");
      if (result.hidden !== hidden || result.session_key !== storedId) throw new Error("서버의 숨김 상태 변경을 확인하지 못했어요. 목록을 새로고침해주세요.");
      ++this.sessionListRequest;
      if (hidden && !this.summary.sessionListIncludesHidden) this.setSummary({ ...this.summary,
        sessions: this.summary.sessions?.filter((session) => session.id !== storedId) });
      if (hidden) {
        try {
          await conversation.open();
          if (conversation !== this.selected || this.summary.state !== "connected") throw new Error("연결이 바뀌었어요.");
          this.settings.connection.sessionId = undefined;
          this.settings.connection.sessionSource = undefined;
          await this.settingsStore.save(this.settings);
          await this.refreshGatewayModels();
        } catch (error) {
          if (conversation === this.selected) await this.refreshGatewaySessions();
          throw new Error(`세션은 숨겼지만 새 대화 전환·선택 저장을 마치지 못했어요. 다시 시작하면 숨긴 세션이 열릴 수 있어요. 숨긴 세션 포함으로 다시 선택할 수 있어요. ${toUserError(error)}`);
        }
      }
      await this.refreshGatewaySessions();
    } catch (error) {
      if (error instanceof GatewayRpcError && error.code === -32601) throw new Error("이 서버는 세션 숨김·복원을 지원하지 않아요.");
      throw error;
    } finally { this.visibilityChanging = false; this.publishManagementState(); }
  }

  async deleteSession(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void> {
    this.requireSessionEditable();
    this.requireModelChangeComplete();
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    const gateway = this.gateway;
    const conversation = this.selected;
    const identity = conversation?.identity;
    if (!gateway || !identity || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어요.");
    if (this.titleChanging || conversation.busy || conversation.uncertain) throw new Error("현재 작업이 끝난 뒤 세션을 삭제해주세요.");
    if (!target || target.sessionId !== identity.storedId || target.baseUrl !== this.summary.baseUrl
      || target.profileId !== this.summary.profileId || !this.summary.sessions?.some((session) => session.id === identity.storedId)) {
      throw new Error("현재 연결의 저장된 세션을 확인한 뒤 삭제해주세요.");
    }
    this.sessionDeleting = true; this.publishManagementState();
    const storedId = identity.storedId;
    const profile = this.summary.profileId;
    const canonical = gateway.wireMode === "canonical";
    const mutation = { profile, sessionId: storedId, operation: "delete", payload: {}, withGeneration: true };
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway === this.gateway && conversation === this.selected && this.summary.state === "connected";
    let closing = false;
    let deleted = false;
    try {
      const fence = canonical ? this.canonicalFences.get(profile, storedId) : undefined;
      if (canonical && (fence?.revision === undefined || fence.executionGeneration === undefined)) throw new Error("세션 상태를 확인하지 못했어요. 세션을 다시 연결해주세요.");
      // Clear the restart pointer before the irreversible RPC. A write failure aborts deletion.
      const previousSessionId = this.settings.connection.sessionId;
      this.deletingLiveId = identity.liveId;
      this.settings.connection = { ...this.settings.connection, sessionId: undefined };
      try { await this.settingsStore.save(this.settings); }
      catch (error) {
        if (current()) this.settings.connection.sessionId = previousSessionId;
        throw error;
      }
      if (!current()) throw new Error("연결이 바뀌었어요. 현재 세션을 다시 확인해주세요.");
      this.persistedSessionIdentity = undefined;
      closing = true;
      this.conversations.delete(identity.liveId);
      // 교체·복구에서 같은 객체를 다시 열므로 live 주소만 제거하고 소유권은 teardown까지 유지한다.
      this.resumeFailures.delete(storedId);
      await conversation.closeForDeletion();
      if (!current()) throw new Error("연결이 바뀌었어요. 삭제를 다시 확인해주세요.");
      const result = canonical
        // The fence is read at send time: a turn that settled after the check above may have
        // advanced the revision, and the store only ever moves forward.
        ? await canonicalMutate(this.canonicalContext(gateway), gateway.request.bind(gateway), mutation).then((res) => {
          if (!Array.isArray(res.deleted_ids) || !res.deleted_ids.includes(storedId)) throw new Error("삭제 여부를 확인하지 못했어요. 목록에서 다시 확인해주세요.");
          this.canonicalFences.deleteSession(profile, storedId);
          this.modelConfirmations.consume(profile, storedId);
          return { ...res, deleted: storedId };
        }, (error: unknown) => { throw canonicalDeleteError(error); })
        : await gateway.request<{ deleted?: string }>("session.delete", {
          session_id: storedId, ...(profile ? { profile } : {}),
        });
      if (!current()) throw new Error("연결이 바뀌었어요. 목록에서 삭제 결과를 확인해주세요.");
      if (result.deleted !== storedId) throw new Error("서버의 삭제 완료를 확인하지 못했어요.");
      deleted = true;
      ++this.sessionListRequest;
      this.setSummary({ ...this.summary, sessionId: undefined, model: undefined, modelOptions: undefined,
        usage: undefined, accountUsage: undefined, sessions: this.summary.sessions?.filter((session) => session.id !== storedId) });
      this.broadcast({ type: "session.history", sessionId: storedId, messages: [] });
      await this.refreshGatewaySessions(false);
      if (!current()) throw new Error("연결이 바뀌었어요.");
      const next = this.summary.sessionListError ? undefined : this.summary.sessions?.find((session) => session.id !== storedId)?.id;
      await conversation.open(next);
      if (!current()) throw new Error("연결이 바뀌었어요.");
      await this.refreshGatewayModels();
    } catch (error) {
      if (deleted) throw new Error(`세션은 영구 삭제했지만 다음 대화를 열지 못했어요. 새 대화를 시작하거나 다시 연결해주세요. ${toUserError(error)}`);
      if (closing && current()) {
        this.deletingLiveId = undefined;
        try { await conversation.open(storedId); }
        catch { throw new Error(`삭제 결과와 원래 세션 재개를 확인하지 못했어요. 다시 연결해서 목록을 확인해주세요. ${toUserError(error)}`); }
      }
      if (error instanceof GatewayRpcError && error.code === -32601) throw new Error("이 서버는 세션 영구 삭제에 필요한 기능을 지원하지 않아요.");
      if (error instanceof GatewayRpcError && error.code === 4023) throw new Error("서버에서 사용 중인 세션이라 삭제하지 않았어요.");
      throw error;
    } finally { this.sessionDeleting = false; this.publishManagementState(); this.deletingLiveId = undefined; }
  }

  async switchSession(sessionId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<void> {
    this.requireModelChangeComplete();
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("선택한 세션이 없어요.");
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    const gateway = this.gateway;
    const generation = this.connectionGeneration;
    const resolved = this.resolvedConnection;
    const pendingImages = this.currentPendingImages;
    if (!gateway || !resolved || !pendingImages || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어요.");
    // 목록 소속은 현재 연결의 목록에서 고른 선택인지 보는 일관성 검사다. 접근 가능 여부는 서버의
    // session.resume이 판단하고, 그 실패는 새 세션 생성으로 대신하지 않고 그대로 알린다.
    if (!target || target.baseUrl !== this.summary.baseUrl || target.profileId !== this.summary.profileId
      || !this.summary.sessions?.some((session) => session.id === sessionId)) throw new Error("현재 연결의 세션 목록에서 다시 선택해주세요.");
    await this.openStoredConversation(sessionId, gateway, generation, resolved, pendingImages);
  }

  /**
   * 탐색 표면의 '대화 이어가기' — 목록 윈도우 밖의 세션(고정 항목, 예약 작업 실행
   * 이력)도 명시적 선택이므로 목록 소속 검사 없이 열어본다. 접근 가능 여부는
   * 서버의 session.resume이 판단하고, 실패는 새 세션으로 대신하지 않는다.
   */
  async openStoredSession(sessionId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<void> {
    this.requireModelChangeComplete();
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("선택한 세션이 없어요.");
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    const gateway = this.gateway;
    const generation = this.connectionGeneration;
    const resolved = this.resolvedConnection;
    const pendingImages = this.currentPendingImages;
    if (!gateway || !resolved || !pendingImages || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어요.");
    if (!target || target.baseUrl !== this.summary.baseUrl || target.profileId !== this.summary.profileId) {
      throw new Error("현재 연결의 세션 목록을 다시 불러와주세요.");
    }
    await this.openStoredConversation(sessionId, gateway, generation, resolved, pendingImages);
  }

  /** 세션 전환 공통 본체. 실행 중 세션도 전환할 수 있다 — 백그라운드 run은 두고 포커스만 바꾼다. */
  private async openStoredConversation(sessionId: string, gateway: GatewayConnection, generation: number,
    resolved: ResolvedConnection, pendingImages: Map<string, string[] | undefined>): Promise<void> {
    const request = ++this.sessionOpenRequest;
    const selectedBefore = this.selected;
    await this.requireCronWritable(sessionId, gateway, generation, true);
    this.requireModelChangeComplete();
    if (request !== this.sessionOpenRequest || selectedBefore !== this.selected
      || gateway !== this.gateway || generation !== this.connectionGeneration || this.summary.state !== "connected") {
      throw new Error("대화를 여는 동안 연결이나 선택이 바뀌었어요. 다시 선택해주세요.");
    }
    const previous = this.selected;
    const conversation = this.findByStoredId(sessionId) ?? this.createConversation(gateway, generation, resolved, pendingImages);
    if (conversation === previous) {
      await conversation.open(sessionId);
    } else {
      this.selected = conversation;
      try { await conversation.open(sessionId); }
      catch (error) {
        this.revertSelected(previous, conversation);
        throw error;
      }
    }
    if (this.selected !== conversation || this.summary.state !== "connected") throw new Error("연결이 바뀌었어요. 다시 선택해주세요.");
    this.resumeFailures.delete(sessionId);
    this.syncSessionRuntimeFlags();
    await this.refreshGatewayModels();
    await this.refreshGatewaySessions();
  }

  /**
   * 현재 연결 스코프의 로컬 세션 고정 토글. 서버 pinned와 별개로 이 앱의
   * settings.json에만 저장되며, 스코프(연결+프로필)가 다르면 목록이 섞이지 않는다.
   */
  async setSessionPinned(sessionId: string, pinned: boolean, target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
    meta?: { title?: string; preview?: string }): Promise<void> {
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("선택한 세션이 없어요.");
    if (pinned) this.requireSessionRecord(sessionId);
    const resolved = this.resolvedConnection;
    if (!resolved || this.summary.state !== "connected"
      || !target || target.baseUrl !== this.summary.baseUrl || target.profileId !== this.summary.profileId) {
      throw new Error("현재 연결의 세션 목록에서 다시 선택해주세요.");
    }
    const scope = connectionScope(resolved);
    const list = [...(this.settings.pinnedSessions?.[scope] ?? [])];
    const index = list.findIndex((pin) => pin.id === sessionId);
    if (pinned && index === -1) {
      // 정규화가 스코프당 상한을 적용하므로 추가 시점에도 같은 상한을 강제한다 —
      // 넘기면 다음 시작 때 뒤쪽 고정이 조용히 잘린다.
      if (list.length >= PINNED_SESSIONS_PER_SCOPE) throw new Error(`고정은 스코프당 ${PINNED_SESSIONS_PER_SCOPE}개까지예요. 먼저 다른 고정을 해제해주세요.`);
      const row = this.summary.sessions?.find((session) => session.id === sessionId);
      const title = row?.title ?? (typeof meta?.title === "string" && meta.title.trim() ? meta.title.trim() : undefined);
      const preview = row?.preview ?? (typeof meta?.preview === "string" && meta.preview.trim() ? meta.preview.trim() : undefined);
      list.push({ id: sessionId, ...(this.isKnownCron(sessionId) ? { source: "cron" as const } : {}),
        ...(title ? { title } : {}), ...(preview ? { preview } : {}), pinnedAt: Date.now() });
    } else if (!pinned && index !== -1) {
      list.splice(index, 1);
    } else {
      return;
    }
    const pinnedSessions = { ...(this.settings.pinnedSessions ?? {}) };
    if (list.length) pinnedSessions[scope] = list;
    else delete pinnedSessions[scope];
    this.settings = { ...this.settings, pinnedSessions: Object.keys(pinnedSessions).length ? pinnedSessions : undefined };
    await this.settingsStore.save(this.settings);
    this.broadcast({ type: "connection.changed", ...this.getConnectionSummary() });
  }

  async refreshSessions(includeHidden?: boolean): Promise<void> {
    if (!this.gateway || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어요.");
    await this.ensureConnectionCurrent();
    await this.refreshGatewaySessions(typeof includeHidden === "boolean" ? includeHidden : undefined);
  }

  /**
   * 서버가 요청한 limit만큼 돌려줘 목록이 가득 찼을 때만 limit을 한 단계 늘려 다시 조회한다.
   * `session.list`에는 offset·cursor가 없으므로 페이지를 이어 붙이지 않고 목록을 교체한다.
   */
  async loadMoreSessions(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<void> {
    if (!this.gateway || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어요.");
    await this.ensureConnectionCurrent();
    if (!target || target.baseUrl !== this.summary.baseUrl || target.profileId !== this.summary.profileId) {
      throw new Error("현재 연결의 세션 목록을 다시 불러와주세요.");
    }
    const shown = this.summary.sessionListLimit ?? SESSION_LIST_STEP;
    const cap = this.useRestSessionList(this.summary.sessionListIncludesHidden ?? false)
      ? SESSION_LIST_REST_MAX : SESSION_LIST_MAX;
    if (!this.summary.sessionListMayHaveMore || shown >= cap) return;
    this.sessionListLimit = Math.min(shown + SESSION_LIST_STEP, cap);
    await this.refreshGatewaySessions();
  }

  private async refreshGatewaySessions(includeHidden = this.summary.sessionListIncludesHidden ?? false): Promise<void> {
    const gateway = this.gateway;
    const generation = this.connectionGeneration;
    if (!gateway || this.summary.state !== "connected") return;
    const request = ++this.sessionListRequest;
    const requestGeneration = this.connectionGeneration;
    const limit = this.sessionListLimit;
    const current = () => requestGeneration === this.connectionGeneration && gateway === this.gateway && generation === this.connectionGeneration
      && request === this.sessionListRequest && this.summary.state === "connected";
    this.setSummary({ ...this.summary, sessionListLoading: true, sessionListError: undefined });
    try {
      let sessions: SessionListItem[];
      let mayHaveMore: boolean;
      let serverCapped = false;
      if (this.useRestSessionList(includeHidden)) {
        try {
          ({ sessions, mayHaveMore, serverCapped } = await this.fetchRestSessionSlices(gateway, this.summary.profileId as string, limit));
        } catch (error) {
          // 라우트가 없는 구버전 서버만 WS 목록으로 폴백한다. 인증·일시 오류는 조용한 폴백으로
          // 감추지 않고 그대로 오류로 표시한다.
          if (!(error instanceof GatewayAuthError && error.status === 404)) throw error;
          this.sessionListRestUnavailable = gateway;
          ({ sessions, mayHaveMore } = await this.fetchWsSessionList(gateway, limit, includeHidden));
        }
      } else {
        ({ sessions, mayHaveMore } = await this.fetchWsSessionList(gateway, limit, includeHidden));
      }
      // 단건 조회는 REST 목록 라우트가 있는 서버에서만 시도한다 — WS 폴백 서버에서
      // 404를 세션 삭제로 오인해 고정 항목에 missing 표시를 하지 않게 한다.
      if (current() && this.sessionListRestUnavailable !== gateway) await this.hydratePinnedSessions(gateway, sessions);
      if (current()) this.setSummary({ ...this.summary, sessions: this.withRuntimeFlags(sessions), sessionListIncludesHidden: includeHidden,
        sessionListLimit: limit, sessionListMayHaveMore: mayHaveMore, sessionListServerCapped: serverCapped || undefined,
        sessionListLoading: false, sessionListError: undefined });
    } catch (error) {
      if (current()) this.setSummary({ ...this.summary, sessionListLoading: false,
        sessionListError: error instanceof GatewayRpcError && error.code === -32601
          ? "이 서버는 세션 목록 조회를 지원하지 않아요." : `세션 목록을 불러오지 못했어요. ${toUserError(error)}` });
    }
  }

  /**
   * REST `/api/profiles/sessions`를 쓸 수 있는지 판단한다. `profile`을 생략하면 서버가
   * 모든 프로필을 집계해 프로필 격리를 깨므로, 명시된 프로필이 있을 때만 사용한다.
   * 숨김 포함 조회는 REST에 대응 파라미터가 없어 WS 목록을 유지한다.
   */
  private useRestSessionList(includeHidden: boolean): boolean {
    return Boolean(this.summary.profileId) && !includeHidden && this.sessionListRestUnavailable !== this.gateway;
  }

  /** WS `session.list` — 숨김 포함 조회와 REST 라우트가 없는 구버전 서버의 폴백. */
  private async fetchWsSessionList(gateway: GatewayConnection, limit: number, includeHidden: boolean) {
    const payload = await gateway.request("session.list", {
      ...(this.summary.profileId ? { profile: this.summary.profileId } : {}), limit, include_hidden: includeHidden,
    });
    const sessions = parseGatewaySessionList(payload);
    // 압축 계보가 합쳐져 중복이 빠지기 전의 행 수로 서버가 limit을 채웠는지 판단한다.
    const returned = (payload as { sessions: unknown[] }).sessions.length;
    return { sessions, mayHaveMore: returned >= limit, serverCapped: false };
  }

  /**
   * 대화 슬라이스(cron·내부 출처 제외)와 cron 슬라이스를 따로 조회한다.
   * 혼합 최근 목록을 받아 화면에서 접으면 조회 한도 밖으로 밀려난 주제 대화가
   * 복구되지 않으므로, 출처 분리는 조회 경계에서 해야 한다.
   */
  private async fetchRestSessionSlices(gateway: GatewayConnection, profileId: string, limit: number) {
    const sliceLimit = Math.min(limit, SESSION_LIST_REST_MAX);
    const [conversations, runs] = await Promise.all([
      gateway.listSessionsRest(profileId, {
        excludeSources: [SESSION_LIST_CRON_SOURCE, ...SESSION_LIST_INTERNAL_SOURCES], limit: sliceLimit,
      }),
      gateway.listSessionsRest(profileId, { source: SESSION_LIST_CRON_SOURCE, limit: sliceLimit }),
    ]);
    const conv = parseProfilesSessionList(conversations);
    const cron = parseProfilesSessionList(runs);
    if (conv.errors.length || cron.errors.length) throw new Error("세션 목록의 일부를 읽지 못했어요.");
    const merged = new Map<string, SessionListItem>();
    for (const session of [...conv.sessions, ...cron.sessions]) merged.set(session.id, session);
    const sessions = [...merged.values()]
      .sort((a, b) => (b.lastActive ?? b.startedAt ?? 0) - (a.lastActive ?? a.startedAt ?? 0));
    const mayHaveMore = conv.total > conv.sessions.length || cron.total > cron.sessions.length;
    // 서버는 프로필당 500행까지만 과조회한다. 더 오래된 행은 이 경로로 얻을 수 없다.
    return { sessions, mayHaveMore, serverCapped: sliceLimit >= SESSION_LIST_REST_MAX && mayHaveMore };
  }

  /**
   * 목록 윈도우 밖으로 밀린 고정 세션을 정확한 ID 조회로 보강한다. 조회에 실패해도
   * 고정 항목을 지우지 않고, 404·410이면 missing 표시만 둔다. 보강 중 고정 해제된
   * 항목은 현재 목록 기준으로 다시 만들지 않는다.
   */
  private async hydratePinnedSessions(gateway: GatewayConnection, sessions: SessionListItem[]): Promise<void> {
    const generation = this.connectionGeneration;
    const resolved = this.resolvedConnection;
    const profileId = this.summary.profileId;
    if (!resolved || !profileId) return;
    const scope = connectionScope(resolved);
    const pins = this.settings.pinnedSessions?.[scope];
    if (!pins?.length) return;
    const listed = new Set(sessions.map((session) => session.id));
    const offList = pins.filter((pin) => !listed.has(pin.id));
    const updated = await Promise.all(offList.map(async (pin): Promise<SessionPin> => {
      try {
        const detail = await gateway.getSessionDetail(pin.id, profileId);
        const row = (detail && typeof detail === "object" ? detail : {}) as Record<string, unknown>;
        if (typeof row.profile === "string" && row.profile !== profileId) throw new Error("wrong pin profile");
        // 서버가 압축 계보를 해석해 최신 tip id를 돌려줄 수 있다 — 고정을 그 id로
        // 이전하지 않으면 목록의 새 id와 영구히 어긋나 같은 대화가 두 번 보인다.
        const resolvedId = typeof row.id === "string" && row.id.trim() ? row.id : pin.id;
        return { id: resolvedId, pinnedAt: pin.pinnedAt,
          ...(row.source === "cron" || pin.source === "cron" ? { source: "cron" as const } : {}),
          title: typeof row.title === "string" && row.title ? row.title : pin.title,
          preview: typeof row.preview === "string" && row.preview ? row.preview : pin.preview };
      } catch (error) {
        if (error instanceof GatewayAuthError && (error.status === 404 || error.status === 410)) {
          return { ...pin, missing: true };
        }
        return pin;
      }
    }));
    if (gateway !== this.gateway || generation !== this.connectionGeneration || this.summary.profileId !== profileId) return;
    // 이전된 id가 기존 고정과 겹치면 먼저 저장된 항목을 살리고 이전분을 버린다.
    const byOriginalId = new Map<string, SessionPin>();
    offList.forEach((pin, index) => byOriginalId.set(pin.id, updated[index]));
    const current = this.settings.pinnedSessions?.[scope];
    if (!current?.length) return;
    const merged: SessionPin[] = [];
    const seen = new Set<string>();
    for (const pin of current) {
      const hydrated = byOriginalId.get(pin.id) ?? pin;
      const next = sessions.some(row => row.id === hydrated.id && row.source === "cron")
        ? { ...hydrated, source: "cron" as const } : hydrated;
      if (next.source === "cron") this.cronProvenance.add(next.id);
      if (seen.has(next.id)) continue;
      seen.add(next.id);
      merged.push(next);
    }
    if (JSON.stringify(merged) === JSON.stringify(current)) return;
    this.settings = { ...this.settings,
      pinnedSessions: { ...this.settings.pinnedSessions, [scope]: merged } };
    await this.settingsStore.save(this.settings);
  }

  async sendMessage(text: string, image?: ImageAttachment | ImageAttachment[], sessionId?: string, file?: FileAttachment | FileAttachment[]): Promise<{ runId: string } | void> {
    this.requireModelChangeComplete();
    if (typeof text === "string" && text.trim().startsWith("/") && (!skillInvocation(text.trim()) || parseSessionCommand(text))) {
      throw new Error("채택한 명령은 입력창의 세션 명령 경로로 실행해주세요. 미완성 명령은 전송하지 않았어요.");
    }
    const images = image ? Array.isArray(image) ? image : [image] : [];
    const files = file ? Array.isArray(file) ? file : [file] : [];
    if (typeof text !== "string" || (!text.trim() && !images.length && !files.length)) return;
    if (images.length + files.length > MAX_ATTACHMENTS) throw new Error("첨부는 한 번에 10개까지 보낼 수 있어요.");
    // base64 payload 길이로 원본 크기를 추정한다(헤더와 패딩 제외). path-only 로컬 첨부는 파일을 읽지 않으므로 제외한다.
    const payloadBytes = (dataUrl: string) => {
      const payload = dataUrl.length - dataUrl.indexOf(",") - 1;
      return Math.floor(payload * 3 / 4) - (dataUrl.endsWith("==") ? 2 : dataUrl.endsWith("=") ? 1 : 0);
    };
    const totalBytes = [...images, ...files].reduce((sum, item) => sum + (item && typeof item.dataUrl === "string" ? payloadBytes(item.dataUrl) : 0), 0);
    if (totalBytes > MAX_ATTACHMENT_TOTAL_BYTES) throw new Error("첨부 합계는 74MB까지 보낼 수 있어요.");
    const attachments = images.map(prepareGatewayImage);
    const gatewayBefore = this.gateway;
    const generation = this.connectionGeneration;
    const selectedBefore = this.selected;
    text = text.trim() || (attachments.length ? "이 이미지에 무엇이 보이는지 알려주세요." : "이 파일을 확인해주세요.");
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    if (gatewayBefore && (gatewayBefore !== this.gateway || generation !== this.connectionGeneration
      || selectedBefore !== this.selected)) throw new Error("전송 준비 중 연결이나 세션이 바뀌었어요. 입력을 확인하고 다시 보내주세요.");
    const conversation = sessionId !== undefined ? this.findByStoredId(sessionId) : this.selected;
    if (sessionId !== undefined && conversation !== this.selected) throw new Error("선택한 세션이 바뀌었어요. 다시 보내주세요.");
    if (!conversation || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어요.");
    if (conversation.identity?.storedId) {
      await this.requireCronWritable(conversation.identity.storedId, this.gateway!, this.connectionGeneration);
      this.requireModelChangeComplete();
      if (this.selected !== conversation) throw new Error("전송 준비 중 세션이 바뀌었어요. 입력을 확인하고 다시 보내주세요.");
    }
    const filePayload = files.map((item) => prepareGatewayFile(item, this.summary.mode));
    // 실행 차단은 세션 단위다 — 대상 세션이 idle이면 다른 세션의 실행과 무관하게 제출한다.
    // 같은 세션의 중복 제출은 conversation.start()의 busy 가드가 막는다.
    const invocation = skillInvocation(text.trim());
    const gateway = this.gateway!;
    return conversation.startSubmission(text.trim(), invocation ? async (identity) => {
      const runId = conversation.runId;
      const skills = await this.listSkills();
      if (gateway !== this.gateway || this.summary.state !== "connected"
        || !conversation.identity || this.conversations.get(conversation.identity.liveId) !== conversation) {
        throw new Error("연결이 바뀌었어요. 다시 선택해주세요.");
      }
      if (conversation.runId !== runId) throw new Error("스킬 전송 준비를 중단했어요.");
      if (!skills.some((skill) => skill.name === invocation.name)) throw new Error("현재 서버 목록에 없는 스킬이에요. 목록에서 다시 선택해주세요.");
      return dispatchSkill((method, params) => gateway.request(method, params), identity.liveId, invocation);
    } : undefined, attachments.length ? attachments : undefined, filePayload.length ? filePayload : undefined);
  }

  async readSessionImage(path: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<string> {
    const gateway = this.gateway, conversation = this.selected;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && conversation && conversation === this.selected
      && this.summary.state === "connected" && target?.sessionId === this.summary.sessionId
      && target.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId
      && typeof path === "string" && conversation.hasImage(path);
    if (!current()) throw new Error("현재 대화의 이미지가 아니에요. 세션을 다시 확인해주세요.");
    let result: unknown;
    try { result = await gateway!.readImage(path); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 410) throw new Error("이미지 원본이 없거나 만료됐어요.");
        if (error.status === 401 || error.status === 403) throw new Error("이미지 원본을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 413) throw new Error("10MB를 넘는 이미지 원본은 표시할 수 없어요.");
      }
      throw new Error("서버에서 이미지 원본을 불러오지 못했어요.");
    }
    if (!current()) throw new Error("이미지를 읽는 동안 세션이 바뀌었어요.");
    const dataUrl = typeof result === "string" ? result : result && typeof result === "object" ? (result as { dataUrl?: unknown }).dataUrl : undefined;
    if (typeof dataUrl !== "string" || dataUrl.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64) throw new Error("이미지 원본 형식이나 크기를 확인하지 못했어요.");
    const mimeType = dataUrl.slice(5, dataUrl.indexOf(";"));
    if (!isSupportedImageType(mimeType)) throw new Error("지원하지 않는 이미지 원본 형식이에요.");
    const size = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64").length;
    prepareGatewayImage({ name: "원본", mimeType, dataUrl, size });
    return dataUrl;
  }

  async readSessionFile(path: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<SessionFilePreview> {
    const gateway = this.gateway, conversation = this.selected;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && conversation && conversation === this.selected
      && this.summary.state === "connected" && target?.sessionId === this.summary.sessionId
      && target.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId
      && typeof path === "string" && conversation.hasFile(path);
    if (!current()) throw new Error("현재 대화가 참조한 파일이 아니에요. 세션을 다시 확인해주세요.");
    let value: unknown;
    try { value = await gateway!.readFile(path); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 410) throw new Error("파일이 없거나 서버가 파일 미리보기를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("파일을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
        if (error.status === 413) throw new Error("이 파일은 서버의 텍스트 미리보기 크기 제한을 넘었어요.");
      }
      throw new Error("서버에서 파일 미리보기를 불러오지 못했어요.");
    }
    if (!current()) throw new Error("파일을 읽는 동안 세션이 바뀌었어요.");
    const result = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (result.binary !== true && result.binary !== false || typeof result.text !== "string" || result.text.length > 512 * 1024
      || typeof result.byteSize !== "number" || !Number.isSafeInteger(result.byteSize) || result.byteSize < 0
      || typeof result.truncated !== "boolean") throw new Error("파일 미리보기 응답 형식을 확인하지 못했어요.");
    // 바이너리는 decode된 text를 버리고 binary 표시만 돌려준다 — renderer가 "저장만 가능" 안내를 띄운다.
    return result.binary === true
      ? { text: "", byteSize: result.byteSize, truncated: result.truncated, binary: true }
      : { text: result.text, byteSize: result.byteSize, truncated: result.truncated };
  }

  /**
   * 현재 대화가 참조한 서버 파일을 사용자가 고른 로컬 경로에 명시적으로 저장한다.
   * 다운로드는 `/api/files/download`(서버의 민감경로·크기 검사)를 main에서 스트리밍하고,
   * 대상 경로는 OS 저장 대화상자가 반환한 값만 쓴다 — 자동 다운로드·무문의 덮어쓰기는 없다.
   */
  async saveSessionFile(path: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<SessionFileSaveResult> {
    const gateway = this.gateway, conversation = this.selected;
    const generation = this.connectionGeneration;
    const current = () => generation === this.connectionGeneration && gateway && gateway === this.gateway && conversation && conversation === this.selected
      && this.summary.state === "connected" && target?.sessionId === this.summary.sessionId
      && target.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId
      && typeof path === "string" && conversation.hasFile(path);
    if (!current()) throw new Error("현재 대화가 참조한 파일이 아니에요. 세션을 다시 확인해주세요.");
    if (!this.pickSavePath) throw new Error("파일 저장을 지원하지 않는 환경이에요.");
    const suggestedName = path.split(/[\\/]/).filter(Boolean).pop() || "download";
    const destination = await this.pickSavePath(suggestedName);
    if (!destination) return { saved: false };
    if (!current()) throw new Error("저장 위치를 고르는 동안 세션이 바뀌었어요.");
    let response: Response;
    try { response = await gateway!.downloadFile(path); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 410) throw new Error("파일이 없거나 서버에서 지워졌어요.");
        if (error.status === 401 || error.status === 403) throw new Error("파일을 저장할 권한이 없어요. Gateway 로그인이나 서버의 경로 제한을 확인해주세요.");
        if (error.status === 413) throw new Error("이 파일은 서버의 다운로드 크기 제한을 넘었어요.");
        if (error.status === 400) throw new Error("서버가 이 경로를 파일로 저장할 수 없다고 했어요.");
      }
      throw new Error("서버에서 파일을 내려받지 못했어요.");
    }
    if (!current()) {
      await response.body?.cancel().catch(() => {});
      throw new Error("파일을 내려받는 동안 세션이 바뀌었어요.");
    }
    if (!response.body) throw new Error("서버 응답에 파일 내용이 없어요.");
    const temporary = join(dirname(destination), `.hermes-download-${randomUUID()}.tmp`);
    let temporaryFile: FileHandle | undefined;
    try {
      temporaryFile = await open(temporary, "wx", 0o600);
      await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>),
        temporaryFile.createWriteStream());
      let destinationMode: number | undefined;
      try { destinationMode = (await stat(destination)).mode & 0o777; } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      // 스트리밍 중에는 비공개 권한을 유지하고, 완료 뒤 기존 대상의 접근 권한을 보존한다.
      if (destinationMode !== undefined) await chmod(temporary, destinationMode);
      if (!current()) throw new Error("파일을 내려받는 동안 세션이 바뀌었어요.");
      // Windows에서 잠긴 대상의 교체가 실패해도 원본을 지우는 fallback은 하지 않는다.
      await rename(temporary, destination);
    } catch {
      if (!temporaryFile) await response.body.cancel().catch(() => {});
      throw new Error("선택한 위치에 파일을 저장하지 못했어요.");
    } finally {
      await temporaryFile?.close().catch(() => {});
      // 배타 생성에 성공한 이번 임시 파일만 정리한다.
      if (temporaryFile) await rm(temporary, { force: true }).catch(() => {});
    }
    return { saved: true, path: destination };
  }

  async listSkills() {
    if (!this.gateway || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어요.");
    await this.ensureConnectionCurrent();
    const gateway = this.gateway;
    const conversation = this.selected;
    if (!gateway || !conversation || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어요.");
    const skills = await gatewaySkills((method, params) => gateway.request(method, params),
      this.settings.connection.mode === "remote" ? this.summary.profileId : undefined).catch((error) => {
      if (error instanceof GatewayRpcError && error.code === -32601) throw new Error("이 서버는 스킬 목록·프로필 조회를 지원하지 않아요. 서버의 Gateway 지원 버전을 확인해주세요.");
      throw error;
    });
    if (gateway !== this.gateway || conversation !== this.selected || this.summary.state !== "connected") throw new Error("연결이 바뀌었어요. 스킬 목록을 다시 열어주세요.");
    return skills;
  }

  async stopActiveRun(sessionId?: string): Promise<void> {
    const conversation = sessionId !== undefined ? this.findByStoredId(sessionId) : this.selected;
    if (!conversation) throw new Error("현재 실행이 없어요.");
    this.requireSessionEditable(conversation);
    await conversation.interrupt();
  }

  async steerActiveRun(input: string, sessionId?: string): Promise<SteerResult> {
    const conversation = sessionId !== undefined ? this.findByStoredId(sessionId) : this.selected;
    if (!conversation) throw new Error("현재 실행이 없어요.");
    if (conversation.identity?.storedId) {
      await this.requireCronWritable(conversation.identity.storedId, this.gateway!, this.connectionGeneration);
      if (this.findByStoredId(conversation.identity.storedId) !== conversation) throw new Error("연결이나 세션이 바뀌었어요. 다시 확인해주세요.");
    }
    if (input.trim().startsWith("/")) throw new Error("명령과 스킬은 현재 실행이 끝난 뒤 보내주세요. 입력은 그대로 남겨 뒀어요.");
    return conversation.steer(input);
  }

  toggleApprovalJob(action: ActionReference, jobIndex: number, selected: boolean): { selectedJobs: number[]; selectionVersion: number } {
    const conversation = this.requirePendingAction(action, "approval");
    const pending = conversation.getPendingActions().find((item) => item.actionId === action.actionId && item.kind === "approval");
    if (!pending?.jobs?.length) throw new Error("선택할 수 있는 예약 작업이 없어요.");
    if (pending.submission === "sending") throw new Error("승인 응답을 전송 중이라 선택을 바꿀 수 없어요.");
    if (pending.submission === "uncertain") throw new Error("응답 접수 여부를 확인하지 못해 선택을 바꿀 수 없어요. 다시 연결해서 확인해주세요.");
    if (typeof selected !== "boolean") throw new Error("유효하지 않은 선택 상태예요.");
    if (typeof jobIndex !== "number" || !Number.isSafeInteger(jobIndex) || !pending.jobs.some((job) => job.index === jobIndex)) {
      throw new Error("유효하지 않은 예약 작업이에요.");
    }
    const key = scheduleSelectionKey(action.sessionId, action.actionId);
    const current = this.currentScheduleSelectionEntry(action.sessionId, action.actionId, pending.jobs);
    const nextJobs = selected
      ? pending.jobs.map((job) => job.index).filter((idx) => idx === jobIndex || current.jobs.includes(idx))
      : current.jobs.filter((idx) => idx !== jobIndex);
    const unchanged = nextJobs.length === current.jobs.length && nextJobs.every((idx, pos) => idx === current.jobs[pos]);
    const version = unchanged && this.scheduleSelections.has(key) ? current.version : ++this.scheduleSelectionVersion;
    this.scheduleSelections.set(key, { jobs: nextJobs, version });
    this.broadcast({ type: "conversation.progress", sessionId: action.sessionId });
    return { selectedJobs: nextJobs, selectionVersion: version };
  }

  async resolveApproval(choice: ApprovalChoice, action: ActionReference, include?: number[]): Promise<void> {
    const conversation = this.requirePendingAction(action, "approval");
    const pending = conversation.getPendingActions().find((item) => item.actionId === action.actionId && item.kind === "approval");
    if (pending?.submission === "sending") throw new Error("응답을 전송 중이에요.");
    if (pending?.submission === "uncertain") throw new Error("응답 접수 여부가 불확실해요. 다시 연결해서 확인해주세요.");
    if (choice !== "deny" && pending?.jobs?.length) {
      const normalized = normalizeApprovalInclude(pending.jobs, choice, include);
      const expected = this.currentScheduleSelectionEntry(action.sessionId, action.actionId, pending.jobs).jobs;
      const matches = Boolean(normalized)
        && expected.length === normalized!.length
        && expected.every((index, pos) => index === normalized![pos]);
      if (!matches) {
        this.broadcast({ type: "conversation.progress", sessionId: action.sessionId });
        throw new Error("선택한 예약 작업이 변경됐어요. 최신 선택을 확인한 뒤 다시 눌러주세요.");
      }
    }
    const serverRequestId = conversation.getServerRequestId(action.actionId, "approval");
    const selKey = scheduleSelectionKey(action.sessionId, action.actionId);
    if (serverRequestId && this.scheduleSelections.has(selKey)) {
      this.heldServerRequestSelections.set(selKey, {
        sessionId: action.sessionId,
        actionId: action.actionId,
        serverRequestId,
      });
    }
    try {
      await conversation.respondApproval(action.actionId, choice, include);
    } catch (error) {
      this.heldServerRequestSelections.delete(selKey);
      throw error;
    }
    if (!serverRequestId) {
      this.scheduleSelections.delete(selKey);
    }
  }

  async resolveClarify(action: ActionReference, answers: Record<string, string>): Promise<void> {
    await this.requirePendingAction(action, "clarify").respondClarify(action.actionId, answers);
  }

  private requirePendingAction(action: ActionReference, kind: ActionReference["kind"]): GatewayConversation {
    const conversation = action && this.findByStoredId(action.sessionId);
    if (!conversation || action.generation !== this.connectionGeneration || action.kind !== kind
      || conversation.runId !== action.runId
      || !conversation.getPendingActions().some((pending) => pending.actionId === action.actionId && pending.kind === kind)) {
      throw new Error("현재 세션의 대기 요청이 아니에요. 현재 상태를 확인해주세요.");
    }
    this.requireSessionEditable(conversation);
    return conversation;
  }

  private async updateGatewayIdentity(conversation: GatewayConversation, identity: ConversationIdentity, generation: number): Promise<void> {
    // Never enqueue an old endpoint snapshot behind an in-flight settings change.
    // A same-target update still persists its latest identity after that save.
    if (this.settingsSaveTask) await this.settingsSaveTask.catch(() => undefined);
    if (generation !== this.connectionGeneration || this.quitting || this.deletingLiveId === identity.liveId) return;
    if (conversation === this.selected && identity.retain) {
      const connection = this.settings.connection;
      const target = this.resolvedConnection!;
      const sessionSource = this.isKnownCron(identity.storedId) ? "cron" as const : undefined;
      const persistenceKey = JSON.stringify([identity.storedId, target.profileId, target.baseUrl, target.localTargetId, sessionSource]);
      if (connection.sessionId !== identity.storedId || connection.sessionProfileId !== target.profileId
        || connection.sessionBaseUrl !== target.baseUrl || connection.sessionTargetId !== target.localTargetId || connection.sessionSource !== sessionSource
        || this.persistedSessionIdentity !== persistenceKey) {
        const savedIdentity = { sessionId: identity.storedId, sessionProfileId: target.profileId,
          sessionBaseUrl: target.baseUrl, sessionTargetId: target.localTargetId, sessionSource };
        await this.settingsStore.save({ ...this.settings, connection: { ...connection, ...savedIdentity } });
        if (generation !== this.connectionGeneration || this.quitting || this.deletingLiveId === identity.liveId) return;
        this.settings.connection = { ...this.settings.connection, ...savedIdentity };
        this.persistedSessionIdentity = persistenceKey;
      }
    }
    for (const [liveId, owned] of this.conversations) {
      if (owned === conversation && liveId !== identity.liveId) this.conversations.delete(liveId);
    }
    this.conversations.set(identity.liveId, conversation);
    // select commits identity/run/actions before session.ready publishes the new focus.
    if (!conversation.isOpening) this.publishIdentity(conversation, identity);
  }

  private publishIdentity(conversation: GatewayConversation, identity: ConversationIdentity): void {
    if (conversation !== this.selected) return;
    const model = typeof identity.info.model === "string" ? identity.info.model : undefined;
    const provider = typeof identity.info.provider === "string" ? identity.info.provider : undefined;
    const serverProfile = typeof identity.info.profile_name === "string" && identity.info.profile_name.trim()
      ? identity.info.profile_name.trim() : undefined;
    this.setSummary({ ...this.summary, sessionId: identity.storedId, serverProfile,
      usage: readGatewaySessionUsage(identity.info.usage),
      accountUsage: this.summary.sessionId === identity.storedId ? this.summary.accountUsage : undefined,
      model, modelSettings: this.projectModelSettings(conversation),
      modelOptions: model && this.summary.modelOptions ? { ...this.summary.modelOptions,
        ...(model ? { model } : {}), ...(provider ? { provider } : {}) } : undefined });
  }

  private modelState(conversation: GatewayConversation): SessionModelState {
    const liveId = conversation.identity!.liveId;
    let state = this.sessionModelState.get(conversation);
    if (!state || state.liveId !== liveId) { state = { liveId }; this.sessionModelState.set(conversation, state); }
    return state;
  }

  private projectModelSettings(conversation: GatewayConversation): HermesSessionModelSettings {
    const info = conversation.identity!.info, state = this.modelState(conversation);
    const word = (value: unknown) => typeof value === "string" && value.trim() ? value.trim().slice(0, 64) : undefined;
    return { configuredReasoning: state.configuredReasoning, configuredFast: state.configuredFast,
      reasoningPending: state.reasoningPending, speedPending: state.speedPending, modelPending: state.modelPending, error: state.error,
      reasoningEffort: state.reasoningPending || state.modelPending ? undefined : word(info.reasoning_effort),
      reasoningWire: state.reasoningPending || state.modelPending ? undefined : word(info.reasoning_effort_wire),
      serviceTier: state.speedPending || state.modelPending ? undefined : typeof info.service_tier === "string" ? info.service_tier.slice(0, 64) : undefined,
      fast: state.speedPending || state.modelPending ? undefined : typeof info.fast === "boolean" ? info.fast : undefined };
  }

  private captureModelSession(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">) {
    const gateway = this.gateway, conversation = this.selected, identity = conversation?.identity, generation = this.connectionGeneration;
    if (!gateway || !conversation || !identity || this.summary.state !== "connected" || !target
      || target.sessionId !== identity.storedId || target.baseUrl !== this.summary.baseUrl
      || target.profileId !== this.summary.profileId || target.generation !== generation) throw new Error("현재 연결과 세션의 옵션을 다시 확인해주세요.");
    const { liveId, storedId } = identity;
    return { gateway, conversation, identity, current: () => gateway === this.gateway && generation === this.connectionGeneration
      && conversation === this.selected && conversation.identity?.liveId === liveId && conversation.identity?.storedId === storedId
      && this.summary.state === "connected" };
  }

  private async readSessionModelSettings(capture: ReturnType<AgentController["captureModelSession"]>): Promise<void> {
    const { gateway, conversation, identity, current } = capture;
    const request = ++this.sessionOptionRequest;
    const state = this.modelState(conversation);
    try {
      const [reasoning, fast] = await Promise.all([
        gateway.request<{ value?: unknown }>("config.get", { session_id: identity.liveId, key: "reasoning" }),
        gateway.request<{ value?: unknown }>("config.get", { session_id: identity.liveId, key: "fast" }),
      ]);
      if (!current() || request !== this.sessionOptionRequest) throw new Error("옵션 조회 중 연결이나 선택이 바뀌었어요.");
      if (!REASONING_EFFORTS.includes(reasoning?.value as ReasoningEffort) || !FAST_MODES.includes(fast?.value as FastMode)) {
        throw new Error("서버의 세션 옵션 값을 확인하지 못했어요.");
      }
      state.configuredReasoning = reasoning.value as ReasoningEffort; state.configuredFast = fast.value as FastMode; state.error = undefined;
    } catch (error) {
      if (current() && request === this.sessionOptionRequest) {
        state.configuredReasoning = undefined; state.configuredFast = undefined;
        state.error = "세션 설정을 읽지 못했어요. 실제 실행값과 구분해서 확인해주세요.";
      }
      throw error;
    } finally { if (current() && request === this.sessionOptionRequest) this.publishIdentity(conversation, conversation.identity!); }
  }

  async refreshSessionModelSettings(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<void> {
    this.requireModelChangeComplete();
    await this.readSessionModelSettings(this.captureModelSession(target));
  }

  async refreshSessionProgress(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<void> {
    const { conversation } = this.captureModelSession(target);
    await conversation.refreshProgress();
  }

  async undoLastTurn(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<void> {
    this.requireSessionEditable();
    this.requireModelChangeComplete();
    const capture = this.captureModelSession(target);
    this.historyChanging = true; this.publishManagementState();
    try {
      await capture.conversation.undoLastTurn();
      if (!capture.current()) throw new Error("되돌리기 중 선택이 바뀌었어요. 원래 세션의 기록을 확인해주세요.");
      await this.refreshGatewaySessions();
    } finally { this.historyChanging = false; this.publishManagementState(); }
  }

  async compressSession(focusTopic: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<void> {
    this.requireSessionEditable();
    this.requireModelChangeComplete();
    const { conversation, gateway } = this.captureModelSession(target);
    await conversation.compressSession(focusTopic);
    if (gateway === this.gateway && this.summary.state === "connected") void this.refreshGatewaySessions().catch(() => undefined);
  }

  async executeSessionCommand(text: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<SessionCommandResult> {
    this.requireSessionEditable();
    if (typeof text !== "string") throw new Error("명령을 텍스트로 입력해주세요.");
    const command = parseSessionCommand(text);
    if (!command) throw new Error("이번에 채택한 세션 명령이 아니에요. 입력은 그대로 남겨 뒀어요.");
    this.requireModelChangeComplete();
    const capture = this.captureModelSession(target), { conversation, identity, current } = capture;
    if (conversation.busy || conversation.uncertain) throw new Error("현재 실행과 기록 확인이 끝난 뒤 명령을 보내주세요. 입력은 그대로 남겨 뒀어요.");
    const { name, arg } = command;
    if (name === "compress" || name === "compact") {
      await this.compressSession(arg, target);
      return {};
    }
    if (name === "reasoning" || name === "fast") {
      if (name === "fast" && arg === "status") {
        // v0.22.2 config.get fast는 auto/cold를 normal로 매핑한다.
        // 공식 _set_fast의 status 분기는 파일·세션 변경 없이 실제 tier를 읽는다.
        const result = await capture.gateway.request<{ key?: string; value?: string }>("config.set", {
          session_id: identity.liveId, key: "fast", value: "status", scope: "session",
        });
        if (!current() || result.key !== "fast" || !FAST_MODES.includes(result.value as FastMode)) throw new Error("현재 세션의 속도 상태를 확인하지 못했어요.");
        return { output: `fast: ${result.value} (서버 세션 상태·실제 요청 속도와 별개)` };
      }
      if (name === "reasoning" && !arg) {
        await this.readSessionModelSettings(capture);
        const state = this.modelState(conversation);
        return { output: `${name}: ${name === "reasoning" ? state.configuredReasoning : state.configuredFast} (세션 설정 조회·실제 실행 보고와 별개)` };
      }
      const accepted = await this.applySessionModelOption(name, arg || "toggle", target, false);
      return { output: `${name}: ${accepted} (세션 변경 접수·실제 적용은 별도 확인)${name === "fast" && ["auto", "cold"].includes(accepted)
        ? " · auto·cold는 설정 조회와 실행 보고가 다를 수 있어요. 각각 확인해주세요." : ""}` };
    }
    this.historyChanging = true; this.publishManagementState();
    try {
      const result = await conversation.executeHistoryCommand(name, arg);
      if (!current()) throw new Error("명령 처리 중 선택이 바뀌었어요. 원래 세션의 기록을 확인해주세요. 자동으로 명령을 반복하지 않았어요.");
      // 되감기와 공식 이력 확인은 이미 끝났다. 부가 목록 조회가 prefill/submit을 막으면 안 된다.
      void this.refreshGatewaySessions().catch(() => undefined);
      if (result.type === "prefill") return { prefill: result.message, output: result.notice };
      if (result.type === "exec") return { output: result.output };
      // 공식 /retry가 되감고 돌려준 입력만 한 번 제출한다. 자체 undo+resend나 dispatch fallback은 없다.
      const receipt = conversation.startSubmission(result.message);
      return { receipt: { ...receipt, text: result.message }, output: result.notice };
    } finally { this.historyChanging = false; this.publishManagementState(); }
  }

  async regenerateLastReply(rowId: number, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<{ runId: string } | void> {
    this.requireSessionEditable();
    this.requireModelChangeComplete();
    const capture = this.captureModelSession(target);
    if (!Number.isSafeInteger(rowId) || rowId <= 0) throw new Error("서버 기록의 마지막 답변을 다시 선택해주세요.");
    this.historyChanging = true; this.publishManagementState();
    try {
      const prepared = await capture.conversation.prepareLastReply(rowId);
      if (!capture.current()) throw new Error("마지막 답변을 확인하는 동안 세션이 바뀌었어요.");
      if (!this.confirmRegenerate) throw new Error("재생성 확인 창을 열지 못했어요. 원본 기록을 유지했어요.");
      if (!await this.confirmRegenerate()) return;
      if (!capture.current()) throw new Error("확인하는 동안 연결이나 세션이 바뀌었어요. 원본 기록을 유지했어요.");
      return await capture.conversation.regenerateLastReply(prepared);
    } catch (error) {
      if (error instanceof GatewayRpcError && error.code === 4018 && capture.current()) {
        // Desktop의 명시적 stale 거절만 resync한다. 바뀐 대상은 새 확인을 받아야 하므로 자동 재제출하지 않는다.
        await capture.conversation.refreshHistory().catch(() => undefined);
        throw new Error("서버에서 재생성 대상이 바뀌었어요. 최신 기록을 확인하고 마지막 답변을 다시 선택해주세요. 자동으로 재전송하지 않았어요.");
      }
      throw error;
    } finally { this.historyChanging = false; this.publishManagementState(); }
  }

  async setSessionModelOption(key: SessionOptionKey, value: string,
    target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<void> {
    this.requireSessionEditable();
    this.requireModelChangeComplete();
    const capture = this.captureModelSession(target), { gateway, conversation, identity, current } = capture;
    if (conversation.busy || conversation.uncertain) throw new Error("실행 상태를 확인한 뒤 세션 옵션을 바꿔주세요.");
    if (this.modelState(conversation).modelPending) throw new Error("예약한 모델이 적용된 뒤 세션 옵션을 바꿔주세요.");
    const caps = currentModelOption(this.summary.modelOptions, this.summary.model, this.summary.modelOptions?.provider)?.capabilities;
    if (key === "reasoning") {
      if (!offeredReasoningEfforts(caps).includes(value as ReasoningEffort)) throw new Error("이 모델이 지원하는 추론 강도를 선택해주세요.");
    } else if (key === "fast") {
      if (!["normal", "fast", "ultrafast"].includes(value) || (value === "fast" && caps?.fast !== true)
        || (value === "ultrafast" && caps?.ultrafast !== true)) throw new Error("이 모델이 지원하는 속도를 선택해주세요.");
    } else throw new Error("이 세션에서는 추론 강도와 속도만 바꿀 수 있어요.");
    await this.applySessionModelOption(key, value, target, true);
  }

  private async applySessionModelOption(key: SessionOptionKey, value: string,
    target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">, exactValue: boolean): Promise<string> {
    this.requireModelChangeComplete();
    const capture = this.captureModelSession(target), { gateway, conversation, identity, current } = capture;
    if (conversation.busy || conversation.uncertain) throw new Error("실행 상태를 확인한 뒤 세션 옵션을 바꿔주세요.");
    if (this.modelState(conversation).modelPending) throw new Error("예약한 모델이 적용된 뒤 세션 옵션을 바꿔주세요.");
    ++this.sessionOptionRequest;
    const state = this.modelState(conversation);
    const previous = { ...state };
    this.modelChanging = true; this.publishManagementState();
    if (key === "reasoning") { state.reasoningPending = true; state.requestedReasoning = value as ReasoningEffort; }
    else { state.speedPending = true; state.requestedFast = FAST_MODES.includes(value as FastMode) ? value as FastMode : undefined; }
    state.error = undefined; this.publishIdentity(conversation, identity);
    let setAcknowledged = false;
    try {
      const result = gateway.wireMode === "canonical" && key === "reasoning"
        ? await canonicalMutate(this.canonicalContext(gateway), gateway.request.bind(gateway), { profile: this.summary.profileId, sessionId: identity.storedId, operation: "reasoning", payload: { effort: value }, withGeneration: true, retryOnFence: true }).then((res) => ({ ...res, key, value: typeof res.effort === "string" ? res.effort : undefined }))
        : await gateway.request<{ key?: string; value?: string }>("config.set", {
        session_id: identity.liveId, key, value, scope: "session",
      });
      setAcknowledged = true;
      const accepted = key === "reasoning" ? REASONING_EFFORTS.includes(result.value as ReasoningEffort) : FAST_MODES.includes(result.value as FastMode);
      if (result.key !== key || !accepted || (exactValue && result.value !== value)) throw new Error("서버의 세션 옵션 변경 결과를 확인하지 못했어요.");
      if (!current()) {
        if (!exactValue) return result.value!;
        throw new Error("옵션 변경 중 연결이나 선택이 바뀌었어요. 현재 세션에서 다시 확인해주세요.");
      }
      if (key === "fast") {
        state.requestedFast = result.value as FastMode;
        if (state.speedReport !== previous.speedReport && fastReportMatches(state.requestedFast, state.speedReport)) state.speedPending = false;
      }
      if (!exactValue) {
        if (key === "reasoning") state.configuredReasoning = undefined; else state.configuredFast = undefined;
        this.publishIdentity(conversation, identity);
        void this.readSessionModelSettings(capture).catch(() => undefined);
        return result.value!;
      }
      await this.readSessionModelSettings(capture);
      return result.value!;
    } catch (error) {
      if (current()) {
        const rejected = !setAcknowledged && error instanceof GatewayRpcError && typeof error.code === "number"
          && [-32601, -32602, 4001, 4002, 4009].includes(error.code);
        if (rejected) {
          if (key === "reasoning") {
            state.requestedReasoning = previous.requestedReasoning;
            state.reasoningPending = previous.reasoningPending && !(state.reasoningReport !== previous.reasoningReport
              && state.reasoningReport?.effort === previous.requestedReasoning);
          } else {
            state.requestedFast = previous.requestedFast;
            state.speedPending = previous.speedPending && !(previous.requestedFast && state.speedReport !== previous.speedReport
              && fastReportMatches(previous.requestedFast, state.speedReport));
          }
        }
        state.configuredReasoning = key === "reasoning" && !rejected ? undefined : previous.configuredReasoning;
        state.configuredFast = key === "fast" && !rejected ? undefined : previous.configuredFast;
        state.error = "변경 결과를 확인하지 못했어요. 자동으로 재전송하지 않았어요. 세션 설정을 새로고침해주세요.";
        this.publishIdentity(conversation, conversation.identity!);
      }
      throw error;
    } finally { this.modelChanging = false; this.publishManagementState(); }
  }

  private requireModelChangeComplete(): void {
    this.management.requireNoPendingChange();
  }

  private coreOperationBlockReason(): string | undefined {
    if (this.historyChanging) return "대화 기록 변경이 끝난 뒤 다시 시도해주세요.";
    if (this.settingsSaving) return "설정 저장이 끝난 뒤 다시 시도해주세요.";
    if (this.sessionDeleting) return "세션 삭제가 끝난 뒤 다시 시도해주세요.";
    if (this.visibilityChanging) return "숨김 상태 변경이 끝난 뒤 다시 시도해주세요.";
    if (this.modelChanging) return "모델 변경이 끝난 뒤 다시 시도해주세요.";
    return undefined;
  }

  async refreshAccountUsage(): Promise<void> {
    await this.ensureConnectionCurrent();
    const gateway = this.gateway;
    const identity = this.selected?.identity;
    if (!gateway || !identity || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어요.");
    let accountUsage;
    try { accountUsage = readGatewayAccountUsage(await gateway.request("usage.bars")); }
    catch (error) { accountUsage = { state: error instanceof GatewayRpcError && error.code === -32601 ? "unavailable" as const : "error" as const }; }
    if (this.gateway !== gateway || this.selected?.identity?.liveId !== identity.liveId
      || this.summary.state !== "connected") return;
    this.setSummary({ ...this.summary, accountUsage });
  }

  async refreshModels(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void> {
    if (this.summary.state !== "connected" || target?.sessionId !== this.summary.sessionId
      || target.baseUrl !== this.summary.baseUrl || target.profileId !== this.summary.profileId) {
      throw new Error("현재 연결과 세션을 확인한 뒤 모델 목록을 다시 불러와주세요.");
    }
    await this.refreshGatewayModels();
  }

  private async refreshGatewayModels(): Promise<void> {
    const gateway = this.gateway;
    const generation = this.connectionGeneration;
    const identity = this.selected?.identity;
    if (!gateway || !identity) return;
    const request = ++this.modelOptionsRequest;
    try {
      const payload = await gateway.request("model.options", { session_id: identity.liveId, explicit_only: true });
      if (request !== this.modelOptionsRequest || generation !== this.connectionGeneration || this.gateway !== gateway
        || this.selected?.identity?.liveId !== identity.liveId || this.summary.state !== "connected") return;
      const catalog = parseHermesModelOptions(payload);
      // A newly created session can own an override before its agent is built.
      // The catalog's profile default must not overwrite that live selection.
      const info = this.selected.identity.info;
      if (typeof info.model === "string" && info.model) catalog.model = info.model;
      if (typeof info.provider === "string" && info.provider) catalog.provider = info.provider;
      this.capabilities = { ...this.capabilities, features: { ...this.capabilities?.features, model_options: true } };
      this.setSummary({ ...this.summary, model: catalog.model, modelOptions: catalog, modelOptionsError: undefined, capabilities: this.capabilities });
    } catch (error) {
      if (request !== this.modelOptionsRequest || generation !== this.connectionGeneration || this.gateway !== gateway
        || this.selected?.identity?.liveId !== identity.liveId || this.summary.state !== "connected") return;
      const unsupported = error instanceof GatewayRpcError && error.code === -32601;
      if (unsupported) {
        this.capabilities = { ...this.capabilities, features: { ...this.capabilities?.features, model_options: false } };
      }
      const message = unsupported ? "이 Hermes 버전은 모델 목록 조회를 지원하지 않아요."
        : "모델 목록을 불러오지 못했어요. 연결 상태를 확인하고 다시 시도해주세요.";
      this.setSummary({ ...this.summary, modelOptions: undefined, modelOptionsError: message, capabilities: this.capabilities });
      this.broadcast({ type: "diagnostic", message });
    }
  }

  async selectModel(value: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId" | "generation">): Promise<void> {
    this.requireSessionEditable();
    this.requireModelChangeComplete();
    this.modelChanging = true; this.publishManagementState();
    try {
      await this.ensureConnectionCurrent();
      const gateway = this.gateway;
      const conversation = this.selected;
      const identity = conversation?.identity;
      const generation = this.connectionGeneration;
      if (!gateway || !identity || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어요.");
      if (!target || target.sessionId !== identity.storedId || target.baseUrl !== this.summary.baseUrl
        || target.profileId !== this.summary.profileId || (target.generation !== undefined && target.generation !== generation)) throw new Error("선택한 연결이나 세션이 바뀌었어요. 현재 모델을 다시 확인해주세요.");
      if (conversation.busy || conversation.uncertain) throw new Error("실행 상태를 확인한 뒤 모델을 바꿔주세요.");
      const choice = typeof value === "string" ? parseModelChoice(value) : undefined;
      if (!choice?.provider || !this.summary.modelOptions?.models.some((row) => row.id === choice.id && row.provider === choice.provider)
        || [choice.id, choice.provider].some((part) => /^-/.test(part) || /[\s"'\\]/.test(part))) {
        throw new Error("현재 서버 목록에 있는 모델을 선택해주세요.");
      }
      const { liveId, storedId } = identity;
      const oldModel = identity.info.model, oldProvider = identity.info.provider;
      const confirmationTarget = JSON.stringify([choice.id, choice.provider]);
      const current = () => this.gateway === gateway && generation === this.connectionGeneration && this.selected === conversation
        && conversation.identity?.liveId === liveId && conversation.identity?.storedId === storedId && this.summary.state === "connected";
      const requestSwitch = async (confirmed = false): Promise<{ value?: string; scope?: string; deferred?: boolean; confirm_required?: boolean; confirm_message?: string }> => {
        if (gateway.wireMode !== "canonical") return gateway.request("config.set", { session_id: liveId, key: "model", value: `${choice.id} --provider ${choice.provider} --session`, ...(confirmed ? { confirm_expensive_model: true } : {}) });
        const confirm = confirmed ? this.modelConfirmations.consume(this.summary.profileId, storedId) : undefined;
        let res: Record<string, unknown>;
        try {
          res = await canonicalMutate(this.canonicalContext(gateway), gateway.request.bind(gateway), { profile: this.summary.profileId, sessionId: storedId, operation: "model", payload: { model: choice.id, provider: choice.provider, ...(confirm ? { confirm } : {}) }, withGeneration: true, retryOnFence: true });
        } catch (error) {
          const refusal = error instanceof GatewayRpcError ? parseCanonicalRefusal(error.code, error.data) : undefined;
          if (refusal?.reason === "provider_reauth_required") {
            throw new Error("선택한 제공자의 인증이 만료됐어요. 계정·인증 설정에서 다시 로그인한 뒤 모델을 선택해주세요.");
          }
          if (refusal?.reason === "model_resolution_failed") {
            throw new Error("선택한 모델을 지금 연결에서 사용할 수 없어요. 모델 목록을 새로고침한 뒤 다시 선택해주세요.");
          }
          if (!(error instanceof GatewayRpcError) || refusal?.reason !== "confirmation_required") throw error;
          res = { ...(error.data as Record<string, unknown>), status: "confirmation_required" };
        }
        if (res.status === "confirmation_required") {
          if (typeof res.confirm !== "string") throw new Error("모델 확인 정보를 받지 못했어요. 다시 선택해주세요.");
          this.modelConfirmations.set(this.summary.profileId, storedId, res.confirm, confirmationTarget);
          return { confirm_required: true, confirm_message: "서버에서 추가 확인이 필요한 모델이에요." };
        }
        return { value: typeof res.model === "string" ? res.model : choice.id, scope: "session", deferred: res.status === "deferred" };
      };
      const pendingConfirmation = gateway.wireMode === "canonical" && this.modelConfirmations.has(this.summary.profileId, storedId, confirmationTarget);
      // Without a confirmation prompt a stored token is never sent: the server simply asks again.
      let result = pendingConfirmation && this.confirmModelSwitch ? { confirm_required: true } : await requestSwitch();
      if (!current()) throw new Error("연결이 바뀌었어요. 현재 세션 모델을 다시 확인해주세요.");
      if (result.confirm_required) {
        if (!this.confirmModelSwitch) {
          this.modelConfirmations.consume(this.summary.profileId, storedId);
          throw new Error(result.confirm_message || "서버에서 추가 확인이 필요한 모델이에요.");
        }
        const accepted = await this.confirmModelSwitch(result.confirm_message || "서버에서 추가 확인이 필요한 모델이에요.", choice.id);
        if (!current() || conversation.identity!.info.model !== oldModel || conversation.identity!.info.provider !== oldProvider) {
          throw new Error("확인하는 동안 세션이나 모델이 바뀌었어요. 다시 선택해주세요.");
        }
        if (!accepted) { this.modelConfirmations.consume(this.summary.profileId, storedId); return; }
        result = await requestSwitch(true);
        if (!current()) throw new Error("연결이 바뀌었어요. 현재 세션 모델을 다시 확인해주세요.");
        if (result.confirm_required) throw new Error(result.confirm_message || "서버가 다시 확인을 요구해서 모델을 변경하지 않았어요.");
      }
      if (!result.value || result.scope !== "session") throw new Error("세션 모델 변경 결과를 확인하지 못했어요.");
      const state = this.modelState(conversation);
      state.error = undefined;
      state.reasoningPending = false; state.requestedReasoning = undefined;
      state.speedPending = false; state.requestedFast = undefined;
      state.configuredReasoning = undefined; state.configuredFast = undefined;
      if (result.deferred) {
        state.modelPending = { id: result.value, provider: choice.provider };
        this.publishIdentity(conversation, conversation.identity!);
        return;
      }
      state.modelPending = undefined;
      const reported = conversation.identity!.info;
      const matchingReport = reported.model === result.value
        && currentModelOption(this.summary.modelOptions, result.value, String(reported.provider ?? ""))?.provider === choice.provider;
      conversation.identity!.info = { ...reported, ...(!matchingReport ? { reasoning_effort: "", reasoning_effort_wire: "", service_tier: "", fast: undefined } : {}),
        model: result.value, provider: choice.provider };
      await this.updateGatewayIdentity(conversation, conversation.identity!, this.connectionGeneration);
      await this.refreshGatewayModels();
    } finally { this.modelChanging = false; this.publishManagementState(); }
  }

  persistWindowState(role: PersistedWindowRole, bounds: WindowBounds): Promise<void> {
    if (role === "character") {
      this.settings.windowBounds = bounds;
    } else if (role === "pet") {
      this.settings.petWindowBounds = bounds;
    } else {
      this.settings.activityWindowBounds = bounds;
    }
    return this.settingsStore.saveWindowBounds(role, bounds);
  }

  setClickThrough(enabled: boolean): Promise<void> {
    if (this.settingsSaving) return Promise.reject(new Error("설정 저장이 끝난 뒤 다시 시도해주세요."));
    return this.enqueueSettingsMutation(async () => {
      const next = structuredClone(this.settings);
      next.clickThrough = enabled;
      await this.settingsStore.save(next);
      this.settings.clickThrough = enabled;
      this.broadcast({ type: "settings.changed" });
    });
  }

  setAlwaysOnTop(enabled: boolean): Promise<void> {
    if (this.settingsSaving) return Promise.reject(new Error("설정 저장이 끝난 뒤 다시 시도해주세요."));
    return this.enqueueSettingsMutation(async () => {
      const next = structuredClone(this.settings);
      next.alwaysOnTop = enabled;
      await this.settingsStore.save(next);
      this.settings.alwaysOnTop = enabled;
      this.broadcast({ type: "settings.changed" });
    });
  }

  setCompanionDetached(detached: boolean): Promise<void> {
    if (this.settingsSaving) return Promise.reject(new Error("설정 저장이 끝난 뒤 다시 시도해주세요."));
    return this.enqueueSettingsMutation(async () => {
      const next = structuredClone(this.settings);
      next.companionDetached = detached;
      await this.settingsStore.save(next);
      this.settings.companionDetached = detached;
      this.broadcast({ type: "settings.changed" });
    });
  }

  /** 이 프로세스가 소유한 live 세션의 실제 답변 run 목록. 압축에는 가짜 run을 만들지 않는다. */
  getActiveRuns(): ActiveRun[] {
    return this.activeRuns();
  }

  getActiveWorkSessionIds(): string[] {
    const ids = new Set(this.activeRuns().map(run => run.sessionId));
    for (const conversation of this.ownedConversations) {
      const compression = conversation.getCompressionResume();
      if (compression) ids.add(compression.storedId);
    }
    if (this.resolvedConnection && this.resumeSnapshot?.scope === connectionScope(this.resolvedConnection)) {
      for (const entry of this.resumeSnapshot.sessions) if (entry.compression) ids.add(entry.storedId);
    }
    return [...ids];
  }

  async prepareForQuit(): Promise<void> {
    this.quitting = true;
    this.capabilities = undefined;
    try {
      await this.disconnect();
    } catch (error) {
      this.quitting = false;
      throw error;
    }
  }

  flushSettings(): Promise<void> {
    return this.settingsStore.flush();
  }

  private async saveSettingsWithCloseBehavior(closeBehavior?: StoredSettings["closeBehavior"]): Promise<void> {
    const normalized = closeBehavior === undefined
      ? this.settings.closeBehavior
      : normalizeCloseBehavior(closeBehavior);
    await this.settingsStore.save({ ...this.settings, closeBehavior: normalized });
    this.settings.closeBehavior = normalized;
  }

  private resolveConnection(): ResolvedConnection & { localTarget?: LocalGatewayTarget } {
    if (this.settings.connection.mode === "remote") {
      if (this.settings.connection.transport !== "gateway") throw new Error("기존 원격 주소의 연결 방식을 확인해야 해요. 연결 설정에서 Gateway 주소를 입력하고 저장해주세요. 기존 API key는 사용하지 않아요.");
      return { baseUrl: gatewayBaseUrl(this.settings.connection.baseUrl),
        profileId: this.settings.connection.profileId, source: "remote" };
    }
    const localTarget = resolveLocalGatewayTarget(this.settings.connection, this.profileResolver);
    return { baseUrl: this.resolvedConnection?.localTargetId === localTarget.targetId
      ? this.resolvedConnection.baseUrl : "", profileId: localTarget.profileId, source: localTarget.source,
      localTargetId: localTarget.targetId, localTarget };
  }

  private tryResolveConnection(): ResolvedConnection | undefined {
    try {
      const resolved = this.resolveConnection();
      this.resolvedConnection = resolved;
      return resolved;
    } catch {
      return this.resolvedConnection;
    }
  }

  private buildSummary(
    state: ConnectionSummary["state"],
    resolved?: ResolvedConnection,
  ): ConnectionSummary {
    return {
      state,
      baseUrl: resolved?.baseUrl ?? this.settings.connection.baseUrl,
      localTargetId: resolved?.localTargetId,
      mode: this.settings.connection.mode,
      routing: this.settings.connection.routing,
      profileId: resolved?.profileId ?? this.settings.connection.profileId,
      profileSource: resolved?.source,
    };
  }

  private isSameConnection(resolved: ResolvedConnection): boolean {
    if (resolved.localTargetId || this.resolvedConnection?.localTargetId) {
      return Boolean(resolved.localTargetId && resolved.localTargetId === this.resolvedConnection?.localTargetId);
    }
    return this.resolvedConnection?.baseUrl === resolved.baseUrl &&
      this.resolvedConnection?.profileId === resolved.profileId;
  }

  private async ensureConnectionCurrent(): Promise<void> {
    const resolved = this.resolveConnection();
    if (this.gateway && this.summary.state === "connected" && this.isSameConnection(resolved)) {
      return;
    }
    if (this.hasActiveRun() || (!this.isSameConnection(resolved) && this.getActiveWorkSessionIds().length > 0)) {
      throw new Error("실행·압축 결과 확인 중에는 활성 프로필을 바꿀 수 없어요.");
    }
    await this.connect();
  }

  private setSummary(summary: ConnectionSummary): void {
    this.summary = summary;
    this.broadcast({ type: "connection.changed", ...this.getConnectionSummary() });
  }

  private createConversation(
    gateway: GatewayConnection,
    generation: number,
    target: ResolvedConnection,
    pendingImages: Map<string, string[] | undefined>,
  ): GatewayConversation {
    const conversation = new GatewayConversation(
      (method, params, timeoutMs) => timeoutMs === undefined ? gateway.request(method, params) : gateway.request(method, params, timeoutMs),
      (event) => {
        if (generation !== this.connectionGeneration) return;
        this.handleConversationEvent(conversation, event);
      },
      (identity, predecessor) => {
        // Carry provenance synchronously, before identity persistence can await.
        if (generation === this.connectionGeneration && predecessor && predecessor !== identity.storedId
          && this.isKnownCron(predecessor)) {
          const revision = ++this.cronAuthorityRequest;
          this.cronProvenance.add(identity.storedId);
          this.cronAuthorityRevision.set(predecessor, revision);
          this.cronAuthorityRevision.set(identity.storedId, revision);
          this.cronReadOnly.set(identity.storedId, this.cronReadOnly.get(predecessor) ?? true);
        }
        return this.updateGatewayIdentity(conversation, identity, generation);
      },
      target.profileId,
      pendingImages,
      (liveId) => {
        for (const other of this.conversations.values()) {
          if (other !== conversation && other.identity?.liveId === liveId) return true;
        }
        return false;
      },
      () => ++this.actionSequence,
      (id, sessionId, result) => gateway.respondToServerRequest(id, sessionId, result),
      async (identity) => {
        const { liveId, storedId } = identity;
        await this.requireCronWritable(storedId, gateway, generation);
        if (gateway !== this.gateway || generation !== this.connectionGeneration
          || this.summary.state !== "connected" || conversation.identity?.liveId !== liveId
          || conversation.identity?.storedId !== storedId) throw new Error("전송 준비 중 연결이나 세션이 바뀌었어요.");
      },
      this.canonicalContext(gateway),
    );
    this.ownedConversations.add(conversation);
    return conversation;
  }

  private canonicalContext(gateway: GatewayConnection): DesktopCanonicalContext {
    return { wireMode: () => gateway.wireMode, fences: this.canonicalFences, ensureExplicitAttachments: () => gateway.ensureExplicitAttachments(), readImage: (path) => gateway.readImage(path) };
  }

  private reconcileHeldServerRequestSelections(storedId: string, conversation: GatewayConversation): void {
    const openIds = new Set(
      conversation.getPendingActions()
        .filter((item) => item.kind === "approval")
        .map((item) => item.actionId),
    );
    for (const [selKey, held] of this.heldServerRequestSelections) {
      if (held.sessionId !== storedId) continue;
      this.heldServerRequestSelections.delete(selKey);
      if (!openIds.has(held.actionId)) {
        this.scheduleSelections.delete(selKey);
      }
    }
  }

  /** 세션 이벤트를 소유 conversation으로 보낸다. open 진행 중이면 버퍼에 쌓인다. */
  private routeGatewayEvent(event: GatewayEvent): void {
    if (!event.session_id && (event.type === "notification.show" || event.type === "notification.clear")) {
      const payload = event.payload && typeof event.payload === "object" ? event.payload as Record<string, unknown> : {};
      const id = typeof payload.key === "string" && payload.key ? payload.key : typeof payload.id === "string" && payload.id ? payload.id : randomUUID();
      this.gatewayNotices = { generation: this.connectionGeneration, items: updateNotices(
        this.gatewayNotices.generation === this.connectionGeneration ? this.gatewayNotices.items : [], event.type, payload, id) };
      this.broadcast({ type: "conversation.progress" });
      return;
    }
    const payload = event.payload && typeof event.payload === "object" ? event.payload as Record<string, unknown> : undefined;
    const payloadSessionId = typeof payload?.session_id === "string" ? payload.session_id : "";
    const payloadStoredId = typeof payload?.stored_session_id === "string" ? payload.stored_session_id : "";
    const direct = (event.session_id ? this.conversations.get(event.session_id) : undefined)
      ?? (event.type === "approval.cancelled"
        ? ((payloadSessionId ? this.conversations.get(payloadSessionId) : undefined)
          ?? (payloadStoredId ? this.findByStoredId(payloadStoredId) : undefined))
        : undefined);
    if (event.type === "request.cancel" && payload?.method === "approval" && typeof payload.id === "string") {
      for (const [selKey, held] of this.heldServerRequestSelections) {
        if (held.serverRequestId !== payload.id) continue;
        this.heldServerRequestSelections.delete(selKey);
        this.scheduleSelections.delete(selKey);
      }
    } else if (event.type === "approval.expire" && direct?.identity?.storedId && typeof payload?.request_id === "string") {
      const selKey = scheduleSelectionKey(direct.identity.storedId, payload.request_id);
      this.heldServerRequestSelections.delete(selKey);
      this.scheduleSelections.delete(selKey);
    } else if (event.type === "approval.cancelled" && Array.isArray(payload?.request_ids)) {
      const targetStoredId = direct?.identity?.storedId || payloadStoredId;
      if (targetStoredId) {
        for (const id of payload.request_ids) {
          if (typeof id !== "string" || !id) continue;
          const selKey = scheduleSelectionKey(targetStoredId, id);
          this.heldServerRequestSelections.delete(selKey);
          this.scheduleSelections.delete(selKey);
        }
      }
    }
    if (this.gateway?.wireMode === "canonical" && event.type === "session.updated" && payload?.operation === "model"
      && payload.status === "confirmation_required" && typeof payload.confirm === "string" && direct?.identity
      && payload.payload && typeof payload.payload === "object") {
      const target = payload.payload as Record<string, unknown>;
      if (typeof target.model === "string" && typeof target.provider === "string")
        this.modelConfirmations.set(this.summary.profileId, direct.identity.storedId, payload.confirm, JSON.stringify([target.model, target.provider]));
    }
    const state = direct && this.sessionModelState.get(direct);
    if (state && direct.identity?.liveId === state.liveId) {
      const payload = event.payload as Record<string, unknown> | undefined;
      if (event.type === "session.info" && payload) {
        if (typeof payload.reasoning_effort === "string") state.reasoningReport = { effort: payload.reasoning_effort };
        if (typeof payload.service_tier === "string" && typeof payload.fast === "boolean") state.speedReport = { tier: payload.service_tier, fast: payload.fast };
        if (state.reasoningPending && state.requestedReasoning && payload.reasoning_effort === state.requestedReasoning) state.reasoningPending = false;
        if (state.speedPending && state.requestedFast && typeof payload.service_tier === "string" && typeof payload.fast === "boolean") {
          if (fastReportMatches(state.requestedFast, state.speedReport)) state.speedPending = false;
        }
      }
      if (event.type === "message.start" && state.modelPending && direct.identity.info.model === state.modelPending.id
        && currentModelOption(this.summary.modelOptions, state.modelPending.id, String(direct.identity.info.provider ?? ""))?.provider === state.modelPending.provider) {
        state.modelPending = undefined;
      }
    }
    direct?.event(event);
    if (direct?.identity && event.type === "message.start") this.publishIdentity(direct, direct.identity);
    for (const conversation of this.ownedConversations) {
      if (conversation !== direct && conversation.isOpening) conversation.event(event);
    }
  }

  private handleConversationEvent(conversation: GatewayConversation, event: HarnessEvent): void {
    const storedId = conversation.identity?.storedId;
    const stamped = storedId !== undefined && event.sessionId === undefined
      ? ({ ...event, sessionId: storedId } as HarnessEvent)
      : event;
    if (event.type === "action.resolved" && event.actionId && storedId) {
      const selKey = scheduleSelectionKey(storedId, event.actionId);
      if (!this.heldServerRequestSelections.has(selKey)) {
        this.scheduleSelections.delete(selKey);
      }
    }
    if (storedId && (event.type === "run.completed" || event.type === "run.failed" || event.type === "run.cancelled")) {
      const prefix = `${storedId}\0`;
      for (const key of this.scheduleSelections.keys()) {
        if (key.startsWith(prefix)) this.scheduleSelections.delete(key);
      }
      for (const key of this.heldServerRequestSelections.keys()) {
        if (key.startsWith(prefix)) this.heldServerRequestSelections.delete(key);
      }
    }
    if (event.type === "session.ready" && conversation.identity) {
      this.reconcileHeldServerRequestSelections(conversation.identity.storedId, conversation);
      this.publishIdentity(conversation, conversation.identity);
    }
    this.syncSessionRuntimeFlags();
    this.broadcast(stamped);
    if (["run.completed", "run.failed", "run.cancelled"].includes(event.type)) void this.refreshGatewaySessions();
  }

  /**
   * 세션 재개를 시도한다. disconnect-interrupt가 정착 중이면(4009) 짧게 재시도하고,
   * 대상을 못 찾으면(4007) 한 번 더 확인한 뒤 포기한다. 세션 생성은 재시도하지 않는다.
   */
  private async resumeConversation(
    conversation: GatewayConversation,
    storedId: string | undefined,
    generation: number,
  ): Promise<void> {
    if (storedId) this.requireSessionRecord(storedId);
    for (let attempt = 1; ; attempt++) {
      if (generation !== this.connectionGeneration || this.quitting) return;
      try {
        await conversation.open(storedId);
        const restoredId = conversation.identity?.storedId;
        if (restoredId && this.gateway && this.isKnownCron(restoredId)) {
          // 재접속 시에도 읽기 권한과 쓰기 권한을 분리한다. 상태 조회 실패는 쓰기를 허용하지 않는다.
          await this.requireCronWritable(restoredId, this.gateway, generation, true).catch(() => undefined);
          if (generation === this.connectionGeneration && conversation === this.selected && conversation.identity) {
            this.publishIdentity(conversation, conversation.identity);
          }
        }
        return;
      } catch (error) {
        const code = error instanceof GatewayRpcError ? error.code : undefined;
        const retry = storedId !== undefined && (code === 4009 ? attempt < 3 : code === 4007 && attempt === 1);
        if (!retry) {
          this.discardUnopened(conversation);
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  private requireSessionRecord(sessionId: string): void {
    const source = this.summary.sessions?.find(session => session.id === sessionId)?.source;
    if (isSyntheticCronOutput(sessionId, source)) throw new Error("이 항목은 대화 세션이 아닌 예약 실행 출력이에요. 실행 이력의 미리보기에서 확인해주세요.");
  }

  /** 공식 Desktop처럼 매 전송의 권위 있는 row를 다시 읽는다. 미확인 cron은 fail closed. */
  private isKnownCron(sessionId: string): boolean {
    return isCronRunSessionId(sessionId) || this.cronProvenance.has(sessionId) || this.cronReadOnly.has(sessionId)
      || this.cronAuthorityRevision.has(sessionId)
      || Boolean(this.summary.sessions?.some(session => session.id === sessionId && session.source === "cron"))
      || Boolean(this.pinnedForCurrentScope()?.some(pin => pin.id === sessionId && pin.source === "cron"));
  }

  private isSessionReadOnly(sessionId: string | undefined): boolean {
    return Boolean(sessionId && this.isKnownCron(sessionId) && this.cronReadOnly.get(sessionId) !== false);
  }

  private requireSessionEditable(conversation = this.selected): void {
    if (this.isSessionReadOnly(conversation?.identity?.storedId)) {
      throw new Error("읽기 전용 대화예요. 메시지 전송과 기록 변경은 할 수 없어요.");
    }
  }

  private async requireCronWritable(sessionId: string, gateway: GatewayConnection, generation: number, allowReadOnly = false): Promise<void> {
    this.requireSessionRecord(sessionId);
    if (!this.isKnownCron(sessionId)) return;
    const profileId = this.summary.profileId ?? this.summary.serverProfile;
    const request = ++this.cronAuthorityRequest;
    this.cronAuthorityRevision.set(sessionId, request);
    const latest = () => this.cronAuthorityRevision.get(sessionId) === request;
    const current = () => gateway === this.gateway && generation === this.connectionGeneration
      && this.summary.state === "connected" && profileId === (this.summary.profileId ?? this.summary.serverProfile);
    let readOnly = this.cronReadOnly.get(sessionId) ?? true;
    let invalidResponse = false;
    try {
      if (!profileId) throw new Error("unknown cron profile");
      const value = await gateway.getSessionDetail(sessionId, profileId);
      if (!current()) throw new Error("stale cron row");
      if (!latest()) throw new Error("superseded cron row");
      if (!value || typeof value !== "object" || Array.isArray(value)) { invalidResponse = true; throw new Error("invalid cron row"); }
      const row = value as Record<string, unknown>;
      if (typeof row.profile === "string" && row.profile !== profileId) { invalidResponse = true; throw new Error("wrong cron profile"); }
      const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
      readOnly = row.source === "cron_output" || (!(typeof row.source === "string" && row.source && row.source !== "cron")
        && !isResumableCronRun({ endedAt: number(row.ended_at), lastActive: number(row.last_active),
          schedulerOwned: typeof row.scheduler_owned === "boolean" ? row.scheduler_owned : undefined,
          isActive: typeof row.is_active === "boolean" ? row.is_active : undefined }));
      if (row.source === "cron") this.cronProvenance.add(sessionId);
      this.cronReadOnly.set(sessionId, readOnly);
    } catch (error) {
      if (!current()) throw new Error("예약 실행 상태를 확인하는 동안 연결이 바뀌었어요. 다시 확인해주세요.");
      if (!latest()) throw new Error("더 최근 예약 실행 상태가 확인됐어요. 입력을 확인하고 다시 보내주세요.");
      if (invalidResponse) {
        this.cronReadOnly.delete(sessionId);
        throw new Error("예약 실행 응답의 대상과 형식을 확인하지 못했어요. 다시 불러와주세요.");
      }
      if (error instanceof GatewayAuthError && [401, 403].includes(error.status)) {
        this.cronReadOnly.delete(sessionId);
        throw new Error("예약 실행 상태를 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      // 공식 consumer처럼 읽기 실패 시 같은 세대의 기존 판정만 유지한다.
    }
    if (readOnly && !allowReadOnly) throw new Error("이 예약 실행은 읽기 전용이에요. 스케줄러 소유나 정상 종료를 확인하지 못했어요. 대화 기록은 확인할 수 있어요.");
  }

  /** 서버의 live 세션 목록과 이 프로세스의 레지스트리를 대조해 외부 활성 세션을 표시한다. */
  private async refreshActiveSessions(): Promise<void> {
    const gateway = this.gateway;
    const generation = this.connectionGeneration;
    if (!gateway || this.summary.state !== "connected") return;
    let payload: unknown;
    try {
      payload = await gateway.request("session.active_list", {
        ...(this.selected?.identity?.liveId ? { current_session_id: this.selected.identity.liveId } : {}),
      });
    } catch (error) {
      if (error instanceof GatewayRpcError && error.code === -32601
        && gateway === this.gateway && generation === this.connectionGeneration) {
        this.activeSessionsUnsupported = true;
        this.setSummary({ ...this.summary, activeSessionsUnsupported: true });
      }
      return;
    }
    if (gateway !== this.gateway || generation !== this.connectionGeneration) return;
    const rows = (payload as { sessions?: unknown } | null)?.sessions;
    if (!Array.isArray(rows)) return;
    this.externalActiveStoredIds.clear();
    for (const row of rows) {
      const item = row as Record<string, unknown>;
      const liveId = typeof item.id === "string" ? item.id : "";
      const storedId = typeof item.session_key === "string" && item.session_key.trim() ? item.session_key : "";
      const status = typeof item.status === "string" ? item.status : "";
      if (!liveId || !storedId || this.conversations.has(liveId)) continue;
      if (status === "working" || status === "waiting" || status === "starting") this.externalActiveStoredIds.add(storedId);
    }
    this.activeSessionsUnsupported = false;
    this.syncSessionRuntimeFlags();
  }

  /** 세션 목록 행에 레지스트리의 실행·승인·불확실 상태를 합성한다. */
  private syncSessionRuntimeFlags(): void {
    if (!this.summary.sessions) return;
    let changed = false;
    const sessions = this.summary.sessions.map((session) => {
      const next = this.withRuntimeFlags([session])[0];
      if (next.running !== session.running || next.pendingAction !== session.pendingAction
        || next.uncertain !== session.uncertain || next.externalActive !== session.externalActive) {
        changed = true;
      }
      return next;
    });
    if (changed) this.setSummary({ ...this.summary, sessions });
  }

  private withRuntimeFlags(sessions: SessionListItem[]): SessionListItem[] {
    return sessions.map((session) => {
      const conversation = this.findByStoredId(session.id);
      return {
        ...session,
        running: Boolean(conversation?.runId) || undefined,
        pendingAction: Boolean(conversation?.hasPendingAction) || undefined,
        uncertain: Boolean(conversation?.uncertain) || this.resumeFailures.has(session.id) || undefined,
        externalActive: (!conversation && this.externalActiveStoredIds.has(session.id)) || undefined,
      };
    });
  }

  private findByStoredId(storedId: string | undefined): GatewayConversation | undefined {
    if (!storedId) return undefined;
    for (const conversation of this.conversations.values()) {
      if (conversation.identity?.storedId === storedId) return conversation;
    }
    for (const conversation of this.ownedConversations) {
      if (!conversation.identity && conversation.getCompressionResume()?.storedId === storedId) return conversation;
    }
    return undefined;
  }

  private activeRuns(): ActiveRun[] {
    const runs: ActiveRun[] = [];
    for (const conversation of this.conversations.values()) {
      if (conversation.runId && conversation.identity) {
        runs.push({ runId: conversation.runId, sessionId: conversation.identity.storedId });
      }
    }
    return runs;
  }

  private hasActiveRun(): boolean {
    return this.activeRuns().length > 0;
  }

  /** 열기 진행 중인 세션이 있는지 — 설정 저장처럼 세션 정합성이 필요한 작업의 가드. */
  private anyOpening(): boolean {
    for (const conversation of this.ownedConversations) {
      if (conversation.isOpening) return true;
    }
    return false;
  }

  private anyBusyOrUncertain(): boolean {
    if (this.hasActiveRun() || this.resumeFailures.size || this.externalActiveStoredIds.size || this.anyOpening()) return true;
    for (const conversation of this.ownedConversations) {
      if (conversation.busy || conversation.uncertain) return true;
    }
    return false;
  }

  private managementBlockReason(): string | undefined {
    return this.management.blockReason();
  }

  private publishManagementState(): void {
    this.broadcast({ type: "connection.changed", ...this.getConnectionSummary() });
  }

  private requireManagementIdle(): void {
    const reason = this.managementBlockReason();
    if (reason) throw new Error(reason);
  }

  /**
   * 현재 세대의 세션을 전부 분리하고, 같은 대상으로 재접속할 때 재개할 수 있게
   * 스냅샷을 남긴다. 레지스트리를 비운 뒤 재개에 실패한 세션도 다음 연결에서 재시도한다.
   */
  private detachAllConversations(): void {
    if (this.ownedConversations.size) {
      const sessions: Array<{ storedId: string; running: boolean; source?: "cron"; compression?: CompressionResume }> = [];
      for (const conversation of this.ownedConversations) {
        const compression = conversation.getCompressionResume();
        const storedId = conversation.identity?.storedId ?? compression?.storedId;
        if (storedId) sessions.push({ storedId, running: Boolean(conversation.runId), compression,
          ...(this.isKnownCron(storedId) ? { source: "cron" as const } : {}) });
        conversation.detach();
      }
      for (const storedId of this.resumeFailures) {
        if (!sessions.some((s) => s.storedId === storedId)) sessions.push({ storedId, running: false,
          ...(this.isKnownCron(storedId) ? { source: "cron" as const } : {}) });
      }
      const resolved = this.resolvedConnection;
      this.resumeSnapshot = resolved
        ? { scope: connectionScope(resolved), sessions }
        : undefined;
      this.conversations.clear();
      this.ownedConversations.clear();
    }
    this.selected = undefined;
  }

  /** 전환·생성이 실패했을 때 선택을 직전 live 세션으로 되돌린다. */
  private discardUnopened(conversation: GatewayConversation): void {
    // 재개 거절은 알려진 압축의 종료 증거가 아니다. 같은 세션 재선택·종료 확인까지 보존한다.
    if (conversation.identity || conversation.getCompressionResume()) return;
    this.ownedConversations.delete(conversation);
    for (const [id, candidate] of this.conversations) if (candidate === conversation) this.conversations.delete(id);
    conversation.detach();
  }

  private revertSelected(previous: GatewayConversation | undefined, failed: GatewayConversation): void {
    this.discardUnopened(failed);
    if (this.selected !== failed) return;
    const liveId = previous?.identity?.liveId;
    this.selected = liveId && this.conversations.get(liveId) === previous ? previous : undefined;
  }

  private didConnectionTargetChange(
    baseUrl: string,
    mode: ConnectionDraft["mode"],
    routing: ConnectionDraft["routing"],
    profileId: string | undefined,
  ): boolean {
    return this.settings.connection.baseUrl.replace(/\/$/, "").toLowerCase()
        !== baseUrl.replace(/\/$/, "").toLowerCase()
      || this.settings.connection.mode !== mode
      || this.settings.connection.routing !== routing
      || (this.settings.connection.profileId ?? "") !== (profileId ?? "");
  }

}

function settingsSnapshotWithoutBounds(settings: StoredSettings): string {
  return JSON.stringify({
    ...settings,
    windowBounds: undefined,
    petWindowBounds: undefined,
    activityWindowBounds: undefined,
  });
}

function scheduleSelectionKey(sessionId: string, actionId: string): string {
  return `${sessionId}\0${actionId}`;
}

function connectionScope(target: ResolvedConnection): string {
  return target.localTargetId ?? JSON.stringify([target.baseUrl, target.profileId]);
}

function toUserError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
