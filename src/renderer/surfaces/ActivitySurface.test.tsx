/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ActivitySurface } from "./ActivitySurface";

afterEach(() => {
  cleanup();
});

const CONNECTED = { state: "connected" as const };

function chip(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

describe("ActivitySurface", () => {
  it("groups activities sharing a runId into one run with a Korean summary header", () => {
    render(
      <ActivitySurface
        connection={{ ...CONNECTED, sessionId: "s1", sessions: [{ id: "s1", title: "리팩터 세션" }] }}
        activities={[
          { id: "run-1:1:start", kind: "started", tool: "terminal", detail: "npm test", runId: "run-1", sessionId: "s1", startedAt: 1000 },
          { id: "run-1:1:complete", kind: "completed", tool: "terminal", runId: "run-1", sessionId: "s1", duration: 2.1, completedAt: 3100, result: "ok" },
          { id: "run-1:2:complete", kind: "completed", tool: "read_file", runId: "run-1", sessionId: "s1", duration: 0.4, args: { path: "/a.ts" } },
          { id: "run-2:1:complete", kind: "completed", tool: "web_search", runId: "run-2", sessionId: "s1", duration: 1 },
        ]}
      />,
    );
    const groups = screen.getAllByRole("group", { name: /리팩터 세션|실행/ });
    expect(groups.length).toBe(2);
    // 같은 runId의 호출은 하나의 묶음으로 모이고 도구 수가 헤더에 나타난다.
    expect(groups[0].textContent).toContain("작업 2개");
    expect(groups[0].textContent).toContain("리팩터 세션");
    expect(groups[0].textContent).toMatch(/완료|진행 중|실패 포함/);
    // 두 호출은 하나의 그룹 안의 행이다.
    expect(screen.getByRole("button", { name: /터미널/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /파일 읽기/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /웹 검색/ })).toBeTruthy();
  });

  it("collects records without a runId into a legacy group instead of dropping them", () => {
    render(
      <ActivitySurface
        connection={CONNECTED}
        activities={[
          { id: "old-1", kind: "completed", tool: "old_tool", duration: 1 },
          { id: "old-2", kind: "completed", tool: "other_tool", duration: 2 },
          { id: "run-9:1:complete", kind: "completed", tool: "terminal", runId: "run-9", duration: 0.5 },
        ]}
      />,
    );
    expect(screen.getByRole("group", { name: "이전 기록" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /old_tool/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /other_tool/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /터미널/ })).toBeTruthy();
  });

  it("filters by current session, all sessions, and failures only via chips", () => {
    render(
      <ActivitySurface
        connection={{ ...CONNECTED, sessionId: "session-a", sessions: [{ id: "session-a", title: "세션 A" }, { id: "session-b", title: "세션 B" }] }}
        activities={[
          { id: "a:1:complete", kind: "completed", tool: "terminal", sessionId: "session-a", runId: "a", duration: 1 },
          { id: "b:1:complete", kind: "completed", tool: "web_search", sessionId: "session-b", runId: "b", duration: 1 },
          { id: "b:2:complete", kind: "completed", tool: "bad_tool", sessionId: "session-b", runId: "b", duration: 1, error: true },
          { id: "legacy-1", kind: "completed", tool: "legacy_tool" },
        ]}
      />,
    );
    // 기본 칩은 현재 세션.
    expect(chip("현재 세션").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /터미널/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /웹 검색/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /legacy_tool/ })).toBeNull();

    fireEvent.click(chip("모든 세션"));
    expect(screen.getByRole("button", { name: /웹 검색/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /legacy_tool/ })).toBeTruthy();

    fireEvent.click(chip("실패만"));
    expect(screen.queryByRole("button", { name: /터미널/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /웹 검색/ })).toBeNull();
    expect(screen.getByRole("button", { name: /bad_tool/ })).toBeTruthy();
    // 실패 호출이 없는 묶음은 통째로 사라진다.
    expect(screen.queryByRole("group", { name: /세션 A/ })).toBeNull();
  });

  it("disables the current-session chip when no session is active", () => {
    render(<ActivitySurface connection={CONNECTED} activities={[]} />);
    const current = chip("현재 세션") as HTMLButtonElement;
    expect(current.disabled).toBe(true);
    // 비활성 상태에서는 모든 세션과 동일한 목록을 보여 준다.
    expect(chip("모든 세션").getAttribute("aria-pressed")).toBe("true");
  });

  it("shows the first line of command, path, or result on completed rows", () => {
    render(
      <ActivitySurface
        connection={CONNECTED}
        activities={[
          { id: "r:1:complete", kind: "completed", tool: "terminal", runId: "r", duration: 1.2, args: { command: "npm run build\n--workspace x" } },
          { id: "r:2:complete", kind: "completed", tool: "read_file", runId: "r", duration: 0.3, args: { path: "src/main.ts" } },
          { id: "r:3:complete", kind: "completed", tool: "misc_tool", runId: "r", duration: 0.1, result: "첫 줄 결과\n나머지" },
        ]}
      />,
    );
    expect(screen.getByRole("button", { name: /npm run build/ }).textContent).not.toContain("--workspace x");
    expect(screen.getByRole("button", { name: /src\/main\.ts/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /첫 줄 결과/ })).toBeTruthy();
  });

  it("renders the connection state in Korean", () => {
    const line = () => document.querySelector(".connection-line")!.textContent!;
    const { rerender } = render(
      <ActivitySurface connection={{ state: "connected", profileId: "alice" }} activities={[]} />,
    );
    expect(line()).toContain("연결됨");
    expect(line()).not.toContain("connected");
    rerender(<ActivitySurface connection={{ state: "connecting" }} activities={[]} />);
    expect(line()).toContain("연결 중");
    rerender(<ActivitySurface connection={{ state: "reconnecting" }} activities={[]} />);
    expect(line()).toContain("재연결 중");
    rerender(<ActivitySurface connection={{ state: "disconnected" }} activities={[]} />);
    expect(line()).toContain("연결 끊김");
    rerender(<ActivitySurface connection={{ state: "error" }} activities={[]} />);
    expect(line()).toContain("연결 오류");
  });

  it("uses SVG status marks instead of Unicode glyphs", () => {
    render(
      <ActivitySurface
        connection={CONNECTED}
        activities={[
          { id: "r:1:complete", kind: "completed", tool: "terminal", runId: "r", duration: 1 },
          { id: "r:2:complete", kind: "completed", tool: "read_file", runId: "r", duration: 1, error: true },
        ]}
      />,
    );
    const row = screen.getByRole("button", { name: /터미널/ });
    expect(row.querySelector("svg")).toBeTruthy();
    expect(row.textContent).not.toMatch(/✓|✕|●/);
    expect(document.body.textContent).not.toMatch(/✓|✕|●/);
  });

  it("uses recorded timestamps for stored-run elapsed time", () => {
    const now = Date.now();
    render(
      <ActivitySurface
        connection={CONNECTED}
        activities={[
          { id: "r:1:start", kind: "started", tool: "terminal", runId: "r", stored: true, recordedAt: now - 30_000 },
          { id: "r:1:complete", kind: "completed", tool: "terminal", runId: "r", stored: true, duration: 1, recordedAt: now },
        ]}
      />,
    );
    // duration 합(1.0초)이 아니라 기록 시각 span(약 30초)을 보여 줘야 한다.
    const group = screen.getByRole("group", { name: /실행/ });
    expect(group.querySelector("small")!.textContent).toMatch(/3\d초/);
  });

  it("preserves an explicit null tool result instead of hiding it", () => {
    render(
      <ActivitySurface
        connection={CONNECTED}
        activities={[
          { id: "r:1:complete", kind: "completed", tool: "terminal", runId: "r", duration: 1, result: null },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /터미널/ }));
    const detail = screen.getByRole("region", { name: "활동 상세" });
    expect(detail.textContent).toContain("결과");
    expect(detail.textContent).toContain("null");
  });

  it("puts a single running call and its status in one row", () => {
    render(
      <ActivitySurface
        connection={CONNECTED}
        activities={[{ id: "r:1:start", kind: "started", tool: "terminal", runId: "r", detail: "npm test", startedAt: Date.now() }]}
      />,
    );
    const row = screen.getByRole("button", { name: /터미널/ });
    expect(row.textContent).toContain("진행 중");
    expect(row.closest(".activity-group")?.querySelector(".activity-group-head")).toBeNull();
  });

  it("expands selected call details outside the chat transcript", () => {
    render(
      <ActivitySurface
        connection={{ ...CONNECTED, profileId: "alice" }}
        activities={[
          {
            id: "run-1:0:complete",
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
    fireEvent.click(screen.getByRole("button", { name: /터미널/ }));
    const detail = screen.getByRole("region", { name: "활동 상세" });
    expect(detail).toBeTruthy();
    expect(screen.getByText("인자")).toBeTruthy();
    expect(screen.getByText(/"command": "ls"/)).toBeTruthy();
    expect(detail.textContent).toContain("1.2초");
  });

  it("keeps the expanded call after more rows are added", () => {
    const connection = { ...CONNECTED, profileId: "alice" };
    const first = {
      id: "run-1:0:start",
      kind: "started" as const,
      tool: "web_search",
      detail: "query",
      args: { q: "hermes" },
    };
    const { rerender } = render(
      <ActivitySurface connection={connection} activities={[first]} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /웹 검색/ }));

    rerender(
      <ActivitySurface
        connection={connection}
        activities={[
          first,
          { id: "run-1:1:complete", kind: "completed", tool: "web_search", duration: 0.4 },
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
        connection={{ ...CONNECTED, profileId: "bob", baseUrl: "http://127.0.0.1:1234" }}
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
        connection={CONNECTED}
        activities={[]}
        activityLog={{ skippedLines: 3, truncated: true, lastWriteFailureAt: failedAt }}
      />,
    );
    expect(screen.getByText("손상된 기록 3줄은 건너뛰었어요.")).toBeTruthy();
    expect(screen.getByText("최근 기록만 불러왔어요. 더 오래된 기록은 파일에 그대로 남아 있어요.")).toBeTruthy();
    expect(screen.getByText(`활동 기록 저장에 실패한 적이 있어요(마지막 ${new Date(failedAt).toLocaleString("ko-KR")}). 일부 기록이 빠졌을 수 있어요.`)).toBeTruthy();
  });

  it("shows a stored-log read failure as an error, not as an empty history", () => {
    const { rerender } = render(
      <ActivitySurface connection={CONNECTED} activities={[]} activityLog={{ failed: true }} />,
    );
    expect(screen.getByRole("alert").textContent).toBe("저장된 활동 기록을 읽지 못했어요. 지금 받은 활동만 보여드릴게요.");
    expect(screen.queryByText("아직 받은 작업 활동이 없어요.")).toBeNull();
    rerender(
      <ActivitySurface connection={CONNECTED} activities={[]} activityLog={{ skippedLines: 0, truncated: false }} />,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("아직 받은 작업 활동이 없어요.")).toBeTruthy();
  });
});
