/** @vitest-environment jsdom */
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PendingAction, SurfaceEvent, SurfaceRuntime, SurfaceSnapshot } from "../../shared/surface-state";
import type { HarnessEvent } from "../../shared/events";
import type { ConnectionSummary } from "../../shared/protocol";
import { ActionCard } from "../components/ActionCard";
import { getScheduleSelectionsSnapshot, resetScheduleSelections } from "../lib/schedule-selection";
import { useAgentEvents } from "./useAgentEvents";

afterEach(() => {
  cleanup();
  resetScheduleSelections();
});

function client(connection: ConnectionSummary = { state: "connected", sessionId: "one" }, snapshot?: Promise<SurfaceSnapshot>) {
  let runtime: SurfaceRuntime = { generation: 1, connection, activeRuns: [], pendingActions: [] };
  let revision = 0;
  let receive!: (envelope: SurfaceEvent) => void;
  const api = {
    getSettings: vi.fn(async () => ({})),
    getSurfaceSnapshot: vi.fn(() => snapshot ?? Promise.resolve(structuredClone({ revision, ...runtime }))),
    getActivityLog: async () => [], getRecentEvents: async () => [],
    onHarnessEvent: (handler: typeof receive) => { receive = handler; return () => undefined; },
  };
  Object.defineProperty(window, "agentClient", { configurable: true, value: api });
  return { api,
    send(envelope: SurfaceEvent) { receive(envelope); },
    emit(event: HarnessEvent, changes: Partial<SurfaceRuntime> = {}) {
      if (event.type === "connection.changed") {
        const { type: _type, ...connection } = event;
        runtime = { ...runtime, connection };
      }
      runtime = { ...runtime, ...changes };
      const envelope = structuredClone({ revision: ++revision, ...runtime, event });
      receive(envelope);
      return envelope;
    },
  };
}

const pending: PendingAction = { generation: 1, sessionId: "stored-1",
  runId: "display-2", actionId: "current", kind: "approval", choices: ["deny"] };

it("uses main's selected progress snapshot and clears it across connection generations", async () => {
  const { emit, send } = client();
  const { result } = renderHook(() => useAgentEvents("character")); await act(async () => undefined);
  let old!: SurfaceEvent;
  act(() => { old = emit({ type: "conversation.progress", sessionId: "one" }, {
    progress: { status: { kind: "compressing", text: "manual" }, subagents: [], notices: [] },
    notices: [{ id: "global", text: "server", level: "warn" }],
  }); });
  expect(result.current.progress?.status?.text).toBe("manual");
  act(() => emit({ type: "connection.changed", state: "connected", sessionId: "two" }, { generation: 2, progress: undefined, notices: [] }));
  act(() => send({ ...old, revision: old.revision + 100 }));
  expect(result.current.progress).toBeUndefined(); expect(result.current.notices).toEqual([]);
  act(() => emit({ type: "connection.changed", state: "disconnected" }));
  expect(result.current.progress).toBeUndefined(); expect(result.current.notices).toBeUndefined();
});

it("updates one pending bubble, replaces it with canonical history, and ignores late delivery from the old session", async () => {
  const { emit } = client();
  const { result } = renderHook(() => useAgentEvents("character")); await act(async () => undefined);
  act(() => {
    const user = { type: "conversation.user" as const, runId: "pending", text: "hello", delivery: "sending" as const };
    emit(user); emit(user);
    emit({ type: "conversation.delivery", runId: "pending", status: "accepted", images: [{ path: "/image.png", name: "image.png" }] });
  });
  expect(result.current.messages).toHaveLength(1);
  expect(result.current.messages[0]).toMatchObject({ delivery: "accepted", images: [{ path: "/image.png" }] });
  act(() => {
    emit({ type: "session.history", sessionId: "one", messages: [{ role: "user", content: "hello" }] });
    emit({ type: "conversation.delivery", runId: "pending", status: "failed" });
  });
  expect(result.current.messages).toHaveLength(1);
  expect(result.current.messages[0].delivery).toBeUndefined();
  act(() => {
    // 실제 순서: 전환은 connection.changed(sessionId)가 먼저 오고 session.ready가 뒤따른다.
    emit({ type: "connection.changed", state: "connected", sessionId: "two" });
    emit({ type: "session.ready", sessionId: "two" });
    emit({ type: "conversation.delivery", runId: "pending", status: "accepted", sessionId: "one" });
  });
  expect(result.current.messages).toEqual([]);
});

