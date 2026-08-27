export interface SessionUsage {
  input: number;
  output: number;
  total: number;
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
