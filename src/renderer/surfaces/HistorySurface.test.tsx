/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentClientApi } from "../../shared/ipc";
import { HistorySurface } from "./HistorySurface";

type Records = Awaited<ReturnType<AgentClientApi["getActivityLog"]>>;
afterEach(cleanup);

function setup(records: Records) {
  const getActivityLog = vi.fn().mockResolvedValue(records);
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
    let complete!: (records: Records) => void;
    getActivityLog.mockReturnValueOnce(new Promise<Records>((resolve) => { complete = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
    expect((screen.getByRole("button", { name: "불러오는 중…" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => complete([{ id: "new", kind: "completed", tool: "new", sessionId: "new-session", recordedAt: 10 }]));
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
});
