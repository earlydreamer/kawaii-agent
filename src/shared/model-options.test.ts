import { describe, expect, it } from "vitest";
import { parseHermesModelOptions } from "./model-options";

describe("parseHermesModelOptions", () => {
  it("flattens provider model lists into display rows", () => {
    expect(parseHermesModelOptions({
      model: "gpt-4.1",
      provider: "openai",
      providers: [
        { slug: "openai", models: ["gpt-4.1", { id: "gpt-4o", name: "GPT-4o" }] },
        { id: "anthropic", models: ["claude-sonnet-4"] },
      ],
    })).toEqual({
      model: "gpt-4.1",
      provider: "openai",
      models: [
        { id: "gpt-4.1", provider: "openai" },
        { id: "gpt-4o", provider: "openai" },
        { id: "claude-sonnet-4", provider: "anthropic" },
      ],
    });
  });

  it("skips empty ids and unknown payloads", () => {
    expect(parseHermesModelOptions(null)).toEqual({ models: [] });
    expect(parseHermesModelOptions({ providers: [{ slug: "x", models: ["", { id: "  " }] }] }))
      .toEqual({ models: [] });
  });
});
