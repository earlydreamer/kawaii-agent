/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActionSurface } from "./ActionSurface";
import { DockedAction } from "../components/DockedAction";
import { SettingsModal } from "../components/SettingsModal";
import { resetScheduleSelections } from "../lib/schedule-selection";

afterEach(() => {
  cleanup();
  resetScheduleSelections();
  delete (window as unknown as { agentClient?: unknown }).agentClient;
});

it("shows restored locked answers as read-only and submits only editable questions", async () => {
  const clarify = vi.fn().mockResolvedValue(undefined);
  const action = { generation: 1, sessionId: "s", runId: "r", actionId: "q", kind: "clarify" as const, choices: [], questions: [
    { id: "q0", question: "기존 선택", choices: ["A", "B"], multiSelect: false },
    { id: "q1", question: "건너뛴 질문", choices: [], multiSelect: false, answer: null },
    { id: "q2", question: "남은 질문", choices: ["X", "Y"], multiSelect: false },
    { id: "q3", question: "확정된 복수 선택", choices: ["M", "N"], multiSelect: true, answer: '["M","N"]' },
  ] };
  const view = render(<ActionSurface action={action} onResolve={vi.fn()} onClarify={clarify} />);
  fireEvent.change(screen.getByRole("textbox", { name: "기존 선택 직접 답변" }), { target: { value: "stale" } });
  view.rerender(<ActionSurface action={{ ...action, questions: action.questions.map(q => q.id === "q0" ? { ...q, answer: "A" } : q) }}
    onResolve={vi.fn()} onClarify={clarify} />);
  expect(screen.getByText("확정된 답변: A")).toBeTruthy();
  expect(screen.getByText("확정된 답변: 건너뜀")).toBeTruthy();
  expect(screen.getByText("확정된 답변: M, N")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "기존 선택 직접 답변" })).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Y" }));
  fireEvent.click(screen.getByRole("button", { name: "답변 보내기" }));
  await waitFor(() => expect(clarify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actionId: "q" }), { q2: "Y" }));
});

it("forwards the displayed approval ID and keeps a failed response actionable", async () => {
  const resolve = vi.fn().mockRejectedValue(new Error("expired request"));
  render(<ActionSurface action={{ generation: 1, sessionId: "stored", runId: "display-only", actionId: "server-request", kind: "approval", choices: ["deny"] }}
    onResolve={resolve} onClarify={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "거부" }));
  await waitFor(() => expect(resolve).toHaveBeenCalledWith("deny", expect.objectContaining({ actionId: "server-request", sessionId: "stored", generation: 1 })));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "expired request");
  expect(screen.getByRole("button", { name: "거부" })).toHaveProperty("disabled", false);
});

it("names the folder or site a sandbox asks for instead of an empty command", async () => {
  const resolve = vi.fn().mockResolvedValue(undefined);
  const base = { generation: 1, sessionId: "stored", runId: "display-only", actionId: "folder", kind: "approval" as const,
    command: "", choices: ["once", "always", "deny"] as Array<"once" | "always" | "deny"> };
  const view = render(<ActionSurface action={{ ...base, target: { kind: "access", path: "/srv/data", access: "read", risk: "Reads your notes" } }}
    onResolve={resolve} onClarify={vi.fn()} />);
  expect(screen.getByRole("heading", { name: "폴더 접근을 허용할까요?" })).toBeTruthy();
  expect(screen.getByText("/srv/data")).toBeTruthy();
  expect(screen.getByText("읽기 전용")).toBeTruthy();
  expect(screen.getByText("Reads your notes")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "명령 복사" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "허용" }));
  await waitFor(() => expect(resolve).toHaveBeenCalledWith("once", expect.objectContaining({ actionId: "folder" })));

  view.rerender(<ActionSurface action={{ ...base, actionId: "site", target: { kind: "network", host: "api.example.com", label: "Web search" } }}
    onResolve={resolve} onClarify={vi.fn()} />);
  expect(screen.getByRole("heading", { name: "사이트 접속을 허용할까요?" })).toBeTruthy();
  expect(screen.getByText("api.example.com")).toBeTruthy();
});

it("sends the original clarify request and question IDs with entered answers", async () => {
  const clarify = vi.fn().mockResolvedValue(undefined);
  render(<ActionSurface action={{ generation: 1, sessionId: "stored", runId: "display-only", actionId: "server-question", kind: "clarify", choices: [],
    questions: [{ id: "qid-7", question: "어떤 색?", choices: ["파랑", "초록"], multiSelect: false }] }}
    onResolve={vi.fn()} onClarify={clarify} />);
  fireEvent.click(screen.getByLabelText("파랑"));
  fireEvent.click(screen.getByRole("button", { name: "답변 보내기" }));
  await waitFor(() => expect(clarify).toHaveBeenCalledWith(expect.objectContaining({ actionId: "server-question", sessionId: "stored", generation: 1 }), { "qid-7": "파랑" }));
});


