export interface SessionUsage {
  input?: number;
  output?: number;
  total?: number;
  context?: { used: number; max: number; percent: number };
}

export interface AccountUsage {
  state: "available" | "unavailable" | "error";
  plan?: string;
  subscriptionRemaining?: string;
  topupRemaining?: string;
  renews?: string;
}

export function readGatewaySessionUsage(value: unknown): SessionUsage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const input = asNonNegativeNumber(row.input);
  const output = asNonNegativeNumber(row.output);
  const total = asNonNegativeNumber(row.total);
  const used = asNonNegativeNumber(row.context_used);
  const max = asNonNegativeNumber(row.context_max);
  const context = used !== undefined && max !== undefined && max > 0
    ? { used, max, percent: Math.min(100, used / max * 100) } : undefined;
  if (input === undefined && output === undefined && total === undefined && !context) return undefined;
  return { input, output, total, context };
}

export function readGatewayAccountUsage(value: unknown): AccountUsage {
  if (!value || typeof value !== "object") return { state: "error" };
  const row = value as Record<string, unknown>;
  if (row.available === false && row.ok === true) return { state: "unavailable" };
  if (row.available !== true || row.ok !== true) return { state: "error" };
  const text = (value: unknown) => typeof value === "string" && value.trim() ? value : undefined;
  return { state: "available", plan: text(row.plan_name), subscriptionRemaining: text(row.subscription_remaining_display),
    topupRemaining: text(row.topup_remaining_display), renews: text(row.renews_display) };
}

export function readSessionUsage(session: {
  input_tokens?: unknown;
  output_tokens?: unknown;
} | undefined): SessionUsage | undefined {
  const input = asNonNegativeNumber(session?.input_tokens);
  const output = asNonNegativeNumber(session?.output_tokens);
  if (input === undefined && output === undefined) {
    return undefined;
  }
  const safeInput = input ?? 0;
  const safeOutput = output ?? 0;
  return {
    input: safeInput,
    output: safeOutput,
    total: safeInput + safeOutput,
  };
}

export function formatTokenCount(value: number): string {
  if (value < 1000) {
    return String(Math.round(value));
  }
  const thousands = value / 1000;
  if (thousands >= 100 || Number.isInteger(thousands)) {
    return `${Math.round(thousands)}k`;
  }
  return `${thousands.toFixed(1)}k`;
}

function asNonNegativeNumber(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return value;
}
