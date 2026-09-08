import type { HarnessEvent } from "../shared/events";
import { mapHermesRunEvent } from "../shared/events";
import type {
  ApprovalChoice,
  ConnectionDraft,
  ConnectionSummary,
  HermesCapabilities,
  ImageAttachment,
  PersistedWindowRole,
  ResolvedConnection,
  StoredSettings,
  WindowBounds,
} from "../shared/protocol";
import { withConnectionCapabilities, isHermesFeatureEnabled, UNSUPPORTED_HERMES_FEATURE_HINT, MAX_IMAGE_BYTES, isSupportedImageType } from "../shared/protocol";
import { isLockableModelId, providerForModel, resolveRunModel } from "../shared/model-lock";
import { parseModelChoice, parseHermesModelOptions } from "../shared/model-options";
import { readSessionUsage, readGatewaySessionUsage, readGatewayAccountUsage } from "../shared/session-usage";
import { SESSION_HISTORY_PAGE_SIZE, parseGatewaySessionList, type SessionListItem } from "../shared/session-list";
import { GatewayConnection } from "./transport/gateway-connection";
import { GatewayRpcError } from "./transport/gateway-rpc";
import { GatewayConversation, type ConversationIdentity } from "./transport/gateway-conversation";
import { prepareGatewayImage } from "./transport/gateway-image";
import { gatewaySkills, skillInvocation, dispatchSkill } from "./transport/gateway-skills";
import { gatewayBaseUrl, GatewayAuthError } from "./transport/gateway-auth";
import { HermesProfileResolver } from "./profile-resolver";
import { SettingsStore, defaultSettings, normalizeCloseBehavior } from "./settings";
import {
  HermesCapabilityError,
  HermesClient,
  HermesHttpError,
  normalizeBaseUrl,
} from "./transport/hermes-client";

type Broadcast = (event: HarnessEvent) => void;

interface ActiveRun {
  runId: string;
  sessionId: string;
}

export class AgentController {
  private readonly settingsStore = new SettingsStore();
  private gateway?: GatewayConnection;
  private conversation?: GatewayConversation;
  private connectionTask?: Promise<void>;
  private connectionGeneration = 0;
  private quitting = false;
  private readonly profileResolver = new HermesProfileResolver();
  private settings: StoredSettings = structuredClone(defaultSettings);
  private persistedSessionIdentity?: string;
  private modelChanging = false;
  private settingsSaving = false;
  private settingsSaveTask?: Promise<void>;
  private sessionListRequest = 0;
  private titleChanging = false;
  private visibilityChanging = false;
  private sessionDeleting = false;
  private deletingLiveId?: string;
  private client?: HermesClient;
  private capabilities?: HermesCapabilities;
  private resolvedConnection?: ResolvedConnection;
  private sessionId?: string;
  private activeRun?: ActiveRun;
  private activeRunAbortController?: AbortController;
  private summary: ConnectionSummary = { state: "disconnected" };
  private autoConnect = false;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retryAttempts = 0;
  private historyOffset = 0;
  private historyLiveExtra = 0;
  private historyHasMore = false;
  private historyLoading = false;
  private readonly pendingImages = new Map<string, Map<string, string | undefined>>();

  constructor(private readonly broadcast: Broadcast) {}

