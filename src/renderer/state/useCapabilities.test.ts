import { describe, expect, it } from "vitest";
import { useCapabilities } from "./useCapabilities";
import { UNSUPPORTED_HERMES_FEATURE_HINT } from "../../shared/protocol";

describe("useCapabilities", () => {
  it("exposes enabled optional features from the connection summary", () => {
    const { isEnabled, unsupportedHint } = useCapabilities({
      state: "connected",
      capabilities: { features: { run_steer: true } },
    });
    expect(isEnabled("run_steer")).toBe(true);
    expect(isEnabled("skills_api")).toBe(false);
    expect(unsupportedHint).toBe(UNSUPPORTED_HERMES_FEATURE_HINT);
  });
});

it("distinguishes unknown from explicit unsupported", () => {
  const { support } = useCapabilities({ state: "connected", capabilities: { features: { absent: false, present: true } } });
  expect(support("unknown")).toBe("unknown");
  expect(support("absent")).toBe("unsupported");
  expect(support("present")).toBe("supported");
});
