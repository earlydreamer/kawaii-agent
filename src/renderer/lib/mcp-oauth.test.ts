import { describe, expect, it, vi } from "vitest";
import { McpOAuthCancelled, runMcpOAuthFlow, type McpOAuthDriverDeps } from "./mcp-oauth";
import type { McpOAuthFlowSummary } from "../../shared/protocol";

function flow(over: Partial<McpOAuthFlowSummary>): McpOAuthFlowSummary {
  return { flowId: "f1", serverName: "srv", status: "authorization_required", ...over };
}

function deps(over: Partial<McpOAuthDriverDeps> = {}): McpOAuthDriverDeps {
  return {
    start: vi.fn(async () => flow({ authorizationUrl: "https://provider.example/auth?state=s" })),
    status: vi.fn(async () => flow({ status: "approved", tools: [{ name: "read" }] })),
    cancel: vi.fn(async () => ({ ok: true, status: "error" })),
    openExternal: vi.fn(async () => undefined),
    cancelled: () => false,
    sleep: () => Promise.resolve(),
    ...over,
  };
}

describe("runMcpOAuthFlow", () => {
  it("opens the authorization URL and resolves on approval with tools", async () => {
    const d = deps();
    const result = await runMcpOAuthFlow(d);
    expect(d.openExternal).toHaveBeenCalledWith("https://provider.example/auth?state=s");
    expect(result.status).toBe("approved");
    expect(result.tools).toEqual([{ name: "read" }]);
  });

  it("rejects when the start snapshot has no authorization URL", async () => {
    const d = deps({ start: vi.fn(async () => flow({ status: "starting" })) });
    await expect(runMcpOAuthFlow(d)).rejects.toThrow("인증 주소");
    expect(d.openExternal).not.toHaveBeenCalled();
    expect(d.status).not.toHaveBeenCalled();
  });

  it("rejects immediately on start error without opening a browser", async () => {
    const d = deps({ start: vi.fn(async () => flow({ status: "error", error: "no OAuth" })) });
    await expect(runMcpOAuthFlow(d)).rejects.toThrow("no OAuth");
    expect(d.openExternal).not.toHaveBeenCalled();
  });

  it("polls until approved, tolerating transient status failures", async () => {
    const status = vi.fn()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(flow({}))
      .mockResolvedValueOnce(flow({ status: "approved" }));
    const d = deps({ status });
    await expect(runMcpOAuthFlow(d)).resolves.toMatchObject({ status: "approved" });
    expect(status).toHaveBeenCalledTimes(3);
    expect(status).toHaveBeenCalledWith("f1");
  });

  it("gives up after maxPollFailures consecutive failures", async () => {
    const status = vi.fn().mockRejectedValue(new Error("down"));
    const d = deps({ status, maxPollFailures: 2 });
    await expect(runMcpOAuthFlow(d)).rejects.toThrow("down");
    expect(status).toHaveBeenCalledTimes(2);
  });

  it("cancels server-side and throws McpOAuthCancelled when the user cancels", async () => {
    let cancelled = false;
    const status = vi.fn(async () => { cancelled = true; return flow({}); });
    const d = deps({ status, cancelled: () => cancelled });
    await expect(runMcpOAuthFlow(d)).rejects.toBeInstanceOf(McpOAuthCancelled);
    expect(d.cancel).toHaveBeenCalledWith("f1");
  });

  it("still throws McpOAuthCancelled when the server-side cancel request fails", async () => {
    const d = deps({
      cancelled: () => true,
      cancel: vi.fn(async () => { throw new Error("gone"); }),
    });
    await expect(runMcpOAuthFlow(d)).rejects.toBeInstanceOf(McpOAuthCancelled);
  });

  it("treats an expired flow as terminal without further polling", async () => {
    const status = vi.fn(async () => flow({ status: "expired", error: "만료" }));
    const d = deps({ status });
    await expect(runMcpOAuthFlow(d)).rejects.toThrow("만료");
    expect(status).toHaveBeenCalledTimes(1);
  });

  it("surfaces a flow-level error status", async () => {
    const status = vi.fn(async () => flow({ status: "error", error: "OAuth 인증이 완료되지 않았어." }));
    const d = deps({ status });
    await expect(runMcpOAuthFlow(d)).rejects.toThrow("완료되지 않았어");
  });
});
