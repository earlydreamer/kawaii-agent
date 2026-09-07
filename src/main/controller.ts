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
import { parseModelChoice } from "../shared/model-options";
import { readSessionUsage } from "../shared/session-usage";
import { SESSION_HISTORY_PAGE_SIZE, type SessionListItem } from "../shared/session-list";
import { GatewayConnection } from "./transport/gateway-connection";
import { GatewayConversation, type ConversationIdentity } from "./transport/gateway-conversation";
import { gatewayBaseUrl } from "./transport/gateway-auth";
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
    const mode = draft.mode === "remote" ? "remote" : "local-attach";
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
    const connectionChanged = this.didConnectionTargetChange(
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
        await this.saveSettingsWithCloseBehavior(draft.closeBehavior);
        this.setSummary({ ...this.summary });
      }
      return;
    }

    this.settings.connection = {
      ...this.settings.connection,
      baseUrl: normalized,
      mode,
      routing,
    };
    if (nextProfileId) {
      this.settings.connection.profileId = nextProfileId;
    } else {
      delete this.settings.connection.profileId;
    }

    const previousLockEnabled = this.settings.lockCurrentSessionModel;
    const previousLock = this.settings.sessionModelLock;
    const previousModel = this.settings.preferredRunModel;
    const previousProvider = this.settings.preferredRunProvider;

    if (draft.runModel !== undefined) {
      this.settings.preferredRunModel = requestedModel?.id;
      this.settings.preferredRunProvider = requestedModel?.provider;
    }
    if (draft.lockCurrentSessionModel !== undefined) {
      this.settings.lockCurrentSessionModel = draft.lockCurrentSessionModel;
      if (!draft.lockCurrentSessionModel) {
        this.settings.sessionModelLock = undefined;
      }
    }

    if (connectionChanged) {
      this.settings.connection.sessionId = undefined;
      this.settings.connection.sessionProfileId = undefined;
      this.settings.connection.sessionBaseUrl = undefined;
      this.sessionId = undefined;
      this.resolvedConnection = undefined;
      await this.saveSettingsWithCloseBehavior(draft.closeBehavior);
      await this.disconnect();
      return;
    }

    try {
      let lock = this.settings.sessionModelLock;
      if (this.client && this.sessionId && this.summary.state === "connected") {
        lock = await this.applySessionModelLock(this.client, this.sessionId, this.summary.modelOptions);
      }
      await this.saveSettingsWithCloseBehavior(draft.closeBehavior);
      if (this.client && this.sessionId && this.summary.state === "connected") {
        const next = { ...this.summary };
        if (lock) {
          next.sessionModelLock = lock;
        } else {
          delete next.sessionModelLock;
        }
        next.model = resolveRunModel({
          sessionId: this.sessionId,
          preferredRunModel: this.settings.preferredRunModel,
          sessionModelLock: lock,
        }) ?? next.model;
        this.setSummary(next);
      }
    } catch (error) {
      this.settings.lockCurrentSessionModel = previousLockEnabled;
      this.settings.sessionModelLock = previousLock;
      this.settings.preferredRunModel = previousModel;
      this.settings.preferredRunProvider = previousProvider;
      throw error;
    }
  }

  connect(interactive = false): Promise<void> {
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
        session_resources: true,
      } };
      this.setSummary(withConnectionCapabilities({
        ...this.buildSummary("connected", target),
        message: "대화 기록을 불러오는 중이야.",
      }, { features: { run_submission: false } }));
      this.conversation = new GatewayConversation(
        (method, params) => gateway.request(method, params),
        (event) => {
          if (generation !== this.connectionGeneration) return;
          if (event.type === "run.started") this.activeRun = { runId: event.runId, sessionId: event.sessionId };
          if (["run.completed", "run.failed", "run.cancelled", "session.ready"].includes(event.type)) this.activeRun = undefined;
          this.broadcast(event);
        },
        (identity) => this.updateGatewayIdentity(identity, generation),
        target.profileId,
      );
      const stored = this.settings.connection;
      const sameProfile = (stored.sessionProfileId ?? "") === (target.profileId ?? "");
      const sameEndpoint = stored.mode === "local-attach" || stored.sessionBaseUrl === target.baseUrl;
      await this.conversation.open(sameProfile && sameEndpoint ? stored.sessionId : undefined);
      if (generation !== this.connectionGeneration || this.quitting) return;
      this.setSummary(withConnectionCapabilities({ ...this.summary, message: undefined }, this.capabilities));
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
    this.requireIdleRun("세션을 바꿀");
    await this.ensureConnectionCurrent();
    if (!this.conversation) throw new Error("Hermes 세션에 연결되지 않았어.");
    await this.conversation.open();
    this.settings.connection.sessionId = undefined;
    await this.settingsStore.save(this.settings);
  }

  async loadOlderMessages(): Promise<void> {
    await this.conversation?.refreshHistory();
  }

  async forkSession(): Promise<void> {
    throw new Error("Gateway 세션 포크 연결은 준비 중이야.");
  }

  async switchSession(sessionId: string): Promise<void> {
    this.requireIdleRun("세션을 바꿀");
    if (!sessionId.trim()) throw new Error("선택한 세션이 없어.");
    await this.ensureConnectionCurrent();
    if (!this.conversation) throw new Error("Hermes 세션에 연결되지 않았어.");
    await this.conversation.open(sessionId);
  }

  async sendMessage(text: string, image?: ImageAttachment): Promise<void> {
    if (typeof text !== "string" || !text.trim()) return;
    if (image) throw new Error("Gateway 이미지 전송 연결은 준비 중이야. 첨부를 제거하면 텍스트를 보낼 수 있어.");
    await this.ensureConnectionCurrent();
    if (!this.conversation || this.summary.state !== "connected") throw new Error("Hermes 세션에 연결되지 않았어.");
    await this.conversation.submit(text.trim());
  }

  async listSkills() {
    if (!this.client || this.summary.state !== "connected") {
      return [];
    }
    await this.ensureConnectionCurrent();
    if (!isHermesFeatureEnabled(this.capabilities, "skills_api")) {
      return [];
    }
    return this.client.listSkills();
  }

  async stopActiveRun(): Promise<void> {
    if (!this.conversation) throw new Error("현재 실행이 없어.");
    await this.conversation.interrupt();
  }

  async steerActiveRun(input: string): Promise<void> {
    if (!this.conversation) throw new Error("현재 실행이 없어.");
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
    if (generation !== this.connectionGeneration || this.quitting) return;
    this.sessionId = identity.storedId;
    this.setSummary({ ...this.summary, sessionId: identity.storedId,
      model: typeof identity.info.model === "string" ? identity.info.model : this.summary.model });
    if (!identity.retain) return;
    const connection = this.settings.connection;
    const target = this.resolvedConnection!;
    const persistenceKey = JSON.stringify([identity.storedId, target.profileId, target.baseUrl]);
    if (connection.sessionId === identity.storedId && connection.sessionProfileId === target.profileId
      && connection.sessionBaseUrl === target.baseUrl && this.persistedSessionIdentity === persistenceKey) return;
    connection.sessionId = identity.storedId;
    connection.sessionProfileId = target.profileId;
    connection.sessionBaseUrl = target.baseUrl;
    await this.settingsStore.save(this.settings);
    this.persistedSessionIdentity = persistenceKey;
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
    this.settings.clickThrough = enabled;
    await this.settingsStore.save(this.settings);
  }

  async setAlwaysOnTop(enabled: boolean): Promise<void> {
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
      sessionId: summary.sessionId,
      sessions: summary.sessions,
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