it("keeps interim text, correlates action resolution, and clears live state on session selection", async () => {
  const { emit } = client({ state: "connected" });
  const { result } = renderHook(() => useAgentEvents("character"));
  await act(async () => undefined);
  act(() => emit({ type: "connection.changed", state: "connected", sessionId: "stored-1" }));
  act(() => {
    emit({ type: "run.started", runId: "display-1", sessionId: "stored-1" });
    emit({ type: "conversation.delta", runId: "display-1", text: "도구를 확인할게." });
    emit({ type: "conversation.interim", runId: "display-1", text: "도구를 확인할게." });
    emit({ type: "conversation.delta", runId: "display-1", text: "결과" });
    emit({ type: "run.completed", runId: "display-1", output: "최종 결과" });
    emit({ type: "action.required", runId: "display-2", actionId: "current", kind: "approval", choices: ["deny"] }, { pendingActions: [pending] });
    emit({ type: "action.resolved", runId: "display-1", actionId: "old" });
  });
  expect(result.current.messages.map((row) => row.text)).toEqual(["도구를 확인할게.", "최종 결과"]);
  expect(result.current.pendingAction?.actionId).toBe("current");
  act(() => {
    emit({ type: "connection.changed", state: "connected", sessionId: "stored-2" });
    emit({ type: "session.ready", sessionId: "stored-2" });
  });
  // 이전 세션이 소유한 대기 액션은 액션 창 슬롯에 남는다 — 아직 서버에서 대기 중이며
  // 응답은 sessionId로 원래 세션에 라우팅된다. 대화 뷰의 live 상태만 지워진다.
  expect(result.current.pendingAction?.actionId).toBe("current");
  expect(result.current.pendingAction?.sessionId).toBe("stored-1");
  expect(result.current.activeRunId).toBeUndefined();
  expect(result.current.messages).toEqual([]);
});

it.each(["character", "activity", "action", "history", "management"] as const)(
  "replaces the complete local/remote summary and clears previous target values in the %s window", async (role) => {
  const local: ConnectionSummary = {
    state: "connected", mode: "local-attach", baseUrl: "http://127.0.0.1:32123", routing: "follow-active",
    profileId: "local", profileSource: "active-profile", serverProfile: "local", executionHost: "local-host",
    sessionId: "old", sessions: [{ id: "old" }], model: "old-model", message: "previous message",
    capabilities: { features: { run_submission: true } }, sessionListError: "previous list error",
    sessionListIncludesHidden: false, sessionListLoading: true, runningCount: 2, activeSessionsUnsupported: true,
  };
  const { emit } = client(local);
  const { result } = renderHook(() => useAgentEvents(role));
  await act(async () => undefined);
  expect(result.current.connection).toEqual(local);
  const remote: ConnectionSummary = {
    state: "connected", mode: "remote", baseUrl: "https://remote.example", profileId: "requested",
    serverProfile: "actual", executionHost: undefined, sessions: [], sessionListIncludesHidden: true, sessionListLoading: false,
  };
  await act(async () => emit({ type: "connection.changed", ...remote }));
  expect(result.current.connection).toEqual(remote);
  expect(result.current.connection.profileId).toBe("requested");
  const reconnecting: ConnectionSummary = { state: "connecting", mode: "local-attach", routing: "follow-active" };
  await act(async () => emit({ type: "connection.changed", ...reconnecting }));
  expect(result.current.connection).toEqual(reconnecting);
  const nextLocal: ConnectionSummary = {
    state: "connected", mode: "local-attach", baseUrl: "http://127.0.0.1:45678", profileId: "next-local",
    profileSource: "active-profile", sessionId: "next",
  };
  await act(async () => emit({ type: "connection.changed", ...nextLocal }));
  expect(result.current.connection).toEqual(nextLocal);
});

it("replaces the pending bubble text with the submitted prompt once file.attach returns its ref", async () => {
  const { emit } = client();
  const { result } = renderHook(() => useAgentEvents("character")); await act(async () => undefined);
  act(() => {
    emit({ type: "conversation.user", runId: "pending", text: "읽어줘", delivery: "sending" });
    emit({ type: "conversation.delivery", runId: "pending", status: "sending", text: "@file:attachments/notes.txt\n\n읽어줘" });
    emit({ type: "conversation.delivery", runId: "pending", status: "accepted" });
  });
  expect(result.current.messages).toHaveLength(1);
  expect(result.current.messages[0]).toMatchObject({ delivery: "accepted", text: "@file:attachments/notes.txt\n\n읽어줘" });
});

