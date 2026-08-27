import type { HarnessEvent } from "../shared/events";
import { mapHermesRunEvent } from "../shared/events";
import type {
  ApprovalChoice,
  ConnectionDraft,
  ConnectionSummary,
  HermesCapabilities,
  ResolvedConnection,
  StoredSettings,
} from "../shared/protocol";
import { withConnectionCapabilities } from "../shared/protocol";
import { CredentialStore } from "./credentials";
import { normalizeApiKey } from "./api-key";
import { HermesProfileResolver } from "./profile-resolver";
import { SettingsStore, defaultSettings } from "./settings";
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
  private summary: ConnectionSummary = { state: "disconnected" };
  private autoConnect = false;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retryAttempts = 0;

  constructor(private readonly broadcast: Broadcast) {}

  async initialize(): Promise<void> {
    this.settings = await this.settingsStore.load();
    this.sessionId = this.settings.connection.sessionId;

    const envApiKey = normalizeApiKey(process.env.HERMES_API_KEY);
    const storedApiKey = await this.credentialStore.get();
    if (!storedApiKey && envApiKey) {
      try {
        await this.credentialStore.set(envApiKey);
      } catch {
        // Keep the environment fallback available for this process even when
        // the platform secure store is unavailable.
      }
    }
    this.autoConnect = Boolean(storedApiKey || envApiKey);

    try {
      const resolved = this.resolveConnection();
      this.resolvedConnection = resolved;
      this.summary = this.buildSummary("disconnected", resolved);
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
    if (this.activeRun) {
      throw new Error("실행 중에는 연결 프로필을 바꿀 수 없어.");
    }

    const mode = draft.mode === "remote" ? "remote" : "local-attach";
    const routing = mode === "remote" ? "pinned" : draft.routing;
    const normalized = normalizeBaseUrl(draft.baseUrl || this.settings.connection.baseUrl);
    this.settings.connection = {
      baseUrl: normalized,
      mode,
      routing,
      ...(routing === "pinned" && draft.profileId?.trim()
        ? { profileId: draft.profileId.trim() }
        : {}),
    };
    this.settings.connection.sessionId = undefined;
    this.settings.connection.sessionProfileId = undefined;
    this.settings.connection.sessionBaseUrl = undefined;

    if (apiKey !== undefined) {
      const normalizedApiKey = normalizeApiKey(apiKey);
      await this.credentialStore.set(normalizedApiKey);
      this.autoConnect = Boolean(normalizedApiKey);
    }
    await this.settingsStore.save(this.settings);
    this.sessionId = undefined;
    this.resolvedConnection = undefined;
    await this.disconnect();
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
      const apiKey = (await this.credentialStore.get()) ?? normalizeApiKey(process.env.HERMES_API_KEY);
      if (!apiKey) {
        throw new Error("Hermes API key가 설정되지 않았어.");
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
      const messages = await client.getSessionMessages(session.id);

      this.client = client;
      this.capabilities = capabilities;
      this.sessionId = session.id;
      this.settings.connection.sessionId = session.id;
      this.settings.connection.sessionProfileId = resolved.profileId;
      this.settings.connection.sessionBaseUrl = resolved.baseUrl;
      await this.settingsStore.save(this.settings);

      this.setSummary(withConnectionCapabilities({
        ...this.buildSummary("connected", resolved),
        model: capabilities.model,
        executionHost: capabilities.runtime?.tool_execution ?? "server",
      }, capabilities));
      this.cancelReconnect();
      this.broadcast({ type: "session.ready", sessionId: session.id });
      this.broadcast({ type: "session.history", sessionId: session.id, messages });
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

  async sendMessage(text: string): Promise<void> {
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
    const run = await client.submitRun(message, sessionId);
    this.activeRun = { runId: run.runId, sessionId };
    this.broadcast({ type: "run.started", runId: run.runId, sessionId });
    this.broadcast({ type: "conversation.user", runId: run.runId, text: message });

    const observation = await client.observeRun(run.runId, (event) => {
      const mapped = mapHermesRunEvent(event);
      if (mapped) {
        this.broadcast(mapped);
        if (
          mapped.type === "run.completed" ||
          mapped.type === "run.failed" ||
          mapped.type === "run.cancelled"
        ) {
          this.activeRun = undefined;
        }
      }
    });

    if (observation.streamGap && this.activeRun?.runId === run.runId) {
      this.broadcast({
        type: "run.connection-gap",
        runId: run.runId,
        message: "실행은 계속 확인 중이지만 일부 활동 이벤트가 누락됐을 수 있어.",
      });
      await this.recoverRun(client, run.runId);
    }
  }

  async stopActiveRun(): Promise<void> {
    if (!this.activeRun || !this.client) {
      return;
    }
    await this.client.stopRun(this.activeRun.runId);
  }

  async resolveApproval(choice: ApprovalChoice, resolveAll = false): Promise<void> {
    if (!this.activeRun || !this.client) {
      throw new Error("승인 대기 중인 실행이 없어.");
    }
    const runId = this.activeRun.runId;
    await this.client.resolveApproval(runId, choice, resolveAll);
    this.broadcast({ type: "action.resolved", runId, choice });
  }

  async persistWindowState(bounds: StoredSettings["windowBounds"]): Promise<void> {
    this.settings.windowBounds = bounds;
    await this.settingsStore.save(this.settings);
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

  private resolveConnection(): ResolvedConnection {
    return this.profileResolver.resolve(this.settings.connection);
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

  private setSummary(summary: ConnectionSummary): void {
    this.summary = summary;
    this.broadcast({
      type: "connection.changed",
      state: summary.state,
      baseUrl: summary.baseUrl,
      routing: summary.routing,
      profileId: summary.profileId,
      profileSource: summary.profileSource,
      message: summary.message,
      capabilities: summary.capabilities,
    });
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
