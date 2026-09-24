/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentClientApi } from "../../shared/ipc";
import { HistorySurface } from "./HistorySurface";

type Snapshot = Awaited<ReturnType<AgentClientApi["getActivityLog"]>>;
type Records = Snapshot["activities"];
afterEach(cleanup);

function snapshot(activities: Records, status: Partial<Snapshot> = {}): Snapshot {
  return { activities, skippedLines: 0, truncated: false, ...status };
}

function setup(records: Records, status: Partial<Snapshot> = {}) {
  const getActivityLog = vi.fn().mockResolvedValue(snapshot(records, status));
  window.agentClient = { getActivityLog, closeCurrentWindow: vi.fn() } as unknown as AgentClientApi;
  render(<HistorySurface />);
  return getActivityLog;
}

describe("session history", () => {
  it("orders interleaved sessions by recorded time and keeps duplicate IDs and unknown legacy times", async () => {
    setup([
      { id: "same", kind: "started", tool: "earlier", sessionId: "a", recordedAt: 1000 },
      { id: "same", kind: "completed", tool: "latest", sessionId: "b", recordedAt: 3000, result: "saved result", duration: 0.6 },
      { id: "bad", kind: "completed", tool: "legacy", recordedAt: 1e20 },
      { id: "middle", kind: "completed", tool: "middle", sessionId: "a", recordedAt: 2000 },
    ]);
    await screen.findByText("4개 활동 기록");
    expect([...document.querySelectorAll("summary strong")].map((element) => element.textContent)).toEqual(["latest", "middle", "earlier", "legacy"]);
    expect(screen.getByText("기록 시각 미확인")).toBeTruthy();
    expect(screen.getByText("세션 미확인")).toBeTruthy();
    expect(screen.queryByText("실행 중")).toBeNull();
    const newest = document.querySelector("details")!;
    fireEvent.click(newest.querySelector("summary")!);
    expect(newest.open).toBe(true);
    expect(newest.textContent).toContain("saved result");
    expect(newest.textContent).toContain("0.6s");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "a" } });
    expect([...document.querySelectorAll("summary strong")].map((element) => element.textContent)).toEqual(["middle", "earlier"]);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } });
    expect(document.querySelectorAll("details")).toHaveLength(4);
  });

  it("refreshes the snapshot without dropping a selected session from the filter", async () => {
    const getActivityLog = setup([{ id: "old", kind: "started", tool: "old", sessionId: "old-session" }]);
    await screen.findByText("1개 활동 기록");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "old-session" } });
    let complete!: (value: Snapshot) => void;
    getActivityLog.mockReturnValueOnce(new Promise<Snapshot>((resolve) => { complete = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
    expect((screen.getByRole("button", { name: "불러오는 중…" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => complete(snapshot([{ id: "new", kind: "completed", tool: "new", sessionId: "new-session", recordedAt: 10 }])));
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("old-session");
    expect(screen.getByText("이 세션에 저장된 활동이 없어.")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } });
    expect(screen.getByText("new")).toBeTruthy();
    expect(getActivityLog).toHaveBeenCalledTimes(2);
    expect(getActivityLog.mock.calls.every((args) => args.length === 0)).toBe(true);
  });

  it("handles empty records and permits retry after a failed refresh", async () => {
    const getActivityLog = setup([]);
    await screen.findByText("아직 저장된 활동이 없어.");
    getActivityLog.mockRejectedValueOnce(new Error("IPC unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
    await screen.findByRole("alert");
    await waitFor(() => expect((screen.getByRole("button", { name: "새로고침" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(window.agentClient.closeCurrentWindow).toHaveBeenCalledOnce();
  });

  it("shows a read failure as an error instead of an empty history", async () => {
    const getActivityLog = vi.fn().mockRejectedValue(new Error("Error invoking remote method 'activity:list'"));
    window.agentClient = { getActivityLog, closeCurrentWindow: vi.fn() } as unknown as AgentClientApi;
    render(<HistorySurface />);
    expect((await screen.findByRole("alert")).textContent).toBe("저장된 활동 기록을 읽지 못했어. 파일 권한이나 디스크 상태를 확인한 뒤 새로고침해 줘.");
    expect(screen.queryByText("아직 저장된 활동이 없어.")).toBeNull();
    expect(screen.queryByText("0개 활동 기록")).toBeNull();
  });

  it("labels each record with its recorded connection and leaves unscoped records unclassified", async () => {
    setup([
      { id: "legacy", kind: "completed", tool: "legacy-tool", sessionId: "s", recordedAt: 1000 },
      { id: "scoped", kind: "completed", tool: "scoped-tool", sessionId: "s", recordedAt: 2000,
        connectionScope: "[\"https://nas.example\",\"alice\"]", connectionLabel: "nas.example · alice" },
    ]);
    await screen.findByText("2개 활동 기록");
    const [scoped, legacy] = [...document.querySelectorAll("details")];
    expect(scoped.textContent).toContain("nas.example · alice");
    expect(legacy.textContent).toContain("이전 기록(연결 미분류)");
    expect(legacy.textContent).not.toContain("nas.example");
  });

  it("explains skipped lines, the bounded window and a recent write failure", async () => {
    const failedAt = new Date(2026, 8, 24, 9, 30).getTime();
    setup([{ id: "a", kind: "completed", tool: "a", recordedAt: 1000 }], { skippedLines: 2, truncated: true, lastWriteFailureAt: failedAt });
    await screen.findByText("1개 활동 기록");
    expect(screen.getByText("손상된 기록 2줄은 건너뛰었어.")).toBeTruthy();
    expect(screen.getByText("최근 기록만 불러왔어. 더 오래된 기록은 파일에 그대로 남아 있어.")).toBeTruthy();
    expect(screen.getByText(`활동 기록 저장에 실패한 적이 있어(마지막 ${new Date(failedAt).toLocaleString("ko-KR")}). 일부 기록이 빠졌을 수 있어.`)).toBeTruthy();
  });

  it("frames the records as app-collected activity rather than server history", async () => {
    setup([]);
    await screen.findByText("아직 저장된 활동이 없어.");
    expect(screen.getByText("이 앱이 연결 중에 받은 도구 활동만 모은 기록이야. 서버의 대화 이력이나 전체 실행 기록이 아니야.")).toBeTruthy();
  });
});
