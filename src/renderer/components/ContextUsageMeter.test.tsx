/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ContextUsageMeter } from "./ContextUsageMeter";

afterEach(() => {
  cleanup();
});

describe("ContextUsageMeter", () => {
  it("renders cumulative token counts without occupancy percent", () => {
    render(<ContextUsageMeter usage={{ input: 75, output: 25, total: 100 }} />);
    expect(screen.queryByRole("meter")).toBeNull();
    expect(screen.getByText("누적 100 · in 75 / out 25")).toBeTruthy();
  });

  it("hides the meter when usage is unknown", () => {
    render(<ContextUsageMeter />);
    expect(screen.queryByRole("meter")).toBeNull();
    expect(screen.getByText("사용량 확인 전")).toBeTruthy();
  });

  it("displays actual context occupancy separately from cumulative tokens", () => {
    render(<ContextUsageMeter usage={{ total: 1900000, context: { used: 30000, max: 120000, percent: 25 } }} />);
    expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("25");
    expect(screen.getByText("컨텍스트 30k / 120k (25%)")).toBeTruthy();
    expect(screen.getByText("누적 1900k · in 미확인 / out 미확인")).toBeTruthy();
  });
});
