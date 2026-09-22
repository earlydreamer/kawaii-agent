/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SurfaceEvent } from "../../shared/surface-state";
import type { HarnessEvent } from "../../shared/events";
import type { AgentClientApi } from "../../shared/ipc";
import { useAgentEvents } from "./useAgentEvents";

afterEach(() => { cleanup(); Reflect.deleteProperty(window, "agentClient"); });

it.each(["log-first", "events-first"])("preserves stored order, ownership and live/recent events when %s", async (order) => {
  let revision = 3;
  let receive!: (event: HarnessEvent) => void;
  let finishLog!: (rows: Awaited<ReturnType<AgentClientApi["getActivityLog"]>>) => void;
  let finishRecent!: (events: SurfaceEvent[]) => void;
  const log = new Promise<Awaited<ReturnType<AgentClientApi["getActivityLog"]>>>((resolve) => { finishLog = resolve; });
  const recent = new Promise<SurfaceEvent[]>((resolve) => { finishRecent = resolve; });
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
    return <output data-testid="activities" data-session={state.connection.sessionId}>{JSON.stringify(state.activities)}</output>;
  }
  render(<Probe />);
  await waitFor(() => expect(screen.getByTestId("activities").getAttribute("data-session")).toBe("current-session"));
  const completeLog = () => act(async () => { finishLog([
    { id: "duplicate", kind: "started", tool: "stored-tool", detail: "stored detail", sessionId: "stored-session" },
    { id: "log-only", kind: "completed", tool: "old-tool", duration: 0.2 },
  ]); await log; });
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
  const rows = JSON.parse(screen.getByTestId("activities").textContent!);
  expect(rows.map((row: { id: string }) => row.id)).toEqual(["duplicate", "log-only", "recent-only", "live-only"]);
  expect(rows[0]).toMatchObject({ tool: "stored-tool", detail: "stored detail", sessionId: "stored-session" });
  expect(rows[1].sessionId).toBeUndefined();
  expect(rows[3]).toMatchObject({ tool: "live-tool", duration: 0.6, sessionId: "current-session" });
});
