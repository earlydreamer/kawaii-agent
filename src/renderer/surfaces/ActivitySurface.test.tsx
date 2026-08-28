/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ActivitySurface } from "./ActivitySurface";

afterEach(() => {
  cleanup();
});

describe("ActivitySurface", () => {
  it("expands selected activity details outside the chat transcript", () => {
    render(
      <ActivitySurface
        connection={{ state: "connected", profileId: "alice" }}
        activities={[
          {
            id: "run-1-0",
            kind: "completed",
            tool: "terminal",
            duration: 1.2,
            args: { command: "ls" },
            result: { exit: 0 },
          },
        ]}
      />,
    );

    expect(screen.queryByRole("region", { name: "활동 상세" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /terminal/ }));
    expect(screen.getByRole("region", { name: "활동 상세" })).toBeTruthy();
    expect(screen.getByText("인자")).toBeTruthy();
    expect(screen.getByText(/"command": "ls"/)).toBeTruthy();
    expect(screen.getByText("1.2s")).toBeTruthy();
  });

  it("keeps the expanded activity after more rows are added", () => {
    const connection = { state: "connected" as const, profileId: "alice" };
    const first = {
      id: "run-1-0",
      kind: "started" as const,
      tool: "web_search",
      detail: "query",
      args: { q: "hermes" },
    };
    const { rerender } = render(
      <ActivitySurface connection={connection} activities={[first]} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /web_search/ }));

    rerender(
      <ActivitySurface
        connection={connection}
        activities={[
          first,
          { id: "run-1-1", kind: "completed", tool: "web_search", duration: 0.4 },
        ]}
      />,
    );

    expect(screen.getByRole("region", { name: "활동 상세" })).toBeTruthy();
    expect(screen.getByText(/"q": "hermes"/)).toBeTruthy();
  });
});
