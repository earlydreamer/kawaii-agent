import { describe, expect, it } from "vitest";
import type { StoredActivity } from "./activity-log";
import {
  buildRequestDetail,
  groupStoredActivities,
  parseMessagesAround,
  parseSessionMessagesPage,
  parseTimelineResponse,
  type SessionHistoryMessage,
} from "./session-history";

function message(partial: Partial<SessionHistoryMessage> & { id: number }): SessionHistoryMessage {
  return { role: "user", text: "", ...partial };
}

describe("parseTimelineResponse", () => {
  it("normalizes entries and cursor pagination", () => {
    const page = parseTimelineResponse({
      session_id: "s1",
      entries: [
        { row_id: 10, preview: "첫 요청", timestamp: 1790053276 },
        { row_id: 20, preview: "다음 요청", timestamp: 1790054174.579 },
      ],
      pagination: { limit: 20, after_row_id: 0, returned: 2, total: 5, has_more: true, next_cursor: 20 },
    }, "requested-s1");
    expect(page).toEqual({
      sessionId: "s1",
      supported: true,
      entries: [
        { rowId: 10, preview: "첫 요청", at: 1790053276000 },
        { rowId: 20, preview: "다음 요청", at: 1790054174579 },
      ],
      total: 5,
      hasMore: true,
      nextCursor: 20,
    });
  });

  it("keeps server order (oldest to newest) and skips malformed rows", () => {
    const page = parseTimelineResponse({
      entries: [{ row_id: 30, preview: "a" }, { row_id: "x" }, null, { row_id: 20, preview: "b" }],
      pagination: { has_more: false },
    }, "s1");
    expect(page.entries.map((entry) => entry.rowId)).toEqual([30, 20]);
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeUndefined();
  });

  it("treats has_more without a usable next_cursor as closed", () => {
    const page = parseTimelineResponse({
      entries: [{ row_id: 1, preview: "a" }],
      pagination: { has_more: true },
    }, "s1");
    expect(page.hasMore).toBe(false);
  });

  it("rejects malformed envelopes", () => {
    expect(() => parseTimelineResponse(null, "s1")).toThrow();
    expect(() => parseTimelineResponse({ rows: [] }, "s1")).toThrow();
  });
});

describe("parseMessagesAround", () => {
  it("normalizes roles, tool calls, labels and flags", () => {
    const page = parseMessagesAround({
      session_id: "s1",
      messages: [
        { id: 10, role: "user", content: "확인해 줘", timestamp: 100 },
        { id: 11, role: "assistant", content: "보는 중", finish_reason: "tool_calls",
          tool_calls: [{ call_id: "c1", function: { name: "terminal" } }],
          tool_call_labels: { c1: { text: "명령 실행" } } },
        { id: 12, role: "tool", tool_name: "terminal", tool_call_id: "c1", content: "{\"ok\":true}" },
      ],
      pagination: { row_id: 10, limit: 60, returned: 3, has_older: true, has_newer: false },
    }, "s1");
    expect(page.hasNewer).toBe(false);
    const [user, assistant, tool] = page.messages;
    expect(user).toMatchObject({ id: 10, role: "user", text: "확인해 줘" });
    expect(assistant.toolCalls).toEqual([{ callId: "c1", name: "terminal" }]);
    expect(assistant.toolCallLabels).toEqual({ c1: "명령 실행" });
    expect(tool).toMatchObject({ role: "tool", toolName: "terminal", toolCallId: "c1" });
    expect(tool.error).toBeUndefined();
  });

  it("flags explicit tool errors but not plain results", () => {
    const page = parseMessagesAround({
      messages: [
        { id: 1, role: "tool", tool_name: "t", content: "{\"is_error\":true}" },
        { id: 2, role: "tool", tool_name: "t", content: "{\"error\":\"boom\"}" },
        { id: 3, role: "tool", tool_name: "t", content: "{\"ok\":false,\"found\":0}" },
        { id: 4, role: "tool", tool_name: "t", content: "plain text result" },
      ],
      pagination: { returned: 4, limit: 60, has_newer: false },
    }, "s1");
    expect(page.messages.map((m) => m.error ?? false)).toEqual([true, true, false, false]);
  });
});

