import { describe, expect, it } from "vitest";
import { formatTokenCount, readSessionUsage } from "./session-usage";

describe("readSessionUsage", () => {
  it("sums session token fields into cumulative usage", () => {
    expect(readSessionUsage({ input_tokens: 10000, output_tokens: 2400 })).toEqual({
      input: 10000,
      output: 2400,
      total: 12400,
    });
  });

  it("is absent when token fields are missing", () => {
    expect(readSessionUsage({})).toBeUndefined();
    expect(readSessionUsage(undefined)).toBeUndefined();
  });
});

describe("formatTokenCount", () => {
  it("uses tabular thousands for display", () => {
    expect(formatTokenCount(12)).toBe("12");
    expect(formatTokenCount(12400)).toBe("12.4k");
  });
});
