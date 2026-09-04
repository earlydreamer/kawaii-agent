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
import { CredentialStore } from "./credentials";
import { normalizeApiKey } from "./api-key";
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
  private readonly credentialStore = new CredentialStore();
  private readonly profileResolver = new HermesProfileResolver();
  private settings: StoredSettings = structuredClone(defaultSettings);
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
  private windowStateSave = Promise.resolve();

  constructor(private readonly broadcast: Broadcast) {}

  async initialize(): Promise<void> {
    this.settings = await this.settingsStore.load();
    this.sessionId = this.settings.connection.sessionId;

    const remoteMode = this.settings.connection.mode === "remote";
    const envApiKey = remoteMode ? normalizeApiKey(process.env.HERMES_API_KEY) : undefined;
    const storedApiKey = remoteMode ? await this.credentialStore.get() : undefined;
    if (remoteMode && !storedApiKey && envApiKey) {
      try {
        await this.credentialStore.set(envApiKey);
      } catch {
        // Keep the remote environment fallback available for this process even
        // when the platform secure store is unavailable.
      }
    }

    try {
      const resolved = this.resolveConnection();
      this.resolvedConnection = resolved;
      this.summary = this.buildSummary("disconnected", resolved);
      const configuredApiKey = resolved.source === "remote"
        ? storedApiKey ?? envApiKey
        : this.profileResolver.resolveLocalApiKey(resolved.profileId);
      this.autoConnect = Boolean(configuredApiKey);
      if (!configuredApiKey) {
        this.summary.message = resolved.source === "remote"
          ? "Hermes API key가 설정되지 않았어."
          : `Hermes profile '${resolved.profileId ?? "unknown"}'의 API_SERVER_KEY가 설정되지 않았어.`;
      }
    } catch (error) {
      this.autoConnect = remoteMode && Boolean(storedApiKey || envApiKey);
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
    const normalized = normalizeBaseUrl(draft.baseUrl || this.settings.connection.baseUrl);
    const nextProfileId = routing === "pinned" && draft.profileId?.trim()
      ? draft.profileId.trim()
      : undefined;
    if (mode === "local-attach" && apiKey !== undefined) {
      throw new Error("로컬 연결은 선택된 Hermes profile의 API_SERVER_KEY를 사용해.");
    }
    const targetApiKey = mode === "remote" ? apiKey : undefined;
    const connectionChanged = this.didConnectionTargetChange(
      normalized,
      mode,
      routing,
      nextProfileId,
      targetApiKey,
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

    if (targetApiKey !== undefined) {
      const normalizedApiKey = normalizeApiKey(targetApiKey);
      await this.credentialStore.set(normalizedApiKey);
      this.autoConnect = Boolean(normalizedApiKey);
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

  async connect(): Promise<void> {
    let resolved: ResolvedConnection;
    try {
      resolved = this.resolveConnection();
    } catch (error) {
      this.setSummary(withConnectionCapabilities({
        state: "error",
        mode: this.settings.connection.mode,
        routing: this.settings.connection.routing,
        message: toUserError(error),
      }));
      throw error;
    }

    if (this.summary.state === "connecting") {
      return;
    }
    if (this.summary.state === "connected" && this.isSameConnection(resolved)) {
      this.cancelReconnect();
      return;
    }
    if (this.activeRun) {
      throw new Error("실행 중에는 활성 프로필을 바꿀 수 없어.");
    }
    if (this.client) {
      await this.disconnect();
    }

    this.resolvedConnection = resolved;
    this.setSummary(withConnectionCapabilities(this.buildSummary("connecting", resolved)));

    try {
      const apiKey = await this.resolveApiKey(resolved);
      if (!apiKey) {
        throw new Error(resolved.source === "remote"
          ? "Hermes API key가 설정되지 않았어."
          : `Hermes profile '${resolved.profileId ?? "unknown"}'의 API_SERVER_KEY가 설정되지 않았어.`);
      }

      const client = new HermesClient({
        baseUrl: resolved.baseUrl,
        apiKey,
      });
      const capabilities = await client.preflight();
      const reusableSessionId = this.canReuseSession(resolved)
        ? this.settings.connection.sessionId
        : undefined;
      const session = await client.openOrCreateSession(reusableSessionId);
      const messages = await this.fetchHistoryPage(client, session.id, false);
      const modelOptions = isHermesFeatureEnabled(capabilities, "model_options")
        ? await client.getModelOptions().catch(() => ({ models: [] }))
        : undefined;

      this.client = client;
      this.capabilities = capabilities;
      this.sessionId = session.id;
      this.settings.connection.sessionId = session.id;
      this.settings.connection.sessionProfileId = resolved.profileId;
      this.settings.connection.sessionBaseUrl = resolved.baseUrl;

      let sessionModelLock = await this.applySessionModelLock(client, session.id, modelOptions);
      if (!this.settings.lockCurrentSessionModel) {
        sessionModelLock = undefined;
        this.settings.sessionModelLock = undefined;
      }

      await this.settingsStore.save(this.settings);

      const activeModel = resolveRunModel({
        sessionId: session.id,
        preferredRunModel: this.settings.preferredRunModel,
        sessionModelLock,
      });
      this.setSummary(withConnectionCapabilities({
        ...this.buildSummary("connected", resolved),
        model: activeModel ?? capabilities.model,
        executionHost: capabilities.runtime?.tool_execution ?? "server",
        sessionId: session.id,
        sessions: await client.listSessions().catch(() => [{
          id: session.id,
          title: typeof session.title === "string" ? session.title : null,
        }]),
        ...(modelOptions ? { modelOptions } : {}),
        ...(sessionModelLock ? { sessionModelLock } : {}),
        ...(readSessionUsage(session) ? { usage: readSessionUsage(session) } : {}),
      }, capabilities));
      this.cancelReconnect();
      this.broadcast({ type: "session.ready", sessionId: session.id });
      this.broadcast({ type: "session.history", sessionId: session.id, messages, hasMore: this.historyHasMore });
    } catch (error) {
      this.client = undefined;
      this.capabilities = undefined;
      this.setSummary(withConnectionCapabilities({
        ...this.buildSummary("error", resolved),
        message: toUserError(error),
      }));
      this.scheduleReconnect(error);
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    this.cancelReconnect();
    this.client = undefined;
    this.capabilities = undefined;
    this.setSummary(withConnectionCapabilities(this.buildSummary("disconnected", this.tryResolveConnection())));
  }

  async createSession(): Promise<void> {
    this.requireIdleRun("세션을 바꿀");
    if (!this.client || this.summary.state !== "connected") {
      await this.connect();
    }
    if (!this.client) {
      throw new Error("Hermes 세션에 연결되지 않았어.");
    }
    const client = this.client;
    const session = await client.createSession();
    this.sessionId = session.id;
    this.settings.connection.sessionId = session.id;
    const lock = await this.applySessionModelLock(client, session.id, this.summary.modelOptions);
    await this.settingsStore.save(this.settings);
    const sessions = await client.listSessions().catch(() => this.mergeSessionCatalog([{
      id: session.id,
      title: typeof session.title === "string" ? session.title : null,
    }]));
    const next = { ...this.summary, sessionId: session.id, sessions };
    delete next.usage;
    if (lock) {
      next.sessionModelLock = lock;
    } else {
      delete next.sessionModelLock;
    }
    this.setSummary(next);
    this.broadcast({ type: "session.ready", sessionId: session.id });
    this.historyOffset = 0;
    this.historyLiveExtra = 0;
    this.historyHasMore = false;
    this.broadcast({ type: "session.history", sessionId: session.id, messages: [], hasMore: false });
  }

  async loadOlderMessages(): Promise<void> {
    if (!this.client || !this.sessionId || !this.historyHasMore || this.historyLoading) {
      return;
    }
    this.historyLoading = true;
    const sessionId = this.sessionId;
    this.broadcast({
      type: "session.history",
      sessionId,
      messages: [],
      prepend: true,
      hasMore: this.historyHasMore,
      loading: true,
    });
    try {
      await this.fetchHistoryPage(this.client, sessionId, true);
    } catch {
      if (this.sessionId === sessionId) {
        this.broadcast({
          type: "session.history",
          sessionId,
          messages: [],
          prepend: true,
          hasMore: this.historyHasMore,
          loading: false,
        });
      }
    } finally {
      this.historyLoading = false;
    }
  }

  async forkSession(): Promise<void> {
    this.requireIdleRun("세션을 바꿀");
    if (!this.client || !this.sessionId || this.summary.state !== "connected") {
      throw new Error("Hermes 세션에 연결되지 않았어.");
    }
    if (!isHermesFeatureEnabled(this.capabilities, "session_fork")) {
      throw new Error(UNSUPPORTED_HERMES_FEATURE_HINT);
    }
    const sourceId = this.sessionId;
    const child = await this.client.forkSession(sourceId);
    const sessions = await this.client.listSessions().catch(() => this.mergeSessionCatalog([{
      id: child.id,
      title: typeof child.title === "string" ? child.title : null,
      parentSessionId: sourceId,
    }]));
    this.setSummary({ ...this.summary, sessions });
    await this.switchSession(child.id);
  }

  async switchSession(sessionId: string): Promise<void> {
    this.requireIdleRun("세션을 바꿀");
    if (!this.client || this.summary.state !== "connected") {
      throw new Error("Hermes 세션에 연결되지 않았어.");
    }
    if (this.sessionId === sessionId) {
      return;
    }
    const previousId = this.sessionId;
    const client = this.client;
    this.setSummary({ ...this.summary, message: "전환 중…" });
    this.historyOffset = 0;
    this.historyLiveExtra = 0;
    this.historyHasMore = false;
    try {
      const session = await client.getSession(sessionId);
      const messages = await this.fetchHistoryPage(client, session.id, false);
      this.sessionId = session.id;
      this.settings.connection.sessionId = session.id;
      const lock = await this.applySessionModelLock(client, session.id, this.summary.modelOptions);
      await this.settingsStore.save(this.settings);
      const usage = readSessionUsage(session);
      const next = { ...this.summary, sessionId: session.id, message: undefined };
      if (usage) {
        next.usage = usage;
      } else {
        delete next.usage;
      }
      if (lock) {
        next.sessionModelLock = lock;
      } else {
        delete next.sessionModelLock;
      }
      this.setSummary(next);
      this.broadcast({ type: "session.ready", sessionId: session.id });
      this.broadcast({ type: "session.history", sessionId: session.id, messages, hasMore: this.historyHasMore });
    } catch (error) {
      this.sessionId = previousId;
      this.setSummary({
        ...this.summary,
        sessionId: previousId,
        message: toUserError(error),
      });
      throw error;
    }
  }

  async sendMessage(text: string, image?: ImageAttachment): Promise<void> {
    const message = text.trim();
    if (!message) {
      return;
    }
    if (this.activeRun) {
      throw new Error("현재 실행이 끝날 때까지 새 메시지를 보낼 수 없어.");
    }
    await this.ensureConnectionCurrent();
    if (!this.client || !this.sessionId) {
      throw new Error("Hermes 세션에 연결되지 않았어.");
    }

    const client = this.client;
    const sessionId = this.sessionId;
    if (image) {
      if (!isSupportedImageType(image.mimeType) || image.size > MAX_IMAGE_BYTES || !image.dataUrl.startsWith(`data:${image.mimeType};base64,`)) {
        throw new Error("PNG, JPEG, WebP, GIF 이미지만 10MB까지 첨부할 수 있어.");
      }
      if (!isHermesFeatureEnabled(this.capabilities, "session_chat")) {
        throw new Error("현재 Hermes가 이미지 대화를 지원하지 않아.");
      }
      const chatId = `chat-${Date.now()}`;
      this.broadcast({ type: "conversation.user", runId: chatId, text: message });
      const output = await client.submitSessionChat(sessionId, message, image);
      this.broadcast({ type: "conversation.delta", runId: chatId, text: output });
      this.broadcast({ type: "run.completed", runId: chatId, output });
      await this.refreshSessionUsage(client, sessionId);
      return;
    }
    const run = await client.submitRun(
      message,
      sessionId,
      resolveRunModel({
        sessionId,
        preferredRunModel: this.settings.preferredRunModel,
        sessionModelLock: this.settings.sessionModelLock,
      }),
    );
    this.activeRun = { runId: run.runId, sessionId };
    this.broadcast({ type: "run.started", runId: run.runId, sessionId });
    this.broadcast({ type: "conversation.user", runId: run.runId, text: message });
    this.historyLiveExtra += 1;

    const abortController = new AbortController();
    this.activeRunAbortController = abortController;
    const observation = await (async () => {
      try {
        return await client.observeRun(run.runId, (event) => {
          const mapped = mapHermesRunEvent(event);
          if (mapped) {
            const forCurrentSession = this.sessionId === sessionId;
            if (forCurrentSession) {
              this.broadcast(mapped);
            }
            if (
              mapped.type === "run.completed"
              || mapped.type === "run.failed"
              || mapped.type === "run.cancelled"
            ) {
              if (mapped.type === "run.completed") {
                this.historyLiveExtra += 1;
              }
              this.activeRun = undefined;
            }
          }
        }, abortController.signal);
      } catch (error) {
        if (abortController.signal.aborted) {
          return undefined;
        }
        throw error;
      } finally {
        if (this.activeRunAbortController === abortController) {
          this.activeRunAbortController = undefined;
        }
      }
    })();

    if (!observation || abortController.signal.aborted) {
      return;
    }

    if (observation.streamGap && this.activeRun?.runId === run.runId) {
      this.broadcast({
        type: "run.connection-gap",
        runId: run.runId,
        message: "실행은 계속 확인 중이지만 일부 활동 이벤트가 누락됐을 수 있어.",
      });
      await this.recoverRun(client, run.runId);
    }
    await this.refreshSessionUsage(client, sessionId);
  }

  async listSkills() {
    if (!this.client || this.summary.state !== "connected") {
      return [];
    }
    if (!isHermesFeatureEnabled(this.capabilities, "skills_api")) {
      return [];
    }
    return this.client.listSkills();
  }

  async stopActiveRun(): Promise<void> {
    if (!this.activeRun || !this.client) {
      return;
    }
    await this.client.stopRun(this.activeRun.runId);
  }

  async steerActiveRun(input: string): Promise<void> {
    if (!this.activeRun || !this.client) {
      throw new Error("스티어링할 실행이 없어.");
    }
    if (!isHermesFeatureEnabled(this.capabilities, "run_steer")) {
      throw new Error("현재 Hermes가 실행 중 스티어링을 지원하지 않아.");
    }
    await this.client.steerRun(this.activeRun.runId, input);
  }

  async resolveApproval(choice: ApprovalChoice, resolveAll = false): Promise<void> {
    if (!this.activeRun || !this.client) {
      throw new Error("승인 대기 중인 실행이 없어.");
    }
    const runId = this.activeRun.runId;
    await this.client.resolveApproval(runId, choice, resolveAll);
    this.broadcast({ type: "action.resolved", runId, choice });
  }

  persistWindowState(role: PersistedWindowRole, bounds: WindowBounds): Promise<void> {
    if (role === "character") {
      this.settings.windowBounds = bounds;
    } else {
      this.settings.activityWindowBounds = bounds;
    }
    const snapshot = structuredClone(this.settings);
    const save = this.windowStateSave.then(() => this.settingsStore.save(snapshot));
    this.windowStateSave = save.catch(() => undefined);
    return save;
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

  prepareForQuit(): void {
    this.cancelReconnect();
    this.activeRunAbortController?.abort();
    this.activeRunAbortController = undefined;
    this.activeRun = undefined;
    this.client = undefined;
    this.capabilities = undefined;
  }

  private async saveSettingsWithCloseBehavior(closeBehavior?: StoredSettings["closeBehavior"]): Promise<void> {
    const normalized = closeBehavior === undefined
      ? this.settings.closeBehavior
      : normalizeCloseBehavior(closeBehavior);
    await this.settingsStore.save({ ...this.settings, closeBehavior: normalized });
    this.settings.closeBehavior = normalized;
  }

  private resolveConnection(): ResolvedConnection {
    return this.profileResolver.resolve(this.settings.connection);
  }

  private async resolveApiKey(resolved: ResolvedConnection): Promise<string | undefined> {
    if (resolved.source !== "remote") {
      return this.profileResolver.resolveLocalApiKey(resolved.profileId);
    }
    return (await this.credentialStore.get()) ?? normalizeApiKey(process.env.HERMES_API_KEY);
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

  private canReuseSession(resolved: ResolvedConnection): boolean {
    return Boolean(
      this.settings.connection.sessionId &&
      this.settings.connection.sessionProfileId === resolved.profileId &&
      this.settings.connection.sessionBaseUrl === resolved.baseUrl,
    );
  }

  private async ensureConnectionCurrent(): Promise<void> {
    const resolved = this.resolveConnection();
    if (this.client && this.summary.state === "connected" && this.isSameConnection(resolved)) {
      return;
    }
    if (this.activeRun) {
      throw new Error("실행 중에는 활성 프로필을 바꿀 수 없어.");
    }
    await this.connect();
  }

  private scheduleReconnect(error: unknown): void {
    if (error instanceof HermesCapabilityError) {
      return;
    }
    if (error instanceof HermesHttpError && [401, 403, 404, 409].includes(error.status)) {
      return;
    }
    this.retryAttempts += 1;
    if (this.retryAttempts > 6) {
      return;
    }
    const backoff = Math.min(15000, 2000 * this.retryAttempts);
    this.retryTimer = setTimeout(() => {
      void this.connect().catch(() => undefined);
    }, backoff);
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
