import type {
  ApprovalChoice,
  HermesCapabilities,
  HermesMessage,
  HermesRunEvent,
  HermesSession,
  HermesSkill,
  ImageAttachment,
  RunHandle,
  RunStatus,
} from "../../shared/protocol";
import { hasRequiredHermesFeatures } from "../../shared/protocol";
import { parseHermesModelOptions } from "../../shared/model-options";
import { parseSessionList } from "../../shared/session-list";
import { consumeJsonSse, SseStreamGapError } from "./sse";

export class HermesHttpError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "HermesHttpError";
    this.status = status;
    this.code = code;
  }
}

export class HermesCapabilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HermesCapabilityError";
  }
}

export interface HermesClientOptions {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

export interface RunObservation {
  terminalEvent?: HermesRunEvent;
  streamGap: boolean;
}

export class HermesClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HermesClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async preflight(): Promise<HermesCapabilities> {
    const capabilities = await this.requestJson<HermesCapabilities>("/v1/capabilities");
    if (!hasRequiredHermesFeatures(capabilities)) {
      throw new HermesCapabilityError(
        "현재 Hermes API가 Runs API 기반 클라이언트에 필요한 기능을 모두 제공하지 않아.",
      );
    }
    return capabilities;
  }

  async openOrCreateSession(sessionId?: string): Promise<HermesSession> {
    if (sessionId) {
      try {
        const existing = await this.requestJson<{ session?: HermesSession }>(
          `/api/sessions/${encodeURIComponent(sessionId)}`,
        );
        if (existing.session?.id) {
          return existing.session;
        }
      } catch (error) {
        if (!(error instanceof HermesHttpError) || error.status !== 404) {
          throw error;
        }
      }
    }

    const created = await this.requestJson<{ session: HermesSession }>("/api/sessions", {
      method: "POST",
      body: JSON.stringify({}),
    });
    return created.session;
  }

  async createSession(): Promise<HermesSession> {
    const created = await this.requestJson<{ session?: HermesSession; id?: string }>(
      "/api/sessions",
      {
        method: "POST",
        body: JSON.stringify({}),
      },
    );
    if (created.session?.id) {
      return created.session;
    }
    if (typeof created.id === "string" && created.id) {
      return { id: created.id, ...created };
    }
    throw new Error("Hermes가 새 세션을 반환하지 않았어.");
  }

  async listSessions() {
    const payload = await this.requestJson<unknown>("/api/sessions");
    return parseSessionList(payload);
  }

  async listSkills(): Promise<HermesSkill[]> {
    const payload = await this.requestJson<unknown>("/v1/skills");
    if (!payload || typeof payload !== "object") {
      return [];
    }
    const data = (payload as { data?: unknown }).data;
    if (!Array.isArray(data)) {
      return [];
    }
    return data.flatMap((item): HermesSkill[] => {
      if (!item || typeof item !== "object") {
        return [];
      }
      const value = item as Record<string, unknown>;
      if (typeof value.name !== "string" || !value.name.trim()) {
        return [];
      }
      return [{
        name: value.name.trim(),
        description: typeof value.description === "string" ? value.description : undefined,
        category: typeof value.category === "string" ? value.category : undefined,
      }];
    });
  }