it("isolates late response state from the next session's same-ID request", async () => {
  const first = { generation: 1, sessionId: "a", runId: "run-a", actionId: "same",
    kind: "approval" as const, choices: ["deny" as const] };
  let rejectFirst!: (reason: Error) => void, finishSecond!: () => void;
  const resolve = vi.fn().mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
    .mockImplementationOnce(() => new Promise<void>((resolve) => { finishSecond = resolve; }));
  const view = render(<ActionSurface action={first} onResolve={resolve} onClarify={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "거부" }));
  view.rerender(<ActionSurface action={{ ...first, sessionId: "b", runId: "run-b" }} onResolve={resolve} onClarify={vi.fn()} />);
  expect(screen.getByRole("button", { name: "거부" })).toHaveProperty("disabled", false);
  fireEvent.click(screen.getByRole("button", { name: "거부" }));
  await act(async () => rejectFirst(new Error("old response")));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "거부" })).toHaveProperty("disabled", true);
  await act(async () => finishSecond());
  expect(screen.getByRole("button", { name: "거부" })).toHaveProperty("disabled", false);
});

it("resets same-ID clarify answers for a new session and blocks an uncertain response", async () => {
  const first = { generation: 1, sessionId: "a", runId: "r", actionId: "same",
    kind: "clarify" as const, choices: [], questions: [{ id: "q", question: "답", choices: [], multiSelect: false }] };
  const clarify = vi.fn();
  const view = render(<ActionSurface action={first} onResolve={vi.fn()} onClarify={clarify} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "old" } });
  view.rerender(<ActionSurface action={{ ...first, sessionId: "b", submission: "uncertain" }} onResolve={vi.fn()} onClarify={clarify} />);
  expect(screen.getByRole("textbox")).toHaveProperty("value", "");
  expect(screen.getByRole("button", { name: "답변 보내기" })).toHaveProperty("disabled", true);
  expect(clarify).not.toHaveBeenCalled();
});

it("ranks deny as a quiet button and keeps '이번 한 번 허용' the only primary", () => {
  render(<ActionSurface action={{ generation: 1, sessionId: "s", runId: "r", actionId: "a",
    kind: "approval", command: "ls", choices: ["once", "session", "always", "deny"] }}
    onResolve={vi.fn()} onClarify={vi.fn()} />);
  expect(screen.getByRole("button", { name: "거부" }).className).toContain("quiet-button");
  expect(screen.getByRole("button", { name: "거부" }).className).not.toContain("danger-button");
  expect(screen.getByRole("button", { name: "이번 한 번 허용" }).className).toContain("primary-button");
  expect(screen.getByRole("button", { name: "다른 선택" }).getAttribute("aria-label")).toBe("다른 선택");
  expect(screen.queryByRole("menuitem")).toBeNull();
});

it("resolves session/always choices from the menu with their descriptions", async () => {
  const resolve = vi.fn().mockResolvedValue(undefined);
  render(<ActionSurface action={{ generation: 1, sessionId: "s", runId: "r", actionId: "a",
    kind: "approval", command: "ls", choices: ["once", "session", "always", "deny"] }}
    onResolve={resolve} onClarify={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "다른 선택" }));
  const session = screen.getByRole("menuitem", { name: /이 세션 동안 허용/ });
  expect(session.textContent).toContain("이 세션에서 다시 묻지 않아요");
  expect(screen.getByRole("menuitem", { name: /항상 허용/ }).textContent).toContain("재시작 뒤에도 유지해요");
  fireEvent.click(session);
  await waitFor(() => expect(resolve).toHaveBeenCalledWith("session", expect.objectContaining({ actionId: "a" })));
});

it("shows only the choices the server sent", () => {
  render(<ActionSurface action={{ generation: 1, sessionId: "s", runId: "r", actionId: "a",
    kind: "approval", command: "ls", choices: ["always", "once"] }}
    onResolve={vi.fn()} onClarify={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "거부" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "다른 선택" }));
  expect(screen.getAllByRole("menuitem")).toHaveLength(1);
  expect(screen.getByRole("menuitem", { name: /항상 허용/ })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: /이 세션 동안 허용/ })).toBeNull();
});

it("renders the server command verbatim and copies it", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText } });
  const command = "kubectl -n dukku patch deployment ai --type=json -p='[{\"op\":\"replace\"}]'\n tail   kept\t ";
  render(<ActionSurface action={{ generation: 1, sessionId: "s", runId: "r", actionId: "a",
    kind: "approval", command, choices: ["once", "deny"] }}
    onResolve={vi.fn()} onClarify={vi.fn()} />);
  expect(document.querySelector(".action-surface pre")?.textContent).toBe(command);
  fireEvent.click(screen.getByRole("button", { name: "명령 복사" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(command));
  expect(await screen.findByRole("button", { name: "복사됨" })).toBeTruthy();
});

