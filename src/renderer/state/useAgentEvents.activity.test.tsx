/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SurfaceEvent } from "../../shared/surface-state";
import type { HarnessEvent } from "../../shared/events";
import type { AgentClientApi } from "../../shared/ipc";
import { useAgentEvents } from "./useAgentEvents";

type Snapshot = Awaited<ReturnType<AgentClientApi["getActivityLog"]>>;

afterEach(() => { cleanup(); Reflect.deleteProperty(window, "agentClient"); });

function mount(log: Promise<Snapshot>, recent: Promise<SurfaceEvent[]> = Promise.resolve([])) {
  let revision = 3;
  let receive!: (event: HarnessEvent) => void;
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getSettings: vi.fn(async () => undefined),
    getSurfaceSnapshot: vi.fn(async () => ({ revision: 0, generation: 1, connection: { state: "connected", sessionId: "current-session" }, activeRuns: [], pendingActions: [] })),
    getActivityLog: vi.fn(() => log),
    getRecentEvents: vi.fn(() => recent),
    onHarnessEvent: vi.fn((listener: (event: SurfaceEvent) => void) => {
      receive = (event) => listener({ revision: ++revision, generation: 1, connection: { state: "connected", sessionId: "current-session" }, activeRuns: [], pendingActions: [], event });
      return () => undefined;
    }),
  } });
  function Probe() {
    const state = useAgentEvents("activity");
    return <output data-testid="activities" data-session={state.connection.sessionId} data-log={JSON.stringify(state.activityLog ?? null)}>{JSON.stringify(state.activities)}</output>;
  }
  render(<Probe />);
  return { receive: (event: HarnessEvent) => receive(event) };
}

function rows() {
  return JSON.parse(screen.getByTestId("activities").textContent!);
}

it.each(["log-first", "events-first"])("preserves stored order, ownership and live/recent events when %s", async (order) => {
  let finishLog!: (snapshot: Snapshot) => void;
  let finishRecent!: (events: SurfaceEvent[]) => void;
  const log = new Promise<Snapshot>((resolve) => { finishLog = resolve; });
  const recent = new Promise<SurfaceEvent[]>((resolve) => { finishRecent = resolve; });
  const { receive } = mount(log, recent);
  await waitFor(() => expect(screen.getByTestId("activities").getAttribute("data-session")).toBe("current-session"));
  const completeLog = () => act(async () => { finishLog({ activities: [
    { id: "duplicate", kind: "started", tool: "stored-tool", detail: "stored detail", sessionId: "stored-session" },
    { id: "log-only", kind: "completed", tool: "old-tool", duration: 0.2 },
  ], skippedLines: 0, truncated: false }); await log; });
  const receiveEvents = () => act(async () => {
    receive({ type: "activity.started", runId: "run", id: "duplicate", tool: "live-copy", preview: "live detail" });
    receive({ type: "activity.completed", runId: "run", id: "live-only", tool: "live-tool", duration: 0.6, error: false });
    finishRecent([
      { revision: 1, event: { type: "activity.started", runId: "run", id: "duplicate", tool: "recent-copy" } },
      { revision: 5, event: { type: "activity.completed", runId: "run", id: "live-only", tool: "replayed-live", error: false } },
      { revision: 2, event: { type: "activity.started", runId: "run", id: "recent-only", tool: "recent-tool" } },
    ].map((item) => ({ ...item, generation: 1, connection: { state: "connected" }, activeRuns: [], pendingActions: [] }) as SurfaceEvent));
    await recent;
  });
  if (order === "log-first") { await completeLog(); await receiveEvents(); }
  else { await receiveEvents(); await completeLog(); }
  const items = rows();
  expect(items.map((row: { id: string }) => row.id)).toEqual(["duplicate", "log-only", "recent-only", "live-only"]);
  expect(items[0]).toMatchObject({ tool: "stored-tool", detail: "stored detail", sessionId: "stored-session", stored: true });
  expect(items[1].sessionId).toBeUndefined();
  expect(items[1].stored).toBe(true);
  expect(items[3]).toMatchObject({ tool: "live-tool", duration: 0.6, sessionId: "current-session" });
  expect(items[3].stored).toBeUndefined();
});

it("keeps the stored connection and log status alongside the stored records", async () => {
  mount(Promise.resolve({ activities: [
    { id: "legacy", kind: "completed", tool: "old", sessionId: "old-session" },
    { id: "scoped", kind: "completed", tool: "new", sessionId: "s", connectionScope: "scope-1", connectionLabel: "로컬 · default" },
  ], skippedLines: 2, truncated: true, lastWriteFailureAt: 1234 }));
  await waitFor(() => expect(rows()).toHaveLength(2));
  const [legacy, scoped] = rows();
  expect(legacy).toMatchObject({ id: "legacy", stored: true });
  expect(legacy.connectionScope).toBeUndefined();
  expect(legacy.connectionLabel).toBeUndefined();
  expect(scoped).toMatchObject({ stored: true, connectionScope: "scope-1", connectionLabel: "로컬 · default" });
  expect(JSON.parse(screen.getByTestId("activities").getAttribute("data-log")!)).toEqual({ skippedLines: 2, truncated: true, lastWriteFailureAt: 1234 });
});

it("preserves runId on stored and live activity items", async () => {
  const { receive } = mount(Promise.resolve({ activities: [
    { id: "stored-run:9:start", kind: "started", tool: "terminal", sessionId: "s", runId: "stored-run" },
  ], skippedLines: 0, truncated: false }));
  await waitFor(() => expect(rows()).toHaveLength(1));
  await act(async () => {
    receive({ type: "activity.started", runId: "run-9", id: "run-9:1:start", tool: "terminal" });
    receive({ type: "activity.completed", runId: "run-9", id: "run-9:1:complete", tool: "terminal", duration: 1.2, error: false });
  });
  const items = rows();
  expect(items[0]).toMatchObject({ id: "stored-run:9:start", runId: "stored-run", stored: true });
  expect(items[1]).toMatchObject({ id: "run-9:1:start", runId: "run-9" });
  expect(items[2]).toMatchObject({ id: "run-9:1:complete", runId: "run-9" });
  expect(items[2].completedAt).toEqual(expect.any(Number));
});

it("marks a stored-log read failure without dropping live activity", async () => {
  const { receive } = mount(Promise.reject(new Error("Error invoking remote method 'activity:list'")));
  await waitFor(() => expect(JSON.parse(screen.getByTestId("activities").getAttribute("data-log")!)).toEqual({ failed: true }));
  await act(async () => receive({ type: "activity.completed", runId: "run", id: "live", tool: "live-tool", error: false }));
  expect(rows().map((row: { id: string }) => row.id)).toEqual(["live"]);
});