it("refreshes settings when a settings.changed event arrives without a session", async () => {
  const { emit, api } = client();
  const getSettings = api.getSettings.mockResolvedValueOnce({}).mockResolvedValue({ avatarPack: "my-pack" });
  const { result } = renderHook(() => useAgentEvents("character")); await act(async () => undefined);
  expect(result.current.settings?.avatarPack).toBeUndefined();
  await act(async () => emit({ type: "settings.changed" }));
  expect(getSettings).toHaveBeenCalledTimes(2);
  expect(result.current.settings?.avatarPack).toBe("my-pack");
});


it("buffers before a delayed snapshot, applies only newer revisions once and drops old generations", async () => {
  let finish!: (snapshot: SurfaceSnapshot) => void;
  const initial: SurfaceSnapshot = { revision: 3, generation: 1,
    connection: { state: "connected", mode: "remote", sessionId: "one" },
    activeRuns: [{ runId: "r", sessionId: "one" }], pendingActions: [],
    display: { sessionId: "one", messages: [{ id: "assistant-r", role: "assistant", runId: "r", text: "in snapshot" }] } };
  const { send } = client(undefined, new Promise((resolve) => { finish = resolve; }));
  const { result } = renderHook(() => useAgentEvents("character"));
  const delta: SurfaceEvent = { ...initial, revision: 4, event: { type: "conversation.delta", sessionId: "one", runId: "r", text: "+live" } };
  act(() => {
    send({ ...delta, revision: 3, event: { ...delta.event, text: "in snapshot" } as HarnessEvent });
    send(delta); send(delta);
  });
  await act(async () => finish(initial));
  expect(result.current.messages.map((message) => message.text)).toEqual(["in snapshot+live"]);
  act(() => {
    send({ revision: 5, generation: 2, connection: { state: "connected", mode: "local-attach", sessionId: "next" },
      activeRuns: [], pendingActions: [], event: { type: "connection.changed", state: "connected", mode: "local-attach", sessionId: "next" } });
    send({ ...delta, revision: 6 });
  });
  expect(result.current.connection).toMatchObject({ mode: "local-attach", sessionId: "next" });
  expect(result.current.messages).toEqual([]);
});

it("keeps a newer connected event after an older disconnected snapshot and ignores an unmounted bootstrap", async () => {
  let finish!: (snapshot: SurfaceSnapshot) => void;
  const { send } = client(undefined, new Promise((resolve) => { finish = resolve; }));
  const hook = renderHook(() => useAgentEvents("character"));
  const snapshot: SurfaceSnapshot = { revision: 0, generation: 0, connection: { state: "disconnected" }, activeRuns: [], pendingActions: [] };
  act(() => send({ revision: 1, generation: 1, connection: { state: "connected", mode: "remote", serverProfile: "actual" },
    activeRuns: [], pendingActions: [], event: { type: "connection.changed", state: "connected", mode: "remote", serverProfile: "actual" } }));
  await act(async () => finish(snapshot));
  expect(hook.result.current.connection).toMatchObject({ state: "connected", mode: "remote", serverProfile: "actual" });
  hook.unmount();
  let oldFinish!: (snapshot: SurfaceSnapshot) => void;
  client(undefined, new Promise((resolve) => { oldFinish = resolve; }));
  const old = renderHook(() => useAgentEvents("action")); old.unmount();
  client({ state: "connected", sessionId: "new" });
  const next = renderHook(() => useAgentEvents("action"));
  await act(async () => oldFinish(snapshot));
  expect(next.result.current.connection.sessionId).toBe("new");
});

it("derives the visible request from all sessions and keeps A after background B resolves or fails", async () => {
  const a = { ...pending, sessionId: "one" };
  const b: PendingAction = { ...pending, sessionId: "two", kind: "clarify", questions: [] };
  const { emit } = client();
  const { result } = renderHook(() => useAgentEvents("action")); await act(async () => undefined);
  act(() => {
    emit({ type: "action.required", ...a, kind: "approval" }, { pendingActions: [a, b] });
    emit({ type: "action.resolved", sessionId: "two", runId: b.runId, actionId: b.actionId, kind: "clarify" }, { pendingActions: [a] });
    emit({ type: "run.failed", sessionId: "two", runId: b.runId, message: "background failure" });
  });
  expect(result.current.pendingActions).toEqual([a]);
  expect(result.current.pendingAction).toEqual(a);
  act(() => emit({ type: "action.resolved", sessionId: "one", runId: a.runId, actionId: a.actionId }, { pendingActions: [b] }));
  expect(result.current.pendingAction).toEqual(b);
});

