/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { HarnessEvent } from "../../shared/events";
import { useAgentEvents } from "./useAgentEvents";

afterEach(cleanup);

it("updates one pending bubble, replaces it with canonical history, and ignores late delivery from the old session", async () => {
  let emit!: (event: HarnessEvent) => void;
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getSettings: async () => ({}), getConnectionSummary: async () => ({ state: "connected", sessionId: "one" }),
    onHarnessEvent: (handler: typeof emit) => { emit = handler; return () => undefined; },
  } });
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
  act(() => { emit({ type: "session.ready", sessionId: "two" }); emit({ type: "conversation.delivery", runId: "pending", status: "accepted" }); });
  expect(result.current.messages).toEqual([]);
});

it("keeps interim text, correlates action resolution, and clears live state on session selection", async () => {
  let emit!: (event: HarnessEvent) => void;
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getSettings: async () => ({}), getConnectionSummary: async () => ({ state: "connected" }),
    onHarnessEvent: (handler: typeof emit) => { emit = handler; return () => undefined; },
  } });
  const { result } = renderHook(() => useAgentEvents("character"));
  await act(async () => undefined);
  act(() => {
    emit({ type: "run.started", runId: "display-1", sessionId: "stored-1" });
    emit({ type: "conversation.delta", runId: "display-1", text: "도구를 확인할게." });
    emit({ type: "conversation.interim", runId: "display-1", text: "도구를 확인할게." });
    emit({ type: "conversation.delta", runId: "display-1", text: "결과" });
    emit({ type: "run.completed", runId: "display-1", output: "최종 결과" });
    emit({ type: "action.required", runId: "display-2", actionId: "current", kind: "approval", choices: ["deny"] });
    emit({ type: "action.resolved", runId: "display-1", actionId: "old" });
  });
  expect(result.current.messages.map((row) => row.text)).toEqual(["도구를 확인할게.", "최종 결과"]);
  expect(result.current.pendingAction?.actionId).toBe("current");
  act(() => emit({ type: "session.ready", sessionId: "stored-2" }));
  expect(result.current.pendingAction).toBeUndefined();
  expect(result.current.activeRunId).toBeUndefined();
  expect(result.current.messages).toEqual([]);
});

it("clears the previous explicit profile and session list when the connection scope changes", async () => {
  let emit!: (event: HarnessEvent) => void;
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getSettings: async () => ({}), getConnectionSummary: async () => ({ state: "connected", profileId: "old", sessions: [{ id: "old" }] }),
    onHarnessEvent: (handler: typeof emit) => { emit = handler; return () => undefined; },
  } });
  const { result } = renderHook(() => useAgentEvents("character"));
  await act(async () => undefined);
  await act(async () => emit({ type: "connection.changed", state: "connected", baseUrl: "https://new", sessions: [], sessionListIncludesHidden: true, sessionListLoading: false }));
  expect(result.current.connection.profileId).toBeUndefined();
  expect(result.current.connection.sessions).toEqual([]);
  expect(result.current.connection.sessionListIncludesHidden).toBe(true);
  expect(result.current.connection.sessionListLoading).toBe(false);
});