it("closes the menu with Escape and returns focus to the trigger", () => {
  render(<ActionSurface action={{ generation: 1, sessionId: "s", runId: "r", actionId: "a",
    kind: "approval", command: "ls", choices: ["once", "session", "deny"] }}
    onResolve={vi.fn()} onClarify={vi.fn()} />);
  const trigger = screen.getByRole("button", { name: "다른 선택" });
  fireEvent.click(trigger);
  const item = screen.getByRole("menuitem", { name: /이 세션 동안 허용/ });
  expect(document.activeElement).toBe(item);
  fireEvent.keyDown(item, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("opens the menu from the trigger with ArrowDown and moves between items", () => {
  render(<ActionSurface action={{ generation: 1, sessionId: "s", runId: "r", actionId: "a",
    kind: "approval", command: "ls", choices: ["once", "session", "always", "deny"] }}
    onResolve={vi.fn()} onClarify={vi.fn()} />);
  const trigger = screen.getByRole("button", { name: "다른 선택" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const first = screen.getByRole("menuitem", { name: /이 세션 동안 허용/ });
  const last = screen.getByRole("menuitem", { name: /항상 허용/ });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "End" });
  expect(document.activeElement).toBe(last);
  fireEvent.keyDown(last, { key: "ArrowDown" });
  expect(document.activeElement).toBe(first);
});

it("lets users pick batched schedule jobs, disables allow when none selected, and omits include on deny", async () => {
  const resolve = vi.fn().mockResolvedValue(undefined);
  const action = {
    generation: 1,
    sessionId: "stored",
    runId: "display-only",
    actionId: "sched-batch",
    kind: "approval" as const,
    approvalKind: "schedule" as const,
    command: "<cronjob_manage> (schedule \"아침 브리핑\")",
    description: "제안된 예약 작업입니다.",
    why: "반복 작업 감지",
    optional: true,
    jobs: [
      { index: 1, name: "아침 브리핑", summary: "매일 09:00" },
      { index: 2, name: "주간 정리", summary: "금요일 18:00" },
    ],
    choices: ["once", "deny"] as Array<"once" | "deny">,
  };
  const view = render(<ActionSurface action={action} onResolve={resolve} onClarify={vi.fn()} />);
  expect(screen.getByRole("heading", { name: "예약 작업을 등록할까요?" })).toBeTruthy();
  expect(screen.getByText("반복 작업 감지")).toBeTruthy();
  expect(screen.getByText("대화를 이어서 보내면 이 제안은 닫혀요.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "명령 복사" })).toBeNull();
  const job1 = screen.getByRole("checkbox", { name: /아침 브리핑/ });
  const job2 = screen.getByRole("checkbox", { name: /주간 정리/ });
  const allow = screen.getByRole("button", { name: "허용" });
  const deny = screen.getByRole("button", { name: "거부" });
  fireEvent.click(job1);
  fireEvent.click(job2);
  expect(allow).toHaveProperty("disabled", true);
  expect(deny).toHaveProperty("disabled", false);
  fireEvent.click(job2);
  expect(allow).toHaveProperty("disabled", false);
  fireEvent.click(allow);
  await waitFor(() => expect(resolve).toHaveBeenCalledWith("once", expect.objectContaining({ actionId: "sched-batch" }), [2]));
  fireEvent.click(deny);
  await waitFor(() => expect(resolve).toHaveBeenLastCalledWith("deny", expect.objectContaining({ actionId: "sched-batch" })));

  view.rerender(<ActionSurface action={{
    generation: 1, sessionId: "stored", runId: "display-only", actionId: "sched-edit",
    kind: "approval", approvalKind: "schedule_edit", description: "실행 시각을 10:00으로 변경", choices: ["once", "deny"],
  }} onResolve={resolve} onClarify={vi.fn()} />);
  expect(screen.getByRole("heading", { name: "예약 작업을 변경할까요?" })).toBeTruthy();
  expect(screen.getByText("실행 시각을 10:00으로 변경")).toBeTruthy();
  expect(screen.queryByText("세부 명령은 Hermes가 제공하지 않았어요.")).toBeNull();
});

it("shares schedule selection within one renderer, across remounts and reconnects, including zero selection", async () => {
  const resolve = vi.fn().mockResolvedValue(undefined);
  const toggle = vi.fn();
  const action = {
    generation: 1,
    sessionId: "stored",
    runId: "run-1",
    actionId: "sched-shared",
    kind: "approval" as const,
    approvalKind: "schedule" as const,
    command: "<cronjob_manage> (schedule \"아침 브리핑\")",
    jobs: [
      { index: 1, name: "아침 브리핑", summary: "매일 09:00" },
      { index: 2, name: "주간 정리", summary: "금요일 18:00" },
    ],
    choices: ["once", "session", "always", "deny"] as Array<"once" | "session" | "always" | "deny">,
  };
  const first = render(
    <div>
      <DockedAction action={action} onResolve={resolve} onToggleJob={toggle} onClarify={vi.fn()} />
      <ActionSurface action={action} onResolve={resolve} onToggleJob={toggle} onClarify={vi.fn()} />
    </div>,
  );
  expect(screen.queryByRole("button", { name: "명령 복사" })).toBeNull();
  const job2Boxes = screen.getAllByRole("checkbox", { name: /주간 정리/ });
  fireEvent.click(job2Boxes[0]);
  expect(toggle).toHaveBeenCalledWith(action, 2, false);
  expect(job2Boxes[1]).toHaveProperty("checked", false);

  const job1Boxes = screen.getAllByRole("checkbox", { name: /아침 브리핑/ });
  fireEvent.click(job1Boxes[0]);
  for (const allowButton of screen.getAllByRole("button", { name: "허용" })) {
    expect(allowButton).toHaveProperty("disabled", true);
  }
  first.unmount();

  const remounted = render(
    <ActionSurface action={{ ...action, generation: 2 }} onResolve={resolve} onToggleJob={toggle} onClarify={vi.fn()} />,
  );
  expect(screen.getByRole("checkbox", { name: /아침 브리핑/ })).toHaveProperty("checked", false);
  expect(screen.getByRole("checkbox", { name: /주간 정리/ })).toHaveProperty("checked", false);
  expect(screen.getByRole("button", { name: "허용" })).toHaveProperty("disabled", true);

  fireEvent.click(screen.getByRole("checkbox", { name: /아침 브리핑/ }));
  await waitFor(() => expect(screen.getByRole("button", { name: "허용" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "허용" }));
  await waitFor(() => expect(resolve).toHaveBeenCalledWith("once", expect.objectContaining({ generation: 2, actionId: "sched-shared" }), [1]));
  remounted.unmount();
});

it("ignores stale server echo while selection IPC is pending and rolls back on IPC failure", async () => {
  const resolvers: Array<{ resolve: (state?: { selectedJobs: number[]; selectionVersion: number }) => void; reject: (err: Error) => void }> = [];
  const toggle = vi.fn(() => new Promise<{ selectedJobs: number[]; selectionVersion: number } | void>((resolve, reject) => { resolvers.push({ resolve, reject }); }));
  const base = {
    generation: 1,
    sessionId: "stored",
    runId: "run-1",
    actionId: "sched-echo",
    kind: "approval" as const,
    approvalKind: "schedule" as const,
    jobs: [
      { index: 1, name: "아침 브리핑", summary: "매일 09:00" },
      { index: 2, name: "주간 정리", summary: "금요일 18:00" },
    ],
    selectedJobs: [1, 2],
    selectionVersion: 0,
    choices: ["once", "deny"] as Array<"once" | "deny">,
  };
  const view = render(<ActionSurface action={base} onResolve={vi.fn()} onToggleJob={toggle} onClarify={vi.fn()} />);
  fireEvent.click(screen.getByRole("checkbox", { name: /주간 정리/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /아침 브리핑/ }));
  expect(screen.getByRole("button", { name: "허용" })).toHaveProperty("disabled", true);

  // First echo arrives late while second click is still in flight; local [] must stay intact.
  view.rerender(<ActionSurface action={{ ...base, selectedJobs: [1], selectionVersion: 1 }} onResolve={vi.fn()} onToggleJob={toggle} onClarify={vi.fn()} />);
  expect(screen.getByRole("checkbox", { name: /아침 브리핑/ })).toHaveProperty("checked", false);
  expect(screen.getByRole("checkbox", { name: /주간 정리/ })).toHaveProperty("checked", false);
  expect(screen.getByRole("button", { name: "허용" })).toHaveProperty("disabled", true);

  await act(async () => { resolvers[0].resolve({ selectedJobs: [1], selectionVersion: 1 }); });
  expect(screen.getByRole("checkbox", { name: /아침 브리핑/ })).toHaveProperty("checked", false);
  expect(screen.getByRole("button", { name: "허용" })).toHaveProperty("disabled", true);

  await act(async () => { resolvers[1].reject(new Error("selection failed")); });
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "selection failed");
  expect(screen.getByRole("checkbox", { name: /아침 브리핑/ })).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: /주간 정리/ })).toHaveProperty("checked", false);
});

it("keeps newer confirmed selection when both toggle IPCs succeed and the first echo arrives late", async () => {
  const resolvers: Array<(state: { selectedJobs: number[]; selectionVersion: number }) => void> = [];
  const toggle = vi.fn(() => new Promise<{ selectedJobs: number[]; selectionVersion: number }>((resolve) => { resolvers.push(resolve); }));
  const base = {
    generation: 1,
    sessionId: "stored",
    runId: "run-1",
    actionId: "sched-echo-success",
    kind: "approval" as const,
    approvalKind: "schedule" as const,
    jobs: [
      { index: 1, name: "작업 1", summary: "매일 09:00" },
      { index: 2, name: "작업 2", summary: "매일 10:00" },
      { index: 3, name: "작업 3", summary: "매일 11:00" },
    ],
    selectedJobs: [1, 2, 3],
    selectionVersion: 0,
    choices: ["once", "deny"] as Array<"once" | "deny">,
  };
  const view = render(<ActionSurface action={base} onResolve={vi.fn()} onToggleJob={toggle} onClarify={vi.fn()} />);
  fireEvent.click(screen.getByRole("checkbox", { name: /작업 3/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /작업 2/ }));
  await act(async () => {
    resolvers[0]({ selectedJobs: [1, 2], selectionVersion: 1 });
    resolvers[1]({ selectedJobs: [1], selectionVersion: 2 });
  });
  // Only the older v1 echo reaches props while v2 broadcast is still delayed.
  view.rerender(<ActionSurface action={{ ...base, selectedJobs: [1, 2], selectionVersion: 1 }} onResolve={vi.fn()} onToggleJob={toggle} onClarify={vi.fn()} />);
  expect(screen.getByRole("checkbox", { name: /작업 1/ })).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: /작업 2/ })).toHaveProperty("checked", false);
  expect(screen.getByRole("checkbox", { name: /작업 3/ })).toHaveProperty("checked", false);
  expect(screen.getByRole("button", { name: "허용" })).toHaveProperty("disabled", false);

  fireEvent.click(screen.getByRole("checkbox", { name: /작업 1/ }));
  await act(async () => {
    resolvers[2]({ selectedJobs: [], selectionVersion: 3 });
  });
  expect(screen.getByRole("checkbox", { name: /작업 1/ })).toHaveProperty("checked", false);
  expect(screen.getByRole("checkbox", { name: /작업 2/ })).toHaveProperty("checked", false);
  expect(screen.getByRole("checkbox", { name: /작업 3/ })).toHaveProperty("checked", false);
  expect(screen.getByRole("button", { name: "허용" })).toHaveProperty("disabled", true);
});

