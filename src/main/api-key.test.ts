import { describe, expect, it } from "vitest";
import { normalizeApiKey } from "./api-key";

describe("normalizeApiKey", () => {
  it("removes dotenv quotes before the key is sent", () => {
    expect(normalizeApiKey("'airi-secret'"))
      .toBe("airi-secret");
    expect(normalizeApiKey('"airi-secret"'))
      .toBe("airi-secret");
  });

  it("accepts a pasted Bearer value without nesting the scheme", () => {
    expect(normalizeApiKey("Bearer airi-secret"))
      .toBe("airi-secret");
    expect(normalizeApiKey("Bearer 'airi-secret'"))
      .toBe("airi-secret");
    expect(normalizeApiKey("'Bearer airi-secret'"))
      .toBe("airi-secret");
  });

  it("turns blank credential input into no credential", () => {
    expect(normalizeApiKey("  ")).toBeUndefined();
    expect(normalizeApiKey(undefined)).toBeUndefined();
  });
});
