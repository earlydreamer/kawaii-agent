import { describe, expect, it, vi } from "vitest";
import { HermesClient, normalizeBaseUrl } from "./hermes-client";
import { isHermesFeatureEnabled } from "../../shared/protocol";

const features = {
  run_submission: true,
  run_status: true,
  run_events_sse: true,
  run_stop: true,
  run_approval_response: true,
  session_resources: true,
};

describe("HermesClient", () => {
  it("normalizes safe HTTP(S) base URLs", () => {
    expect(normalizeBaseUrl("https://hermes.example/"))
      .toBe("https://hermes.example");
    expect(() => normalizeBaseUrl("file:///tmp/hermes")).toThrow();
    expect(() => normalizeBaseUrl("https://user:pass@hermes.example")).toThrow();
  });

  it("preflights the required capabilities and sends bearer auth", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ features, runtime: { tool_execution: "server" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new HermesClient({
      baseUrl: "http://127.0.0.1:8642",
      apiKey: "secret",
      fetchImpl,
    });

    await client.preflight();

    const [, init] = fetchImpl.mock.calls[0];
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer secret");
  });

  it("maps optional capability flags from the preflight payload", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({
        features: {
          ...features,
          run_steer: true,
          session_continuity_header: "X-Hermes-Session-Id",
        },
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new HermesClient({
      baseUrl: "http://127.0.0.1:8642",
      apiKey: "secret",
      fetchImpl,
    });

    const capabilities = await client.preflight();
    expect(isHermesFeatureEnabled(capabilities, "run_steer")).toBe(true);
    expect(isHermesFeatureEnabled(capabilities, "skills_api")).toBe(false);
    expect(isHermesFeatureEnabled(capabilities, "session_continuity_header")).toBe(false);
  });

  it("submits a run exactly once and reads the run id", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ run_id: "run-1", status: "started" }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new HermesClient({
      baseUrl: "http://127.0.0.1:8642",
      apiKey: "secret",
      fetchImpl,
    });

    await expect(client.submitRun("hello", "session-1")).resolves.toEqual({
      runId: "run-1",
      status: "started",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({
      input: "hello",
      session_id: "session-1",
    });
  });

  it("submits image turns through session chat content parts", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ output: "이미지를 확인했어." }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new HermesClient({
      baseUrl: "http://127.0.0.1:8642",
      apiKey: "secret",
      fetchImpl,
    });

    await expect(client.submitSessionChat("session-1", "이게 뭐야?", {
      name: "sample.png",
      mimeType: "image/png",
      dataUrl: "data:image/png;base64,AAAA",
      size: 4,
    })).resolves.toBe("이미지를 확인했어.");
    expect(fetchImpl.mock.calls[0][0]).toBe("http://127.0.0.1:8642/api/sessions/session-1/chat");
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({
      message: [
        { type: "text", text: "이게 뭐야?" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
      ],
    });
  });

  it("sends steering input to the active run", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ object: "hermes.run.steer", run_id: "run-1", accepted: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new HermesClient({ baseUrl: "http://127.0.0.1:8642", apiKey: "secret", fetchImpl });
    await expect(client.steerRun("run-1", "계속 진행해줘")).resolves.toBeUndefined();
    expect(fetchImpl.mock.calls[0][0]).toBe("http://127.0.0.1:8642/v1/runs/run-1/steer");
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({ input: "계속 진행해줘" });
  });

  it("lists model options from GET /api/model/options", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({
        model: "gpt-4.1",
        provider: "openai",
        providers: [{ slug: "openai", models: ["gpt-4.1"] }],
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new HermesClient({
      baseUrl: "http://127.0.0.1:8642",
      apiKey: "secret",
      fetchImpl,
    });

    await expect(client.getModelOptions()).resolves.toEqual({
      model: "gpt-4.1",
      provider: "openai",
      models: [{ id: "gpt-4.1", provider: "openai" }],
    });
    expect(String(fetchImpl.mock.calls[0][0])).toBe("http://127.0.0.1:8642/api/model/options");
  });

  it("lists valid skills from GET /v1/skills", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({
        object: "list",
        data: [
          { name: "research", description: "자료를 조사해.", category: "research" },
          { name: "  ", description: "버려야 해." },
          "invalid",
        ],
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new HermesClient({
      baseUrl: "http://127.0.0.1:8642",
      apiKey: "secret",
      fetchImpl,
    });

    await expect(client.listSkills()).resolves.toEqual([
      { name: "research", description: "자료를 조사해.", category: "research" },
    ]);
    expect(fetchImpl.mock.calls[0][0]).toBe("http://127.0.0.1:8642/v1/skills");
  });

  it("includes model on run submit when a model is chosen", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ run_id: "run-2", status: "started" }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new HermesClient({
      baseUrl: "http://127.0.0.1:8642",
      apiKey: "secret",
      fetchImpl,
    });

    await client.submitRun("hello", "session-1", "gpt-4.1");
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({
      input: "hello",
      session_id: "session-1",
      model: "gpt-4.1",
    });
  });

  it("surfaces a server error when the chosen model is rejected", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "unknown model" } }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new HermesClient({
      baseUrl: "http://127.0.0.1:8642",
      apiKey: "secret",
      fetchImpl,
    });

    await expect(client.submitRun("hello", "session-1", "nope")).rejects.toMatchObject({
      name: "HermesHttpError",
      message: "unknown model",
      status: 400,
    });
  });

  it("locks a session model via POST /api/sessions/{id}/model", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({
        object: "hermes.session.model_lock",
        session_id: "sess-1",
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new HermesClient({
      baseUrl: "http://127.0.0.1:8642",
      apiKey: "secret",
      fetchImpl,
    });

    await client.lockSessionModel("sess-1", { model: "gpt-4.1", provider: "openai" });
    expect(String(fetchImpl.mock.calls[0][0])).toBe("http://127.0.0.1:8642/api/sessions/sess-1/model");
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({
      model: "gpt-4.1",
      provider: "openai",
      model_options: {},
    });
  });

  it("reads a session including token usage fields", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({
        session: { id: "sess-1", input_tokens: 100, output_tokens: 20 },
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new HermesClient({
      baseUrl: "http://127.0.0.1:8642",
      apiKey: "secret",
      fetchImpl,
    });

    await expect(client.getSession("sess-1")).resolves.toMatchObject({
      id: "sess-1",
      input_tokens: 100,
      output_tokens: 20,
    });
    expect(String(fetchImpl.mock.calls[0][0])).toBe("http://127.0.0.1:8642/api/sessions/sess-1");
  });

  it("creates a session with an empty POST body", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ session: { id: "sess-new", title: "New" } }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new HermesClient({
      baseUrl: "http://127.0.0.1:8642",
      apiKey: "secret",
      fetchImpl,
    });

    await expect(client.createSession()).resolves.toMatchObject({ id: "sess-new" });
    expect(String(fetchImpl.mock.calls[0][0])).toBe("http://127.0.0.1:8642/api/sessions");
    expect(fetchImpl.mock.calls[0][1]?.method).toBe("POST");
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({});
  });

  it("forks a session via POST /api/sessions/{id}/fork", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ id: "sess-fork", title: "분기" }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new HermesClient({
      baseUrl: "http://127.0.0.1:8642",
      apiKey: "secret",
      fetchImpl,
    });

    await expect(client.forkSession("sess-1")).resolves.toMatchObject({
      id: "sess-fork",
      parent_session_id: "sess-1",
    });
    expect(String(fetchImpl.mock.calls[0][0])).toBe("http://127.0.0.1:8642/api/sessions/sess-1/fork");
  });

  it("pages session messages with latest order", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({
        data: [{ role: "user", content: "hi" }],
        pagination: { returned: 1, limit: 20 },
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new HermesClient({
      baseUrl: "http://127.0.0.1:8642",
      apiKey: "secret",
      fetchImpl,
    });

    await expect(client.getSessionMessages("sess-1", { limit: 20, offset: 20, order: "latest" }))
      .resolves.toEqual({
        messages: [{ role: "user", content: "hi" }],
        hasMore: false,
      });
    expect(String(fetchImpl.mock.calls[0][0])).toContain("limit=20");
    expect(String(fetchImpl.mock.calls[0][0])).toContain("offset=20");
    expect(String(fetchImpl.mock.calls[0][0])).toContain("order=latest");
  });
});