describe("buildRequestDetail", () => {
  const request = message({ id: 100, role: "user", text: "NAS 상태 확인해 줘" });
  const assistantNote = message({ id: 101, role: "assistant", text: "보는 중", finishReason: "tool_calls" });
  const tool = message({ id: 102, role: "tool", toolName: "terminal", toolCallId: "c1", text: "{\"ok\":true}" });
  const answer = message({ id: 103, role: "assistant", text: "연결은 정상이야", finishReason: "stop" });
  const nextRequest = message({ id: 110, role: "user", text: "다음 요청" });

  it("scopes to the next request row and reports answered", () => {
    const detail = buildRequestDetail({
      sessionId: "s1", rowId: 100, nextRowId: 110,
      messages: [request, assistantNote, tool, answer, nextRequest],
      hasNewer: true,
    });
    expect(detail.status).toBe("answered");
    expect(detail.scopeConfirmed).toBe(true);
    expect(detail.truncated).toBe(false);
    expect(detail.answerExcerpt).toBe("연결은 정상이야");
    expect(detail.steps).toHaveLength(1);
    expect(detail.steps[0]).toMatchObject({ name: "terminal", callId: "c1" });
    expect(detail.assistantNotes).toBe(2);
  });

  it("uses the next real user message as boundary when nextRowId is missing", () => {
    const detail = buildRequestDetail({
      sessionId: "s1", rowId: 100,
      messages: [request, answer, nextRequest],
      hasNewer: false,
    });
    expect(detail.scopeConfirmed).toBe(true);
    expect(detail.status).toBe("answered");
  });

  it("does not treat internal notifications or hidden rows as the next request", () => {
    const notice = message({ id: 104, role: "user", text: "내부 알림", displayKind: "internal_notification" });
    const detail = buildRequestDetail({
      sessionId: "s1", rowId: 100,
      messages: [request, notice, answer],
      hasNewer: false,
    });
    // 알림 행은 범위 끝이 아니지만 transcript 끝까지 읽었으므로 범위는 확인됐다.
    expect(detail.scopeConfirmed).toBe(true);
    expect(detail.status).toBe("answered");
  });

  it("reports partial when the window ends before the scope does", () => {
    const detail = buildRequestDetail({
      sessionId: "s1", rowId: 100,
      messages: [request, assistantNote, tool, answer],
      hasNewer: true,
    });
    expect(detail.status).toBe("partial");
    expect(detail.truncated).toBe(true);
    expect(detail.answerExcerpt).toBe("연결은 정상이야");
  });

  it("stays truncated when the known next row is beyond the fetched window", () => {
    // 목차가 다음 요청 행(200)을 알려줘도 60행 창이 거기까지 못 미치면 범위 미확정이다.
    const detail = buildRequestDetail({
      sessionId: "s1", rowId: 100, nextRowId: 200,
      messages: [request, assistantNote, tool, answer],
      hasNewer: true,
    });
    expect(detail.status).toBe("partial");
    expect(detail.scopeConfirmed).toBe(false);
    expect(detail.truncated).toBe(true);
  });

  it("confirms the scope when the transcript end is reached even without a boundary", () => {
    const detail = buildRequestDetail({
      sessionId: "s1", rowId: 100, nextRowId: 200,
      messages: [request, answer],
      hasNewer: false,
    });
    expect(detail.status).toBe("answered");
    expect(detail.scopeConfirmed).toBe(true);
  });

  it("reports no-answer when the next request exists but no reply text does", () => {
    const detail = buildRequestDetail({
      sessionId: "s1", rowId: 100, nextRowId: 110,
      messages: [request, tool, nextRequest],
      hasNewer: false,
    });
    expect(detail.status).toBe("no-answer");
    expect(detail.answerExcerpt).toBeUndefined();
  });

  it("keeps an unanswered truncated range unconfirmed despite a known next request", () => {
    const detail = buildRequestDetail({
      sessionId: "s1", rowId: 100, nextRowId: 110,
      messages: [request, tool], hasNewer: true,
    });
    expect(detail.scopeConfirmed).toBe(false);
    expect(detail.truncated).toBe(true);
    expect(detail.status).toBe("unconfirmed");
  });

  it("reports unconfirmed without an answer or a boundary", () => {
    const detail = buildRequestDetail({
      sessionId: "s1", rowId: 100,
      messages: [request, tool],
      hasNewer: true,
    });
    expect(detail.status).toBe("unconfirmed");
  });

  it("reports error only from explicit markers", () => {
    const detail = buildRequestDetail({
      sessionId: "s1", rowId: 100, nextRowId: 110,
      messages: [request, message({ id: 102, role: "tool", toolName: "t", text: "{\"is_error\":true}", error: true }), nextRequest],
      hasNewer: false,
    });
    expect(detail.status).toBe("error");
    expect(detail.steps[0].error).toBe(true);
    // 텍스트 없는 assistant 행이나 일반 finish_reason은 오류 표지가 아니다.
    const clean = buildRequestDetail({
      sessionId: "s1", rowId: 100, nextRowId: 110,
      messages: [request, message({ id: 103, role: "assistant", text: "", finishReason: "length" }), nextRequest],
      hasNewer: false,
    });
    expect(clean.status).toBe("no-answer");
  });

  it("reports interrupted from explicit markers", () => {
    const detail = buildRequestDetail({
      sessionId: "s1", rowId: 100,
      messages: [request, message({ id: 105, role: "user", text: "", displayKind: "interrupted" })],
      hasNewer: false,
    });
    // displayKind가 있는 user 행은 범위 끝 후보가 아니지만 중단 표지는 인정된다.
    expect(detail.status).toBe("interrupted");
  });
});