it("merges concurrent atomic toggles across stale views using the server revision", async () => {
  const resolve = vi.fn().mockResolvedValue(undefined);
  let mainJobs = [1, 2, 3];
  let mainVersion = 0;
  const toggle = vi.fn(async (_action: unknown, jobIndex: number, selected: boolean) => {
    mainJobs = selected
      ? [1, 2, 3].filter((idx) => idx === jobIndex || mainJobs.includes(idx))
      : mainJobs.filter((idx) => idx !== jobIndex);
    mainVersion += 1;
    return { selectedJobs: [...mainJobs], selectionVersion: mainVersion };
  });
  const base = {
    generation: 1,
    sessionId: "stored",
    runId: "run-1",
    actionId: "sched-atomic",
    kind: "approval" as const,
    approvalKind: "schedule" as const,
    jobs: [
      { index: 1, name: "작업 1", summary: "매일 09:00" },
      { index: 2, name: "작업 2", summary: "매일 10:00" },
      { index: 3, name: "작업 3", summary: "매일 11:00" },
    ],
    selectedJobs: [1, 2, 3],
    selectionVersion: 0,
    choices: ["once", "deny"] as Array<"once" | "deny">,
  };
  // Window A already unchecked job 3 on main (v1 -> [1, 2]), while Window B still renders v0 -> [1, 2, 3].
  await toggle(base, 3, false);
  expect(mainJobs).toEqual([1, 2]);
  const viewB = render(<ActionSurface action={base} onResolve={resolve} onToggleJob={toggle} onClarify={vi.fn()} />);
  fireEvent.click(screen.getByRole("checkbox", { name: /작업 2/ }));
  await waitFor(() => expect(mainJobs).toEqual([1]));
  await waitFor(() => expect(screen.getByRole("checkbox", { name: /작업 3/ })).toHaveProperty("checked", false));
  expect(screen.getByRole("checkbox", { name: /작업 2/ })).toHaveProperty("checked", false);
  expect(screen.getByRole("checkbox", { name: /작업 1/ })).toHaveProperty("checked", true);
  // Delayed v1 broadcast must not resurrect job 2.
  viewB.rerender(<ActionSurface action={{ ...base, selectedJobs: [1, 2], selectionVersion: 1 }} onResolve={resolve} onToggleJob={toggle} onClarify={vi.fn()} />);
  expect(screen.getByRole("checkbox", { name: /작업 2/ })).toHaveProperty("checked", false);
  fireEvent.click(screen.getByRole("button", { name: "허용" }));
  await waitFor(() => expect(resolve).toHaveBeenCalledWith("once", expect.objectContaining({ actionId: "sched-atomic" }), [1]));
});

