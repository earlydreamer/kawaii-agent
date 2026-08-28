import { describe, expect, it } from "vitest";
import {
  isHermesFeatureEnabled,
  isSupportedImageType,
  MAX_IMAGE_BYTES,
  UNSUPPORTED_HERMES_FEATURE_HINT,
  withConnectionCapabilities,
} from "./protocol";

const connected = {
  features: {
    run_submission: true,
    run_steer: true,
    model_options: true,
    session_continuity_header: "X-Hermes-Session-Id",
    browser_extension_control: { enabled: false },
  },
};

describe("isHermesFeatureEnabled", () => {
  it("treats only boolean true as enabled", () => {
    expect(isHermesFeatureEnabled(connected, "run_steer")).toBe(true);
    expect(isHermesFeatureEnabled(connected, "model_options")).toBe(true);
  });

  it("does not enable missing, false, string, or object feature values", () => {
    expect(isHermesFeatureEnabled(connected, "skills_api")).toBe(false);
    expect(isHermesFeatureEnabled({ features: { run_steer: false } }, "run_steer")).toBe(false);
    expect(isHermesFeatureEnabled(connected, "session_continuity_header")).toBe(false);
    expect(isHermesFeatureEnabled(connected, "browser_extension_control")).toBe(false);
  });

  it("is disabled when capabilities are absent", () => {
    expect(isHermesFeatureEnabled(undefined, "run_steer")).toBe(false);
    expect(isHermesFeatureEnabled({}, "run_steer")).toBe(false);
  });
});

describe("unsupported feature hint", () => {
  it("uses the user-facing Korean notice", () => {
    expect(UNSUPPORTED_HERMES_FEATURE_HINT).toBe("이 Hermes 버전 미지원");
  });
});

describe("image attachment contract", () => {
  it("allows supported image types and caps size at 10MB", () => {
    expect(isSupportedImageType("image/png")).toBe(true);
    expect(isSupportedImageType("image/svg+xml")).toBe(false);
    expect(MAX_IMAGE_BYTES).toBe(10 * 1024 * 1024);
  });
});

describe("withConnectionCapabilities", () => {
  it("attaches capabilities only while connected", () => {
    const capabilities = { features: { run_steer: true } };
    expect(
      withConnectionCapabilities({ state: "connected", baseUrl: "http://127.0.0.1:8642" }, capabilities)
        .capabilities,
    ).toEqual(capabilities);
    expect(
      withConnectionCapabilities({ state: "error", capabilities }, capabilities).capabilities,
    ).toBeUndefined();
  });

  it("drops model options when the connection is not connected", () => {
    expect(
      withConnectionCapabilities(
        { state: "disconnected", modelOptions: { models: [{ id: "gpt-4.1", provider: "openai" }] } },
      ).modelOptions,
    ).toBeUndefined();
  });
});
