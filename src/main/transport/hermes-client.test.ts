import { describe, expect, it, vi } from "vitest";
import { HermesClient, normalizeBaseUrl } from "./hermes-client";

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
});