describe("parseSessionMessagesPage", () => {
  it("normalizes the fallback messages page without a total field", () => {
    const page = parseSessionMessagesPage({
      session_id: "s1",
      messages: [
        { id: 1, role: "user", content: "이전 요청" },
        { id: 2, role: "tool", tool_name: "terminal", content: "{}", display_kind: undefined },
        { id: 3, role: "user", content: "내부", display_kind: "internal_notification" },
      ],
      pagination: { limit: 60, offset: 0, order: "latest", returned: 3 },
    }, "s1");
    expect(page.messages).toHaveLength(3);
    expect(page.messages[1]).toMatchObject({ role: "tool", toolName: "terminal" });
    expect(page.messages[2].displayKind).toBe("internal_notification");
    expect(page.hasMore).toBe(false);
  });

  it("treats a full page as possibly having more", () => {
    const page = parseSessionMessagesPage({
      messages: Array.from({ length: 2 }, (_, i) => ({ id: i + 1, role: "user", content: "x" })),
      pagination: { limit: 2, returned: 2 },
    }, "s1");
    expect(page.hasMore).toBe(true);
  });
});

describe("groupStoredActivities", () => {
  const record = (partial: Partial<StoredActivity> & { id: string; kind: "started" | "completed" }): StoredActivity =>
    ({ tool: "t", ...partial });

  it("merges started and completed records that share an event id", () => {
    const calls = groupStoredActivities([
      record({ id: "a", kind: "started", sessionId: "s", args: { x: 1 }, recordedAt: 10, connectionScope: "scope", connectionLabel: "label" }),
      record({ id: "b", kind: "completed", sessionId: "s", recordedAt: 40 }),
      record({ id: "a", kind: "completed", sessionId: "s", result: "done", duration: 1.5, recordedAt: 20 }),
    ]);
    expect(calls).toHaveLength(2);
    const merged = calls.find((call) => call.id === "a")!;
    expect(merged).toMatchObject({
      sessionId: "s", connectionScope: "scope", connectionLabel: "label",
      startedAt: 10, completedAt: 20, duration: 1.5, result: "done", openEnded: false, recordCount: 2,
    });
    expect(merged.args).toEqual({ x: 1 });
    // 최근 완료 순 — b(40)가 a(20)보다 위다.
    expect(calls[0].id).toBe("b");
  });

  it("joins the producer's runId:callId:start/complete ids into one call", () => {
    // 실제 기록 형식 — 시작과 완료는 같은 호출 id에 :start/:complete를 붙인다.
    const calls = groupStoredActivities([
      record({ id: "run1:call9:start", kind: "started", sessionId: "s", args: { command: "df -h" }, recordedAt: 10 }),
      record({ id: "run1:call9:complete", kind: "completed", sessionId: "s", result: { exit_code: 0 }, duration: 0.4, recordedAt: 20 }),
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      sessionId: "s", startedAt: 10, completedAt: 20,
      duration: 0.4, openEnded: false, recordCount: 2,
    });
    expect(calls[0].args).toEqual({ command: "df -h" });
    expect(calls[0].result).toEqual({ exit_code: 0 });
  });

  it("does not merge a different call's complete event into an orphan start", () => {
    const calls = groupStoredActivities([
      record({ id: "run1:callA:start", kind: "started", recordedAt: 10 }),
      record({ id: "run1:callB:complete", kind: "completed", recordedAt: 11 }),
    ]);
    expect(calls).toHaveLength(2);
    expect(calls.find((call) => call.id === "run1:callA:start")!.openEnded).toBe(true);
  });

  it("keeps a started-only record open-ended and a completed-only record standalone", () => {
    const calls = groupStoredActivities([
      record({ id: "open", kind: "started", recordedAt: 10 }),
      record({ id: "lone", kind: "completed", recordedAt: 5 }),
    ]);
    const open = calls.find((call) => call.id === "open")!;
    expect(open.openEnded).toBe(true);
    expect(calls.find((call) => call.id === "lone")!.openEnded).toBe(false);
  });

  it("never merges records with different ids even when adjacent in time", () => {
    const calls = groupStoredActivities([
      record({ id: "a", kind: "started", tool: "t", recordedAt: 10 }),
      record({ id: "b", kind: "completed", tool: "t", recordedAt: 11 }),
    ]);
    expect(calls).toHaveLength(2);
    expect(calls.find((call) => call.id === "a")!.openEnded).toBe(true);
  });
});