it("shows schedule-specific session copy, focuses always confirm dialog, handles Escape on buttons, and resets on cancel, hide, or external selection change", async () => {
  const resolve = vi.fn().mockResolvedValue(undefined);
  const action = {
    generation: 1,
    sessionId: "stored",
    runId: "run-1",
    actionId: "sched-confirm",
    kind: "approval" as const,
    approvalKind: "schedule" as const,
    jobs: [
      { index: 1, name: "아침 브리핑", summary: "매일 09:00" },
      { index: 2, name: "주간 정리", summary: "금요일 18:00" },
    ],
    selectedJobs: [1, 2],
    selectionVersion: 0,
    choices: ["once", "session", "always", "deny"] as Array<"once" | "session" | "always" | "deny">,
  };
  const view = render(<ActionSurface action={action} onResolve={resolve} onClarify={vi.fn()} />);
  fireEvent.click(screen.getByRole("checkbox", { name: /주간 정리/ }));
  const trigger = screen.getByRole("button", { name: "다른 선택" });
  fireEvent.click(trigger);
  expect(screen.getByRole("menuitem", { name: /이 대화 동안 허용/ }).textContent).toContain("새 예약 작업을 다시 묻지 않고 저장해요");
  fireEvent.click(screen.getByRole("menuitem", { name: /새 예약 항상 허용/ }));
  expect(resolve).not.toHaveBeenCalled();
  const dialog = screen.getByRole("alertdialog", { name: "새 예약 작업을 항상 허용할까요?" });
  expect(document.activeElement).toBe(dialog);
  const describedBy = dialog.getAttribute("aria-describedby");
  expect(describedBy).toBeTruthy();
  expect(document.getElementById(describedBy!)?.textContent).toContain("config.yaml의 command_allowlist");
  expect(dialog.textContent).toContain("선택한 예약 작업 1개: 아침 브리핑");

  // Escape works when focus is on either confirmation button.
  const cancelBtn = screen.getByRole("button", { name: "취소" });
  cancelBtn.focus();
  fireEvent.keyDown(cancelBtn, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "다른 선택" })));

  fireEvent.click(screen.getByRole("button", { name: "다른 선택" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /새 예약 항상 허용/ }));
  const confirmBtn = screen.getByRole("button", { name: "항상 허용" });
  confirmBtn.focus();
  fireEvent.keyDown(confirmBtn, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "다른 선택" })));

  fireEvent.click(screen.getByRole("button", { name: "다른 선택" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /새 예약 항상 허용/ }));
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(resolve).not.toHaveBeenCalled();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "다른 선택" })));

  // Hide resets confirmation back to the normal approval step.
  fireEvent.click(screen.getByRole("button", { name: "다른 선택" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /새 예약 항상 허용/ }));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  const prevState = Object.getOwnPropertyDescriptor(document, "visibilityState");
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  if (prevState) Object.defineProperty(document, "visibilityState", prevState);
  else Reflect.deleteProperty(document, "visibilityState");
  expect(screen.queryByRole("alertdialog")).toBeNull();

  // External selection change resets confirmation and returns focus to the trigger.
  fireEvent.click(screen.getByRole("button", { name: "다른 선택" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /새 예약 항상 허용/ }));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  view.rerender(<ActionSurface action={{ ...action, selectedJobs: [2], selectionVersion: 2 }} onResolve={resolve} onClarify={vi.fn()} />);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "다른 선택" })));

  fireEvent.click(screen.getByRole("button", { name: "다른 선택" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /새 예약 항상 허용/ }));
  expect(screen.getByRole("alertdialog").textContent).toContain("선택한 예약 작업 1개: 주간 정리");
  fireEvent.click(screen.getByRole("button", { name: "항상 허용" }));
  await waitFor(() => expect(resolve).toHaveBeenCalledWith("always", expect.objectContaining({ actionId: "sched-confirm" }), [2]));
});

