import { describe, expect, it } from "vitest";
import { formatTokenCount, readSessionUsage, readGatewaySessionUsage, readGatewayAccountUsage } from "./session-usage";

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

it("uses only actual current-window fields for context and preserves unknown totals", () => {
  expect(readGatewaySessionUsage({ total: 1900000, input: 1800000, output: 100000 })?.context).toBeUndefined();
  expect(readGatewaySessionUsage({ context_used: 30000, context_max: 120000 })).toMatchObject({
    total: undefined, context: { used: 30000, max: 120000, percent: 25 },
  });
  expect(readGatewaySessionUsage({ context_used: -1, context_max: 120000 })).toBeUndefined();
});

it("distinguishes unavailable and failed billing data without inventing a zero balance", () => {
  expect(readGatewayAccountUsage({ ok: true, available: false })).toEqual({ state: "unavailable" });
  expect(readGatewayAccountUsage({ error: "failed" })).toEqual({ state: "error" });
  expect(readGatewayAccountUsage({ ok: true, available: true, subscription_remaining_display: "$2.00" }))
    .toMatchObject({ state: "available", subscriptionRemaining: "$2.00", topupRemaining: undefined });
});
