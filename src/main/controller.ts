import type { ActionReference, PendingAction, SurfaceRuntime, SurfaceSnapshot } from "../shared/surface-state";
import type { HarnessEvent } from "../shared/events";
import type {
  ApprovalChoice,
  ConnectionDraft,
  ConnectionSummary,
  HermesCapabilities,
  FileAttachment,
  ImageAttachment,
  PersistedWindowRole,
  ResolvedConnection,
  StoredSettings,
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
  ProfileCreateResult,
  ProfileDeleteResult,
  ProfileRenameResult,
  CredentialValidation,
  CronDeliveryTarget,
  CronJobExecution,
  CronJobInput,
  CronJobMutationResult,
  CronJobRun,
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
  ProfileSkillList,
  SkillContent,
  SkillDeleteResult,
  SkillWriteResult,
  SkillHubAction,
  SkillHubInstallRef,
  SkillHubItem,
  SkillHubPreview,
  SkillHubScan,
  SkillHubScanFinding,
  SkillHubSearchResult,
  SkillHubSource,
  SkillHubSources,
  ProfileSkillSummary,
  SkillToggleResult,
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
  WindowBounds,
} from "../shared/protocol";
import { withConnectionCapabilities, MAX_IMAGE_BYTES, isSupportedImageType } from "../shared/protocol";
import { parseModelChoice, parseHermesModelOptions } from "../shared/model-options";
import { readGatewaySessionUsage, readGatewayAccountUsage } from "../shared/session-usage";
import { parseGatewaySessionList, type SessionListItem } from "../shared/session-list";
import type { SessionFilePreview, SessionFileSaveResult } from "../shared/session-file-links";
import { randomUUID } from "node:crypto";
import { chmod, open, rename, rm, stat, type FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { app } from "electron";
import { dirname, join } from "node:path";
import { AvatarPackStore } from "./avatar-pack";
import type { AvatarPackInfo, AvatarPackManifest } from "../shared/avatar-pack";
import { GatewayConnection } from "./transport/gateway-connection";
import { GatewayRpcError, type GatewayEvent } from "./transport/gateway-rpc";
import { GatewayConversation, type ConversationIdentity } from "./transport/gateway-conversation";
import { prepareGatewayImage } from "./transport/gateway-image";
import { prepareGatewayFile } from "./transport/gateway-file";
import { gatewaySkills, skillInvocation, dispatchSkill } from "./transport/gateway-skills";
import { gatewayBaseUrl, GatewayAuthError } from "./transport/gateway-auth";
import { HermesProfileResolver, resolveLocalGatewayTarget, type LocalGatewayTarget } from "./profile-resolver";
import { SettingsStore, defaultSettings, normalizeCloseBehavior } from "./settings";

type Broadcast = (event: HarnessEvent) => void;

interface ActiveRun {
  runId: string;
  sessionId: string;
}

export class AgentController {
  private readonly settingsStore = new SettingsStore();
  private gateway?: GatewayConnection;
  /** liveId → conversation. 각 세션이 자기 run·승인·이벤트를 소유한다. */
  private readonly conversations = new Map<string, GatewayConversation>();
  /** Ownership begins before create/resume sends its first request. */
  private readonly ownedConversations = new Set<GatewayConversation>();
  private actionSequence = 0;
  /** 현재 포커스된 세션. 선택만 바뀌고 백그라운드 세션의 실행은 그대로 둔다. */
  private selected?: GatewayConversation;
  /** 직전 연결 세대의 세션 스냅샷 — 같은 대상 재접속 때 병렬 resume에 쓴다. */
  private resumeSnapshot?: { scope: string; sessions: Array<{ storedId: string; running: boolean }> };
  /** 이번 연결 세대에서 재개에 실패한 storedId — 목록 행의 상태 배지로 표시한다. */
  private readonly resumeFailures = new Set<string>();
  /** 서버 active_list에는 있으나 이 프로세스가 소유하지 않는 세션의 storedId. */
  private readonly externalActiveStoredIds = new Set<string>();
  private activeSessionsUnsupported = false;
  private currentPendingImages?: Map<string, string | undefined>;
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
  private managementRequestPending = false;
  private settingsSaving = false;
  private settingsSaveTask?: Promise<void>;
  private sessionListRequest = 0;
  private modelOptionsRequest = 0;
  private titleChanging = false;
  private visibilityChanging = false;
  private toolsetChanging = false;
  private profileSkillChanging = false;
  private profileCreating = false;
  private profileMutating = false;
  private mcpServerChanging = false;
  private mcpServerTesting = false;
  /** 이 프로세스가 시작한 진행 중 OAuth 흐름. 연결 해제·대상 전환 때 서버 측 정리에 쓴다. */
  private readonly mcpOauthFlows = new Map<string, { serverName: string }>();
  private sessionDeleting = false;
  private deletingLiveId?: string;
  private capabilities?: HermesCapabilities;
  private resolvedConnection?: ResolvedConnection;
  private summary: ConnectionSummary = { state: "disconnected" };
  private autoConnect = false;
  private readonly pendingImages = new Map<string, Map<string, string | undefined>>();
  /** `<userData>/avatars`의 사용자 소유 팩 저장소 — A01 ①안(A02). */
  private readonly avatarPacks = new AvatarPackStore(join(app.getPath("userData"), "avatars"));

  constructor(
    private readonly broadcast: Broadcast,
    /** OS 저장 대화상자 — 사용자가 고른 로컬 경로만 반환하고 취소면 undefined. main.ts가 주입한다. */
    private readonly pickSavePath?: (suggestedName: string) => Promise<string | undefined>,
  ) {}

  async initialize(): Promise<void> {
    this.settings = await this.settingsStore.load();
    this.persistedSessionIdentity = JSON.stringify([this.settings.connection.sessionId,
      this.settings.connection.sessionProfileId, this.settings.connection.sessionBaseUrl, this.settings.connection.sessionTargetId]);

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

  /**
   * 아바타 팩을 선택·해제한다. 선택은 유효한 매니페스트가 있을 때만 저장되고,
   * 해제(undefined)는 언제나 허용 — 팩 삭제 후에도 내장 PNG로 돌아갈 수 있다.
   */
  async selectAvatarPack(name?: string): Promise<StoredSettings> {
    if (name !== undefined) {
      try {
        const manifest = await this.avatarPacks.manifest(name);
        if (!manifest) throw new Error("avatar.json을 읽지 못했어.");
      } catch (error) {
        const detail = error instanceof Error ? error.message : "알 수 없는 오류";
        throw new Error(`아바타 팩을 적용하지 못했어. ${detail}`);
      }
    }
    const next = structuredClone(this.settings);
    if (name === undefined) delete next.avatarPack; else next.avatarPack = name;
    this.settings = next;
    await this.settingsStore.save(next);
    this.broadcast({ type: "settings.changed" });
    return structuredClone(next);
  }

  /** avatar:// 프로토콜 핸들러용 — 팩 안의 파일만 안전한 절대 경로로 해석한다. */
  resolveAvatarAsset(pack: string, rel: string): Promise<string | undefined> {
    return this.avatarPacks.resolveAsset(pack, rel);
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
      runningCount: this.activeRuns().length, generation: this.connectionGeneration,
      managementBlockReason: this.managementBlockReason() };
  }

  getPendingActions(): PendingAction[] {
    return [...this.ownedConversations].flatMap((conversation) => conversation.getPendingActions())
      .sort((a, b) => a.order - b.order)
      .map(({ order: _order, ...action }) => ({ ...action, generation: this.connectionGeneration }));
  }

  getSurfaceRuntime(): SurfaceRuntime {
    return { generation: this.connectionGeneration, connection: this.getConnectionSummary(),
      activeRuns: this.activeRuns(), pendingActions: this.getPendingActions() };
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
    if (this.connectionTask || this.anyOpening()) throw new Error("세션 연결이 끝난 뒤 설정을 저장해줘.");
    const mode = draft.mode === "remote" ? "remote" : "local-attach";
    if (mode === "remote" && !draft.baseUrl?.trim()) throw new Error("확인한 Gateway 주소를 입력해줘.");
    const routing = mode === "remote" ? "pinned" : draft.routing;
    const normalized = gatewayBaseUrl(draft.baseUrl || this.settings.connection.baseUrl);
    const nextProfileId = routing === "pinned" && draft.profileId?.trim()
      ? draft.profileId.trim()
      : undefined;
    if (apiKey !== undefined) {
      throw new Error("Gateway 인증은 서버 로그인 창에서 진행해. 기존 API key는 사용하지 않아.");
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
          this.settingsSaveTask = this.saveSettingsWithCloseBehavior(draft.closeBehavior);
          await this.settingsSaveTask;
          this.setSummary({ ...this.summary });
        } finally { this.settingsSaving = false; this.publishManagementState(); this.settingsSaveTask = undefined; }
      }
      return;
    }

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
      delete next.connection.sessionProfileId;
      delete next.connection.sessionBaseUrl;
      delete next.connection.sessionTargetId;
    }
    this.settingsSaving = true; this.publishManagementState();
    try {
      this.settingsSaveTask = (async () => {
        await this.settingsStore.save(next);
        this.settings = { ...next, windowBounds: this.settings.windowBounds, activityWindowBounds: this.settings.activityWindowBounds };
        if (connectionChanged) {
          this.resolvedConnection = undefined;
          await this.disconnect();
        } else {
          this.setSummary({ ...this.summary });
        }
      })();
      await this.settingsSaveTask;
    } finally { this.settingsSaving = false; this.publishManagementState(); this.settingsSaveTask = undefined; }
  }

  connect(interactive = false): Promise<void> {
    if (this.settingsSaving) return Promise.reject(new Error("설정 저장이 끝난 뒤 연결해줘."));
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
    if (this.hasActiveRun()) throw new Error("실행 중에는 활성 프로필을 바꿀 수 없어.");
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
        this.detachAllConversations();
        this.scheduleReconnect();
      },
    );
    this.gateway = gateway;
    try {
      const target = await gateway.connect(this.settings.connection, interactive, resolved.localTarget);
      if (generation !== this.connectionGeneration || this.quitting) return;
      this.resolvedConnection = target;
      this.capabilities = { features: {
        run_submission: true, run_stop: true, run_steer: true, run_approval_response: true,
        session_resources: true, skills_api: true, session_fork: true,
      } };
      this.setSummary(withConnectionCapabilities({
        ...this.buildSummary("connected", target),
        message: "대화 기록을 불러오는 중이야.",
      }, { features: { run_submission: false } }));
      const imageScope = JSON.stringify([target.baseUrl, target.profileId]);
      const pendingImages = this.pendingImages.get(imageScope) ?? new Map<string, string | undefined>();
      this.pendingImages.set(imageScope, pendingImages);
      this.currentPendingImages = pendingImages;
      this.activeSessionsUnsupported = false;
      this.externalActiveStoredIds.clear();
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
      this.resumeSnapshot = undefined;
      const ordered: Array<{ storedId?: string; running: boolean }> = [
        ...(preferred ? [{ storedId: preferred, running: tracked.some((s) => s.storedId === preferred && s.running) }] : []),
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
          message: "마지막 대화를 다시 열지 못했어. 목록에서 세션을 다시 선택해줘." }, this.capabilities));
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
      // 표시 옆에 지난 실패 문구가 계속 남는 것을 막는다(#251).
      if (generation === this.connectionGeneration && !this.quitting && !this.reconnectDeadline) {
        this.setSummary(withConnectionCapabilities({
          ...this.buildSummary("error", resolved), message: toUserError(error),
        }));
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
    this.detachAllConversations();
    this.currentPendingImages = undefined;
    this.resumeFailures.clear();
    this.externalActiveStoredIds.clear();
    this.activeSessionsUnsupported = false;
    this.capabilities = undefined;
    // 연결이 바뀌면 이전 대상의 진행 중 OAuth 흐름을 서버 측에서 정리한다.
    // 두고 가면 서버당 진행 슬롯이 최대 5분간 점유돼 재시도가 409로 막힌다.
    await this.cancelPendingMcpOauthFlows();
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
   * 예기치 않은 소켓 단절 — 백오프로 자동 재연결을 시도한다(#251).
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
      message: "연결이 끊겼어. 자동으로 다시 연결하고 있어…",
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
        message: "연결이 끊겼어. 자동으로 다시 연결하고 있어…",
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
      message: "Hermes Gateway 연결이 종료됐어. 다시 연결해.",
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
    if (!gateway || !resolved || !pendingImages || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    const previous = this.selected;
    const conversation = this.createConversation(gateway, generation, resolved, pendingImages);
    this.selected = conversation;
    try { await conversation.open(); }
    catch (error) {
      this.revertSelected(previous, conversation);
      throw error;
    }
    if (this.selected !== conversation || this.summary.state !== "connected") throw new Error("연결이 바뀌었어. 다시 시도해줘.");
    this.settings.connection.sessionId = undefined;
    await this.settingsStore.save(this.settings);
    await this.refreshGatewayModels();
    await this.refreshGatewaySessions();
  }

  async loadOlderMessages(): Promise<void> {
    await this.selected?.refreshHistory();
  }

  async forkSession(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void> {
    this.requireModelChangeComplete();
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    const conversation = this.selected;
    if (!conversation || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    if (!target || target.sessionId !== conversation.identity?.storedId || target.baseUrl !== this.summary.baseUrl
      || target.profileId !== this.summary.profileId) throw new Error("현재 연결과 세션을 확인한 뒤 다시 포크해줘.");
    try { await conversation.fork(); }
    catch (error) {
      if (error instanceof GatewayRpcError && error.code === -32601) throw new Error("이 서버는 세션 포크를 지원하지 않아.");
      if (conversation === this.selected && this.summary.state === "connected") await this.refreshGatewaySessions();
      throw error;
    }
    if (conversation !== this.selected || this.summary.state !== "connected") throw new Error("연결이 바뀌었어. 목록에서 포크 결과를 확인해줘.");
    await this.refreshGatewayModels();
    await this.refreshGatewaySessions();
  }

  async renameSession(title: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void> {
    this.requireModelChangeComplete();
    if (typeof title !== "string" || !title.trim() || title.trim().length > 120) throw new Error("제목은 1~120자로 입력해줘.");
    if (this.titleChanging) throw new Error("제목 저장이 끝난 뒤 다시 시도해줘.");
    this.titleChanging = true;
    try {
      await this.ensureConnectionCurrent();
      this.requireModelChangeComplete();
      const gateway = this.gateway;
      const conversation = this.selected;
      const identity = conversation?.identity;
      if (!gateway || !identity || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
      if (conversation.busy || conversation.uncertain) throw new Error("현재 실행이 끝난 뒤 제목을 바꿔줘.");
      if (!target || target.sessionId !== identity.storedId || target.baseUrl !== this.summary.baseUrl
        || target.profileId !== this.summary.profileId) throw new Error("현재 연결과 세션을 확인한 뒤 제목을 바꿔줘.");
      const { liveId, storedId } = identity;
      const result = await gateway.request<{ title?: string; pending?: boolean }>("session.title", { session_id: liveId, title: title.trim() });
      if (gateway !== this.gateway || conversation !== this.selected || conversation.identity?.liveId !== liveId
        || conversation.identity?.storedId !== storedId || this.summary.state !== "connected") throw new Error("선택한 연결이나 세션이 바뀌었어. 목록에서 제목을 확인해줘.");
      if (result.pending !== false || typeof result.title !== "string" || !result.title.trim()) throw new Error("서버의 제목 저장 완료를 확인하지 못했어. 메시지를 보낸 뒤 목록을 새로고침해줘.");
      // Invalidate any older list reply before broadcasting the confirmed title.
      ++this.sessionListRequest;
      this.setSummary({ ...this.summary, sessions: (this.summary.sessions ?? []).map((session) =>
        session.id === storedId ? { ...session, title: result.title } : session) });
      await this.refreshGatewaySessions();
    } catch (error) {
      if (error instanceof GatewayRpcError && error.code === -32601) throw new Error("이 서버는 세션 이름 변경을 지원하지 않아.");
      throw error;
    } finally { this.titleChanging = false; }
  }

  async setSessionHidden(hidden: boolean, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void> {
    this.requireModelChangeComplete();
    if (typeof hidden !== "boolean") throw new Error("숨김 상태를 확인해줘.");
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    const gateway = this.gateway;
    const conversation = this.selected;
    const identity = conversation?.identity;
    if (!gateway || !identity || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    if (this.titleChanging || conversation.busy || conversation.uncertain) throw new Error("현재 작업이 끝난 뒤 숨김 상태를 바꿔줘.");
    if (!target || !identity.storedId || target.sessionId !== identity.storedId || target.baseUrl !== this.summary.baseUrl
      || target.profileId !== this.summary.profileId || !this.summary.sessions?.some((session) => session.id === identity.storedId)) {
      throw new Error("현재 연결의 저장된 세션을 선택해줘.");
    }
    this.visibilityChanging = true; this.publishManagementState();
    const { liveId, storedId } = identity;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway === this.gateway && conversation === this.selected
      && conversation.identity?.liveId === liveId && conversation.identity?.storedId === storedId && this.summary.state === "connected";
    try {
      const result = await gateway.request<{ hidden?: boolean; session_key?: string }>("session.set_hidden", { session_id: liveId, hidden });
      if (!current()) throw new Error("연결이나 선택이 바뀌었어. 목록을 새로고침해서 숨김 상태를 확인해줘.");
      if (result.hidden !== hidden || result.session_key !== storedId) throw new Error("서버의 숨김 상태 변경을 확인하지 못했어. 목록을 새로고침해줘.");
      ++this.sessionListRequest;
      if (hidden && !this.summary.sessionListIncludesHidden) this.setSummary({ ...this.summary,
        sessions: this.summary.sessions?.filter((session) => session.id !== storedId) });
      if (hidden) {
        try {
          await conversation.open();
          if (conversation !== this.selected || this.summary.state !== "connected") throw new Error("연결이 바뀌었어.");
          this.settings.connection.sessionId = undefined;
          await this.settingsStore.save(this.settings);
          await this.refreshGatewayModels();
        } catch (error) {
          if (conversation === this.selected) await this.refreshGatewaySessions();
          throw new Error(`세션은 숨겼지만 새 대화 전환·선택 저장을 마치지 못했어. 다시 시작하면 숨긴 세션이 열릴 수 있어. 숨긴 세션 포함으로 다시 선택할 수 있어. ${toUserError(error)}`);
        }
      }
      await this.refreshGatewaySessions();
    } catch (error) {
      if (error instanceof GatewayRpcError && error.code === -32601) throw new Error("이 서버는 세션 숨김·복원을 지원하지 않아.");
      throw error;
    } finally { this.visibilityChanging = false; this.publishManagementState(); }
  }

  async deleteSession(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void> {
    this.requireModelChangeComplete();
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    const gateway = this.gateway;
    const conversation = this.selected;
    const identity = conversation?.identity;
    if (!gateway || !identity || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    if (this.titleChanging || conversation.busy || conversation.uncertain) throw new Error("현재 작업이 끝난 뒤 세션을 삭제해줘.");
    if (!target || target.sessionId !== identity.storedId || target.baseUrl !== this.summary.baseUrl
      || target.profileId !== this.summary.profileId || !this.summary.sessions?.some((session) => session.id === identity.storedId)) {
      throw new Error("현재 연결의 저장된 세션을 확인한 뒤 삭제해줘.");
    }
    this.sessionDeleting = true; this.publishManagementState();
    const storedId = identity.storedId;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway === this.gateway && conversation === this.selected && this.summary.state === "connected";
    let closing = false;
    let deleted = false;
    try {
      // Clear the restart pointer before the irreversible RPC. A write failure aborts deletion.
      const previousSessionId = this.settings.connection.sessionId;
      this.deletingLiveId = identity.liveId;
      this.settings.connection = { ...this.settings.connection, sessionId: undefined };
      try { await this.settingsStore.save(this.settings); }
      catch (error) {
        if (current()) this.settings.connection.sessionId = previousSessionId;
        throw error;
      }
      if (!current()) throw new Error("연결이 바뀌었어. 현재 세션을 다시 확인해줘.");
      this.persistedSessionIdentity = undefined;
      closing = true;
      this.conversations.delete(identity.liveId);
      // 교체·복구에서 같은 객체를 다시 열므로 live 주소만 제거하고 소유권은 teardown까지 유지한다.
      this.resumeFailures.delete(storedId);
      await conversation.closeForDeletion();
      if (!current()) throw new Error("연결이 바뀌었어. 삭제를 다시 확인해줘.");
      const result = await gateway.request<{ deleted?: string }>("session.delete", {
        session_id: storedId, ...(this.summary.profileId ? { profile: this.summary.profileId } : {}),
      });
      if (!current()) throw new Error("연결이 바뀌었어. 목록에서 삭제 결과를 확인해줘.");
      if (result.deleted !== storedId) throw new Error("서버의 삭제 완료를 확인하지 못했어.");
      deleted = true;
      ++this.sessionListRequest;
      this.setSummary({ ...this.summary, sessionId: undefined, model: undefined, modelOptions: undefined,
        usage: undefined, accountUsage: undefined, sessions: this.summary.sessions?.filter((session) => session.id !== storedId) });
      this.broadcast({ type: "session.history", sessionId: storedId, messages: [], hasMore: false });
      await this.refreshGatewaySessions(false);
      if (!current()) throw new Error("연결이 바뀌었어.");
      const next = this.summary.sessionListError ? undefined : this.summary.sessions?.find((session) => session.id !== storedId)?.id;
      await conversation.open(next);
      if (!current()) throw new Error("연결이 바뀌었어.");
      await this.refreshGatewayModels();
    } catch (error) {
      if (deleted) throw new Error(`세션은 영구 삭제했지만 다음 대화를 열지 못했어. 새 대화를 시작하거나 다시 연결해줘. ${toUserError(error)}`);
      if (closing && current()) {
        this.deletingLiveId = undefined;
        try { await conversation.open(storedId); }
        catch { throw new Error(`삭제 결과와 원래 세션 재개를 확인하지 못했어. 다시 연결해서 목록을 확인해줘. ${toUserError(error)}`); }
      }
      if (error instanceof GatewayRpcError && error.code === -32601) throw new Error("이 서버는 세션 영구 삭제에 필요한 기능을 지원하지 않아.");
      if (error instanceof GatewayRpcError && error.code === 4023) throw new Error("서버에서 사용 중인 세션이라 삭제하지 않았어.");
      throw error;
    } finally { this.sessionDeleting = false; this.publishManagementState(); this.deletingLiveId = undefined; }
  }

  async switchSession(sessionId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<void> {
    this.requireModelChangeComplete();
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("선택한 세션이 없어.");
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    const gateway = this.gateway;
    const generation = this.connectionGeneration;
    const resolved = this.resolvedConnection;
    const pendingImages = this.currentPendingImages;
    if (!gateway || !resolved || !pendingImages || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    if (!target || target.baseUrl !== this.summary.baseUrl || target.profileId !== this.summary.profileId
      || !this.summary.sessions?.some((session) => session.id === sessionId)) throw new Error("현재 연결의 세션 목록에서 다시 선택해줘.");
    // 실행 중 세션도 전환할 수 있다. 백그라운드 세션의 run은 그대로 두고 포커스만 바꾼다.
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
    if (this.selected !== conversation || this.summary.state !== "connected") throw new Error("연결이 바뀌었어. 다시 선택해줘.");
    this.resumeFailures.delete(sessionId);
    this.syncSessionRuntimeFlags();
    await this.refreshGatewayModels();
    await this.refreshGatewaySessions();
  }

  async refreshSessions(includeHidden?: boolean): Promise<void> {
    if (!this.gateway || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    await this.ensureConnectionCurrent();
    await this.refreshGatewaySessions(typeof includeHidden === "boolean" ? includeHidden : undefined);
  }

  private async refreshGatewaySessions(includeHidden = this.summary.sessionListIncludesHidden ?? false): Promise<void> {
    const gateway = this.gateway;
    const generation = this.connectionGeneration;
    if (!gateway || this.summary.state !== "connected") return;
    const request = ++this.sessionListRequest;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway === this.gateway && generation === this.connectionGeneration
      && request === this.sessionListRequest && this.summary.state === "connected";
    this.setSummary({ ...this.summary, sessionListLoading: true, sessionListError: undefined });
    try {
      const sessions = parseGatewaySessionList(await gateway.request("session.list", {
        ...(this.summary.profileId ? { profile: this.summary.profileId } : {}), limit: 200, include_hidden: includeHidden,
      }));
      if (current()) this.setSummary({ ...this.summary, sessions: this.withRuntimeFlags(sessions), sessionListIncludesHidden: includeHidden, sessionListLoading: false, sessionListError: undefined });
    } catch (error) {
      if (current()) this.setSummary({ ...this.summary, sessionListLoading: false,
        sessionListError: error instanceof GatewayRpcError && error.code === -32601
          ? "이 서버는 세션 목록 조회를 지원하지 않아." : `세션 목록을 불러오지 못했어. ${toUserError(error)}` });
    }
  }

  async sendMessage(text: string, image?: ImageAttachment, sessionId?: string, file?: FileAttachment): Promise<{ runId: string } | void> {
    this.requireModelChangeComplete();
    if (typeof text !== "string" || (!text.trim() && !image && !file)) return;
    const attachment = image ? prepareGatewayImage(image) : undefined;
    const gatewayBefore = this.gateway;
    const generation = this.connectionGeneration;
    const selectedBefore = this.selected;
    text = text.trim() || (attachment ? "이 이미지에 무엇이 보이는지 알려줘." : "이 파일을 확인해줘.");
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    if (gatewayBefore && (gatewayBefore !== this.gateway || generation !== this.connectionGeneration
      || selectedBefore !== this.selected)) throw new Error("전송 준비 중 연결이나 세션이 바뀌었어. 입력을 확인하고 다시 보내줘.");
    const conversation = sessionId !== undefined ? this.findByStoredId(sessionId) : this.selected;
    if (sessionId !== undefined && conversation !== this.selected) throw new Error("선택한 세션이 바뀌었어. 다시 보내줘.");
    if (!conversation || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    const filePayload = file ? prepareGatewayFile(file, this.summary.mode) : undefined;
    // 실행 차단은 세션 단위다 — 대상 세션이 idle이면 다른 세션의 실행과 무관하게 제출한다.
    // 같은 세션의 중복 제출은 conversation.start()의 busy 가드가 막는다.
    const invocation = skillInvocation(text.trim());
    const gateway = this.gateway!;
    return conversation.startSubmission(text.trim(), invocation ? async (identity) => {
      const runId = conversation.runId;
      const skills = await this.listSkills();
      if (gateway !== this.gateway || this.summary.state !== "connected"
        || !conversation.identity || this.conversations.get(conversation.identity.liveId) !== conversation) {
        throw new Error("연결이 바뀌었어. 다시 선택해줘.");
      }
      if (conversation.runId !== runId) throw new Error("스킬 전송 준비를 중단했어.");
      if (!skills.some((skill) => skill.name === invocation.name)) throw new Error("현재 서버 목록에 없는 스킬이야. 목록에서 다시 선택해줘.");
      return dispatchSkill((method, params) => gateway.request(method, params), identity.liveId, invocation);
    } : undefined, attachment, filePayload);
  }

  async readSessionImage(path: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<string> {
    const gateway = this.gateway, conversation = this.selected;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && conversation && conversation === this.selected
      && this.summary.state === "connected" && target?.sessionId === this.summary.sessionId
      && target.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId
      && typeof path === "string" && conversation.hasImage(path);
    if (!current()) throw new Error("현재 대화의 이미지가 아니야. 세션을 다시 확인해줘.");
    let result: unknown;
    try { result = await gateway!.readImage(path); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 410) throw new Error("이미지 원본이 없거나 만료됐어.");
        if (error.status === 401 || error.status === 403) throw new Error("이미지 원본을 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 413) throw new Error("10MB를 넘는 이미지 원본은 표시할 수 없어.");
      }
      throw new Error("서버에서 이미지 원본을 불러오지 못했어.");
    }
    if (!current()) throw new Error("이미지를 읽는 동안 세션이 바뀌었어.");
    const dataUrl = typeof result === "string" ? result : result && typeof result === "object" ? (result as { dataUrl?: unknown }).dataUrl : undefined;
    if (typeof dataUrl !== "string" || dataUrl.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64) throw new Error("이미지 원본 형식이나 크기를 확인하지 못했어.");
    const mimeType = dataUrl.slice(5, dataUrl.indexOf(";"));
    if (!isSupportedImageType(mimeType)) throw new Error("지원하지 않는 이미지 원본 형식이야.");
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
    if (!current()) throw new Error("현재 대화가 참조한 파일이 아니야. 세션을 다시 확인해줘.");
    let value: unknown;
    try { value = await gateway!.readFile(path); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 410) throw new Error("파일이 없거나 서버가 파일 미리보기를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("파일을 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 413) throw new Error("이 파일은 서버의 텍스트 미리보기 크기 제한을 넘었어.");
      }
      throw new Error("서버에서 파일 미리보기를 불러오지 못했어.");
    }
    if (!current()) throw new Error("파일을 읽는 동안 세션이 바뀌었어.");
    const result = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (result.binary !== true && result.binary !== false || typeof result.text !== "string" || result.text.length > 512 * 1024
      || typeof result.byteSize !== "number" || !Number.isSafeInteger(result.byteSize) || result.byteSize < 0
      || typeof result.truncated !== "boolean") throw new Error("파일 미리보기 응답 형식을 확인하지 못했어.");
    // 바이너리는 decode된 text를 버리고 binary 표시만 돌려준다 — renderer가 "저장만 가능" 안내를 띄운다(F01 §5.2).
    return result.binary === true
      ? { text: "", byteSize: result.byteSize, truncated: result.truncated, binary: true }
      : { text: result.text, byteSize: result.byteSize, truncated: result.truncated };
  }

  /**
   * 현재 대화가 참조한 서버 파일을 사용자가 고른 로컬 경로에 명시적으로 저장한다(F03).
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
    if (!current()) throw new Error("현재 대화가 참조한 파일이 아니야. 세션을 다시 확인해줘.");
    if (!this.pickSavePath) throw new Error("파일 저장을 지원하지 않는 환경이야.");
    const suggestedName = path.split(/[\\/]/).filter(Boolean).pop() || "download";
    const destination = await this.pickSavePath(suggestedName);
    if (!destination) return { saved: false };
    if (!current()) throw new Error("저장 위치를 고르는 동안 세션이 바뀌었어.");
    let response: Response;
    try { response = await gateway!.downloadFile(path); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 410) throw new Error("파일이 없거나 서버에서 지워졌어.");
        if (error.status === 401 || error.status === 403) throw new Error("파일을 저장할 권한이 없어. Gateway 로그인이나 서버의 경로 제한을 확인해줘.");
        if (error.status === 413) throw new Error("이 파일은 서버의 다운로드 크기 제한을 넘었어.");
        if (error.status === 400) throw new Error("서버가 이 경로를 파일로 저장할 수 없다고 했어.");
      }
      throw new Error("서버에서 파일을 내려받지 못했어.");
    }
    if (!current()) {
      await response.body?.cancel().catch(() => {});
      throw new Error("파일을 내려받는 동안 세션이 바뀌었어.");
    }
    if (!response.body) throw new Error("서버 응답에 파일 내용이 없어.");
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
      if (!current()) throw new Error("파일을 내려받는 동안 세션이 바뀌었어.");
      // Windows에서 잠긴 대상의 교체가 실패해도 원본을 지우는 fallback은 하지 않는다.
      await rename(temporary, destination);
    } catch {
      if (!temporaryFile) await response.body.cancel().catch(() => {});
      throw new Error("선택한 위치에 파일을 저장하지 못했어.");
    } finally {
      await temporaryFile?.close().catch(() => {});
      // 배타 생성에 성공한 이번 임시 파일만 정리한다.
      if (temporaryFile) await rm(temporary, { force: true }).catch(() => {});
    }
    return { saved: true, path: destination };
  }

  async listProfiles(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<string[]> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버를 확인하고 프로필 목록을 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.listProfiles(); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 프로필 목록 조회를 지원하지 않아. profile ID를 직접 입력해줘.");
        if (error.status === 401 || error.status === 403) throw new Error("프로필 목록을 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("서버에서 프로필 목록을 불러오지 못했어. 다시 시도하거나 profile ID를 직접 입력해줘.");
    }
    if (!current()) throw new Error("목록을 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    const profiles = value && typeof value === "object" ? (value as { profiles?: unknown }).profiles : undefined;
    if (!Array.isArray(profiles) || profiles.some((profile) => !profile || typeof profile !== "object"
      || typeof profile.name !== "string" || !profile.name.trim())) throw new Error("프로필 목록 응답 형식을 확인하지 못했어.");
    return [...new Set(profiles.map((profile) => profile.name as string))];
  }

  /**
   * 새 프로필을 만들거나 기존 프로필을 복제한다. 서버 전역 생성이며 현재 연결의
   * 활성 프로필은 바꾸지 않는다. cloneFrom은 서버가 config·skills·메모리·.env를
   * 함께 복사하므로 호출자가 사용자에게 고지한 뒤에만 전달한다.
   */
  async createProfile(
    name: string,
    opts: { cloneFrom?: string; description?: string },
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ProfileCreateResult> {
    this.requireModelChangeComplete();
    if (typeof name !== "string" || !name.trim()) throw new Error("프로필 이름을 확인해줘.");
    this.requireManagementIdle();
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 프로필 목록을 다시 불러와줘.");
    this.profileCreating = true; this.publishManagementState();
    try {
      let value: unknown;
      try {
        value = await gateway!.createProfile(name.trim(), {
          ...(opts.cloneFrom ? { cloneFrom: opts.cloneFrom } : {}),
          ...(opts.description?.trim() ? { description: opts.description.trim() } : {}),
        });
      } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404 || error.status === 405) throw new Error("이 서버는 프로필 생성을 지원하지 않아.");
          if (error.status === 401 || error.status === 403) throw new Error("프로필을 만들 권한이 없어. Gateway 로그인을 확인해줘.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 프로필 생성을 거부했어. 이름 규칙·중복 여부와 복제 원본 존재를 확인해줘.");
        }
        throw new Error("프로필 생성 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 프로필 목록을 다시 조회해 확인해줘.");
      }
      if (!current()) throw new Error("프로필 생성 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      // 서버는 이름을 소문자 정규화한다 — 정본은 응답의 name이다.
      if (item.ok !== true || item.name !== name.trim().toLowerCase()) {
        throw new Error("프로필 생성 응답 형식을 확인하지 못했어.");
      }
      const hubInstalls = Array.isArray(item.hub_installs)
        ? item.hub_installs
          .map((row) => {
            const h = row && typeof row === "object" ? row as Record<string, unknown> : {};
            return typeof h.identifier === "string" && h.identifier.trim()
              ? { identifier: h.identifier, ...(typeof h.pid === "number" ? { pid: h.pid } : {}) }
              : undefined;
          })
          .filter((h): h is { identifier: string; pid?: number } => Boolean(h))
        : [];
      return {
        ok: true,
        name: item.name as string,
        ...(typeof item.path === "string" && item.path.trim() ? { path: item.path } : {}),
        modelSet: item.model_set === true,
        mcpWritten: typeof item.mcp_written === "number" ? item.mcp_written : 0,
        skillsDisabled: typeof item.skills_disabled === "number" ? item.skills_disabled : 0,
        hubInstalls,
      };
    } finally { this.profileCreating = false; this.publishManagementState(); }
  }

  /**
   * 프로필 이름 변경. `default`와 현재 연결 대상 프로필은 보호한다 — 연결 대상을
   * 바꾸면 서버가 해당 gateway를 정지해 현재 세션·연결 상태가 깨진다.
   */
  async renameProfile(
    name: string,
    newName: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ProfileRenameResult> {
    this.requireModelChangeComplete();
    if (typeof name !== "string" || !name.trim() || typeof newName !== "string" || !newName.trim()) {
      throw new Error("프로필 이름을 확인해줘.");
    }
    const trimmed = name.trim();
    if (trimmed === "default") throw new Error("default 프로필은 이름을 바꿀 수 없어.");
    if (!this.summary.profileId || trimmed === this.summary.profileId || trimmed === this.summary.serverProfile
      || [...this.ownedConversations].some((conversation) => conversation.identity?.info.profile_name === trimmed)) {
      throw new Error("지금 연결에 쓰는 프로필은 바꿀 수 없어. 다른 프로필로 전환한 뒤 이름을 바꿔줘.");
    }
    this.requireManagementIdle();
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 프로필 목록을 다시 불러와줘.");
    this.profileMutating = true; this.publishManagementState();
    try {
      let value: unknown;
      try {
        value = await gateway!.renameProfile(trimmed, newName.trim());
      } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404) throw new Error("서버에서 프로필을 찾지 못했어. 목록을 다시 불러와줘.");
          if (error.status === 405) throw new Error("이 서버는 프로필 이름 변경을 지원하지 않아.");
          if (error.status === 401 || error.status === 403) throw new Error("프로필을 바꿀 권한이 없어. Gateway 로그인을 확인해줘.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 이름 변경을 거부했어. 이름 규칙·중복 여부를 확인해줘.");
        }
        throw new Error("이름 변경 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 프로필 목록을 다시 조회해 확인해줘.");
      }
      if (!current()) throw new Error("이름 변경 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true || typeof item.name !== "string" || !item.name.trim()) {
        throw new Error("이름 변경 응답 형식을 확인하지 못했어.");
      }
      return {
        ok: true,
        name: item.name,
        ...(typeof item.display_name === "string" && item.display_name.trim()
          ? { displayName: item.display_name } : {}),
        ...(typeof item.path === "string" && item.path.trim() ? { path: item.path } : {}),
      };
    } finally { this.profileMutating = false; this.publishManagementState(); }
  }

  /**
   * 프로필 영구 삭제. `default`와 현재 연결 대상은 보호한다 — 연결 대상을 지우면
   * 서버가 해당 gateway를 정지해 현재 세션·연결 상태가 깨진다.
   */
  async deleteProfile(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ProfileDeleteResult> {
    this.requireModelChangeComplete();
    if (typeof name !== "string" || !name.trim()) throw new Error("프로필 이름을 확인해줘.");
    const trimmed = name.trim();
    if (trimmed === "default") throw new Error("default 프로필은 삭제할 수 없어.");
    if (!this.summary.profileId || trimmed === this.summary.profileId || trimmed === this.summary.serverProfile
      || [...this.ownedConversations].some((conversation) => conversation.identity?.info.profile_name === trimmed)) {
      throw new Error("지금 연결에 쓰는 프로필은 삭제할 수 없어. 다른 프로필로 전환한 뒤 삭제해줘.");
    }
    this.requireManagementIdle();
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 프로필 목록을 다시 불러와줘.");
    this.profileMutating = true; this.publishManagementState();
    try {
      let value: unknown;
      try {
        value = await gateway!.deleteProfile(trimmed);
      } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404) throw new Error("서버에서 프로필을 찾지 못했어. 목록을 다시 불러와줘.");
          if (error.status === 405) throw new Error("이 서버는 프로필 삭제를 지원하지 않아.");
          if (error.status === 401 || error.status === 403) throw new Error("프로필을 삭제할 권한이 없어. Gateway 로그인을 확인해줘.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 프로필 삭제를 거부했어.");
        }
        throw new Error("프로필 삭제 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 프로필 목록을 다시 조회해 확인해줘.");
      }
      if (!current()) throw new Error("프로필 삭제 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true) throw new Error("프로필 삭제 응답 형식을 확인하지 못했어.");
      return {
        ok: true,
        ...(typeof item.path === "string" && item.path.trim() ? { path: item.path } : {}),
      };
    } finally { this.profileMutating = false; this.publishManagementState(); }
  }

  async listToolsets(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ToolsetSummary[]> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 도구 구성을 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.listToolsets(this.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 도구 구성 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("도구 구성을 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("서버에서 도구 구성을 불러오지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("도구 구성을 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    if (!Array.isArray(value)) throw new Error("도구 구성 응답 형식을 확인하지 못했어.");
    const names = new Set<string>();
    return value.map((row: unknown): ToolsetSummary => {
      const item = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof item.name !== "string" || !item.name.trim() || names.has(item.name)
        || typeof item.label !== "string" || typeof item.description !== "string"
        || typeof item.enabled !== "boolean" || typeof item.configured !== "boolean"
        || !Array.isArray(item.tools) || item.tools.some((tool) => typeof tool !== "string" || !tool.trim())
        || (item.platform !== undefined && typeof item.platform !== "string")) throw new Error("도구 구성 응답 형식을 확인하지 못했어.");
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
    this.requireModelChangeComplete();
    if (typeof name !== "string" || !name.trim()) throw new Error("도구 이름을 확인해줘.");
    if (typeof enabled !== "boolean") throw new Error("도구 활성화 상태를 확인해줘.");
    this.requireManagementIdle();
    this.toolsetChanging = true; this.publishManagementState();
    try {
      const gateway = this.gateway;
      const requestGeneration = this.connectionGeneration;
      const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
        && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
      if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 도구 구성을 다시 불러와줘.");
      let value: unknown;
      try { value = await gateway!.setToolsetEnabled(name, enabled, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404 || error.status === 405) throw new Error("이 서버는 도구 구성 변경을 지원하지 않아.");
          if (error.status === 401 || error.status === 403) throw new Error("도구 구성을 변경할 권한이 없어. Gateway 로그인을 확인해줘.");
          if (error.status === 400 || error.status === 422) throw new Error("도구 이름이나 변경 형식을 서버가 거부했어. 현재 서버의 도구 목록을 다시 확인해줘.");
        }
        throw new Error("도구 구성 변경 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 도구 구성 조회로 상태를 확인해줘.");
      }
      if (!current()) throw new Error("도구 구성 변경 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      const postSetupStarted = item.post_setup_started;
      if (item.ok !== true || item.name !== name || item.enabled !== enabled
        || (item.platform !== undefined && typeof item.platform !== "string")
        || (postSetupStarted !== undefined && postSetupStarted !== null
          && (typeof postSetupStarted !== "string" || !postSetupStarted.trim()))) {
        throw new Error("도구 구성 변경 응답 형식을 확인하지 못했어.");
      }
      return {
        ok: true,
        name,
        enabled,
        ...(typeof item.platform === "string" ? { platform: item.platform } : {}),
        ...(typeof postSetupStarted === "string" ? { postSetupStarted } : {}),
      };
    } finally { this.toolsetChanging = false; this.publishManagementState(); }
  }

  /** 도구 묶음의 provider 행렬·readiness·env is_set 상태. env 값(비밀)은 오지 않는다. */
  async getToolsetConfig(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ToolsetConfig> {
    if (typeof name !== "string" || !name.trim()) throw new Error("도구 이름을 확인해줘.");
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 도구 구성을 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.getToolsetConfig(name.trim(), this.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 도구 상세 설정 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("도구 설정을 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 400 || error.status === 404 || error.status === 422) throw new Error("서버가 이 도구 묶음을 알지 못해. 도구 목록을 다시 불러와줘.");
      }
      throw new Error("서버에서 도구 설정을 불러오지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("도구 설정을 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.name !== name.trim() || typeof item.has_category !== "boolean" || !Array.isArray(item.providers)) {
      throw new Error("도구 설정 응답 형식을 확인하지 못했어.");
    }
    const providerNames = new Set<string>();
    const providers = (item.providers as unknown[]).map((row: unknown): ToolsetProviderRow => {
      const p = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof p.name !== "string" || !p.name.trim() || providerNames.has(p.name)
        || typeof p.is_active !== "boolean" || typeof p.status !== "string"
        || !Array.isArray(p.env_vars)) throw new Error("도구 설정 응답 형식을 확인하지 못했어.");
      providerNames.add(p.name);
      const envVars = (p.env_vars as unknown[]).map((e: unknown): ToolsetProviderEnvVar => {
        const ev = e && typeof e === "object" ? e as Record<string, unknown> : {};
        if (typeof ev.key !== "string" || !ev.key.trim() || typeof ev.is_set !== "boolean") {
          throw new Error("도구 설정 응답 형식을 확인하지 못했어.");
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
        throw new Error("도구 설정 응답 형식을 확인하지 못했어.");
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
    if (typeof name !== "string" || !name.trim()) throw new Error("도구 이름을 확인해줘.");
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 모델 목록을 다시 불러와줘.");
    let value: unknown;
    try {
      value = await gateway!.getToolsetModels(name.trim(), provider?.trim() || undefined, this.summary.profileId);
    } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 도구 모델 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("모델 목록을 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 400 || error.status === 404 || error.status === 422) throw new Error("서버가 이 도구 묶음이나 provider를 알지 못해. 도구 설정을 다시 불러와줘.");
      }
      throw new Error("서버에서 모델 목록을 불러오지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("모델 목록을 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.name !== name.trim() || typeof item.has_models !== "boolean" || !Array.isArray(item.models)) {
      throw new Error("모델 목록 응답 형식을 확인하지 못했어.");
    }
    const modelIds = new Set<string>();
    const models = (item.models as unknown[]).map((row: unknown): ToolsetModelEntry => {
      const m = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof m.id !== "string" || !m.id.trim() || modelIds.has(m.id)) {
        throw new Error("모델 목록 응답 형식을 확인하지 못했어.");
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
    this.requireModelChangeComplete();
    if (typeof name !== "string" || !name.trim() || typeof provider !== "string" || !provider.trim()) {
      throw new Error("도구와 provider를 확인해줘.");
    }
    if (capability !== undefined && capability !== "search" && capability !== "extract") {
      throw new Error("capability는 search 또는 extract만 가능해.");
    }
    this.requireManagementIdle();
    this.toolsetChanging = true; this.publishManagementState();
    try {
      const gateway = this.gateway;
      const requestGeneration = this.connectionGeneration;
      const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
        && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
      if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 도구 구성을 다시 불러와줘.");
      let value: unknown;
      try {
        value = await gateway!.selectToolsetProvider(name.trim(), provider.trim(), capability, target.profileId);
      } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 405) throw new Error("이 서버는 provider 변경을 지원하지 않아.");
          if (error.status === 401 || error.status === 403) throw new Error("provider를 바꿀 권한이 없어. Gateway 로그인을 확인해줘.");
          if (error.status === 400 || error.status === 404 || error.status === 422) throw new Error("서버가 provider 선택을 거부했어. 도구·provider·capability를 다시 확인해줘.");
        }
        throw new Error("provider 변경 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 도구 설정을 다시 조회해 확인해줘.");
      }
      if (!current()) throw new Error("provider 변경 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true || item.name !== name.trim() || item.provider !== provider.trim()) {
        throw new Error("provider 변경 응답 형식을 확인하지 못했어.");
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
    } finally { this.toolsetChanging = false; this.publishManagementState(); }
  }

  /** 백엔드 모델 선택 기록. 카탈로그 밖 id는 서버가 400으로 거부한다. */
  async selectToolsetModel(
    name: string,
    model: string,
    provider: string | undefined,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ToolsetModelSelectResult> {
    this.requireModelChangeComplete();
    if (typeof name !== "string" || !name.trim() || typeof model !== "string" || !model.trim()) {
      throw new Error("도구와 모델을 확인해줘.");
    }
    this.requireManagementIdle();
    this.toolsetChanging = true; this.publishManagementState();
    try {
      const gateway = this.gateway;
      const requestGeneration = this.connectionGeneration;
      const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
        && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
      if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 모델 목록을 다시 불러와줘.");
      let value: unknown;
      try {
        value = await gateway!.selectToolsetModel(name.trim(), model.trim(), provider?.trim() || undefined, target.profileId);
      } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 405) throw new Error("이 서버는 모델 변경을 지원하지 않아.");
          if (error.status === 401 || error.status === 403) throw new Error("모델을 바꿀 권한이 없어. Gateway 로그인을 확인해줘.");
          if (error.status === 400 || error.status === 404 || error.status === 422) throw new Error("서버가 모델 선택을 거부했어. 카탈로그에 없는 모델이거나 모델 카탈로그가 없는 도구야.");
        }
        throw new Error("모델 변경 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 모델 목록을 다시 조회해 확인해줘.");
      }
      if (!current()) throw new Error("모델 변경 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true || item.name !== name.trim() || item.model !== model.trim()) {
        throw new Error("모델 변경 응답 형식을 확인하지 못했어.");
      }
      return {
        ok: true,
        name: item.name,
        model: item.model,
        ...(typeof item.plugin === "string" && item.plugin.trim() ? { plugin: item.plugin } : {}),
      };
    } finally { this.toolsetChanging = false; this.publishManagementState(); }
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
    this.requireModelChangeComplete();
    if (typeof name !== "string" || !name.trim() || typeof key !== "string" || !key.trim()) {
      throw new Error("도구와 post-setup 키를 확인해줘.");
    }
    this.requireManagementIdle();
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 도구 구성을 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.runToolsetPostSetup(name.trim(), key.trim(), target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 설치 후처리 실행을 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("설치 후처리를 실행할 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 400 || error.status === 404 || error.status === 422) throw new Error("서버가 설치 후처리를 거부했어. 도구·키를 다시 확인해줘.");
      }
      throw new Error("설치 후처리 시작 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 도구 설정을 다시 조회해 확인해줘.");
    }
    if (!current()) throw new Error("설치 후처리 시작 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.ok !== true || item.name !== "tools-post-setup" || item.key !== key.trim()) {
      throw new Error("설치 후처리 응답 형식을 확인하지 못했어.");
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
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 설치 상태를 다시 조회해줘.");
    let value: unknown;
    try { value = await gateway!.getActionStatus(action); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) return { name: action, running: false, exitCode: null };
        if (error.status === 405) throw new Error("이 서버는 설치 상태 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("설치 상태를 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("설치 상태를 확인하지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("설치 상태 조회 중 연결이 바뀌었어.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.name !== action || typeof item.running !== "boolean") {
      throw new Error("설치 상태 응답 형식을 확인하지 못했어.");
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
    this.requireManagementIdle();
    this.requireModelChangeComplete();
    if (typeof name !== "string" || !name.trim() || !env || typeof env !== "object" || Array.isArray(env)) {
      throw new Error("도구와 저장할 키를 확인해줘.");
    }
    const keys = Object.keys(env);
    if (!keys.length || keys.length > 20
      || keys.some((k) => typeof k !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
      || Object.values(env).some((v) => typeof v !== "string")) {
      throw new Error("저장할 환경 키와 값을 확인해줘.");
    }
    this.requireManagementIdle();
    return this.trackManagementRequest(() => this.setToolsetEnvRequest(name, env, target));
  }

  private async setToolsetEnvRequest(
    name: string,
    env: Record<string, string>,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<ToolsetEnvSaveResult> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 도구 구성을 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.setToolsetEnv(name.trim(), env, target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 도구 키 저장을 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("키를 저장할 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 400 || error.status === 404 || error.status === 422) {
          throw new Error(error.detail ? `서버가 키 저장을 거부했어: ${error.detail}` : "서버가 키 저장을 거부했어. 도구에 속하지 않는 키일 수 있어.");
        }
      }
      throw new Error("키 저장 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 도구 설정을 다시 조회해 확인해줘.");
    }
    if (!current()) throw new Error("키 저장 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.ok !== true || item.name !== name.trim() || !Array.isArray(item.saved)
      || !Array.isArray(item.skipped) || !(item.is_set && typeof item.is_set === "object" && !Array.isArray(item.is_set))) {
      throw new Error("키 저장 응답 형식을 확인하지 못했어.");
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

  /**
   * `GET /api/env` — 전체 env var 목록. 응답은 key-맵이며 각 행은 공개 메타만
   * 담는다(`redacted_value`는 head/tail 일부). 원문은 어떤 경로로도 오지 않는다.
   */
  async getEnvVars(
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<EnvVarRow[]> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 환경 설정을 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.getEnvVars(this.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 환경 설정 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("환경 설정을 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("서버에서 환경 설정을 불러오지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("환경 설정을 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("환경 설정 응답 형식을 확인하지 못했어.");
    }
    const rows: EnvVarRow[] = [];
    for (const [key, row] of Object.entries(value as Record<string, unknown>)) {
      if (typeof key !== "string" || !key.trim() || !row || typeof row !== "object" || Array.isArray(row)) {
        throw new Error("환경 설정 응답 형식을 확인하지 못했어.");
      }
      const r = row as Record<string, unknown>;
      if (typeof r.is_set !== "boolean" || (r.tools !== undefined && !Array.isArray(r.tools))) {
        throw new Error("환경 설정 응답 형식을 확인하지 못했어.");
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
    this.requireModelChangeComplete();
    if (typeof key !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key.trim())
      || typeof value !== "string" || !value.trim()) {
      throw new Error("저장할 키와 값을 확인해줘.");
    }
    this.requireManagementIdle();
    this.requireManagementIdle();
    return this.trackManagementRequest(() => this.setEnvVarRequest(key, value, target));
  }

  private async setEnvVarRequest(
    key: string,
    value: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<EnvVarSaveResult> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 환경 설정을 다시 불러와줘.");
    let result: unknown;
    try { result = await gateway!.setEnvVar(key.trim(), value, target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 환경 키 저장을 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("키를 저장할 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 400 || error.status === 422) {
          throw new Error(error.detail ? `서버가 저장을 거부했어: ${error.detail}` : "서버가 이 키를 저장하지 않았어.");
        }
      }
      throw new Error("키 저장 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 환경 설정을 다시 조회해 확인해줘.");
    }
    if (!current()) throw new Error("키 저장 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (item.ok !== true || item.key !== key.trim()) {
      throw new Error("키 저장 응답 형식을 확인하지 못했어.");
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
    this.requireModelChangeComplete();
    if (typeof key !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key.trim())) {
      throw new Error("삭제할 키를 확인해줘.");
    }
    this.requireManagementIdle();
    this.requireManagementIdle();
    return this.trackManagementRequest(() => this.deleteEnvVarRequest(key, target));
  }

  private async deleteEnvVarRequest(
    key: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<EnvVarDeleteResult> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 환경 설정을 다시 불러와줘.");
    let result: unknown;
    try { result = await gateway!.deleteEnvVar(key.trim(), target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("이 키는 어떤 저장소에도 없어. 목록을 다시 불러와줘.");
        if (error.status === 405) throw new Error("이 서버는 환경 키 삭제를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("키를 삭제할 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 400 || error.status === 422) {
          throw new Error(error.detail ? `서버가 삭제를 거부했어: ${error.detail}` : "서버가 이 키를 삭제하지 않았어.");
        }
      }
      throw new Error("키 삭제 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 환경 설정을 다시 조회해 확인해줘.");
    }
    if (!current()) throw new Error("키 삭제 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (item.ok !== true || item.key !== key.trim() || typeof item.removed !== "boolean") {
      throw new Error("키 삭제 응답 형식을 확인하지 못했어.");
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
      throw new Error("조회할 키를 확인해줘.");
    }
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 환경 설정을 다시 불러와줘.");
    let result: unknown;
    try { result = await gateway!.revealEnvVar(key.trim(), target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 429) throw new Error("조회 요청이 많아 잠시 제한됐어. 잠깐 뒤에 다시 시도해줘.");
        if (error.status === 404) throw new Error("이 키는 설정되어 있지 않아. 목록을 다시 불러와줘.");
        if (error.status === 405) throw new Error("이 서버는 키 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("키를 볼 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("키 조회에 실패했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("키 조회 중 연결이 바뀌었어.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (item.key !== key.trim() || typeof item.value !== "string") {
      throw new Error("키 조회 응답 형식을 확인하지 못했어.");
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
      throw new Error("검증할 키와 값을 확인해줘.");
    }
    this.requireManagementIdle();
    return this.trackManagementRequest(() => this.validateProviderCredentialRequest(key, value, apiKey, target));
  }

  private async validateProviderCredentialRequest(
    key: string,
    value: string,
    apiKey: string | undefined,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CredentialValidation> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 환경 설정을 다시 불러와줘.");
    let result: unknown;
    try {
      result = await gateway!.validateProviderCredential(key.trim(), value, apiKey?.trim() || undefined, target.profileId);
    } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 키 검증을 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("키를 검증할 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("키 검증에 실패했어. 검증 없이 저장하거나 다시 시도해줘.");
    }
    if (!current()) throw new Error("키 검증 중 연결이 바뀌었어.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (typeof item.ok !== "boolean" || typeof item.reachable !== "boolean") {
      throw new Error("키 검증 응답 형식을 확인하지 못했어.");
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
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 계정 목록을 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.listOAuthProviders(this.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 계정 목록 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("계정 목록을 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("서버에서 계정 목록을 불러오지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("계정 목록을 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (!Array.isArray(item.providers)) throw new Error("계정 목록 응답 형식을 확인하지 못했어.");
    const ids = new Set<string>();
    return (item.providers as unknown[]).map((row: unknown): OAuthProvider => {
      const p = row && typeof row === "object" ? row as Record<string, unknown> : {};
      const status = p.status && typeof p.status === "object" ? p.status as Record<string, unknown> : {};
      if (typeof p.id !== "string" || !p.id.trim() || ids.has(p.id) || typeof p.flow !== "string"
        || typeof status.logged_in !== "boolean") {
        throw new Error("계정 목록 응답 형식을 확인하지 못했어.");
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
    this.requireManagementIdle();
    if (typeof providerId !== "string" || !providerId.trim()) throw new Error("provider를 확인해줘.");
    this.requireManagementIdle();
    return this.trackManagementRequest(() => this.startOAuthLoginRequest(providerId, target));
  }

  private async startOAuthLoginRequest(
    providerId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<OAuthStartResult> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 계정 목록을 다시 불러와줘.");
    let result: unknown;
    try { result = await gateway!.startOAuthLogin(providerId.trim(), target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 OAuth 로그인을 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("로그인을 시작할 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 400 || error.status === 422) {
          throw new Error(error.detail ?? "이 provider는 앱에서 로그인을 시작할 수 없어. 안내된 CLI 절차를 따라줘.");
        }
        if (error.status === 501) throw new Error(error.detail ?? "이 서버는 이 provider의 로그인을 지원하지 않아.");
      }
      throw new Error("로그인 시작 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("로그인 시작 중 연결이 바뀌었어. 계정 목록을 다시 조회해줘.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (typeof item.session_id !== "string" || !item.session_id.trim() || typeof item.flow !== "string") {
      throw new Error("로그인 시작 응답 형식을 확인하지 못했어.");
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
    this.requireManagementIdle();
    if (typeof providerId !== "string" || !providerId.trim() || typeof sessionId !== "string"
      || !sessionId.trim() || typeof code !== "string" || !code.trim()) {
      throw new Error("provider·세션·코드를 확인해줘.");
    }
    this.requireManagementIdle();
    return this.trackManagementRequest(() => this.submitOAuthCodeRequest(providerId, sessionId, code, target));
  }

  private async submitOAuthCodeRequest(
    providerId: string,
    sessionId: string,
    code: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<OAuthSubmitResult> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결이 바뀌었어. 로그인을 처음부터 다시 시작해줘.");
    let result: unknown;
    try {
      result = await gateway!.submitOAuthCode(providerId.trim(), sessionId.trim(), code.trim(), target.profileId);
    } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 코드 제출을 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("코드를 제출할 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 400 || error.status === 404 || error.status === 422) {
          throw new Error(error.detail ?? "서버가 코드 제출을 거부했어. 세션이 만료됐을 수 있어 — 로그인을 다시 시작해줘.");
        }
      }
      throw new Error("코드 제출 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어.");
    }
    if (!current()) throw new Error("코드 제출 중 연결이 바뀌었어. 계정 목록을 다시 조회해줘.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (typeof item.ok !== "boolean") throw new Error("코드 제출 응답 형식을 확인하지 못했어.");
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
      throw new Error("provider와 세션을 확인해줘.");
    }
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결이 바뀌었어. 진행 중인 로그인 상태는 다시 확인할 수 없어.");
    let result: unknown;
    try { result = await gateway!.pollOAuthSession(providerId.trim(), sessionId.trim(), target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("로그인 세션이 만료되거나 없어. 로그인을 다시 시작해줘.");
        if (error.status === 400) throw new Error(error.detail ?? "세션과 provider가 맞지 않아.");
        if (error.status === 405) throw new Error("이 서버는 로그인 상태 조회를 지원하지 않아.");
      }
      throw new Error("로그인 상태를 확인하지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("로그인 상태 조회 중 연결이 바뀌었어.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (item.session_id !== sessionId.trim() || typeof item.status !== "string" || !item.status) {
      throw new Error("로그인 상태 응답 형식을 확인하지 못했어.");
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
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("취소할 세션을 확인해줘.");
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결이 바뀌었어. 취소 여부는 서버 세션 상태로 확인해줘.");
    let result: unknown;
    try { result = await gateway!.cancelOAuthSession(sessionId.trim(), target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 로그인 취소를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("로그인을 취소할 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("로그인 취소 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어.");
    }
    if (!current()) throw new Error("로그인 취소 중 연결이 바뀌었어.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (typeof item.ok !== "boolean") throw new Error("로그인 취소 응답 형식을 확인하지 못했어.");
    const optStr = (v: unknown) => typeof v === "string" && v.trim() ? v : undefined;
    return { ok: item.ok, sessionId: optStr(item.session_id), message: optStr(item.message) };
  }

  /** `DELETE /api/providers/oauth/{id}` — 자동 해제 불가 provider는 400+안내다. */
  async disconnectOAuthProvider(
    providerId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<OAuthDisconnectResult> {
    this.requireManagementIdle();
    if (typeof providerId !== "string" || !providerId.trim()) throw new Error("해제할 provider를 확인해줘.");
    this.requireManagementIdle();
    return this.trackManagementRequest(() => this.disconnectOAuthProviderRequest(providerId, target));
  }

  private async disconnectOAuthProviderRequest(
    providerId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<OAuthDisconnectResult> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 계정 목록을 다시 불러와줘.");
    let result: unknown;
    try { result = await gateway!.disconnectOAuthProvider(providerId.trim(), target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 계정 해제를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("계정을 해제할 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 400 || error.status === 422) {
          throw new Error(error.detail ?? "이 provider는 자동 해제할 수 없어. 안내된 절차를 따라줘.");
        }
      }
      throw new Error("계정 해제 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 계정 목록을 다시 조회해줘.");
    }
    if (!current()) throw new Error("계정 해제 중 연결이 바뀌었어. 계정 목록을 다시 조회해줘.");
    const item = result && typeof result === "object" ? result as Record<string, unknown> : {};
    if (typeof item.ok !== "boolean" || item.provider !== providerId.trim()) {
      throw new Error("계정 해제 응답 형식을 확인하지 못했어.");
    }
    return { ok: item.ok, provider: item.provider };
  }

  /**
   * `GET /api/cron/jobs?profile=` — 현재 연결 프로필의 예약 작업 목록.
   * `state`는 서버의 effective state를 그대로 통과시킨다. `latest_execution`의
   * `claimed`/`running`만 "실행 중"으로 취급할 수 있다 — 과거 실행 상태를
   * 현재 실행으로 표시하면 안 된다(C01 계약).
   */
  async listCronJobs(
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronJobSummary[]> {
    const profileId = this.requireCronProfile();
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 예약 작업을 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.listCronJobs(profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 예약 작업 조회를 지원하지 않아.");
        if (error.status === 404) throw new Error("예약 작업이나 API 경로를 찾지 못했어. 현재 연결과 프로필을 확인해줘.");
        if (error.status === 401 || error.status === 403) throw new Error("예약 작업을 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("서버에서 예약 작업을 불러오지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("예약 작업을 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    if (!Array.isArray(value)) throw new Error("예약 작업 응답 형식을 확인하지 못했어.");
    const ids = new Set<string>();
    return (value as unknown[]).map((row) => this.normalizeCronJob(row, ids));
  }

  /** `GET /api/cron/jobs`·mutation 응답의 잡 행 정규화 — ids가 주어지면 중복 id도 거부한다. */
  private normalizeCronJob(row: unknown, ids?: Set<string>): CronJobSummary {
    const optStr = (v: unknown) => typeof v === "string" && v.trim() ? v : undefined;
    const j = row && typeof row === "object" ? row as Record<string, unknown> : {};
    if (typeof j.id !== "string" || !j.id.trim() || (ids?.has(j.id) ?? false)
      || typeof j.enabled !== "boolean") {
      throw new Error("예약 작업 응답 형식을 확인하지 못했어.");
    }
    ids?.add(j.id);
    const schedule = j.schedule && typeof j.schedule === "object" ? j.schedule as Record<string, unknown> : {};
    const latest = j.latest_execution && typeof j.latest_execution === "object"
      ? j.latest_execution as Record<string, unknown> : undefined;
    const latestExecution: CronJobExecution | undefined = latest && typeof latest.id === "string" && typeof latest.status === "string"
      ? {
          id: latest.id,
          source: optStr(latest.source) ?? "",
          status: latest.status,
          claimedAt: optStr(latest.claimed_at),
          startedAt: optStr(latest.started_at),
          finishedAt: optStr(latest.finished_at),
          error: optStr(latest.error),
        }
      : undefined;
    return {
      id: j.id,
      name: optStr(j.name) ?? j.id,
      prompt: typeof j.prompt === "string" ? j.prompt : "",
      scheduleDisplay: optStr(j.schedule_display),
      scheduleKind: optStr(schedule.kind),
      enabled: j.enabled,
      state: optStr(j.state) ?? "scheduled",
      pausedAt: optStr(j.paused_at),
      nextRunAt: optStr(j.next_run_at),
      lastRunAt: optStr(j.last_run_at),
      lastStatus: optStr(j.last_status),
      lastError: optStr(j.last_error),
      lastDeliveryError: optStr(j.last_delivery_error),
      failureStreak: typeof j.failure_streak === "number" && Number.isFinite(j.failure_streak) ? j.failure_streak : 0,
      deliver: optStr(j.deliver),
      noAgent: j.no_agent === true,
      createdAt: optStr(j.created_at),
      profile: optStr(j.profile) ?? this.summary.profileId ?? "",
      isDefaultProfile: j.is_default_profile === true,
      ...(latestExecution ? { latestExecution } : {}),
    };
  }

  /**
   * `GET /api/cron/jobs/{id}/runs?profile=` — 잡의 agent 실행 세션 이력.
   * `no_agent` 실행은 session row를 남기지 않으므로 빈 목록이 "실행된 적 없음"을
   * 뜻하지 않는다 — UI는 잡의 `lastRunAt`/`latestExecution`을 함께 보여준다.
   */
  async getCronJobRuns(
    jobId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronJobRunList> {
    const profileId = this.requireCronProfile();
    if (typeof jobId !== "string" || !jobId.trim()) throw new Error("작업을 확인해줘.");
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 실행 이력을 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.getCronJobRuns(jobId.trim(), profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 실행 이력 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("실행 이력을 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("서버에서 실행 이력을 불러오지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("실행 이력을 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (!Array.isArray(item.runs)) throw new Error("실행 이력 응답 형식을 확인하지 못했어.");
    const optStr = (v: unknown) => typeof v === "string" && v.trim() ? v : undefined;
    const runs = (item.runs as unknown[]).map((row: unknown): CronJobRun => {
      const s = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof s.id !== "string" || !s.id.trim() || typeof s.started_at !== "number" || !Number.isFinite(s.started_at)) {
        throw new Error("실행 이력 응답 형식을 확인하지 못했어.");
      }
      return {
        id: s.id,
        title: optStr(s.title),
        preview: optStr(s.preview),
        model: optStr(s.model),
        startedAt: s.started_at,
        endedAt: typeof s.ended_at === "number" && Number.isFinite(s.ended_at) ? s.ended_at : undefined,
        isActive: s.is_active === true,
        archived: s.archived === true,
        messageCount: typeof s.message_count === "number" && Number.isFinite(s.message_count) ? s.message_count : undefined,
        profile: optStr(s.profile),
      };
    });
    return {
      runs,
      limit: typeof item.limit === "number" && Number.isFinite(item.limit) ? item.limit : runs.length,
    };
  }

  /** create/update 입력을 서버 필드로 옮긴다 — 값이 있는 키만 보낸다. */
  private cronJobPayload(input: CronJobInput, forUpdate: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {};
    if (input.name !== undefined) body.name = input.name;
    if (input.prompt !== undefined) body.prompt = input.prompt;
    if (input.schedule !== undefined) body.schedule = input.schedule;
    if (input.deliver !== undefined) body.deliver = input.deliver;
    if (input.script !== undefined) body.script = input.script;
    if (input.noAgent !== undefined) body.no_agent = input.noAgent;
    if (forUpdate) return body;
    // 생성은 서버 검증과 같은 최소 조합만 클라이언트에서도 확인한다 —
    // prompt·script·skills가 전부 빈 payload와 no_agent인데 script 없음은 400.
    if (typeof body.schedule !== "string" || !body.schedule.trim()) {
      throw new Error("일정을 입력해줘 — 예: every 1h, 30 9 * * *, at 2026-09-18 09:00.");
    }
    if (body.no_agent === true && (typeof body.script !== "string" || !body.script.trim())) {
      throw new Error("스크립트 실행을 켰으면 실행할 스크립트 파일명을 입력해줘.");
    }
    if (typeof body.prompt !== "string" || !body.prompt.trim()) {
      if (typeof body.script !== "string" || !body.script.trim()) {
        throw new Error("실행할 프롬프트나 스크립트를 입력해줘.");
      }
    }
    return body;
  }

  /**
   * `POST /api/cron/jobs?profile=` — 잡 생성. 424(`job_saved:true`)는
   * 실패가 아니라 "저장됐지만 스케줄러 등록 실패"라 결과로 돌려준다 — 재생성하면
   * 같은 잡이 두 개 생기므로 수정/resume으로 재시도해야 한다(C01 계약).
   */
  async createCronJob(
    input: CronJobInput,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronJobMutationResult> {
    const profileId = this.requireCronProfile();
    const body = this.cronJobPayload(input, false);
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 예약 작업을 다시 만들어줘.");
    let value: unknown;
    try { value = await gateway!.createCronJob(body, profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 424) {
          // 실제 응답은 {detail:{error,job_id,job_saved,...}} — detail 객체 안에
          // 구조화 필드가 들어온다(구형 서버의 top-level 형태도 함께 받는다).
          const d = error.body?.detail && typeof error.body.detail === "object"
            ? error.body.detail as Record<string, unknown>
            : error.body ?? {};
          return {
            ok: false,
            jobSaved: d.job_saved === true,
            jobId: typeof d.job_id === "string" ? d.job_id : undefined,
            error: error.detail ?? "잡은 저장됐지만 스케줄러 등록에 실패했어.",
          };
        }
        if (error.status === 400) throw new Error(error.detail ?? "예약 작업 입력을 확인해줘.");
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 예약 작업 생성을 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("예약 작업을 바꿀 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("서버에 예약 작업을 만들지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("예약 작업을 만드는 동안 연결이 바뀌었어. 목록을 다시 불러와줘.");
    return { ok: true, job: this.normalizeCronJob(value) };
  }

  /**
   * `PUT /api/cron/jobs/{id}?profile=` — `{updates:{...}}` 부분 갱신.
   * schedule 문자열도 서버가 재파싱해 `next_run_at`을 재계산한다.
   * terminal 잡을 활성화하는 갱신은 서버가 400으로 거절한다.
   */
  async updateCronJob(
    jobId: string,
    input: CronJobInput,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronJobMutationResult> {
    const profileId = this.requireCronProfile();
    if (typeof jobId !== "string" || !jobId.trim()) throw new Error("작업을 확인해줘.");
    const updates = this.cronJobPayload(input, true);
    if (Object.keys(updates).length === 0) throw new Error("바꿀 항목을 입력해줘.");
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 예약 작업을 다시 수정해줘.");
    let value: unknown;
    try { value = await gateway!.updateCronJob(jobId.trim(), updates, profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 400) throw new Error(error.detail ?? "예약 작업 수정 내용을 확인해줘.");
        if (error.status === 404) throw new Error("작업을 찾지 못했어. 목록을 다시 불러와줘.");
        if (error.status === 405) throw new Error("이 서버는 예약 작업 수정을 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("예약 작업을 바꿀 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("서버에서 예약 작업을 수정하지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("예약 작업을 수정하는 동안 연결이 바뀌었어. 목록을 다시 불러와줘.");
    const job = this.normalizeCronJob(value);
    if (job.id !== jobId.trim()) throw new Error("예약 작업 응답 형식을 확인하지 못했어.");
    return { ok: true, job };
  }

  /**
   * `POST .../{id}/pause|resume?profile=` — 실행 여부 토글. pause는
   * `enabled=false,state=paused`, resume은 `next_run_at`을 지금부터 재계산한다.
   * terminal/미존재 잡은 서버가 404로 거절한다.
   */
  async setCronJobPaused(
    jobId: string,
    paused: boolean,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronJobMutationResult> {
    const profileId = this.requireCronProfile();
    if (typeof jobId !== "string" || !jobId.trim()) throw new Error("작업을 확인해줘.");
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 예약 작업 상태를 다시 바꿔줘.");
    let value: unknown;
    try {
      value = paused
        ? await gateway!.pauseCronJob(jobId.trim(), profileId)
        : await gateway!.resumeCronJob(jobId.trim(), profileId);
    } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 400) throw new Error(error.detail ?? "이 상태에서는 바꿀 수 없어.");
        if (error.status === 404) throw new Error("작업을 찾을 수 없거나 이미 끝난 상태야. 목록을 다시 불러와줘.");
        if (error.status === 405) throw new Error("이 서버는 예약 작업 일시정지·재개를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("예약 작업을 바꿀 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error(paused ? "서버에서 예약 작업을 멈추지 못했어. 다시 시도해줘." : "서버에서 예약 작업을 다시 켜지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("예약 작업 상태를 바꾸는 동안 연결이 바뀌었어. 목록을 다시 불러와줘.");
    return { ok: true, job: this.normalizeCronJob(value) };
  }

  /**
   * `POST .../{id}/trigger?profile=` — 수동 실행. 동기 호출이라 반환된 잡에는
   * 실행 결과(last_run_at/last_status)가 이미 반영돼 있다. paused 잡은 서버가
   * force=True로 원자적 resume+실행한다. 409는 서버 버전에 따라 claim 또는 실행 조건 충돌을
   * 뜻하므로 `conflict`로, 응답 미수신(타임아웃·끊김·대상 변경)은 실패가
   * 아니라 `outcomeUnknown`으로 돌려준다 — 서버 측 실행은 계속됐을 수 있으니
   * 호출자는 목록을 다시 불러 회수해야 한다(C01 §7).
   */
  async triggerCronJob(
    jobId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronJobMutationResult> {
    const profileId = this.requireCronProfile();
    if (typeof jobId !== "string" || !jobId.trim()) throw new Error("작업을 확인해줘.");
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 예약 작업을 다시 실행해줘.");
    let value: unknown;
    try { value = await gateway!.triggerCronJob(jobId.trim(), profileId); } catch (error) {
      if (!current()) return { ok: false, outcomeUnknown: true,
        error: "실행 응답 전에 연결이 바뀌었어. 서버 상태를 다시 조회해줘." };
      if (error instanceof GatewayAuthError) {
        if (error.status === 409) {
          return {
            ok: false,
            conflict: true,
            error: "서버가 실행 요청의 충돌을 보고했어. 실행 여부는 목록과 이력을 다시 조회해 확인해줘.",
          };
        }
        if (error.status === 400) throw new Error(error.detail ?? "이 상태에서는 실행할 수 없어.");
        if (error.status === 404) throw new Error("작업을 찾지 못했어. 목록을 다시 불러와줘.");
        if (error.status === 405) throw new Error("이 서버는 예약 작업 수동 실행을 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("예약 작업을 실행할 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      return {
        ok: false,
        outcomeUnknown: true,
        error: "실행 응답을 받지 못했어 — 서버에서는 계속 실행됐을 수 있어. 목록을 다시 불러와 결과를 확인해줘.",
      };
    }
    if (!current()) {
      return {
        ok: false,
        outcomeUnknown: true,
        error: "실행이 끝나기 전에 연결이 바뀌었어 — 서버에서는 계속 실행됐을 수 있어. 목록을 다시 불러와줘.",
      };
    }
    return { ok: true, job: this.normalizeCronJob(value) };
  }

  /** `DELETE /api/cron/jobs/{id}?profile=` — 잡 삭제. 되돌릴 수 없다. */
  async deleteCronJob(
    jobId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronJobMutationResult> {
    const profileId = this.requireCronProfile();
    if (typeof jobId !== "string" || !jobId.trim()) throw new Error("작업을 확인해줘.");
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 예약 작업을 다시 삭제해줘.");
    let value: unknown;
    try { value = await gateway!.deleteCronJob(jobId.trim(), profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("작업을 찾지 못했어. 목록을 다시 불러와줘.");
        if (error.status === 405) throw new Error("이 서버는 예약 작업 삭제를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("예약 작업을 바꿀 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("서버에서 예약 작업을 삭제하지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("예약 작업을 삭제하는 동안 연결이 바뀌었어. 목록을 다시 불러와줘.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.ok !== true) throw new Error("예약 작업 삭제 응답 형식을 확인하지 못했어.");
    return { ok: true };
  }

  /**
   * `GET /api/cron/delivery-targets` — deliver 선택지. `local` + `bot-chat:<프로필>`만
   * 1차 지원이고 나머지 플랫폼 대상은 미검증으로 표시한다(C01 계약).
   */
  async getCronDeliveryTargets(
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronDeliveryTarget[]> {
    const profileId = this.requireCronProfile();
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 전달 대상을 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.getCronDeliveryTargets(); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 전달 대상 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("전달 대상을 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("서버에서 전달 대상을 불러오지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("전달 대상을 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (!Array.isArray(item.targets)) throw new Error("전달 대상 응답 형식을 확인하지 못했어.");
    return (item.targets as unknown[]).map((row): CronDeliveryTarget => {
      const t = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof t.id !== "string" || !t.id.trim()) throw new Error("전달 대상 응답 형식을 확인하지 못했어.");
      return {
        id: t.id,
        name: typeof t.name === "string" && t.name.trim() ? t.name : undefined,
        homeTargetSet: t.home_target_set === true,
      };
    });
  }

  async listProfileSkills(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<ProfileSkillList> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 스킬 설정을 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.listProfileSkills(this.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 스킬 설정 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("스킬 설정을 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("서버에서 스킬 설정을 불러오지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("스킬 설정을 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    if (!Array.isArray(value)) throw new Error("스킬 설정 응답 형식을 확인하지 못했어.");
    // 이름·설명은 사용자와 Hub가 쓴 SKILL.md frontmatter에서 그대로 나온다. 항목 하나가
    // 어긋났다고 목록 전체를 버리면 정상 스킬의 켜기·끄기까지 막힌다. 이름이나 활성화 상태를
    // 읽지 못한 항목만 건너뛰고 그 수를 알린다. 설명이 문자열이 아니면 행은 남기고 설명만
    // 비운다. 토글은 이름과 상태만 있으면 되므로 설명 때문에 행을 버리지 않는다.
    const names = new Set<string>();
    const skills: ProfileSkillSummary[] = [];
    let skipped = 0;
    for (const row of value) {
      const item = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof item.name !== "string" || !item.name.trim() || names.has(item.name)
        || typeof item.enabled !== "boolean") { ++skipped; continue; }
      names.add(item.name);
      skills.push({ name: item.name, description: typeof item.description === "string" ? item.description : "",
        enabled: item.enabled,
        ...(typeof item.category === "string" && item.category.trim() ? { category: item.category } : {}),
        ...(typeof item.provenance === "string" && item.provenance.trim() ? { provenance: item.provenance } : {}) });
    }
    return { skills, skipped };
  }

  async setProfileSkillEnabled(
    name: string,
    enabled: boolean,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillToggleResult> {
    this.requireModelChangeComplete();
    if (typeof name !== "string" || !name.trim()) throw new Error("스킬 이름을 확인해줘.");
    if (typeof enabled !== "boolean") throw new Error("스킬 활성화 상태를 확인해줘.");
    this.requireManagementIdle();
    this.profileSkillChanging = true; this.publishManagementState();
    try {
      const gateway = this.gateway;
      const requestGeneration = this.connectionGeneration;
      const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
        && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
      if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 스킬 설정을 다시 불러와줘.");
      let value: unknown;
      try { value = await gateway!.setProfileSkillEnabled(name, enabled, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404 || error.status === 405) throw new Error("이 서버는 스킬 설정 변경을 지원하지 않아.");
          if (error.status === 401 || error.status === 403) throw new Error("스킬 설정을 변경할 권한이 없어. Gateway 로그인을 확인해줘.");
          if (error.status === 400 || error.status === 422) throw new Error("스킬 이름이나 변경 형식을 서버가 거부했어. 현재 서버의 스킬 목록을 다시 확인해줘.");
        }
        throw new Error("스킬 설정 변경 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 스킬 설정 조회로 상태를 확인해줘.");
      }
      if (!current()) throw new Error("스킬 설정 변경 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true || item.name !== name || item.enabled !== enabled) {
        throw new Error("스킬 설정 변경 응답 형식을 확인하지 못했어.");
      }
      return { ok: true, name, enabled };
    } finally { this.profileSkillChanging = false; this.publishManagementState(); }
  }

  /**
   * 설치된 스킬의 SKILL.md 본문을 읽는다. 반환 `name`이 요청한 이름과 다르면
   * 다른 대상이 읽힌 것이므로 버린다. 본문은 표시용 데이터이며 실행하지 않는다.
   */
  async getSkillContent(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillContent> {
    if (typeof name !== "string" || !name.trim()) throw new Error("스킬 이름을 확인해줘.");
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 스킬 본문을 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.getSkillContent(name, target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("이 스킬이나 SKILL.md 파일을 서버에서 찾지 못했어. 목록을 다시 불러와줘.");
        if (error.status === 405) throw new Error("이 서버는 스킬 본문 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("스킬 본문을 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 400 || error.status === 422) throw new Error("스킬 이름을 서버가 거부했어. 현재 목록의 이름을 다시 확인해줘.");
      }
      throw new Error("서버에서 스킬 본문을 불러오지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("스킬 본문을 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.name !== name || typeof item.content !== "string") {
      throw new Error("스킬 본문 응답 형식을 확인하지 못했어.");
    }
    return {
      name,
      content: item.content,
      ...(typeof item.path === "string" && item.path.trim() ? { path: item.path } : {}),
    };
  }

  /** 스킬 쓰기(생성·교체·삭제)의 공통 가드. 실행 중이면 상태와 어긋날 수 있어 거부한다. */
  private beginSkillWrite(target: Pick<ConnectionSummary, "baseUrl" | "profileId">) {
    this.requireModelChangeComplete();
    this.requireManagementIdle();
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 스킬을 다시 불러와줘.");
    this.profileSkillChanging = true; this.publishManagementState();
    return { gateway: gateway!, current };
  }

  private mapSkillWriteResult(value: unknown, name: string): SkillWriteResult {
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.success !== true || typeof item.message !== "string") {
      throw new Error("스킬 쓰기 응답 형식을 확인하지 못했어.");
    }
    const lintWarnings = Array.isArray(item.lint_warnings)
      ? item.lint_warnings
        .map((w) => (w && typeof w === "object" && typeof (w as Record<string, unknown>).message === "string"
          ? (w as Record<string, unknown>).message as string : undefined))
        .filter((w): w is string => Boolean(w))
      : undefined;
    return {
      ok: true, name, message: item.message,
      ...(typeof item.path === "string" && item.path.trim() ? { path: item.path } : {}),
      ...(lintWarnings?.length ? { lintWarnings } : {}),
    };
  }

  /**
   * 새 스킬을 만든다. 이름·frontmatter·크기 검증과 보안 스캔·실패 롤백은 전부
   * 서버가 수행하며, 여기서는 대상 고정과 응답 형식만 확인한다.
   */
  async createProfileSkill(
    name: string, content: string, category: string | undefined,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillWriteResult> {
    if (typeof name !== "string" || !name.trim()) throw new Error("스킬 이름을 확인해줘.");
    if (typeof content !== "string" || !content.trim()) throw new Error("스킬 본문을 확인해줘.");
    const { gateway, current } = this.beginSkillWrite(target);
    try {
      let value: unknown;
      try { value = await gateway.createSkill(name, content, category, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404 || error.status === 405) throw new Error("이 서버는 스킬 생성을 지원하지 않아.");
          if (error.status === 401 || error.status === 403) throw new Error("스킬을 만들 권한이 없어. Gateway 로그인을 확인해줘.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 스킬 생성을 거부했어. 이름·frontmatter·크기·보안 스캔 결과를 확인하고 다시 시도해줘.");
        }
        throw new Error("스킬 생성 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 스킬 목록을 다시 조회해 확인해줘.");
      }
      if (!current()) throw new Error("스킬 생성 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
      return this.mapSkillWriteResult(value, name);
    } finally { this.profileSkillChanging = false; this.publishManagementState(); }
  }

  /**
   * 기존 스킬의 SKILL.md를 전체 교체한다. hub·bundled 대상도 서버가 허용하면
   * 쓸 수 있지만 덮어쓰기 의미는 renderer가 미리 알린다. org-mirror·보호 대상은
   * 서버가 거부한다.
   */
  async updateProfileSkillContent(
    name: string, content: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillWriteResult> {
    if (typeof name !== "string" || !name.trim()) throw new Error("스킬 이름을 확인해줘.");
    if (typeof content !== "string" || !content.trim()) throw new Error("스킬 본문을 확인해줘.");
    const { gateway, current } = this.beginSkillWrite(target);
    try {
      let value: unknown;
      try { value = await gateway.updateSkillContent(name, content, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404) throw new Error("이 스킬을 서버에서 찾지 못했어. 목록을 다시 불러와줘.");
          if (error.status === 405) throw new Error("이 서버는 스킬 편집을 지원하지 않아.");
          if (error.status === 401 || error.status === 403) throw new Error("스킬을 편집할 권한이 없어. Gateway 로그인을 확인해줘.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 스킬 편집을 거부했어. frontmatter·크기·보안 스캔 결과나 보호 대상 여부를 확인해줘.");
        }
        throw new Error("스킬 편집 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 스킬 본문을 다시 불러와 확인해줘.");
      }
      if (!current()) throw new Error("스킬 편집 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
      const result = this.mapSkillWriteResult(value, name);
      return result;
    } finally { this.profileSkillChanging = false; this.publishManagementState(); }
  }

  /**
   * 스킬을 삭제한다. 서버의 learning-node 삭제 경로를 쓰며 영구 삭제가 아니라
   * 아카이브(복구 가능)다. pinned·bundled·hub-installed·external 대상은 서버가
   * 거부하고, renderer도 provenance로 1차 가드한다.
   */
  async deleteProfileSkill(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillDeleteResult> {
    if (typeof name !== "string" || !name.trim()) throw new Error("스킬 이름을 확인해줘.");
    const { gateway, current } = this.beginSkillWrite(target);
    try {
      let value: unknown;
      try { value = await gateway.deleteSkillNode(name, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404) throw new Error("이 스킬을 서버에서 찾지 못했어. 목록을 다시 불러와줘.");
          if (error.status === 405) throw new Error("이 서버는 스킬 삭제를 지원하지 않아.");
          if (error.status === 401 || error.status === 403) throw new Error("스킬을 삭제할 권한이 없어. Gateway 로그인을 확인해줘.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 스킬 삭제를 거부했어. pinned·bundled·hub-installed·외부 경로 대상은 삭제할 수 없어.");
        }
        throw new Error("스킬 삭제 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 스킬 목록을 다시 조회해 확인해줘.");
      }
      if (!current()) throw new Error("스킬 삭제 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true || typeof item.message !== "string") {
        throw new Error("스킬 삭제 응답 형식을 확인하지 못했어.");
      }
      return { ok: true, name, message: item.message };
    } finally { this.profileSkillChanging = false; this.publishManagementState(); }
  }

  /** hub 검색·featured 항목의 공통 매핑. identifier가 없으면 호출 대상이 아니다. */
  private mapHubItem(row: unknown): SkillHubItem | undefined {
    const item = row && typeof row === "object" ? row as Record<string, unknown> : {};
    if (typeof item.identifier !== "string" || !item.identifier.trim()
      || typeof item.name !== "string" || !item.name.trim()) return undefined;
    return {
      name: item.name,
      description: typeof item.description === "string" ? item.description : "",
      source: typeof item.source === "string" ? item.source : "",
      identifier: item.identifier,
      trustLevel: typeof item.trust_level === "string" ? item.trust_level : "community",
      ...(typeof item.repo === "string" && item.repo.trim() ? { repo: item.repo } : {}),
      tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === "string") : [],
    };
  }

  /** installed 맵(identifier → lock 항목)을 렌더러용 참조 목록으로 바꾼다. */
  private mapInstalled(value: unknown): SkillHubInstallRef[] {
    const rows = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const out: SkillHubInstallRef[] = [];
    for (const [identifier, entry] of Object.entries(rows)) {
      if (!identifier.trim()) continue;
      const name = entry && typeof entry === "object"
        ? (entry as Record<string, unknown>).name : undefined;
      out.push({
        identifier,
        ...(typeof name === "string" && name.trim() ? { name } : {}),
      });
    }
    return out;
  }

  /**
   * Skills Hub 출처·featured·설치됨 표시를 읽는다. 읽기 전용 — 조회가
   * 설치나 스킬 토글을 일으키지 않는다.
   */
  async listSkillHubSources(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<SkillHubSources> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 Skills Hub를 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.listSkillHubSources(this.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 Skills Hub 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("Skills Hub를 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("서버에서 Skills Hub 출처를 불러오지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("Skills Hub를 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const sourceRows = Array.isArray(item.sources) ? item.sources : [];
    const sources: SkillHubSource[] = [];
    for (const row of sourceRows) {
      const s = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof s.id !== "string" || !s.id.trim()) continue;
      sources.push({
        id: s.id,
        label: typeof s.label === "string" && s.label.trim() ? s.label : s.id,
        searchable: s.searchable !== false,
        ...(typeof s.available === "boolean" ? { available: s.available } : {}),
        ...(typeof s.rate_limited === "boolean" ? { rateLimited: s.rate_limited } : {}),
      });
    }
    const featured: SkillHubItem[] = [];
    if (Array.isArray(item.featured)) {
      for (const row of item.featured) {
        const mapped = this.mapHubItem(row);
        if (mapped) featured.push(mapped);
      }
    }
    return {
      sources,
      indexAvailable: item.index_available === true,
      featured,
      installed: this.mapInstalled(item.installed),
    };
  }

  /**
   * Skills Hub를 검색한다. 검색은 읽기 동작이며 설치·토글을 발생시키지 않는다.
   * 늦게 도착한 결과나 바뀐 대상의 결과는 호출부 epoch 검사로 폐기한다.
   */
  async searchSkillHub(
    q: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubSearchResult> {
    if (typeof q !== "string" || !q.trim()) throw new Error("검색어를 입력해줘.");
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 검색을 다시 해줘.");
    let value: unknown;
    try { value = await gateway!.searchSkillHub(q.trim(), this.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 Skills Hub 검색을 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("Skills Hub 검색 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("Skills Hub 검색을 완료하지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("검색하는 동안 연결이 바뀌었어. 다시 검색해줘.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const results: SkillHubItem[] = [];
    if (Array.isArray(item.results)) {
      for (const row of item.results) {
        const mapped = this.mapHubItem(row);
        if (mapped) results.push(mapped);
      }
    }
    const sourceCounts: Record<string, number> = {};
    if (item.source_counts && typeof item.source_counts === "object") {
      for (const [key, count] of Object.entries(item.source_counts as Record<string, unknown>)) {
        if (key.trim() && typeof count === "number" && Number.isSafeInteger(count)) sourceCounts[key] = count;
      }
    }
    return {
      results,
      sourceCounts,
      timedOut: Array.isArray(item.timed_out)
        ? item.timed_out.filter((s): s is string => typeof s === "string") : [],
      installed: this.mapInstalled(item.installed),
    };
  }

  /** Hub 스킬의 SKILL.md·파일 목록을 설치 없이 읽는다. */
  async previewSkillHub(
    identifier: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubPreview> {
    if (typeof identifier !== "string" || !identifier.trim()) throw new Error("스킬 식별자를 확인해줘.");
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 미리보기를 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.previewSkillHub(identifier, this.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("Hub에서 이 스킬을 찾지 못했어. 식별자를 확인하고 다시 검색해줘.");
        if (error.status === 405) throw new Error("이 서버는 Hub 미리보기를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("Hub 미리보기 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 400 || error.status === 422) throw new Error("스킬 식별자를 서버가 거부했어.");
      }
      throw new Error("Hub 미리보기를 불러오지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("미리보기를 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (typeof item.identifier !== "string" || item.identifier !== identifier
      || typeof item.skill_md !== "string") {
      throw new Error("Hub 미리보기 응답 형식을 확인하지 못했어.");
    }
    return {
      name: typeof item.name === "string" && item.name.trim() ? item.name : identifier,
      description: typeof item.description === "string" ? item.description : "",
      source: typeof item.source === "string" ? item.source : "",
      identifier,
      trustLevel: typeof item.trust_level === "string" ? item.trust_level : "community",
      ...(typeof item.repo === "string" && item.repo.trim() ? { repo: item.repo } : {}),
      tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === "string") : [],
      skillMd: item.skill_md,
      files: Array.isArray(item.files) ? item.files.filter((f): f is string => typeof f === "string") : [],
    };
  }

  /**
   * Hub 스킬에 설치 시 검사와 같은 스캔을 실행한다. 설치하지 않는다.
   * 결과의 verdict·policy는 서버 평가일 뿐 절대적 안전 보장이 아니다.
   */
  async scanSkillHub(
    identifier: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubScan> {
    if (typeof identifier !== "string" || !identifier.trim()) throw new Error("스킬 식별자를 확인해줘.");
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 검사를 다시 해줘.");
    let value: unknown;
    try { value = await gateway!.scanSkillHub(identifier, this.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("Hub에서 이 스킬을 찾지 못했어. 식별자를 확인하고 다시 검색해줘.");
        if (error.status === 405) throw new Error("이 서버는 Hub 검사를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("Hub 검사 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 400 || error.status === 422) throw new Error("스킬 식별자를 서버가 거부했어.");
      }
      throw new Error("Hub 검사를 완료하지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("검사하는 동안 연결이 바뀌었어. 다시 검사해줘.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (typeof item.identifier !== "string" || item.identifier !== identifier
      || typeof item.verdict !== "string" || typeof item.policy !== "string") {
      throw new Error("Hub 검사 응답 형식을 확인하지 못했어.");
    }
    const findings: SkillHubScanFinding[] = [];
    if (Array.isArray(item.findings)) {
      for (const row of item.findings) {
        const f = row && typeof row === "object" ? row as Record<string, unknown> : {};
        if (typeof f.severity !== "string" || !f.severity.trim() || typeof f.description !== "string") continue;
        findings.push({
          severity: f.severity,
          category: typeof f.category === "string" ? f.category : "",
          ...(typeof f.file === "string" && f.file.trim() ? { file: f.file } : {}),
          ...(typeof f.line === "number" && Number.isSafeInteger(f.line) ? { line: f.line } : {}),
          description: f.description,
        });
      }
    }
    const severityCounts: Record<string, number> = {};
    if (item.severity_counts && typeof item.severity_counts === "object") {
      for (const [key, count] of Object.entries(item.severity_counts as Record<string, unknown>)) {
        if (key.trim() && typeof count === "number" && Number.isSafeInteger(count)) severityCounts[key] = count;
      }
    }
    return {
      name: typeof item.name === "string" && item.name.trim() ? item.name : identifier,
      identifier,
      source: typeof item.source === "string" ? item.source : "",
      trustLevel: typeof item.trust_level === "string" ? item.trust_level : "community",
      verdict: item.verdict,
      summary: typeof item.summary === "string" ? item.summary : "",
      policy: item.policy,
      policyReason: typeof item.policy_reason === "string" ? item.policy_reason : "",
      findings,
      severityCounts,
    };
  }

  /** Hub mutation 응답({ok, pid, name})에서 폴링할 action 이름만 꺼낸다. */
  private mapHubAction(value: unknown, prefix: string): SkillHubAction {
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.ok !== true || typeof item.name !== "string"
      || !item.name.startsWith(prefix)) {
      throw new Error("서버의 설치 작업 접수 응답 형식을 확인하지 못했어.");
    }
    return { action: item.name };
  }

  /**
   * Hub 스킬 설치를 접수한다. 반환은 백그라운드 action 이름 — 완료가 아니다.
   * 호출부가 `getSkillHubActionStatus`로 종료를 확인한 뒤 목록을 재조회한다.
   */
  async installSkillHub(
    identifier: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubAction> {
    this.requireManagementIdle();
    if (typeof identifier !== "string" || !identifier.trim()) throw new Error("스킬 식별자를 확인해줘.");
    this.requireManagementIdle();
    return this.trackManagementRequest(() => this.installSkillHubRequest(identifier, target));
  }

  private async installSkillHubRequest(
    identifier: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubAction> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 설치를 다시 요청해줘.");
    let value: unknown;
    try { value = await gateway!.installSkillHub(identifier, this.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 Hub 스킬 설치를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("Hub 스킬 설치 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 400 || error.status === 422) throw new Error("스킬 식별자를 서버가 거부했어.");
      }
      throw new Error("Hub 스킬 설치를 접수하지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("설치를 접수하는 동안 연결이 바뀌었어. 서버에서 작업 상태를 확인해줘.");
    return this.mapHubAction(value, "skills-install-");
  }

  /** 설치된 Hub 스킬 제거를 접수한다. `name`은 잠금 항목의 설치 이름이다. */
  async uninstallSkillHub(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubAction> {
    this.requireManagementIdle();
    if (typeof name !== "string" || !name.trim()) throw new Error("제거할 스킬 이름을 확인해줘.");
    this.requireManagementIdle();
    return this.trackManagementRequest(() => this.uninstallSkillHubRequest(name, target));
  }

  private async uninstallSkillHubRequest(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubAction> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 제거를 다시 요청해줘.");
    let value: unknown;
    try { value = await gateway!.uninstallSkillHub(name.trim(), this.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 Hub 스킬 제거를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("Hub 스킬 제거 권한이 없어. Gateway 로그인을 확인해줘.");
        if (error.status === 400 || error.status === 422) throw new Error("스킬 이름을 서버가 거부했어.");
      }
      throw new Error("Hub 스킬 제거를 접수하지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("제거를 접수하는 동안 연결이 바뀌었어. 서버에서 작업 상태를 확인해줘.");
    return this.mapHubAction(value, "skills-uninstall-");
  }

  /** 설치된 Hub 스킬 전체 업데이트를 접수한다(action `skills-update`). */
  async updateSkillsHub(
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubAction> {
    this.requireManagementIdle();
    this.requireManagementIdle();
    return this.trackManagementRequest(() => this.updateSkillsHubRequest(target));
  }

  private async updateSkillsHubRequest(
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<SkillHubAction> {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 업데이트를 다시 요청해줘.");
    let value: unknown;
    try { value = await gateway!.updateSkillsHub(this.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 Hub 스킬 업데이트를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("Hub 스킬 업데이트 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("Hub 스킬 업데이트를 접수하지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("업데이트를 접수하는 동안 연결이 바뀌었어. 서버에서 작업 상태를 확인해줘.");
    return this.mapHubAction(value, "skills-update");
  }

  /** Hub 작업(skills-install/uninstall/update)의 종료 여부를 조회한다. */
  async getSkillHubActionStatus(
    action: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpActionStatus> {
    if (typeof action !== "string" || !/^skills-(install|uninstall|update)(-[\w-]+)?$/.test(action)) {
      throw new Error("Hub 작업 이름을 확인하지 못했어.");
    }
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 작업 상태를 다시 조회해줘.");
    let value: unknown;
    try { value = await gateway!.getActionStatus(action); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) return { name: action, running: false, exitCode: null };
        if (error.status === 405) throw new Error("이 서버는 작업 상태 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("작업 상태를 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("작업 상태를 확인하지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("작업 상태 조회 중 연결이 바뀌었어.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.name !== action || typeof item.running !== "boolean") {
      throw new Error("작업 상태 응답 형식을 확인하지 못했어.");
    }
    const exitCode = typeof item.exit_code === "number" && Number.isSafeInteger(item.exit_code)
      ? item.exit_code : null;
    return { name: action, running: item.running, exitCode: item.running ? null : exitCode };
  }

  async listMcpServers(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpServerList> {
    if (this.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해줘.");
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 MCP 서버 목록을 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.listMcpServers(this.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 MCP 서버 목록 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("MCP 서버 목록을 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("서버에서 MCP 서버 목록을 불러오지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("MCP 서버 목록을 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    const rows = value && typeof value === "object" ? (value as { servers?: unknown }).servers : undefined;
    if (!Array.isArray(rows)) throw new Error("MCP 서버 목록 응답 형식을 확인하지 못했어.");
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
    this.requireModelChangeComplete();
    if (this.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해줘.");
    if (typeof name !== "string" || !name.trim()) throw new Error("MCP 서버 이름을 확인해줘.");
    if (typeof enabled !== "boolean") throw new Error("MCP 서버 활성화 상태를 확인해줘.");
    this.requireManagementIdle();
    this.mcpServerChanging = true; this.publishManagementState();
    try {
      const gateway = this.gateway;
      const requestGeneration = this.connectionGeneration;
      const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
        && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
      if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 MCP 서버 목록을 다시 불러와줘.");
      let value: unknown;
      try { value = await gateway!.setMcpServerEnabled(name, enabled, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 405) throw new Error("이 서버는 MCP 서버 변경을 지원하지 않아.");
          if (error.status === 404) throw new Error("서버가 이 MCP 서버를 찾지 못했어. 목록을 다시 불러와줘.");
          if (error.status === 401 || error.status === 403) throw new Error("MCP 서버를 변경할 권한이 없어. Gateway 로그인을 확인해줘.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 이 MCP 서버 설정을 거부했어. 서버 쪽 설정을 확인해줘.");
        }
        throw new Error("MCP 서버 변경 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 목록 조회로 상태를 확인해줘.");
      }
      if (!current()) throw new Error("MCP 서버 변경 중 연결이 바뀌었어. 서버 상태를 다시 조회해줘.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true || item.name !== name || item.enabled !== enabled) {
        throw new Error("MCP 서버 변경 응답 형식을 확인하지 못했어.");
      }
      return { ok: true, name, enabled };
    } finally { this.mcpServerChanging = false; this.publishManagementState(); }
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
    if (!name) throw new Error("MCP 서버 이름을 입력해줘.");
    if (input.transport === "http") {
      const url = typeof input.url === "string" ? input.url.trim() : "";
      if (!url) throw new Error("HTTP MCP 서버 주소를 입력해줘.");
      if (input.command || input.args?.length || (input.env && Object.keys(input.env).length > 0)) {
        throw new Error("실행 명령·인자·환경변수는 로컬 프로세스 서버에만 사용해줘.");
      }
      const auth = input.auth ?? "none";
      if (auth !== "none" && auth !== "header" && auth !== "oauth") {
        throw new Error("지원하지 않는 인증 방식이야.");
      }
      const body: Record<string, unknown> = { name, url };
      if (auth === "header") {
        const token = typeof input.bearerToken === "string" ? input.bearerToken.trim() : "";
        if (!token) throw new Error("헤더 인증에는 Bearer 토큰이 필요해.");
        body.auth = "header";
        body.bearer_token = token;
      } else if (auth === "oauth") {
        body.auth = "oauth";
      }
      return { name, body };
    }
    if (input.transport === "stdio") {
      const command = typeof input.command === "string" ? input.command.trim() : "";
      if (!command) throw new Error("실행할 명령을 입력해줘.");
      if (input.url || (input.auth && input.auth !== "none") || input.bearerToken) {
        throw new Error("HTTP 인증·주소는 로컬 프로세스 서버에 사용할 수 없어.");
      }
      const body: Record<string, unknown> = { name, command };
      if (input.args !== undefined) {
        if (!Array.isArray(input.args) || input.args.some((arg) => typeof arg !== "string")) {
          throw new Error("인자는 문자열 목록이어야 해.");
        }
        if (input.args.length > 0) body.args = input.args;
      }
      if (input.env !== undefined) {
        if (typeof input.env !== "object" || input.env === null
          || Object.entries(input.env).some(([key, value]) => !key || typeof value !== "string")) {
          throw new Error("환경변수는 KEY=문자열 목록이어야 해.");
        }
        if (Object.keys(input.env).length > 0) body.env = input.env;
      }
      return { name, body };
    }
    throw new Error("MCP 서버 전송 방식을 선택해줘.");
  }

  private requireMcpMutationTarget(target: Pick<ConnectionSummary, "baseUrl" | "profileId">) {
    this.requireModelChangeComplete();
    if (this.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해줘.");
    this.requireManagementIdle();
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 MCP 서버 목록을 다시 불러와줘.");
    return { gateway: gateway!, current };
  }

  async addMcpServer(
    input: McpServerCreateInput,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpServerMutationResult> {
    const { name, body } = AgentController.normalizeMcpCreate(input);
    const { gateway, current } = this.requireMcpMutationTarget(target);
    this.mcpServerChanging = true; this.publishManagementState();
    try {
      let value: unknown;
      try { value = await gateway.addMcpServer(body, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 409) throw new Error("같은 이름의 MCP 서버가 이미 있어. 다른 이름을 쓰거나 기존 서버를 먼저 지워줘.");
          if (error.status === 405) throw new Error("이 서버는 MCP 서버 추가를 지원하지 않아.");
          if (error.status === 401 || error.status === 403) throw new Error("MCP 서버를 추가할 권한이 없어. Gateway 로그인을 확인해줘.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 이 MCP 서버 설정을 거부했어. 이름·주소·명령을 확인해줘.");
        }
        throw new Error("MCP 서버 추가 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 목록 조회로 상태를 확인해줘.");
      }
      if (!current()) throw new Error("MCP 서버 추가 중 연결이 바뀌었어. 목록을 다시 조회해 상태를 확인해줘.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.name !== name) throw new Error("MCP 서버 추가 응답 형식을 확인하지 못했어.");
      return { ok: true, name };
    } finally { this.mcpServerChanging = false; this.publishManagementState(); }
  }

  async removeMcpServer(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpServerMutationResult> {
    if (typeof name !== "string" || !name.trim()) throw new Error("MCP 서버 이름을 확인해줘.");
    const { gateway, current } = this.requireMcpMutationTarget(target);
    this.mcpServerChanging = true; this.publishManagementState();
    try {
      let value: unknown;
      try { value = await gateway.removeMcpServer(name, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404) throw new Error("서버가 이 MCP 서버를 찾지 못했어. 목록을 다시 불러와줘.");
          if (error.status === 405) throw new Error("이 서버는 MCP 서버 삭제를 지원하지 않아.");
          if (error.status === 401 || error.status === 403) throw new Error("MCP 서버를 삭제할 권한이 없어. Gateway 로그인을 확인해줘.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 이 MCP 서버 삭제를 거부했어.");
        }
        throw new Error("MCP 서버 삭제 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 목록 조회로 상태를 확인해줘.");
      }
      if (!current()) throw new Error("MCP 서버 삭제 중 연결이 바뀌었어. 목록을 다시 조회해 상태를 확인해줘.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true) throw new Error("MCP 서버 삭제 응답 형식을 확인하지 못했어.");
      return { ok: true, name };
    } finally { this.mcpServerChanging = false; this.publishManagementState(); }
  }

  async testMcpServer(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpProbeResult> {
    this.requireModelChangeComplete();
    if (this.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해줘.");
    if (typeof name !== "string" || !name.trim()) throw new Error("MCP 서버 이름을 확인해줘.");
    this.requireManagementIdle();
    this.mcpServerTesting = true; this.publishManagementState();
    try {
      const gateway = this.gateway;
      const requestGeneration = this.connectionGeneration;
      const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
        && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
      if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 MCP 서버 목록을 다시 불러와줘.");
      let value: unknown;
      try { value = await gateway!.testMcpServer(name, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 405) throw new Error("이 서버는 MCP 연결 테스트를 지원하지 않아.");
          if (error.status === 404) throw new Error("MCP 서버 또는 연결 테스트 경로를 찾지 못했어. 목록과 Gateway 지원 여부를 확인해줘.");
          if (error.status === 401 || error.status === 403) throw new Error("MCP 연결 테스트를 할 권한이 없어. Gateway 로그인을 확인해줘.");
        }
        throw new Error("연결 테스트를 마치지 못했어. 연결 상태와 MCP 서버 설정을 확인해줘.");
      }
      if (!current()) throw new Error("연결 테스트 중 연결이 바뀌었어. 다시 시도해줘.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (typeof item.ok !== "boolean") throw new Error("연결 테스트 응답 형식을 확인하지 못했어.");
      // 실패 응답의 `error`는 서버의 `str(exc)`이며 실행 명령이나 주소가 섞일 수 있다.
      // renderer로 넘기지 않고 고정 문구로만 알린다. `schema_chars`도 넘기지 않는다.
      if (!item.ok) return { ok: false, tools: [], prompts: 0, resources: 0 };
      const rows = Array.isArray(item.tools) ? item.tools : undefined;
      if (!rows) throw new Error("연결 테스트 응답 형식을 확인하지 못했어.");
      const tools: McpProbeTool[] = [];
      for (const row of rows) {
        const tool = row && typeof row === "object" ? row as Record<string, unknown> : {};
        if (typeof tool.name !== "string" || !tool.name.trim()) continue;
        tools.push({ name: tool.name });
      }
      const count = (raw: unknown) =>
        typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
      return { ok: true, tools, prompts: count(item.prompts), resources: count(item.resources) };
    } finally { this.mcpServerTesting = false; this.publishManagementState(); }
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
      throw new Error("OAuth 흐름 응답 형식을 확인하지 못했어.");
    }
    if (expectedFlowId && flowId !== expectedFlowId) throw new Error("OAuth 흐름 응답 형식을 확인하지 못했어.");
    const summary: McpOAuthFlowSummary = {
      flowId,
      serverName: typeof item.server_name === "string" ? item.server_name : "",
      status: status as McpOAuthFlowSummary["status"],
    };
    if (typeof item.authorization_url === "string" && item.authorization_url) {
      summary.authorizationUrl = item.authorization_url;
    }
    if (status === "error") summary.error = "OAuth 인증이 완료되지 않았어. 서버 설정과 브라우저 응답을 확인해줘.";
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
    const gateway = this.gateway;
    const pendingFlows = [...this.mcpOauthFlows.keys()];
    this.mcpOauthFlows.clear();
    if (gateway && pendingFlows.length > 0) {
      await Promise.allSettled(pendingFlows.map((flowId) => gateway.cancelMcpOauthFlow(flowId)));
    }
  }

  private requireOauthFlowTarget(target: Pick<ConnectionSummary, "baseUrl" | "profileId">) {
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("인증을 시작한 서버·프로필과 연결이 달라졌어. MCP 서버 목록을 다시 불러와줘.");
    return { gateway: gateway!, current };
  }

  /** 등록된 서버의 OAuth 흐름을 시작하고 승인 URL을 돌려준다. 흐름은 서버 측에서 프로필에 묶인다. */
  async startMcpOauth(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpOAuthFlowSummary> {
    if (typeof name !== "string" || !name.trim()) throw new Error("MCP 서버 이름을 확인해줘.");
    const { gateway, current } = this.requireMcpMutationTarget(target);
    let value: unknown;
    try { value = await gateway.startMcpOauth(name, target.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("서버가 이 MCP 서버를 찾지 못했어. 목록을 다시 불러와줘.");
        if (error.status === 409) throw new Error("이 MCP 서버의 OAuth 인증이 이미 진행 중이야. 끝나거나 취소된 뒤 다시 시도해줘.");
        if (error.status === 429) throw new Error("진행 중인 OAuth 인증이 많아. 다른 인증이 끝난 뒤 다시 시도해줘.");
        if (error.status === 400) throw new Error("이 MCP 서버는 OAuth 인증을 지원하지 않아. 로컬 프로세스·헤더 인증 서버는 OAuth를 쓰지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("OAuth 인증을 시작할 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("OAuth 인증을 시작하지 못했어. 자동으로 다시 보내지 않았어. 연결 상태를 확인해줘.");
    }
    if (!current()) throw new Error("OAuth 인증 시작 중 연결이 바뀌었어. 서버에 흐름이 남았을 수 있으니 목록을 다시 조회해줘.");
    const summary = AgentController.readOauthSnapshot(value);
    if (summary.serverName !== name) throw new Error("OAuth 흐름 응답 형식을 확인하지 못했어.");
    if (summary.status !== "approved" && summary.status !== "error") {
      this.mcpOauthFlows.set(summary.flowId, { serverName: summary.serverName });
    }
    return summary;
  }

  async getMcpOauthFlow(
    flowId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpOAuthFlowSummary> {
    if (typeof flowId !== "string" || !flowId.trim()) throw new Error("OAuth 흐름을 확인하지 못했어.");
    const { gateway, current } = this.requireOauthFlowTarget(target);
    let value: unknown;
    try { value = await gateway.getMcpOauthFlow(flowId); } catch (error) {
      // 서버가 흐름을 지웠다(GC·타임아웃)면 expired로 표시해 renderer가 종료 상태로 처리한다.
      if (error instanceof GatewayAuthError && error.status === 404) {
        this.mcpOauthFlows.delete(flowId);
        return { flowId, serverName: "", status: "expired", error: "OAuth 인증 흐름이 만료됐어. 다시 시도해줘." };
      }
      if (error instanceof GatewayAuthError && (error.status === 401 || error.status === 403)) {
        throw new Error("OAuth 흐름을 조회할 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("OAuth 흐름 상태를 확인하지 못했어.");
    }
    if (!current()) throw new Error("OAuth 흐름 조회 중 연결이 바뀌었어.");
    const summary = AgentController.readOauthSnapshot(value, flowId);
    if (summary.status === "approved" || summary.status === "error") this.mcpOauthFlows.delete(flowId);
    return summary;
  }

  /** 진행 중 흐름을 서버 측에서 취소한다. 이미 만료된 흐름도 ok로 돌아오는 멱등 동작이다. */
  async cancelMcpOauthFlow(
    flowId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpOAuthCancelResult> {
    if (typeof flowId !== "string" || !flowId.trim()) throw new Error("OAuth 흐름을 확인하지 못했어.");
    const { gateway, current } = this.requireOauthFlowTarget(target);
    let value: unknown;
    try { value = await gateway.cancelMcpOauthFlow(flowId); } catch (error) {
      if (error instanceof GatewayAuthError && (error.status === 401 || error.status === 403)) {
        throw new Error("OAuth 흐름을 취소할 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("OAuth 흐름 취소를 확인하지 못했어.");
    }
    this.mcpOauthFlows.delete(flowId);
    if (!current()) throw new Error("OAuth 흐름 취소 중 연결이 바뀌었어.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.ok !== true) throw new Error("OAuth 흐름 취소 응답 형식을 확인하지 못했어.");
    return { ok: true, status: typeof item.status === "string" ? item.status : "" };
  }

  /**
   * 카탈로그 응답을 검증·정제한다. `required_env`는 이름·안내문만 남기고, 설치 전
   * 검사용 신뢰 정보(command·args·url·bootstrap)는 매니페스트 원문을 유지한다.
   * 읽지 못한 항목은 건너뛰고 수를 센다. 조회 자체가 설치를 시작하지는 않는다.
   */
  async listMcpCatalog(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpCatalogList> {
    if (this.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해줘.");
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 카탈로그를 다시 불러와줘.");
    let value: unknown;
    try { value = await gateway!.listMcpCatalog(this.summary.profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 MCP 카탈로그 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("MCP 카탈로그를 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("서버에서 MCP 카탈로그를 불러오지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("MCP 카탈로그를 불러오는 동안 연결이 바뀌었어. 다시 불러와줘.");
    const rows = value && typeof value === "object" ? (value as { entries?: unknown }).entries : undefined;
    if (!Array.isArray(rows)) throw new Error("MCP 카탈로그 응답 형식을 확인하지 못했어.");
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
    if (!name) throw new Error("카탈로그 항목 이름을 확인해줘.");
    const body: Record<string, unknown> = { name };
    if (input.enable === false) body.enable = false;
    if (input.env !== undefined) {
      if (typeof input.env !== "object" || input.env === null
        || Object.entries(input.env).some(([key, value]) => !key || typeof value !== "string")) {
        throw new Error("환경변수는 KEY=문자열 목록이어야 해.");
      }
      const env = Object.fromEntries(Object.entries(input.env).filter(([, value]) => value !== ""));
      if (Object.keys(env).length > 0) body.env = env;
    }
    const { gateway, current } = this.requireMcpMutationTarget(target);
    this.mcpServerChanging = true; this.publishManagementState();
    try {
      let value: unknown;
      try { value = await gateway.installMcpCatalogEntry(body, target.profileId); } catch (error) {
        if (error instanceof GatewayAuthError) {
          if (error.status === 404) throw new Error("카탈로그에서 이 항목을 찾지 못했어. 목록을 다시 불러와줘.");
          if (error.status === 405) throw new Error("이 서버는 MCP 카탈로그 설치를 지원하지 않아.");
          if (error.status === 401 || error.status === 403) throw new Error("MCP 카탈로그 설치 권한이 없어. Gateway 로그인을 확인해줘.");
          if (error.status === 400 || error.status === 422) throw new Error("서버가 이 카탈로그 설치를 거부했어. 항목과 입력값을 확인해줘.");
        }
        throw new Error("카탈로그 설치 여부를 확인하지 못했어. 자동으로 다시 보내지 않았어. 목록 조회로 상태를 확인해줘.");
      }
      if (!current()) throw new Error("카탈로그 설치 중 연결이 바뀌었어. 설치가 계속됐을 수 있으니 목록을 다시 조회해줘.");
      const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
      if (item.ok !== true || item.name !== name || typeof item.background !== "boolean") {
        throw new Error("카탈로그 설치 응답 형식을 확인하지 못했어.");
      }
      const action = typeof item.action === "string" && item.action ? item.action : undefined;
      if (item.background && !action) throw new Error("백그라운드 설치의 추적 이름을 확인하지 못했어.");
      return { ok: true, name, background: item.background, ...(action ? { action } : {}) };
    } finally { this.mcpServerChanging = false; this.publishManagementState(); }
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
      throw new Error("설치 작업 이름을 확인하지 못했어.");
    }
    const gateway = this.gateway;
    const requestGeneration = this.connectionGeneration;
    const current = () => requestGeneration === this.connectionGeneration && gateway && gateway === this.gateway && this.summary.state === "connected"
      && target?.baseUrl === this.summary.baseUrl && target.profileId === this.summary.profileId;
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 설치 상태를 다시 조회해줘.");
    let value: unknown;
    try { value = await gateway!.getActionStatus(action); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) return { name: action, running: false, exitCode: null };
        if (error.status === 405) throw new Error("이 서버는 설치 상태 조회를 지원하지 않아.");
        if (error.status === 401 || error.status === 403) throw new Error("설치 상태를 읽을 권한이 없어. Gateway 로그인을 확인해줘.");
      }
      throw new Error("설치 상태를 확인하지 못했어. 다시 시도해줘.");
    }
    if (!current()) throw new Error("설치 상태 조회 중 연결이 바뀌었어.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.name !== action || typeof item.running !== "boolean") {
      throw new Error("설치 상태 응답 형식을 확인하지 못했어.");
    }
    const exitCode = typeof item.exit_code === "number" && Number.isSafeInteger(item.exit_code)
      ? item.exit_code : null;
    return { name: action, running: item.running, exitCode: item.running ? null : exitCode };
  }

  async listSkills() {
    if (!this.gateway || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    await this.ensureConnectionCurrent();
    const gateway = this.gateway;
    const conversation = this.selected;
    if (!gateway || !conversation || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    const skills = await gatewaySkills((method, params) => gateway.request(method, params),
      this.settings.connection.mode === "remote" ? this.summary.profileId : undefined).catch((error) => {
      if (error instanceof GatewayRpcError && error.code === -32601) throw new Error("이 서버는 스킬 목록·프로필 조회를 지원하지 않아. 서버의 Gateway 지원 버전을 확인해줘.");
      throw error;
    });
    if (gateway !== this.gateway || conversation !== this.selected || this.summary.state !== "connected") throw new Error("연결이 바뀌었어. 스킬 목록을 다시 열어줘.");
    return skills;
  }

  async stopActiveRun(sessionId?: string): Promise<void> {
    const conversation = sessionId !== undefined ? this.findByStoredId(sessionId) : this.selected;
    if (!conversation) throw new Error("현재 실행이 없어.");
    await conversation.interrupt();
  }

  async steerActiveRun(input: string, sessionId?: string): Promise<void> {
    const conversation = sessionId !== undefined ? this.findByStoredId(sessionId) : this.selected;
    if (!conversation) throw new Error("현재 실행이 없어.");
    if (skillInvocation(input.trim())) throw new Error("스킬은 현재 실행이 끝난 뒤 보내줘. 입력은 그대로 남겨 뒀어.");
    await conversation.steer(input);
  }

  async resolveApproval(choice: ApprovalChoice, action: ActionReference): Promise<void> {
    await this.requirePendingAction(action, "approval").respondApproval(action.actionId, choice);
  }

  async resolveClarify(action: ActionReference, answers: Record<string, string>): Promise<void> {
    await this.requirePendingAction(action, "clarify").respondClarify(action.actionId, answers);
  }

  private requirePendingAction(action: ActionReference, kind: ActionReference["kind"]): GatewayConversation {
    const conversation = action && this.findByStoredId(action.sessionId);
    if (!conversation || action.generation !== this.connectionGeneration || action.kind !== kind
      || conversation.runId !== action.runId
      || !conversation.getPendingActions().some((pending) => pending.actionId === action.actionId && pending.kind === kind)) {
      throw new Error("현재 세션의 대기 요청이 아니야. 현재 상태를 확인해줘.");
    }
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
      const persistenceKey = JSON.stringify([identity.storedId, target.profileId, target.baseUrl, target.localTargetId]);
      if (connection.sessionId !== identity.storedId || connection.sessionProfileId !== target.profileId
        || connection.sessionBaseUrl !== target.baseUrl || connection.sessionTargetId !== target.localTargetId
        || this.persistedSessionIdentity !== persistenceKey) {
        const savedIdentity = { sessionId: identity.storedId, sessionProfileId: target.profileId,
          sessionBaseUrl: target.baseUrl, sessionTargetId: target.localTargetId };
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
      model,
      modelOptions: model && this.summary.modelOptions ? { ...this.summary.modelOptions,
        ...(model ? { model } : {}), ...(provider ? { provider } : {}) } : undefined });
  }

  private requireModelChangeComplete(): void {
    const reason = this.managementOperationBlockReason();
    if (reason) throw new Error(reason);
  }

  private managementOperationBlockReason(): string | undefined {
    if (this.settingsSaving) return "설정 저장이 끝난 뒤 다시 시도해줘.";
    if (this.sessionDeleting) return "세션 삭제가 끝난 뒤 다시 시도해줘.";
    if (this.visibilityChanging) return "숨김 상태 변경이 끝난 뒤 다시 시도해줘.";
    if (this.modelChanging) return "모델 변경이 끝난 뒤 다시 시도해줘.";
    if (this.toolsetChanging) return "도구 구성 변경이 끝난 뒤 다시 시도해줘.";
    if (this.profileSkillChanging) return "스킬 설정 변경이 끝난 뒤 다시 시도해줘.";
    if (this.profileCreating) return "프로필 생성이 끝난 뒤 다시 시도해줘.";
    if (this.profileMutating) return "프로필 변경이 끝난 뒤 다시 시도해줘.";
    if (this.mcpServerChanging) return "MCP 서버 변경이 끝난 뒤 다시 시도해줘.";
    if (this.managementRequestPending) return "관리 설정 요청이 끝난 뒤 다시 시도해줘.";
    return undefined;
  }

  async refreshAccountUsage(): Promise<void> {
    await this.ensureConnectionCurrent();
    const gateway = this.gateway;
    const identity = this.selected?.identity;
    if (!gateway || !identity || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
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
      throw new Error("현재 연결과 세션을 확인한 뒤 모델 목록을 다시 불러와줘.");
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
      const message = unsupported ? "이 Hermes 버전은 모델 목록 조회를 지원하지 않아."
        : "모델 목록을 불러오지 못했어. 연결 상태를 확인하고 다시 시도해줘.";
      this.setSummary({ ...this.summary, modelOptions: undefined, modelOptionsError: message, capabilities: this.capabilities });
      this.broadcast({ type: "diagnostic", message });
    }
  }

  async selectModel(value: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void> {
    this.requireModelChangeComplete();
    this.modelChanging = true; this.publishManagementState();
    try {
      await this.ensureConnectionCurrent();
      const gateway = this.gateway;
      const conversation = this.selected;
      const identity = conversation?.identity;
      if (!gateway || !identity || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
      if (!target || target.sessionId !== identity.storedId || target.baseUrl !== this.summary.baseUrl
        || target.profileId !== this.summary.profileId) throw new Error("선택한 연결이나 세션이 바뀌었어. 현재 모델을 다시 확인해줘.");
      if (conversation.busy || conversation.uncertain) throw new Error("실행 상태를 확인한 뒤 모델을 바꿔줘.");
      const choice = typeof value === "string" ? parseModelChoice(value) : undefined;
      if (!choice?.provider || !this.summary.modelOptions?.models.some((row) => row.id === choice.id && row.provider === choice.provider)
        || [choice.id, choice.provider].some((part) => /^-/.test(part) || /[\s"'\\]/.test(part))) {
        throw new Error("현재 서버 목록에 있는 모델을 선택해줘.");
      }
      const result = await gateway.request<{ value?: string; scope?: string; deferred?: boolean; confirm_required?: boolean; confirm_message?: string }>(
        "config.set", { session_id: identity.liveId, key: "model", value: `${choice.id} --provider ${choice.provider} --session` });
      if (this.gateway !== gateway || this.selected !== conversation || conversation.identity?.liveId !== identity.liveId
        || this.summary.state !== "connected") throw new Error("연결이 바뀌었어. 현재 세션 모델을 다시 확인해줘.");
      if (result.confirm_required) throw new Error(result.confirm_message || "서버에서 추가 확인이 필요한 모델이야.");
      if (result.deferred) throw new Error("서버가 모델 변경을 다음 턴으로 예약했어. 세션 상태가 갱신될 때까지 기다려줘.");
      if (!result.value || result.scope !== "session") throw new Error("세션 모델 변경 결과를 확인하지 못했어.");
      conversation.identity.info = { ...conversation.identity.info, model: result.value, provider: choice.provider };
      await this.updateGatewayIdentity(conversation, conversation.identity, this.connectionGeneration);
      await this.refreshGatewayModels();
    } finally { this.modelChanging = false; this.publishManagementState(); }
  }

  persistWindowState(role: PersistedWindowRole, bounds: WindowBounds): Promise<void> {
    if (role === "character") {
      this.settings.windowBounds = bounds;
    } else {
      this.settings.activityWindowBounds = bounds;
    }
    return this.settingsStore.saveWindowBounds(role, bounds);
  }

  async setClickThrough(enabled: boolean): Promise<void> {
    if (this.settingsSaving) throw new Error("설정 저장이 끝난 뒤 다시 시도해줘.");
    this.settings.clickThrough = enabled;
    await this.settingsStore.save(this.settings);
  }

  async setAlwaysOnTop(enabled: boolean): Promise<void> {
    if (this.settingsSaving) throw new Error("설정 저장이 끝난 뒤 다시 시도해줘.");
    this.settings.alwaysOnTop = enabled;
    await this.settingsStore.save(this.settings);
  }

  /** 이 프로세스가 소유한 live 세션에서 진행 중인 run 목록. 종료 확인에 쓴다. */
  getActiveRuns(): ActiveRun[] {
    return this.activeRuns();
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
      if (this.settings.connection.transport !== "gateway") throw new Error("기존 원격 주소의 연결 방식을 확인해야 해. 연결 설정에서 Gateway 주소를 입력하고 저장해줘. 기존 API key는 사용하지 않아.");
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
    if (this.hasActiveRun()) {
      throw new Error("실행 중에는 활성 프로필을 바꿀 수 없어.");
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
    pendingImages: Map<string, string | undefined>,
  ): GatewayConversation {
    const conversation = new GatewayConversation(
      (method, params) => gateway.request(method, params),
      (event) => {
        if (generation !== this.connectionGeneration) return;
        this.handleConversationEvent(conversation, event);
      },
      (identity) => this.updateGatewayIdentity(conversation, identity, generation),
      target.profileId,
      pendingImages,
      (liveId) => {
        for (const other of this.conversations.values()) {
          if (other !== conversation && other.identity?.liveId === liveId) return true;
        }
        return false;
      },
      () => ++this.actionSequence,
    );
    this.ownedConversations.add(conversation);
    return conversation;
  }

  /** 세션 이벤트를 소유 conversation으로 보낸다. open 진행 중이면 버퍼에 쌓인다. */
  private routeGatewayEvent(event: GatewayEvent): void {
    const direct = event.session_id ? this.conversations.get(event.session_id) : undefined;
    direct?.event(event);
    for (const conversation of this.ownedConversations) {
      if (conversation !== direct && conversation.isOpening) conversation.event(event);
    }
  }

  private handleConversationEvent(conversation: GatewayConversation, event: HarnessEvent): void {
    const storedId = conversation.identity?.storedId;
    const stamped = storedId !== undefined && event.sessionId === undefined
      ? ({ ...event, sessionId: storedId } as HarnessEvent)
      : event;
    if (event.type === "session.ready" && conversation.identity) this.publishIdentity(conversation, conversation.identity);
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
    for (let attempt = 1; ; attempt++) {
      if (generation !== this.connectionGeneration || this.quitting) return;
      try {
        await conversation.open(storedId);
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
    return this.managementOperationBlockReason()
      ?? (this.mcpServerTesting ? "MCP 서버 연결 테스트가 끝난 뒤 다시 시도해줘." : undefined)
      ?? (this.anyBusyOrUncertain() ? "실행 상태를 확인한 뒤 관리 설정을 바꿔줘." : undefined);
  }

  private publishManagementState(): void {
    this.broadcast({ type: "connection.changed", ...this.getConnectionSummary() });
  }

  private requireCronProfile(): string {
    const profile = this.summary.profileId;
    if (!profile) throw new Error("관리 대상 프로필을 확인한 뒤 예약 작업을 다시 불러와줘.");
    return profile;
  }

  /** 관리 설정 요청 동안 진행 상태를 발행하고 끝나면 해제한다. */
  private async trackManagementRequest<T>(run: () => Promise<T>): Promise<T> {
    this.managementRequestPending = true; this.publishManagementState();
    try { return await run(); } finally { this.managementRequestPending = false; this.publishManagementState(); }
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
      const sessions: Array<{ storedId: string; running: boolean }> = [];
      for (const conversation of this.ownedConversations) {
        if (conversation.identity) sessions.push({ storedId: conversation.identity.storedId, running: Boolean(conversation.runId) });
        conversation.detach();
      }
      for (const storedId of this.resumeFailures) {
        if (!sessions.some((s) => s.storedId === storedId)) sessions.push({ storedId, running: false });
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
    if (conversation.identity) return;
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
  // REST와 런타임의 해석이 갈리는 지점은 #174에 근거와 함께 기록했다.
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

function connectionScope(target: ResolvedConnection): string {
  return target.localTargetId ?? JSON.stringify([target.baseUrl, target.profileId]);
}

function toUserError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