it.each(["first-then-second", "second-then-first"] as const)("keeps error banner when one toggle in a batch fails and the other succeeds (%s)", async (order) => {
  const resolvers: Array<{ resolve: (state: { selectedJobs: number[]; selectionVersion: number }) => void; reject: (err: Error) => void }> = [];
  const toggle = vi.fn(() => new Promise<{ selectedJobs: number[]; selectionVersion: number }>((resolve, reject) => {
    resolvers.push({ resolve, reject });
  }));
  const base = {
    generation: 1,
    sessionId: "stored",
    runId: "run-1",
    actionId: `sched-mixed-${order}`,
    kind: "approval" as const,
    approvalKind: "schedule" as const,
    jobs: [
      { index: 1, name: "작업 1", summary: "매일 09:00" },
      { index: 2, name: "작업 2", summary: "매일 10:00" },
      { index: 3, name: "작업 3", summary: "매일 11:00" },
    ],
    selectedJobs: [1, 2, 3],
    selectionVersion: 0,
    choices: ["once", "deny"] as Array<"once" | "deny">,
  };
  render(<ActionSurface action={base} onResolve={vi.fn()} onToggleJob={toggle} onClarify={vi.fn()} />);
  fireEvent.click(screen.getByRole("checkbox", { name: /작업 3/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /작업 2/ }));
  await act(async () => {
    if (order === "first-then-second") {
      resolvers[0].reject(new Error("job 3 toggle failed"));
      resolvers[1].resolve({ selectedJobs: [1, 3], selectionVersion: 1 });
    } else {
      resolvers[1].resolve({ selectedJobs: [1, 3], selectionVersion: 1 });
      resolvers[0].reject(new Error("job 3 toggle failed"));
    }
  });
  expect(screen.getByRole("checkbox", { name: /작업 1/ })).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: /작업 2/ })).toHaveProperty("checked", false);
  expect(screen.getByRole("checkbox", { name: /작업 3/ })).toHaveProperty("checked", true);
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "job 3 toggle failed");
});

it("recovers immediately to newer local confirmed selection after remount with stale props and a failed toggle", async () => {
  const resolvers: Array<{ resolve: (state: { selectedJobs: number[]; selectionVersion: number }) => void; reject: (err: Error) => void }> = [];
  const toggle = vi.fn(() => new Promise<{ selectedJobs: number[]; selectionVersion: number }>((resolve, reject) => {
    resolvers.push({ resolve, reject });
  }));
  const base = {
    generation: 1,
    sessionId: "stored",
    runId: "run-1",
    actionId: "sched-remount-fail",
    kind: "approval" as const,
    approvalKind: "schedule" as const,
    jobs: [
      { index: 1, name: "작업 1", summary: "매일 09:00" },
      { index: 2, name: "작업 2", summary: "매일 10:00" },
      { index: 3, name: "작업 3", summary: "매일 11:00" },
    ],
    selectedJobs: [1, 2, 3],
    selectionVersion: 0,
    choices: ["once", "deny"] as Array<"once" | "deny">,
  };
  const first = render(<ActionSurface action={base} onResolve={vi.fn()} onToggleJob={toggle} onClarify={vi.fn()} />);
  fireEvent.click(screen.getByRole("checkbox", { name: /작업 3/ }));
  await act(async () => {
    resolvers[0].resolve({ selectedJobs: [1, 2], selectionVersion: 1 });
  });
  first.unmount();

  // Remount while props are still stale v0 ([1, 2, 3]); local store already holds confirmed v1 ([1, 2]).
  render(<ActionSurface action={base} onResolve={vi.fn()} onToggleJob={toggle} onClarify={vi.fn()} />);
  expect(screen.getByRole("checkbox", { name: /작업 3/ })).toHaveProperty("checked", false);
  fireEvent.click(screen.getByRole("checkbox", { name: /작업 2/ }));
  await act(async () => {
    resolvers[1].reject(new Error("job 2 failed"));
  });
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "job 2 failed");
  expect(screen.getByRole("checkbox", { name: /작업 1/ })).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: /작업 2/ })).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: /작업 3/ })).toHaveProperty("checked", false);
});

