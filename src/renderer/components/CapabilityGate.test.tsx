/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CapabilityGate } from "./CapabilityGate";
import { UNSUPPORTED_HERMES_FEATURE_HINT } from "../../shared/protocol";

afterEach(() => {
  cleanup();
});

describe("CapabilityGate", () => {
  it("renders children when the feature is enabled", () => {
    render(
      <CapabilityGate enabled>
        <button type="button">스티어</button>
      </CapabilityGate>,
    );
    expect(screen.getByRole("button", { name: "스티어" })).toBeTruthy();
  });

  it("hides children when the feature is missing", () => {
    render(
      <CapabilityGate enabled={false}>
        <button type="button">스티어</button>
      </CapabilityGate>,
    );
    expect(screen.queryByRole("button", { name: "스티어" })).toBeNull();
  });

  it("disables children and shows the unsupported tooltip", () => {
    render(
      <CapabilityGate enabled={false} mode="disable">
        <button type="button">스티어</button>
      </CapabilityGate>,
    );
    const button = screen.getByRole("button", { name: "스티어" });
    expect(button).toHaveProperty("disabled", true);
    expect(button.getAttribute("title")).toBe(UNSUPPORTED_HERMES_FEATURE_HINT);
    expect(button.parentElement?.getAttribute("title")).toBe(UNSUPPORTED_HERMES_FEATURE_HINT);
  });
});

it("keeps an unknown feature visible with a distinct disabled reason", () => {
  render(<CapabilityGate support="unknown"><button>조회</button></CapabilityGate>);
  const button = screen.getByRole("button", { name: "조회" });
  expect(button).toHaveProperty("disabled", true);
  expect(button.getAttribute("title")).toContain("아직 확인하지 못했어요");
  expect(button.getAttribute("title")).not.toBe(UNSUPPORTED_HERMES_FEATURE_HINT);
});
