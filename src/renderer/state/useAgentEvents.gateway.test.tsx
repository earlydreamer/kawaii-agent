/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { HarnessEvent } from "../../shared/events";
import type { ConnectionSummary } from "../../shared/protocol";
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
  act(() => {
    // 실제 순서: 전환은 connection.changed(sessionId)가 먼저 오고 session.ready가 뒤따른다.
    emit({ type: "connection.changed", state: "connected", sessionId: "two" });
    emit({ type: "session.ready", sessionId: "two" });
    emit({ type: "conversation.delivery", runId: "pending", status: "accepted", sessionId: "one" });
  });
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
  act(() => emit({ type: "connection.changed", state: "connected", sessionId: "stored-1" }));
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
  "A08: replaces the complete local/remote summary and clears previous target values in the %s window", async (role) => {
  let emit!: (event: HarnessEvent) => void;
  const local: ConnectionSummary = {
    state: "connected", mode: "local-attach", baseUrl: "http://127.0.0.1:32123", routing: "follow-active",
    profileId: "local", profileSource: "active-profile", serverProfile: "local", executionHost: "local-host",
    sessionId: "old", sessions: [{ id: "old" }], model: "old-model", message: "previous message",
    capabilities: { features: { run_submission: true } }, sessionListError: "previous list error",
    sessionListIncludesHidden: false, sessionListLoading: true, runningCount: 2, activeSessionsUnsupported: true,
  };
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getSettings: async () => ({}), getConnectionSummary: async () => local,
    getActivityLog: async () => [], getRecentEvents: async () => [],
    onHarnessEvent: (handler: typeof emit) => { emit = handler; return () => undefined; },
  } });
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
  let emit!: (event: HarnessEvent) => void;
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getSettings: async () => ({}), getConnectionSummary: async () => ({ state: "connected", sessionId: "one" }),
    onHarnessEvent: (handler: typeof emit) => { emit = handler; return () => undefined; },
  } });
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
  let emit!: (event: HarnessEvent) => void;
  const getSettings = vi.fn()
    .mockResolvedValueOnce({})
    .mockResolvedValue({ avatarPack: "my-pack" });
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getSettings, getConnectionSummary: async () => ({ state: "connected", sessionId: "one" }),
    onHarnessEvent: (handler: typeof emit) => { emit = handler; return () => undefined; },
  } });
  const { result } = renderHook(() => useAgentEvents("character")); await act(async () => undefined);
  expect(result.current.settings?.avatarPack).toBeUndefined();
  await act(async () => emit({ type: "settings.changed" }));
  expect(getSettings).toHaveBeenCalledTimes(2);
  expect(result.current.settings?.avatarPack).toBe("my-pack");
});
