import { describe, expect, it } from "vitest";
import { parseHermesModelOptions, currentModelOption, fastVariant } from "./model-options";

describe("parseHermesModelOptions", () => {
  it("keeps only official provider-level boolean capabilities and aliases", () => {
    const catalog = parseHermesModelOptions({ provider: "alias", model: "a", providers: [{ slug: "p", aliases: ["alias", 3],
      api_url: "private", key_env: "secret-name", models: ["a", { id: "b", capabilities: { reasoning: true } }],
      capabilities: { a: { reasoning: true, fast: false, ultrafast: true, can_disable_reasoning: null, secret: "no" } } }] });
    expect(catalog.models).toEqual([{ id: "a", provider: "p", aliases: ["alias"], capabilities: { reasoning: true, fast: false, ultrafast: true } },
      { id: "b", provider: "p", aliases: ["alias"] }]);
    expect(currentModelOption(catalog, "a", "ALIAS")?.provider).toBe("p");
    expect(catalog.provider).toBe("alias");
    expect(JSON.stringify(catalog)).not.toMatch(/private|secret/);
  });

  it("prefers native fast parameters and only offers catalog-backed sibling models", () => {
    const catalog = { models: [{ id: "a", provider: "p" }, { id: "a-fast", provider: "p" }] };
    expect(fastVariant(catalog, catalog.models[0])).toEqual({ id: "a-fast", enabled: false });
    expect(fastVariant(catalog, catalog.models[1])).toEqual({ id: "a", enabled: true });
    expect(fastVariant(catalog, { ...catalog.models[0], capabilities: { fast: true } })).toBeUndefined();
    expect(fastVariant({ models: [catalog.models[1]] }, catalog.models[1])).toBeUndefined();
    expect(fastVariant({ models: [{ id: "a-fast", provider: "other" }] }, catalog.models[0])).toBeUndefined();
  });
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