  async initialize(): Promise<void> {
    this.settings = await this.settingsStore.load();
    this.persistedSessionIdentity = JSON.stringify([this.settings.connection.sessionId,
      this.settings.connection.sessionProfileId, this.settings.connection.sessionBaseUrl]);
    this.sessionId = this.settings.connection.sessionId;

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

  getConnectionSummary(): ConnectionSummary {
    return { ...this.summary };
  }

  shouldAutoConnect(): boolean {
    return this.autoConnect;
  }

  async saveConnection(draft: ConnectionDraft, apiKey?: string): Promise<void> {
    this.requireModelChangeComplete();
    if (this.connectionTask || (this.conversation?.busy && !this.activeRun)) throw new Error("세션 연결이 끝난 뒤 설정을 저장해줘.");
    const mode = draft.mode === "remote" ? "remote" : "local-attach";
    if (mode === "remote" && !draft.baseUrl?.trim()) throw new Error("확인한 Gateway 주소를 입력해줘.");
    const routing = mode === "remote" ? "pinned" : draft.routing;
    const normalized = mode === "remote"
      ? gatewayBaseUrl(draft.baseUrl || this.settings.connection.baseUrl)
      : normalizeBaseUrl(draft.baseUrl || this.settings.connection.baseUrl);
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
    const requestedModel = draft.runModel !== undefined
      ? parseModelChoice(draft.runModel)
      : undefined;
    const modelChanged = draft.runModel !== undefined
      && (this.settings.preferredRunModel !== requestedModel?.id
        || this.settings.preferredRunProvider !== requestedModel?.provider);
    const lockChanged = draft.lockCurrentSessionModel !== undefined
      && this.settings.lockCurrentSessionModel !== draft.lockCurrentSessionModel;

    if (this.activeRun) {
      if (connectionChanged || modelChanged || lockChanged) {
        throw new Error("실행 중에는 연결 프로필이나 모델을 바꿀 수 없어.");
      }
      if (draft.closeBehavior !== undefined) {
        this.settingsSaving = true;
        try {
          this.settingsSaveTask = this.saveSettingsWithCloseBehavior(draft.closeBehavior);
          await this.settingsSaveTask;
          this.setSummary({ ...this.summary });
        } finally { this.settingsSaving = false; this.settingsSaveTask = undefined; }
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
    if (draft.runModel !== undefined) {
      next.preferredRunModel = requestedModel?.id;
      next.preferredRunProvider = requestedModel?.provider;
    }
    if (draft.lockCurrentSessionModel !== undefined) {
      next.lockCurrentSessionModel = draft.lockCurrentSessionModel;
      if (!draft.lockCurrentSessionModel) {
        next.sessionModelLock = undefined;
      }
    }
    next.closeBehavior = draft.closeBehavior === undefined ? next.closeBehavior : normalizeCloseBehavior(draft.closeBehavior);
    if (connectionChanged) {
      delete next.connection.sessionId;
      delete next.connection.sessionProfileId;
      delete next.connection.sessionBaseUrl;
    }
    this.settingsSaving = true;
    try {
      this.settingsSaveTask = (async () => {
        await this.settingsStore.save(next);
        this.settings = { ...next, windowBounds: this.settings.windowBounds, activityWindowBounds: this.settings.activityWindowBounds };
        if (connectionChanged) {
          this.sessionId = undefined;
          this.resolvedConnection = undefined;
          await this.disconnect();
        } else {
          this.setSummary({ ...this.summary });
        }
      })();
      await this.settingsSaveTask;
    } finally { this.settingsSaving = false; this.settingsSaveTask = undefined; }
  }

  connect(interactive = false): Promise<void> {
    if (this.settingsSaving) return Promise.reject(new Error("설정 저장이 끝난 뒤 연결해줘."));
    if (this.connectionTask) return this.connectionTask;
    this.connectionTask = this.openGateway(interactive).finally(() => { this.connectionTask = undefined; });
    return this.connectionTask;
  }

  private async openGateway(interactive: boolean): Promise<void> {
    if (this.quitting) return;
    let resolved: ResolvedConnection;
    try { resolved = this.resolveConnection(); } catch (error) {
      this.setSummary({ state: "error", message: toUserError(error) });
      throw error;
    }
    if (this.gateway && this.summary.state === "connected" && this.isSameConnection(resolved)) {
      if (this.conversation?.uncertain) await this.conversation.open(this.conversation.identity?.storedId);
      return;
    }
    if (this.activeRun) throw new Error("실행 중에는 활성 프로필을 바꿀 수 없어.");
    const generation = this.connectionGeneration + 1;
    await this.disconnect();
    if (this.quitting || generation !== this.connectionGeneration) return;
    this.resolvedConnection = resolved;
    this.setSummary(withConnectionCapabilities(this.buildSummary("connecting", resolved)));
    const gateway = new GatewayConnection(
      (event) => {
        if (generation === this.connectionGeneration) this.conversation?.event(event);
      },
      () => {
        if (generation !== this.connectionGeneration || this.quitting) return;
        this.conversation?.detach();
        this.activeRun = undefined;
        this.setSummary(withConnectionCapabilities({
          ...this.buildSummary("error", this.resolvedConnection),
          message: "Hermes Gateway 연결이 종료됐어. 다시 연결해.",
        }));
      },
    );
    this.gateway = gateway;
    try {
      const target = await gateway.connect(this.settings.connection, interactive);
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
      this.conversation = new GatewayConversation(
        (method, params) => gateway.request(method, params),
        (event) => {
          if (generation !== this.connectionGeneration) return;
          if (event.type === "run.started") this.activeRun = { runId: event.runId, sessionId: event.sessionId };
          if (["run.completed", "run.failed", "run.cancelled", "session.ready"].includes(event.type)) this.activeRun = undefined;
          this.broadcast(event);
          if (["run.completed", "run.failed", "run.cancelled"].includes(event.type)) void this.refreshGatewaySessions();
        },
        (identity) => this.updateGatewayIdentity(identity, generation),
        target.profileId,
        pendingImages,
      );
      const stored = this.settings.connection;
      const sameProfile = (stored.sessionProfileId ?? "") === (target.profileId ?? "");
      const sameEndpoint = stored.mode === "local-attach" || stored.sessionBaseUrl === target.baseUrl;
      await this.conversation.open(sameProfile && sameEndpoint ? stored.sessionId : undefined);
      if (generation !== this.connectionGeneration || this.quitting) return;
      this.setSummary(withConnectionCapabilities({ ...this.summary, message: undefined }, this.capabilities));
      await this.refreshGatewayModels();
      await this.refreshGatewaySessions();
    } catch (error) {
      if (generation === this.connectionGeneration && !this.quitting) {
        this.setSummary(withConnectionCapabilities({
          ...this.buildSummary("error", resolved), message: toUserError(error),
        }));
      }
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    const generation = ++this.connectionGeneration;
    ++this.sessionListRequest;
    this.conversation?.detach();
    this.conversation = undefined;
    this.activeRun = undefined;
    this.cancelReconnect();
    this.client = undefined;
    this.capabilities = undefined;
    const gateway = this.gateway;
    // Retain ownership until shutdown succeeds so a failed stop can be retried.
    await gateway?.disconnect();
    if (this.gateway === gateway) this.gateway = undefined;
    if (generation === this.connectionGeneration) {
      this.setSummary(withConnectionCapabilities(this.buildSummary("disconnected", this.tryResolveConnection())));
    }
  }

  async createSession(): Promise<void> {
    this.requireModelChangeComplete();
    this.requireIdleRun("세션을 바꿀");
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    if (!this.conversation) throw new Error("Hermes 세션에 연결되지 않았어.");
    const conversation = this.conversation;
    await conversation.open();
    if (conversation !== this.conversation || this.summary.state !== "connected") throw new Error("연결이 바뀌었어. 다시 시도해줘.");
    this.settings.connection.sessionId = undefined;
    await this.settingsStore.save(this.settings);
    await this.refreshGatewayModels();
    await this.refreshGatewaySessions();
  }

  async loadOlderMessages(): Promise<void> {
    await this.conversation?.refreshHistory();
  }

  async forkSession(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void> {
    this.requireModelChangeComplete();
    this.requireIdleRun("세션을 포크할");
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    const conversation = this.conversation;
    if (!conversation || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    if (!target || target.sessionId !== conversation.identity?.storedId || target.baseUrl !== this.summary.baseUrl
      || target.profileId !== this.summary.profileId) throw new Error("현재 연결과 세션을 확인한 뒤 다시 포크해줘.");
    try { await conversation.fork(); }
    catch (error) {
      if (error instanceof GatewayRpcError && error.code === -32601) throw new Error("이 서버는 세션 포크를 지원하지 않아.");
      if (conversation === this.conversation && this.summary.state === "connected") await this.refreshGatewaySessions();
      throw error;
    }
    if (conversation !== this.conversation || this.summary.state !== "connected") throw new Error("연결이 바뀌었어. 목록에서 포크 결과를 확인해줘.");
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
      const conversation = this.conversation;
      const identity = conversation?.identity;
      if (!gateway || !identity || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
      if (conversation.busy || conversation.uncertain) throw new Error("현재 실행이 끝난 뒤 제목을 바꿔줘.");
      if (!target || target.sessionId !== identity.storedId || target.baseUrl !== this.summary.baseUrl
        || target.profileId !== this.summary.profileId) throw new Error("현재 연결과 세션을 확인한 뒤 제목을 바꿔줘.");
      const { liveId, storedId } = identity;
      const result = await gateway.request<{ title?: string; pending?: boolean }>("session.title", { session_id: liveId, title: title.trim() });
      if (gateway !== this.gateway || conversation !== this.conversation || conversation.identity?.liveId !== liveId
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
    const conversation = this.conversation;
    const identity = conversation?.identity;
    if (!gateway || !identity || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    if (this.titleChanging || conversation.busy || conversation.uncertain) throw new Error("현재 작업이 끝난 뒤 숨김 상태를 바꿔줘.");
    if (!target || !identity.storedId || target.sessionId !== identity.storedId || target.baseUrl !== this.summary.baseUrl
      || target.profileId !== this.summary.profileId || !this.summary.sessions?.some((session) => session.id === identity.storedId)) {
      throw new Error("현재 연결의 저장된 세션을 선택해줘.");
    }
    this.visibilityChanging = true;
    const { liveId, storedId } = identity;
    const current = () => gateway === this.gateway && conversation === this.conversation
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
          if (conversation !== this.conversation || this.summary.state !== "connected") throw new Error("연결이 바뀌었어.");
          this.settings.connection.sessionId = undefined;
          await this.settingsStore.save(this.settings);
          await this.refreshGatewayModels();
        } catch (error) {
          if (conversation === this.conversation) await this.refreshGatewaySessions();
          throw new Error(`세션은 숨겼지만 새 대화 전환·선택 저장을 마치지 못했어. 다시 시작하면 숨긴 세션이 열릴 수 있어. 숨긴 세션 포함으로 다시 선택할 수 있어. ${toUserError(error)}`);
        }
      }
      await this.refreshGatewaySessions();
    } catch (error) {
      if (error instanceof GatewayRpcError && error.code === -32601) throw new Error("이 서버는 세션 숨김·복원을 지원하지 않아.");
      throw error;
    } finally { this.visibilityChanging = false; }
  }

  async deleteSession(target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void> {
    this.requireModelChangeComplete();
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    const gateway = this.gateway;
    const conversation = this.conversation;
    const identity = conversation?.identity;
    if (!gateway || !identity || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    if (this.titleChanging || conversation.busy || conversation.uncertain) throw new Error("현재 작업이 끝난 뒤 세션을 삭제해줘.");
    if (!target || target.sessionId !== identity.storedId || target.baseUrl !== this.summary.baseUrl
      || target.profileId !== this.summary.profileId || !this.summary.sessions?.some((session) => session.id === identity.storedId)) {
      throw new Error("현재 연결의 저장된 세션을 확인한 뒤 삭제해줘.");
    }
    this.sessionDeleting = true;
    const storedId = identity.storedId;
    const current = () => gateway === this.gateway && conversation === this.conversation && this.summary.state === "connected";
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
      await conversation.closeForDeletion();
      if (!current()) throw new Error("연결이 바뀌었어. 삭제를 다시 확인해줘.");
      const result = await gateway.request<{ deleted?: string }>("session.delete", {
        session_id: storedId, ...(this.summary.profileId ? { profile: this.summary.profileId } : {}),
      });
      if (!current()) throw new Error("연결이 바뀌었어. 목록에서 삭제 결과를 확인해줘.");
      if (result.deleted !== storedId) throw new Error("서버의 삭제 완료를 확인하지 못했어.");
      deleted = true;
      ++this.sessionListRequest;
      this.sessionId = undefined;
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
    } finally { this.sessionDeleting = false; this.deletingLiveId = undefined; }
  }

  async switchSession(sessionId: string, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<void> {
    this.requireModelChangeComplete();
    this.requireIdleRun("세션을 바꿀");
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("선택한 세션이 없어.");
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    if (!this.conversation) throw new Error("Hermes 세션에 연결되지 않았어.");
    if (!target || target.baseUrl !== this.summary.baseUrl || target.profileId !== this.summary.profileId
      || !this.summary.sessions?.some((session) => session.id === sessionId)) throw new Error("현재 연결의 세션 목록에서 다시 선택해줘.");
    await this.conversation.open(sessionId);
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
    const current = () => gateway === this.gateway && generation === this.connectionGeneration
      && request === this.sessionListRequest && this.summary.state === "connected";
    this.setSummary({ ...this.summary, sessionListLoading: true, sessionListError: undefined });
    try {
      const sessions = parseGatewaySessionList(await gateway.request("session.list", {
        ...(this.summary.profileId ? { profile: this.summary.profileId } : {}), limit: 200, include_hidden: includeHidden,
      }));
      if (current()) this.setSummary({ ...this.summary, sessions, sessionListIncludesHidden: includeHidden, sessionListLoading: false, sessionListError: undefined });
    } catch (error) {
      if (current()) this.setSummary({ ...this.summary, sessionListLoading: false,
        sessionListError: error instanceof GatewayRpcError && error.code === -32601
          ? "이 서버는 세션 목록 조회를 지원하지 않아." : `세션 목록을 불러오지 못했어. ${toUserError(error)}` });
    }
  }

  async sendMessage(text: string, image?: ImageAttachment): Promise<{ runId: string } | void> {
    this.requireModelChangeComplete();
    if (typeof text !== "string" || (!text.trim() && !image)) return;
    const attachment = image ? prepareGatewayImage(image) : undefined;
    text = text.trim() || "이 이미지에 무엇이 보이는지 알려줘.";
    await this.ensureConnectionCurrent();
    this.requireModelChangeComplete();
    if (!this.conversation || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    const invocation = skillInvocation(text.trim());
    const gateway = this.gateway!;
    const conversation = this.conversation;
    return conversation.startSubmission(text.trim(), invocation ? async (identity) => {
      const runId = conversation.runId;
      const skills = await this.listSkills();
      if (gateway !== this.gateway || conversation !== this.conversation || this.summary.state !== "connected") throw new Error("연결이 바뀌었어. 다시 선택해줘.");
      if (conversation.runId !== runId) throw new Error("스킬 전송 준비를 중단했어.");
      if (!skills.some((skill) => skill.name === invocation.name)) throw new Error("현재 서버 목록에 없는 스킬이야. 목록에서 다시 선택해줘.");
      return dispatchSkill((method, params) => gateway.request(method, params), identity.liveId, invocation);
    } : undefined, attachment);
  }

  async readSessionImage(path: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<string> {
    const gateway = this.gateway, conversation = this.conversation;
    const current = () => gateway && gateway === this.gateway && conversation && conversation === this.conversation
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

  async listSkills() {
    if (!this.gateway || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    await this.ensureConnectionCurrent();
    const gateway = this.gateway;
    const conversation = this.conversation;
    if (!gateway || !conversation || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    const skills = await gatewaySkills((method, params) => gateway.request(method, params),
      this.settings.connection.mode === "remote" ? this.summary.profileId : undefined).catch((error) => {
      if (error instanceof GatewayRpcError && error.code === -32601) throw new Error("이 서버는 스킬 목록·프로필 조회를 지원하지 않아. 서버의 Gateway 지원 버전을 확인해줘.");
      throw error;
    });
    if (gateway !== this.gateway || conversation !== this.conversation || this.summary.state !== "connected") throw new Error("연결이 바뀌었어. 스킬 목록을 다시 열어줘.");
    return skills;
  }

  async stopActiveRun(): Promise<void> {
    if (!this.conversation) throw new Error("현재 실행이 없어.");
    await this.conversation.interrupt();
  }

  async steerActiveRun(input: string): Promise<void> {
    if (!this.conversation) throw new Error("현재 실행이 없어.");
    if (skillInvocation(input.trim())) throw new Error("스킬은 현재 실행이 끝난 뒤 보내줘. 입력은 그대로 남겨 뒀어.");
    await this.conversation.steer(input);
  }

  async resolveApproval(choice: ApprovalChoice, requestId: string): Promise<void> {
    if (!this.conversation) throw new Error("승인 대기 중인 실행이 없어.");
    await this.conversation.respondApproval(requestId, choice);
  }

  async resolveClarify(requestId: string, answers: Record<string, string>): Promise<void> {
    if (!this.conversation) throw new Error("질문 대기 중인 실행이 없어.");
    await this.conversation.respondClarify(requestId, answers);
  }

  private async updateGatewayIdentity(identity: ConversationIdentity, generation: number): Promise<void> {
    // Never enqueue an old endpoint snapshot behind an in-flight settings change.
    // A same-target update still persists its latest identity after that save.
    if (this.settingsSaveTask) await this.settingsSaveTask.catch(() => undefined);
    if (generation !== this.connectionGeneration || this.quitting || this.deletingLiveId === identity.liveId) return;
    if (identity.retain) {
      const connection = this.settings.connection;
      const target = this.resolvedConnection!;
      const persistenceKey = JSON.stringify([identity.storedId, target.profileId, target.baseUrl]);
      if (connection.sessionId !== identity.storedId || connection.sessionProfileId !== target.profileId
        || connection.sessionBaseUrl !== target.baseUrl || this.persistedSessionIdentity !== persistenceKey) {
        const savedIdentity = { sessionId: identity.storedId, sessionProfileId: target.profileId, sessionBaseUrl: target.baseUrl };
        await this.settingsStore.save({ ...this.settings, connection: { ...connection, ...savedIdentity } });
        if (generation !== this.connectionGeneration || this.quitting || this.deletingLiveId === identity.liveId) return;
        this.settings.connection = { ...this.settings.connection, ...savedIdentity };
        this.persistedSessionIdentity = persistenceKey;
      }
    }
    this.sessionId = identity.storedId;
    const model = typeof identity.info.model === "string" ? identity.info.model : undefined;
    const provider = typeof identity.info.provider === "string" ? identity.info.provider : undefined;
    this.setSummary({ ...this.summary, sessionId: identity.storedId,
      usage: readGatewaySessionUsage(identity.info.usage),
      accountUsage: this.summary.sessionId === identity.storedId ? this.summary.accountUsage : undefined,
      model,
      modelOptions: model && this.summary.modelOptions ? { ...this.summary.modelOptions,
        ...(model ? { model } : {}), ...(provider ? { provider } : {}) } : undefined });
  }

  private requireModelChangeComplete(): void {
    if (this.settingsSaving) throw new Error("설정 저장이 끝난 뒤 다시 시도해줘.");
    if (this.sessionDeleting) throw new Error("세션 삭제가 끝난 뒤 다시 시도해줘.");
    if (this.visibilityChanging) throw new Error("숨김 상태 변경이 끝난 뒤 다시 시도해줘.");
    if (this.modelChanging) throw new Error("모델 변경이 끝난 뒤 다시 시도해줘.");
  }

  async refreshAccountUsage(): Promise<void> {
    await this.ensureConnectionCurrent();
    const gateway = this.gateway;
    const identity = this.conversation?.identity;
    if (!gateway || !identity || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    let accountUsage;
    try { accountUsage = readGatewayAccountUsage(await gateway.request("usage.bars")); }
    catch (error) { accountUsage = { state: error instanceof GatewayRpcError && error.code === -32601 ? "unavailable" as const : "error" as const }; }
    if (this.gateway !== gateway || this.conversation?.identity?.liveId !== identity.liveId
      || this.summary.state !== "connected") return;
    this.setSummary({ ...this.summary, accountUsage });
  }

  private async refreshGatewayModels(): Promise<void> {
    const gateway = this.gateway;
    const identity = this.conversation?.identity;
    if (!gateway || !identity) return;
    try {
      const payload = await gateway.request("model.options", { session_id: identity.liveId, explicit_only: true });
      if (this.gateway !== gateway || this.conversation?.identity?.liveId !== identity.liveId
        || this.summary.state !== "connected") return;
      const catalog = parseHermesModelOptions(payload);
      // A newly created session can own an override before its agent is built.
      // The catalog's profile default must not overwrite that live selection.
      const info = this.conversation.identity.info;
      if (typeof info.model === "string" && info.model) catalog.model = info.model;
      if (typeof info.provider === "string" && info.provider) catalog.provider = info.provider;
      this.capabilities = { ...this.capabilities, features: { ...this.capabilities?.features, model_options: true } };
      this.setSummary({ ...this.summary, model: catalog.model, modelOptions: catalog, capabilities: this.capabilities });
    } catch (error) {
      if (this.gateway !== gateway || this.conversation?.identity?.liveId !== identity.liveId) return;
      this.capabilities = { ...this.capabilities, features: { ...this.capabilities?.features, model_options: false } };
      this.setSummary({ ...this.summary, modelOptions: undefined, capabilities: this.capabilities });
      this.broadcast({ type: "diagnostic", message: `모델 목록을 불러오지 못했어. ${toUserError(error)}` });
    }
  }

  async selectModel(value: string, target: Pick<ConnectionSummary, "sessionId" | "baseUrl" | "profileId">): Promise<void> {
    this.requireModelChangeComplete();
    this.modelChanging = true;
    try {
      await this.ensureConnectionCurrent();
      const gateway = this.gateway;
      const conversation = this.conversation;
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
      if (this.gateway !== gateway || this.conversation !== conversation || conversation.identity?.liveId !== identity.liveId
        || this.summary.state !== "connected") throw new Error("연결이 바뀌었어. 현재 세션 모델을 다시 확인해줘.");
      if (result.confirm_required) throw new Error(result.confirm_message || "서버에서 추가 확인이 필요한 모델이야.");
      if (result.deferred) throw new Error("서버가 모델 변경을 다음 턴으로 예약했어. 세션 상태가 갱신될 때까지 기다려줘.");
      if (!result.value || result.scope !== "session") throw new Error("세션 모델 변경 결과를 확인하지 못했어.");
      conversation.identity.info = { ...conversation.identity.info, model: result.value, provider: choice.provider };
      await this.updateGatewayIdentity(conversation.identity, this.connectionGeneration);
      await this.refreshGatewayModels();
    } finally { this.modelChanging = false; }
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

  getActiveRunId(): string | undefined {
    return this.activeRun?.runId;
  }

  async prepareForQuit(): Promise<void> {
    this.quitting = true;
    this.cancelReconnect();
    this.activeRunAbortController?.abort();
    this.activeRunAbortController = undefined;
    this.activeRun = undefined;
    this.client = undefined;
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

  private resolveConnection(): ResolvedConnection {
    if (this.settings.connection.mode === "remote") {
      if (this.settings.connection.transport !== "gateway") throw new Error("기존 원격 주소의 연결 방식을 확인해야 해. 연결 설정에서 Gateway 주소를 입력하고 저장해줘. 기존 API key는 사용하지 않아.");
      return { baseUrl: gatewayBaseUrl(this.settings.connection.baseUrl),
        profileId: this.settings.connection.profileId, source: "remote" };
    }
    const profile = this.profileResolver.resolveLocalProfile(this.settings.connection);
    return { baseUrl: this.resolvedConnection?.profileId === profile.name
      ? this.resolvedConnection.baseUrl : "", profileId: profile.name, source: profile.source };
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
    return this.resolvedConnection?.baseUrl === resolved.baseUrl &&
      this.resolvedConnection?.profileId === resolved.profileId;
  }

  private async ensureConnectionCurrent(): Promise<void> {
    const resolved = this.resolveConnection();
    if ((this.gateway || this.client) && this.summary.state === "connected" && this.isSameConnection(resolved)) {
      return;
    }
    if (this.activeRun) {
      throw new Error("실행 중에는 활성 프로필을 바꿀 수 없어.");
    }
    await this.connect();
  }

  private cancelReconnect(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    this.retryAttempts = 0;
  }

  private async recoverRun(client: HermesClient, runId: string): Promise<void> {
    let delayMs = 500;
    for (;;) {
      if (this.activeRun?.runId !== runId) {
        return;
      }
      await delay(delayMs);
      try {
        const status = await client.getRunStatus(runId);
        if (status.status === "completed") {
          this.activeRun = undefined;
          this.historyLiveExtra += 1;
          this.broadcast({
            type: "run.completed",
            runId,
            output: typeof status.output === "string" ? status.output : "",
            usage: status.usage,
          });
          return;
        }
        if (status.status === "failed") {
          this.activeRun = undefined;
          this.broadcast({
            type: "run.failed",
            runId,
            message: status.error ?? "Hermes 실행에 실패했어.",
          });
          return;
        }
        if (status.status === "cancelled") {
          this.activeRun = undefined;
          this.broadcast({ type: "run.cancelled", runId });
          return;
        }
      } catch (error) {
        this.broadcast({
          type: "diagnostic",
          runId,
          message: `실행 상태 조회 실패: ${toUserError(error)}`,
        });
      }
      delayMs = Math.min(delayMs * 2, 10_000);
    }
  }

  private async fetchHistoryPage(
    client: HermesClient,
    sessionId: string,
    prepend: boolean,
  ) {
    const page = await client.getSessionMessages(sessionId, {
      limit: SESSION_HISTORY_PAGE_SIZE,
      offset: prepend ? this.historyOffset + this.historyLiveExtra : 0,
      order: "latest",
    });
    const messages = [...page.messages].reverse();
    if (prepend && this.sessionId !== sessionId) {
      return messages;
    }
    if (!prepend) {
      this.historyLiveExtra = 0;
    }
    this.historyOffset = prepend
      ? this.historyOffset + page.messages.length
      : page.messages.length;
    this.historyHasMore = page.hasMore;
    if (prepend) {
      this.broadcast({
        type: "session.history",
        sessionId,
        messages,
        prepend: true,
        hasMore: page.hasMore,
      });
    }
    return messages;
  }

  private setSummary(summary: ConnectionSummary): void {
    this.summary = summary;
    this.broadcast({
      type: "connection.changed",
      state: summary.state,
      baseUrl: summary.baseUrl,
      routing: summary.routing,
      profileId: summary.profileId,
      profileSource: summary.profileSource,
      model: summary.model,
      message: summary.message,
      capabilities: summary.capabilities,
      modelOptions: summary.modelOptions,
      sessionModelLock: summary.sessionModelLock,
      usage: summary.usage,
      accountUsage: summary.accountUsage,
      sessionId: summary.sessionId,
      sessions: summary.sessions,
      sessionListIncludesHidden: summary.sessionListIncludesHidden,
      sessionListLoading: summary.sessionListLoading,
      sessionListError: summary.sessionListError,
    });
  }

  private async refreshSessionUsage(client: HermesClient, sessionId: string): Promise<void> {
    try {
      const session = await client.getSession(sessionId);
      if (this.client !== client || this.sessionId !== sessionId) {
        return;
      }
      const usage = readSessionUsage(session);
      const next = { ...this.summary };
      if (usage) {
        next.usage = usage;
      } else {
        delete next.usage;
      }
      this.setSummary(next);
    } catch {
      // Usage is observational; a failed refresh must not fail the run.
    }
  }

  private requireIdleRun(action: string): void {
    if (this.activeRun) {
      throw new Error(`실행 중에는 ${action} 수 없어.`);
    }
  }

  private mergeSessionCatalog(incoming: SessionListItem[]): SessionListItem[] {
    const sessions = [...(this.summary.sessions ?? [])];
    for (const session of incoming) {
      if (!sessions.some((item) => item.id === session.id)) {
        sessions.unshift(session);
      }
    }
    return sessions;
  }

  private didConnectionTargetChange(
    baseUrl: string,
    mode: ConnectionDraft["mode"],
    routing: ConnectionDraft["routing"],
    profileId: string | undefined,
    apiKey?: string,
  ): boolean {
    return apiKey !== undefined
      || this.settings.connection.baseUrl.replace(/\/$/, "").toLowerCase()
        !== baseUrl.replace(/\/$/, "").toLowerCase()
      || this.settings.connection.mode !== mode
      || this.settings.connection.routing !== routing
      || (this.settings.connection.profileId ?? "") !== (profileId ?? "");
  }

  private async applySessionModelLock(
    client: HermesClient,
    sessionId: string,
    catalog?: { provider?: string; models: Array<{ id: string; provider: string }> },
  ) {
    if (
      !isHermesFeatureEnabled(this.capabilities, "session_model_lock")
      || !this.settings.lockCurrentSessionModel
    ) {
      this.settings.sessionModelLock = undefined;
      return undefined;
    }
    const model = this.settings.preferredRunModel
      ?? this.summary.model
      ?? this.capabilities?.model;
    const provider = model
      ? providerForModel(model, catalog, this.settings.preferredRunProvider)
      : undefined;
    if (!model || !provider || !isLockableModelId(model)) {
      return this.settings.sessionModelLock?.sessionId === sessionId
        ? this.settings.sessionModelLock
        : undefined;
    }
    await client.lockSessionModel(sessionId, { model, provider });
    const lock = { sessionId, model, provider };
    this.settings.sessionModelLock = lock;
    return lock;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toUserError(error: unknown): string {
  if (error instanceof HermesHttpError) {
    if (error.status === 401) {
      return "Hermes API key가 거부됐어.";
    }
    if (error.status === 404) {
      return "Hermes API endpoint를 찾지 못했어.";
    }
    if (error.status === 409) {
      return error.message;
    }
    return error.message;
  }
  if (error instanceof HermesCapabilityError) {
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}