  async forkSession(sessionId: string): Promise<HermesSession> {
    const payload = await this.requestJson<{ session?: HermesSession; id?: string; title?: string }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/fork`,
      {
        method: "POST",
        body: JSON.stringify({}),
      },
    );
    if (payload.session?.id) {
      return payload.session;
    }
    if (typeof payload.id === "string" && payload.id) {
      return {
        id: payload.id,
        title: payload.title ?? null,
        parent_session_id: sessionId,
      };
    }
    throw new Error("Hermes가 포크 세션을 반환하지 않았어.");
  }

  async getModelOptions() {
    const payload = await this.requestJson<unknown>("/api/model/options");
    return parseHermesModelOptions(payload);
  }

  async lockSessionModel(
    sessionId: string,
    input: { model: string; provider: string },
  ): Promise<void> {
    await this.requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/model`, {
      method: "POST",
      body: JSON.stringify({
        model: input.model,
        provider: input.provider,
        model_options: {},
      }),
    });
  }

  async getSession(sessionId: string): Promise<HermesSession> {
    const existing = await this.requestJson<{ session?: HermesSession }>(
      `/api/sessions/${encodeURIComponent(sessionId)}`,
    );
    if (!existing.session?.id) {
      throw new Error("Hermes 세션을 찾지 못했어.");
    }
    return existing.session;
  }

  async getSessionMessages(
    sessionId: string,
    options: { limit?: number; offset?: number; order?: "latest" | "oldest" } = {},
  ): Promise<{ messages: HermesMessage[]; hasMore: boolean }> {
    const params = new URLSearchParams();
    if (options.limit !== undefined) {
      params.set("limit", String(options.limit));
    }
    if (options.offset !== undefined) {
      params.set("offset", String(options.offset));
    }
    if (options.order) {
      params.set("order", options.order);
    }
    const query = params.toString();
    const payload = await this.requestJson<{
      data?: HermesMessage[];
      pagination?: { returned?: number; limit?: number };
    }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/messages${query ? `?${query}` : ""}`,
    );
    const messages = Array.isArray(payload.data) ? payload.data : [];
    const limit = options.limit ?? payload.pagination?.limit ?? messages.length;
    const returned = payload.pagination?.returned ?? messages.length;
    return { messages, hasMore: returned >= limit && limit > 0 };
  }

  async submitRun(input: string, sessionId: string, model?: string): Promise<RunHandle> {
    if (!input.trim()) {
      throw new Error("빈 메시지는 Hermes에 제출할 수 없어.");
    }
    const payload = await this.requestJson<{ run_id: string; status: string }>("/v1/runs", {
      method: "POST",
      body: JSON.stringify({
        input,
        session_id: sessionId,
        ...(model?.trim() ? { model: model.trim() } : {}),
      }),
    });
    if (!payload.run_id) {
      throw new Error("Hermes가 run_id를 반환하지 않았어.");
    }
    return { runId: payload.run_id, status: payload.status };
  }

  async submitSessionChat(sessionId: string, input: string, image: ImageAttachment): Promise<string> {
    const payload = await this.requestJson<Record<string, unknown>>(
      `/api/sessions/${encodeURIComponent(sessionId)}/chat`,
      {
        method: "POST",
        body: JSON.stringify({
          message: [
            { type: "text", text: input },
            { type: "image_url", image_url: { url: image.dataUrl } },
          ],
        }),
      },
    );
    const output = payload.output ?? payload.response ?? payload.content;
    if (typeof output === "string") return output;
    if (payload.message && typeof payload.message === "object") {
      const message = payload.message as { content?: unknown };
      if (typeof message.content === "string") return message.content;
    }
    throw new Error("Hermes가 이미지 대화 응답을 반환하지 않았어.");
  }

  async getRunStatus(runId: string): Promise<RunStatus> {
    return this.requestJson<RunStatus>(`/v1/runs/${encodeURIComponent(runId)}`);
  }

  async observeRun(
    runId: string,
    onEvent: (event: HermesRunEvent) => void,
    signal?: AbortSignal,
  ): Promise<RunObservation> {
    const response = await this.requestRaw(`/v1/runs/${encodeURIComponent(runId)}/events`, {
      signal,
    });
    let terminalEvent: HermesRunEvent | undefined;

    try {
      await consumeJsonSse<HermesRunEvent>(
        response,
        (event) => {
          onEvent(event);
          if (
            event.event === "run.completed" ||
            event.event === "run.failed" ||
            event.event === "run.cancelled"
          ) {
            terminalEvent = event;
          }
        },
        signal,
      );
    } catch (error) {
      if (signal?.aborted) {
        return { streamGap: false };
      }
      if (error instanceof SseStreamGapError || error instanceof Error) {
        return { terminalEvent, streamGap: !terminalEvent };
      }
      throw error;
    }

    return { terminalEvent, streamGap: !terminalEvent };
  }

  async stopRun(runId: string): Promise<void> {
    await this.requestJson(`/v1/runs/${encodeURIComponent(runId)}/stop`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  }

  async steerRun(runId: string, input: string): Promise<void> {
    if (!input.trim()) {
      throw new Error("빈 스티어링은 Hermes에 보낼 수 없어.");
    }
    await this.requestJson(`/v1/runs/${encodeURIComponent(runId)}/steer`, {
      method: "POST",
      body: JSON.stringify({ input: input.trim() }),
    });
  }

  async resolveApproval(
    runId: string,
    choice: ApprovalChoice,
    resolveAll = false,
  ): Promise<void> {
    await this.requestJson(`/v1/runs/${encodeURIComponent(runId)}/approval`, {
      method: "POST",
      body: JSON.stringify({ choice, all: resolveAll }),
    });
  }

  private async requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.requestRaw(path, init);
    const text = await response.text();
    let payload: unknown = undefined;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        throw new HermesHttpError("Hermes가 JSON이 아닌 응답을 반환했어.", response.status);
      }
    }
    if (!response.ok) {
      throw toHermesHttpError(response.status, payload);
    }
    return payload as T;
  }

  private async requestRaw(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json, text/event-stream");
    headers.set("Authorization", `Bearer ${this.apiKey}`);
    if (init.body !== undefined) {
      headers.set("Content-Type", "application/json");
    }
    return this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });
  }
}

export function normalizeBaseUrl(value: string): string {
  const url = new URL(value.trim());
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Hermes 주소는 http 또는 https URL이어야 해.");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Hermes 주소에 사용자 정보, query, fragment를 넣을 수 없어.");
  }
  return url.toString().replace(/\/$/, "");
}

function toHermesHttpError(status: number, payload: unknown): HermesHttpError {
  const record = typeof payload === "object" && payload !== null ? payload as Record<string, unknown> : {};
  const nested = typeof record.error === "object" && record.error !== null
    ? record.error as Record<string, unknown>
    : {};
  const message = typeof nested.message === "string"
    ? nested.message
    : typeof record.message === "string"
      ? record.message
      : `Hermes 요청 실패 (${status})`;
  const code = typeof nested.code === "string" ? nested.code : undefined;
  return new HermesHttpError(message, status, code);
}