it("moves focus to the first checkbox when external selection drops to zero and ignores unrelated Escape events", async () => {
  const action = {
    generation: 1,
    sessionId: "stored",
    runId: "run-1",
    actionId: "sched-focus-zero",
    kind: "approval" as const,
    approvalKind: "schedule" as const,
    jobs: [
      { index: 1, name: "작업 1", summary: "매일 09:00" },
      { index: 2, name: "작업 2", summary: "매일 10:00" },
    ],
    selectedJobs: [1, 2],
    selectionVersion: 0,
    choices: ["once", "session", "always", "deny"] as Array<"once" | "session" | "always" | "deny">,
  };
  const view = render(
    <div>
      <button type="button">외부 모달 버튼</button>
      <ActionSurface action={action} onResolve={vi.fn()} onClarify={vi.fn()} />
    </div>,
  );
  fireEvent.click(screen.getByRole("button", { name: "다른 선택" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /새 예약 항상 허용/ }));
  const dialog = screen.getByRole("alertdialog");

  // Escape focused inside another modal/control or already defaultPrevented must not close the confirmation.
  const externalBtn = screen.getByRole("button", { name: "외부 모달 버튼" });
  externalBtn.focus();
  fireEvent.keyDown(externalBtn, { key: "Escape" });
  expect(screen.getByRole("alertdialog")).toBeTruthy();

  const prevented = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  prevented.preventDefault();
  act(() => { dialog.dispatchEvent(prevented); });
  expect(screen.getByRole("alertdialog")).toBeTruthy();

  // External drop to zero closes confirm and moves focus to the first enabled checkbox instead of document.body
  // when focus was owned by the confirmation dialog.
  dialog.focus();
  view.rerender(
    <div>
      <button type="button">외부 모달 버튼</button>
      <ActionSurface action={{ ...action, selectedJobs: [], selectionVersion: 1 }} onResolve={vi.fn()} onClarify={vi.fn()} />
    </div>,
  );
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: /작업 1/ })));
});

it("keeps SettingsModal focus on external zero-selection drop and lets modal handle first Escape on body focus", async () => {
  (window as unknown as { agentClient: unknown }).agentClient = {
    listAvatarPacks: vi.fn().mockResolvedValue({ packs: [], directory: "C:/avatars" }),
    selectAvatarPack: vi.fn().mockResolvedValue({}),
    saveConnection: vi.fn().mockResolvedValue(undefined),
    showManagementWindow: vi.fn().mockResolvedValue(undefined),
  };
  const onClose = vi.fn();
  const settings = {
    alwaysOnTop: false,
    clickThrough: false,
    characterState: "idle",
    closeBehavior: "tray" as const,
    connection: { baseUrl: "http://127.0.0.1:8000", mode: "local-attach" as const, routing: "follow-active" as const, closeBehavior: "tray" as const },
  };
  const action = {
    generation: 1,
    sessionId: "stored",
    runId: "run-1",
    actionId: "sched-modal-coexist",
    kind: "approval" as const,
    approvalKind: "schedule" as const,
    jobs: [
      { index: 1, name: "작업 1", summary: "매일 09:00" },
      { index: 2, name: "작업 2", summary: "매일 10:00" },
    ],
    selectedJobs: [1, 2],
    selectionVersion: 0,
    choices: ["once", "session", "always", "deny"] as Array<"once" | "session" | "always" | "deny">,
  };

  const view = render(
    <div>
      <DockedAction action={action} onResolve={vi.fn()} onClarify={vi.fn()} />
    </div>,
  );
  fireEvent.click(screen.getByRole("button", { name: "다른 선택" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /새 예약 항상 허용/ }));
  expect(screen.getByRole("alertdialog")).toBeTruthy();

  // Open SettingsModal over the confirmation dialog; focus lands in baseUrl input.
  view.rerender(
    <div>
      <DockedAction action={action} onResolve={vi.fn()} onClarify={vi.fn()} />
      <SettingsModal settings={settings} onClose={onClose} onSaved={vi.fn()} />
    </div>,
  );
  const baseUrlInput = screen.getByLabelText("Hermes 주소");
  expect(document.activeElement).toBe(baseUrlInput);

  // Claude P3: When focus is on document.body while modal is open, Escape closes modal only (confirm stays open).
  baseUrlInput.blur();
  expect(document.activeElement).toBe(document.body);
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alertdialog")).toBeTruthy();

  // R5-02: Refocus modal input; external selection drop to zero closes confirm without stealing focus from modal.
  baseUrlInput.focus();
  view.rerender(
    <div>
      <DockedAction action={{ ...action, selectedJobs: [], selectionVersion: 1 }} onResolve={vi.fn()} onClarify={vi.fn()} />
      <SettingsModal settings={settings} onClose={onClose} onSaved={vi.fn()} />
    </div>,
  );
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  expect(document.activeElement).toBe(baseUrlInput);
});

