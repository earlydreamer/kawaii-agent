import { describe, expect, it } from "vitest";
import { isLockableModelId, providerForModel, resolveRunModel } from "./model-lock";

describe("resolveRunModel", () => {
  it("prefers a lock on the current session over the global default", () => {
    expect(resolveRunModel({
      sessionId: "sess-1",
      preferredRunModel: "gpt-4.1",
      sessionModelLock: { sessionId: "sess-1", model: "claude-sonnet-4", provider: "anthropic" },
    })).toBe("claude-sonnet-4");
  });

  it("falls back to the global default when unlocked or the lock is for another session", () => {
    expect(resolveRunModel({
      sessionId: "sess-1",
      preferredRunModel: "gpt-4.1",
    })).toBe("gpt-4.1");
    expect(resolveRunModel({
      sessionId: "sess-1",
      preferredRunModel: "gpt-4.1",
      sessionModelLock: { sessionId: "sess-2", model: "claude-sonnet-4", provider: "anthropic" },
    })).toBe("gpt-4.1");
  });
});

describe("isLockableModelId", () => {
  it("rejects empty ids and virtual aliases", () => {
    expect(isLockableModelId("")).toBe(false);
    expect(isLockableModelId("hermes-agent")).toBe(false);
    expect(isLockableModelId("gpt-4.1")).toBe(true);
  });
});

describe("providerForModel", () => {
  it("prefers an exact provider when the same model id appears twice", () => {
    expect(providerForModel("gpt-4.1", {
      models: [
        { id: "gpt-4.1", provider: "openai" },
        { id: "gpt-4.1", provider: "azure" },
      ],
    }, "azure")).toBe("azure");
  });
});