it("restores pending detail, running turn and uncertain delivery on a fresh mount beyond the event ring", async () => {
  const snapshot: SurfaceSnapshot = { revision: 240, generation: 1,
    connection: { state: "connected", sessionId: "stored-1" }, activeRuns: [{ runId: "r", sessionId: "stored-1" }],
    pendingActions: [pending], display: { sessionId: "stored-1", messages: [
      { id: "user-r", role: "user", runId: "r", text: "do not resend", delivery: "uncertain" },
      { id: "assistant-r", role: "assistant", runId: "r", text: "in progress" },
    ] } };
  const { api } = client(undefined, Promise.resolve(snapshot));
  const first = renderHook(() => useAgentEvents("action")); await act(async () => undefined);
  first.unmount();
  const next = renderHook(() => useAgentEvents("character")); await act(async () => undefined);
  expect(next.result.current.pendingAction).toEqual(pending);
  expect(next.result.current.activeRunId).toBe("r");
  expect(next.result.current.messages[0].delivery).toBe("uncertain");
  expect(api.getSurfaceSnapshot).toHaveBeenCalledTimes(2);
});


it.each(["sending", "uncertain"] as const)("keeps another session actionable while the displayed request is %s, then restores its blocked notice", async (submission) => {
  const a = { ...pending, sessionId: "one" };
  const b: PendingAction = { ...pending, sessionId: "two", runId: "run-b" };
  const { emit } = client();
  const { result } = renderHook(() => useAgentEvents("action")); await act(async () => undefined);
  act(() => emit({ type: "action.required", ...a, kind: "approval" }, { pendingActions: [a, b] }));
  expect(result.current.pendingAction).toEqual(a);
  const blocked = { ...a, submission };
  act(() => emit({ type: "action.required", ...a, kind: "approval" }, { pendingActions: [blocked, b] }));
  expect(result.current.pendingAction).toEqual(b);
  // A later confirmation of A must not displace the actionable B already shown.
  act(() => emit({ type: "diagnostic", message: "A refreshed" }, { pendingActions: [a, b] }));
  expect(result.current.pendingAction).toEqual(b);
  act(() => emit({ type: "action.resolved", sessionId: b.sessionId, runId: b.runId, actionId: b.actionId }, { pendingActions: [{ ...a, submission: "uncertain" }] }));
  expect(result.current.pendingAction).toEqual({ ...a, submission: "uncertain" });
});

it("maps events to reaction faces and springs: tool failure flashes then returns to work", async () => {
  const { emit } = client();
  const { result } = renderHook(() => useAgentEvents("character")); await act(async () => undefined);
  const running = { activeRuns: [{ runId: "r1", sessionId: "one" }] };
  act(() => emit({ type: "run.started", runId: "r1", sessionId: "one" }, running));
  expect(result.current.characterState).toBe("thinking");
  expect(result.current.reaction?.name).toBe("hop");
  act(() => emit({ type: "activity.started", id: "r1:t1:start", runId: "r1", sessionId: "one", tool: "terminal" }));
  expect(result.current.characterState).toBe("working");
  expect(result.current.reaction?.name).toBe("tilt");
  act(() => emit({ type: "activity.completed", id: "r1:t1:complete", runId: "r1", sessionId: "one", tool: "terminal", error: true }));
  expect(result.current.characterState).toBe("tool-error");
  expect(result.current.reaction?.name).toBe("shake");
  act(() => emit({ type: "activity.completed", id: "r1:t2:complete", runId: "r1", sessionId: "one", tool: "read_file", error: false }));
  expect(result.current.reaction?.name).toBe("nod");
  expect(result.current.characterState).toBe("tool-error");
});

