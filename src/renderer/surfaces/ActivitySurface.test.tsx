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

  it("labels stored rows by their recorded connection and never by the current one", () => {
    render(
      <ActivitySurface
        connection={{ state: "connected", profileId: "bob", baseUrl: "http://127.0.0.1:1234" }}
        activities={[
          { id: "scoped", kind: "completed", tool: "scoped-tool", stored: true,
            connectionScope: "[\"https://nas.example\",\"alice\"]", connectionLabel: "nas.example · alice" },
          { id: "legacy", kind: "completed", tool: "legacy-tool", stored: true, sessionId: "old" },
          { id: "live", kind: "completed", tool: "live-tool" },
        ]}
      />,
    );
    expect(screen.getByRole("button", { name: /scoped-tool/ }).textContent).toContain("nas.example · alice");
    const legacy = screen.getByRole("button", { name: /legacy-tool/ }).textContent;
    expect(legacy).toContain("이전 기록(연결 미분류)");
    expect(legacy).not.toContain("bob");
    const live = screen.getByRole("button", { name: /live-tool/ }).textContent;
    expect(live).not.toContain("이전 기록");
    expect(live).not.toContain("nas.example");
  });

  it("explains skipped lines, the bounded window and a recent write failure", () => {
    const failedAt = new Date(2026, 8, 24, 9, 30).getTime();
    render(
      <ActivitySurface
        connection={{ state: "connected" }}
        activities={[]}
        activityLog={{ skippedLines: 3, truncated: true, lastWriteFailureAt: failedAt }}
      />,
    );
    expect(screen.getByText("손상된 기록 3줄은 건너뛰었어.")).toBeTruthy();
    expect(screen.getByText("최근 기록만 불러왔어. 더 오래된 기록은 파일에 그대로 남아 있어.")).toBeTruthy();
    expect(screen.getByText(`활동 기록 저장에 실패한 적이 있어(마지막 ${new Date(failedAt).toLocaleString("ko-KR")}). 일부 기록이 빠졌을 수 있어.`)).toBeTruthy();
  });

  it("shows a stored-log read failure as an error, not as an empty history", () => {
    const { rerender } = render(
      <ActivitySurface connection={{ state: "connected" }} activities={[]} activityLog={{ failed: true }} />,
    );
    expect(screen.getByRole("alert").textContent).toBe("저장된 활동 기록을 읽지 못했어. 지금 받은 활동만 보여 줄게.");
    expect(screen.queryByText("아직 받은 작업 활동이 없어.")).toBeNull();
    rerender(
      <ActivitySurface connection={{ state: "connected" }} activities={[]} activityLog={{ skippedLines: 0, truncated: false }} />,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("아직 받은 작업 활동이 없어.")).toBeTruthy();
  });
});
