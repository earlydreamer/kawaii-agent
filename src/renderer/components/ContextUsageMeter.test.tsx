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
    expect(screen.getByText("사용 100 · in 75 / out 25")).toBeTruthy();
  });

  it("hides the meter when usage is unknown", () => {
    render(<ContextUsageMeter />);
    expect(screen.queryByRole("meter")).toBeNull();
    expect(screen.getByText("사용량 없음")).toBeTruthy();
  });
});