it("reverts flashed faces to the running work state", async () => {
  vi.useFakeTimers();
  try {
    const { emit } = client();
    const { result } = renderHook(() => useAgentEvents("character")); await act(async () => undefined);
    const running = { activeRuns: [{ runId: "r1", sessionId: "one" }] };
    act(() => emit({ type: "run.started", runId: "r1", sessionId: "one" }, running));
    act(() => emit({ type: "activity.started", id: "r1:t1:start", runId: "r1", sessionId: "one", tool: "terminal" }, running));
    act(() => emit({ type: "activity.completed", id: "r1:t1:complete", runId: "r1", sessionId: "one", tool: "terminal", error: true }, running));
    expect(result.current.characterState).toBe("tool-error");
    act(() => vi.advanceTimersByTime(800));
    expect(result.current.characterState).toBe("working");
    act(() => emit({ type: "action.resolved", runId: "r1", sessionId: "one", actionId: "a1" }, running));
    expect(result.current.characterState).toBe("ok");
    act(() => vi.advanceTimersByTime(750));
    expect(result.current.characterState).toBe("working");
    act(() => emit({ type: "run.completed", runId: "r1", sessionId: "one", output: "done" }, { activeRuns: [] }));
    expect(result.current.characterState).toBe("celebrating");
    expect(result.current.reaction?.name).toBe("jump");
    act(() => vi.advanceTimersByTime(950));
    expect(result.current.characterState).toBe("idle");
  } finally {
    vi.useRealTimers();
  }
});

it("distinguishes connection errors from run failures and greets on reconnect", async () => {
  vi.useFakeTimers();
  try {
    const { emit } = client();
    const { result } = renderHook(() => useAgentEvents("character")); await act(async () => undefined);
    act(() => emit({ type: "run.started", runId: "r1", sessionId: "one" }));
    act(() => emit({ type: "run.failed", runId: "r1", sessionId: "one", message: "실행이 중단됐어" }));
    expect(result.current.characterState).toBe("error");
    expect(result.current.reaction?.name).toBe("droop");
    act(() => emit({ type: "connection.changed", state: "error", message: "Gateway 응답 없음" }));
    expect(result.current.characterState).toBe("connection-error");
    expect(result.current.error).toBe("Gateway 응답 없음");
    act(() => emit({ type: "connection.changed", state: "connected", sessionId: "one" }));
    expect(result.current.characterState).toBe("greeting");
    expect(result.current.reaction?.name).toBe("wave");
    act(() => vi.advanceTimersByTime(1900));
    expect(result.current.characterState).toBe("idle");
  } finally {
    vi.useRealTimers();
  }
});

it("falls asleep after a quiet connected minute and wakes on the next event", async () => {
  vi.useFakeTimers();
  try {
    const { emit } = client();
    const { result } = renderHook(() => useAgentEvents("character"));
    await act(async () => { await Promise.resolve(); });
    act(() => vi.advanceTimersByTime(59_000));
    expect(result.current.characterState).toBe("idle");
    act(() => vi.advanceTimersByTime(2_000));
    expect(result.current.characterState).toBe("sleepy");
    expect(result.current.reaction?.name).toBe("settle");
    act(() => emit({ type: "conversation.delivery", runId: "r9", sessionId: "one", status: "accepted" }));
    expect(result.current.characterState).toBe("idle");
  } finally {
    vi.useRealTimers();
  }
});

it("never sleeps for non-character roles", async () => {
  vi.useFakeTimers();
  try {
    client();
    const { result } = renderHook(() => useAgentEvents("activity"));
    await act(async () => { await Promise.resolve(); });
    act(() => vi.advanceTimersByTime(120_000));
    expect(result.current.characterState).not.toBe("sleepy");
  } finally {
    vi.useRealTimers();
  }
});

it("pet role aggregates every session's runs and pending actions", async () => {
  const { emit } = client();
  const { result } = renderHook(() => useAgentEvents("pet"));
  await act(async () => undefined);
  // 다른 세션의 실행도 펫의 표정과 집계에 반영된다.
  act(() => emit({ type: "run.started", runId: "r2", sessionId: "two" }, { activeRuns: [{ runId: "r2", sessionId: "two" }] }));
  expect(result.current.activeRuns).toEqual([{ runId: "r2", sessionId: "two" }]);
  expect(result.current.characterState).toBe("thinking");
  // 다른 세션의 승인 대기도 awaiting으로 접힌다.
  const other = { ...pending, sessionId: "two" };
  act(() => emit({ type: "action.required", ...other, kind: "approval" }, { pendingActions: [other] }));
  expect(result.current.characterState).toBe("awaiting-action");
  // 완료 시각은 펫의 '끝났어' 버블 기준이 된다.
  act(() => emit({ type: "run.completed", runId: "r2", sessionId: "two", output: "끝" }, { pendingActions: [], activeRuns: [] }));
  expect(result.current.characterState).toBe("celebrating");
  expect(result.current.lastDoneAt).toBeTypeOf("number");
});

