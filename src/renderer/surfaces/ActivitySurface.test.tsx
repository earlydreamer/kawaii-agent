/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ActivitySurface } from "./ActivitySurface";

afterEach(() => {
  cleanup();
});

describe("ActivitySurface", () => {
  it("includes local session IDs once and prefers the current server title", () => {
    render(<ActivitySurface connection={{ state: "connected", sessions: [
      { id: "shared", title: " " }, { id: "shared", title: " Current title " }, { id: "shared", title: "Duplicate title" },
    ] }} activities={[
      { id: "old-1", kind: "started", tool: "old-start", sessionId: "local-only" },
      { id: "old-2", kind: "completed", tool: "old-end", sessionId: "local-only" },
      { id: "current", kind: "completed", tool: "current-tool", sessionId: "shared" },
      { id: "unknown", kind: "completed", tool: "unknown-tool" },
    ]} />);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["전체", "Current title", "local-only"]);
    fireEvent.change(screen.getByRole("combobox", { name: "세션 필터" }), { target: { value: "local-only" } });
    expect(screen.getByRole("button", { name: /old-start/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /old-end/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /current-tool/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /unknown-tool/ })).toBeNull();
  });

  it("keeps the selected value and actual filter aligned when its source disappears", () => {
    const activities = [{ id: "unknown", kind: "completed" as const, tool: "unknown-tool" }];
    const { rerender } = render(<ActivitySurface connection={{ state: "connected", sessions: [{ id: "vanished", title: "Selected title" }] }} activities={activities} />);
    const filter = screen.getByRole("combobox", { name: "세션 필터" }) as HTMLSelectElement;
    fireEvent.change(filter, { target: { value: "vanished" } });
    rerender(<ActivitySurface connection={{ state: "connected", sessions: [] }} activities={activities} />);
    expect(filter.value).toBe("vanished");
    expect(filter.selectedOptions[0].textContent).toBe("vanished");
    expect(screen.queryByRole("button", { name: /unknown-tool/ })).toBeNull();
    rerender(<ActivitySurface connection={{ state: "connected", sessions: [{ id: "vanished", title: "New server title" }] }} activities={activities} />);
    expect(filter.selectedOptions[0].textContent).toBe("New server title");
    fireEvent.change(filter, { target: { value: "" } });
    expect(screen.getByRole("button", { name: /unknown-tool/ })).toBeTruthy();
  });

  it("represents an initial selected session before either list has arrived", () => {
    render(<ActivitySurface connection={{ state: "connecting", sessionId: "pending-session" }} activities={[]} />);
    const filter = screen.getByRole("combobox", { name: "세션 필터" }) as HTMLSelectElement;
    expect(filter.value).toBe("pending-session");
    expect(filter.selectedOptions[0].textContent).toBe("pending-session");
  });

  it("keeps unassigned activity in all sessions without attributing it to a selected session", () => {
    render(
      <ActivitySurface
        connection={{
          state: "connected",
          sessions: [{ id: "session-a", title: "세션 A" }, { id: "session-b", title: "세션 B" }],
        }}
        activities={[
          { id: "a", kind: "completed", tool: "terminal", sessionId: "session-a" },
          { id: "b", kind: "completed", tool: "web_search", sessionId: "session-b" },
          { id: "unknown", kind: "completed", tool: "legacy_tool", result: "소속 미확인 기록" },
        ]}
      />,
    );
    const filter = screen.getByRole("combobox", { name: "세션 필터" });
    fireEvent.click(screen.getByRole("button", { name: /legacy_tool/ }));
    expect(screen.getByRole("region", { name: "활동 상세" }).textContent).toContain("소속 미확인 기록");

    fireEvent.change(filter, { target: { value: "session-a" } });
    expect(screen.getByRole("button", { name: /terminal/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /web_search/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /legacy_tool/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "활동 상세" })).toBeNull();

    fireEvent.change(filter, { target: { value: "session-b" } });
    expect(screen.getByRole("button", { name: /web_search/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /terminal/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /legacy_tool/ })).toBeNull();

    fireEvent.change(filter, { target: { value: "" } });
    expect(screen.getByRole("button", { name: /terminal/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /web_search/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /legacy_tool/ })).toBeTruthy();
  });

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

  it("annotates the profile when the server reports a different one", () => {
    render(
      <ActivitySurface
        connection={{ state: "connected", profileId: "alice", serverProfile: "default" }}
        activities={[]}
      />,
    );
    expect(screen.getByText(/alice → default/)).toBeTruthy();
  });

  it("shows the configured profile alone when the server agrees or stays silent", () => {
    const { rerender } = render(
      <ActivitySurface connection={{ state: "connected", profileId: "alice", serverProfile: "alice" }} activities={[]} />,
    );
    expect(screen.queryByText(/→/)).toBeNull();
    rerender(
      <ActivitySurface connection={{ state: "connected", profileId: "alice" }} activities={[]} />,
    );
    expect(screen.queryByText(/→/)).toBeNull();
  });
});