it("recovers to confirmed v1 selection when an in-flight toggle fails after remounting with stale v0 props", async () => {
  const resolvers: Array<{ resolve: (state: { selectedJobs: number[]; selectionVersion: number }) => void; reject: (err: Error) => void }> = [];
  const toggle = vi.fn(() => new Promise<{ selectedJobs: number[]; selectionVersion: number }>((resolve, reject) => {
    resolvers.push({ resolve, reject });
  }));
  const base = {
    generation: 1,
    sessionId: "stored",
    runId: "run-1",
    actionId: "sched-inflight-remount",
    kind: "approval" as const,
    approvalKind: "schedule" as const,
    jobs: [
      { index: 1, name: "작업 1", summary: "매일 09:00" },
      { index: 2, name: "작업 2", summary: "매일 10:00" },
      { index: 3, name: "작업 3", summary: "매일 11:00" },
    ],
    selectedJobs: [1, 2, 3],
    selectionVersion: 0,
    choices: ["once", "deny"] as Array<"once" | "deny">,
  };

  const first = render(<ActionSurface action={base} onResolve={vi.fn()} onToggleJob={toggle} onClarify={vi.fn()} />);
  fireEvent.click(screen.getByRole("checkbox", { name: /작업 3/ }));
  await act(async () => {
    resolvers[0].resolve({ selectedJobs: [1, 2], selectionVersion: 1 });
  });
  // Uncheck job 2, unmount before IPC settles, then remount with stale v0 props.
  fireEvent.click(screen.getByRole("checkbox", { name: /작업 2/ }));
  first.unmount();

  render(<ActionSurface action={base} onResolve={vi.fn()} onToggleJob={toggle} onClarify={vi.fn()} />);
  expect(screen.getByRole("checkbox", { name: /작업 2/ })).toHaveProperty("checked", false);
  await act(async () => {
    resolvers[1].reject(new Error("job 2 inflight failed"));
  });
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "job 2 inflight failed");
  expect(screen.getByRole("checkbox", { name: /작업 1/ })).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: /작업 2/ })).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: /작업 3/ })).toHaveProperty("checked", false);

  fireEvent.click(screen.getByRole("checkbox", { name: /작업 2/ }));
  await act(async () => {
    resolvers[2].reject(new Error("job 2 retry failed"));
  });
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "job 2 retry failed");
  expect(screen.getByRole("checkbox", { name: /작업 1/ })).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: /작업 2/ })).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: /작업 3/ })).toHaveProperty("checked", false);
});

it("renders extended approval context rows and hides them on the confirm-always screen", () => {
  const action = {
    generation: 1,
    sessionId: "stored",
    runId: "run-ctx",
    actionId: "sched-ctx",
    kind: "approval" as const,
    approvalKind: "schedule" as const,
    description: "예약 작업 등록",
    why: "자동 제안",
    runsOn: "user device",
    boundary: {
      host: "device" as const,
      availability: "verified" as const,
      mounts: { scope: "listed" as const, source: "configured" as const, paths: ["/work"], hostAccess: false },
      network: { policy: "off" as const, source: "verified" as const },
    },
    effect: {
      action: "send" as const,
      recipients: ["ops@example.com"],
      account: "bot",
      reversible: null,
      unreadable: ["attachments"],
    },
    choices: ["once", "always", "deny"] as Array<"once" | "always" | "deny">,
  };

  render(<ActionSurface action={action} onResolve={vi.fn()} onClarify={vi.fn()} />);
  expect(screen.getByText("실행 위치")).toBeTruthy();
  expect(screen.getByText("user device")).toBeTruthy();
  expect(screen.getByText("사용자 컴퓨터 (확인됨)")).toBeTruthy();
  expect(screen.getByText("지정 경로만 (/work) · 호스트 접근 없음 · 설정 기준")).toBeTruthy();
  expect(screen.getByText("차단 · 확인됨")).toBeTruthy();
  expect(screen.getByText("전송")).toBeTruthy();
  expect(screen.getByText("ops@example.com")).toBeTruthy();
  expect(screen.getByText("bot")).toBeTruthy();
  expect(screen.getByText("확인 불가")).toBeTruthy();
  expect(screen.getByText("attachments")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "다른 선택" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /항상 허용/ }));
  expect(screen.queryByText("사용자 컴퓨터 (확인됨)")).toBeNull();
  expect(screen.queryByText("ops@example.com")).toBeNull();
});

it("renders spend approvals with description text, hides copy and deferred choices, and falls back to command when description is absent", async () => {
  const resolve = vi.fn().mockResolvedValue(undefined);
  const spendAction = {
    generation: 1,
    sessionId: "stored",
    runId: "run-spend",
    actionId: "spend-1",
    kind: "approval" as const,
    approvalKind: "spend" as const,
    command: "paid_video_placeholder",
    description: "5초 영상 생성 · 예상 비용 $0.40",
    // Even if a malformed server frame includes session/always, spend stays once/deny only.
    choices: ["once", "session", "always", "deny"] as Array<"once" | "session" | "always" | "deny">,
  };

  const view = render(
    <div>
      <ActionSurface action={spendAction} onResolve={resolve} onClarify={vi.fn()} />
      <DockedAction action={spendAction} onResolve={resolve} onClarify={vi.fn()} />
    </div>,
  );
  expect(screen.getByText("유료 작업을 시작할까요?")).toBeTruthy();
  expect(screen.getByText("이 유료 작업을 시작할까요?")).toBeTruthy();
  expect(screen.getByText("'stored' 세션의 유료 작업 요청")).toBeTruthy();
  expect(screen.getAllByText("5초 영상 생성 · 예상 비용 $0.40")).toHaveLength(2);
  expect(screen.queryByText("paid_video_placeholder")).toBeNull();
  expect(screen.queryByRole("button", { name: "명령 복사" })).toBeNull();
  expect(screen.queryByRole("button", { name: "다른 선택" })).toBeNull();
  expect(screen.getAllByRole("button", { name: "거부" })).toHaveLength(2);
  fireEvent.click(screen.getAllByRole("button", { name: "허용" })[0]);
  await waitFor(() => expect(resolve).toHaveBeenCalledWith("once", spendAction));

  view.rerender(
    <ActionSurface
      action={{ ...spendAction, actionId: "spend-2", description: undefined }}
      onResolve={resolve}
      onClarify={vi.fn()}
    />,
  );
  expect(screen.getByText("paid_video_placeholder")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "명령 복사" })).toBeNull();
});