it("pet sleeps only when every session is quiet", async () => {
  vi.useFakeTimers();
  try {
    const { emit } = client();
    const { result } = renderHook(() => useAgentEvents("pet"));
    await act(async () => { await Promise.resolve(); });
    act(() => emit({ type: "run.started", runId: "r2", sessionId: "two" }, { activeRuns: [{ runId: "r2", sessionId: "two" }] }));
    // 다른 세션이 실행 중이면 펫은 자지 않는다.
    act(() => vi.advanceTimersByTime(120_000));
    expect(result.current.characterState).not.toBe("sleepy");
    act(() => emit({ type: "run.completed", runId: "r2", sessionId: "two", output: "끝" }, { activeRuns: [] }));
    act(() => vi.advanceTimersByTime(120_000));
    expect(result.current.characterState).toBe("sleepy");
  } finally {
    vi.useRealTimers();
  }
});

it("restores to the snapshot-derived base face after a transient reaction", async () => {
  vi.useFakeTimers();
  try {
    // 활성 실행 중에 창을 다시 연 경우 — 스냅샷의 지속 표정이 반응 복귀 base가 된다.
    const snapshot: SurfaceSnapshot = { revision: 0, generation: 1,
      connection: { state: "connected", sessionId: "one" },
      activeRuns: [{ runId: "r1", sessionId: "one" }], pendingActions: [] };
    const { emit } = client(undefined, Promise.resolve(structuredClone(snapshot)));
    const { result } = renderHook(() => useAgentEvents("character"));
    await act(async () => { await Promise.resolve(); });
    expect(result.current.characterState).toBe("thinking");
    act(() => emit({ type: "activity.completed", id: "c1", runId: "r1", sessionId: "one", error: true }));
    expect(result.current.characterState).toBe("tool-error");
    act(() => vi.advanceTimersByTime(800));
    expect(result.current.characterState).toBe("thinking");
  } finally {
    vi.useRealTimers();
  }
});

it("does not reset the sleep countdown for another session's events", async () => {
  vi.useFakeTimers();
  try {
    const { emit } = client();
    const { result } = renderHook(() => useAgentEvents("character"));
    await act(async () => { await Promise.resolve(); });
    act(() => vi.advanceTimersByTime(59_000));
    // 다른 세션의 활동은 조용함 카운트를 리셋하지 않는다.
    act(() => emit({ type: "activity.started", id: "a1", runId: "rX", sessionId: "other", tool: "terminal" }));
    act(() => vi.advanceTimersByTime(2_000));
    expect(result.current.characterState).toBe("sleepy");
  } finally {
    vi.useRealTimers();
  }
});

it("prunes removed schedule selections in an effect without cross-component setState warnings", async () => {
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const schedAction: PendingAction = {
      generation: 1,
      sessionId: "one",
      runId: "r1",
      actionId: "sched-prune",
      kind: "approval",
      approvalKind: "schedule",
      jobs: [{ index: 1, name: "아침 요약", summary: "매일 09:00" }],
      selectedJobs: [1],
      selectionVersion: 0,
      choices: ["once", "deny"],
    };
    const { emit } = client();
    function Harness() {
      const state = useAgentEvents("action");
      return <ActionCard action={state.pendingAction} onResolve={async () => undefined} onClarify={async () => undefined} />;
    }
    render(<Harness />);
    await act(async () => { await Promise.resolve(); });
    act(() => {
      emit({ type: "action.required", sessionId: "one", runId: "r1", actionId: "sched-prune", kind: "approval", choices: ["once", "deny"] }, { pendingActions: [schedAction] });
    });
    expect(Object.keys(getScheduleSelectionsSnapshot())).toContain("one\0sched-prune");
    act(() => {
      emit({ type: "conversation.progress", sessionId: "one" }, { pendingActions: [schedAction] });
      emit({ type: "action.resolved", sessionId: "one", runId: "r1", actionId: "sched-prune", kind: "approval" }, { pendingActions: [] });
    });
    expect(Object.keys(getScheduleSelectionsSnapshot())).toHaveLength(0);
    const crossUpdateWarnings = errorSpy.mock.calls.filter((args) =>
      args.some((arg) => typeof arg === "string" && arg.includes("Cannot update a component")),
    );
    expect(crossUpdateWarnings).toHaveLength(0);
  } finally {
    errorSpy.mockRestore();
  }
});
