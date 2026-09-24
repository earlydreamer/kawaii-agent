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
import { ManagementContext } from "./management/context";
import { ProfileManagement } from "./management/profiles";
import { ToolsetManagement } from "./management/toolsets";
import { CredentialManagement } from "./management/credentials";
import { CronManagement } from "./management/cron";
import { SkillManagement } from "./management/skills";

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
  private settingsSaving = false;
  private settingsSaveTask?: Promise<void>;
  private sessionListRequest = 0;
  private modelOptionsRequest = 0;
  private titleChanging = false;
  private visibilityChanging = false;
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
  readonly cron = new CronManagement(this.management);
  readonly skills = new SkillManagement(this.management);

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

  async listMcpServers(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<McpServerList> {
    if (this.management.locks.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해줘.");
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
    if (this.management.locks.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해줘.");
    if (typeof name !== "string" || !name.trim()) throw new Error("MCP 서버 이름을 확인해줘.");
    if (typeof enabled !== "boolean") throw new Error("MCP 서버 활성화 상태를 확인해줘.");
    this.requireManagementIdle();
    this.management.locks.mcpServerChanging = true; this.publishManagementState();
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
    } finally { this.management.locks.mcpServerChanging = false; this.publishManagementState(); }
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
    if (this.management.locks.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해줘.");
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
    this.management.locks.mcpServerChanging = true; this.publishManagementState();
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
    } finally { this.management.locks.mcpServerChanging = false; this.publishManagementState(); }
  }

  async removeMcpServer(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpServerMutationResult> {
    if (typeof name !== "string" || !name.trim()) throw new Error("MCP 서버 이름을 확인해줘.");
    const { gateway, current } = this.requireMcpMutationTarget(target);
    this.management.locks.mcpServerChanging = true; this.publishManagementState();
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
    } finally { this.management.locks.mcpServerChanging = false; this.publishManagementState(); }
  }

  async testMcpServer(
    name: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<McpProbeResult> {
    this.requireModelChangeComplete();
    if (this.management.locks.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해줘.");
    if (typeof name !== "string" || !name.trim()) throw new Error("MCP 서버 이름을 확인해줘.");
    this.requireManagementIdle();
    this.management.locks.mcpServerTesting = true; this.publishManagementState();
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
    } finally { this.management.locks.mcpServerTesting = false; this.publishManagementState(); }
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
    if (this.management.locks.mcpServerTesting) throw new Error("MCP 서버 연결 테스트가 끝난 뒤 다시 시도해줘.");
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
    this.management.locks.mcpServerChanging = true; this.publishManagementState();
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
    } finally { this.management.locks.mcpServerChanging = false; this.publishManagementState(); }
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
    this.management.requireNoPendingChange();
  }

  private coreOperationBlockReason(): string | undefined {
    if (this.settingsSaving) return "설정 저장이 끝난 뒤 다시 시도해줘.";
    if (this.sessionDeleting) return "세션 삭제가 끝난 뒤 다시 시도해줘.";
    if (this.visibilityChanging) return "숨김 상태 변경이 끝난 뒤 다시 시도해줘.";
    if (this.modelChanging) return "모델 변경이 끝난 뒤 다시 시도해줘.";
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
