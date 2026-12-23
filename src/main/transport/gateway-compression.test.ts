import { expect, it, vi } from "vitest";
import { GatewayConversation, SESSION_COMPRESS_TIMEOUT_MS, type GatewayRequest } from "./gateway-conversation";
import { GatewayRpcError } from "./gateway-rpc";

type Row = Record<string, unknown>;
function fixture(before?: () => Promise<void>) {
  const identity = vi.fn(async () => undefined);
  const state = { result: { status: "compressed", messages: [{ role: "assistant", row_id: 50, text: "official summary" }],
    info: { stored_session_id: "new-stored", usage: { total_tokens: 20 } }, summary: { headline: "compressed", token_line: "100 → 20", note: "official note" } } as Row };
  const request = vi.fn(async (method: string, _params?: Row, _timeout?: number): Promise<Row> => {
    if (method === "session.create" || method === "session.resume") return { session_id: "live", stored_session_id: "stored", messages: [], info: {} };
    if (method === "session.compress") return state.result;
    if (method === "session.history") return { messages: [{ role: "assistant", row_id: 60, text: "late official summary" }] };
    return {};
  });
  const conversation = new GatewayConversation(request as GatewayRequest, vi.fn(), identity, undefined, undefined, undefined, undefined, undefined, before);
  const frame = (type: string, payload: Row, session_id = "live") => conversation.event({ type, session_id, payload });
  return { conversation, request, identity, state, frame };
}

it("uses only session.compress's 660s timeout, authoritative messages/info and the new stored target", async () => {
  const { conversation, request, identity } = fixture(); await conversation.open();
  await conversation.compressSession(" important context ");
  expect(request).toHaveBeenCalledWith("session.compress", { session_id: "live", focus_topic: "important context" }, SESSION_COMPRESS_TIMEOUT_MS);
  expect(request.mock.calls.some(([method]) => method === "prompt.submit" || method === "command.dispatch")).toBe(false);
  expect(conversation.identity?.storedId).toBe("new-stored");
  expect(identity).toHaveBeenLastCalledWith(expect.objectContaining({ storedId: "new-stored" }), "stored");
  expect(conversation.getDisplay()?.messages[0]).toMatchObject({ rowId: 50, text: "official summary" });
  expect(conversation.getProgress().compression).toMatchObject({ phase: "completed", text: "compressed\n100 → 20\nofficial note" });
  expect(conversation.busy).toBe(false);
});

it("coalesces simultaneous mutations and checks fresh write authority before issuing compression", async () => {
  let release!: () => void;
  const { conversation, request } = fixture(() => new Promise(done => { release = done; })); await conversation.open();
  const pending = conversation.compressSession("");
  await expect(conversation.compressSession("")).rejects.toThrow("실행과 연결");
  await expect(conversation.undoLastTurn()).rejects.toThrow("실행과 연결");
  await expect(conversation.fork()).rejects.toThrow("압축");
  expect(() => conversation.startSubmission("new")).toThrow();
  expect(request.mock.calls.some(([method]) => method === "session.compress")).toBe(false);
  expect(request.mock.calls.some(([method]) => method === "session.branch")).toBe(false);
  release(); await pending;
  expect(request.mock.calls.filter(([method]) => method === "session.compress")).toHaveLength(1);
  const denied = fixture(async () => { throw new Error("read only"); }); await denied.conversation.open();
  await expect(denied.conversation.compressSession("")).rejects.toThrow("제출하지 않았어");
  expect(denied.request.mock.calls.some(([method]) => method === "session.compress")).toBe(false);
});

it.each([
  [{ status: "aborted", summary: { aborted: true, headline: "aborted" }, messages: [] }, "aborted"],
  [{ status: "compressed", summary: { refused_would_grow: true, headline: "refused would grow" }, messages: [] }, "aborted"],
  [{ compressed: false, lock_held: true, message: "locked elsewhere" }, "locked"],
] as const)("preserves a server abort/lock without inventing success", async (result, phase) => {
  const { conversation, state } = fixture(); state.result = result; await conversation.open();
  await conversation.compressSession("");
  expect(conversation.getProgress().compression?.phase).toBe(phase);
  expect(conversation.busy).toBe(false); expect(conversation.uncertain).toBe(false);
});

it.each([false, true])("keeps pending distinct and hydrates a terminal edge arriving before/after its receipt (%s)", async early => {
  const { conversation, request, state, frame } = fixture(); state.result = { status: "pending" }; await conversation.open();
  if (early) {
    const base = request.getMockImplementation()!;
    request.mockImplementation(async (method, params, timeout) => {
      if (method === "session.compress") { frame("status.update", { kind: "compressing", text: "working" }); frame("status.update", { kind: "status", text: "ready" }); }
      return base(method, params, timeout);
    });
  }
  await conversation.compressSession("");
  if (!early) {
    expect(conversation.getProgress().compression?.phase).toBe("pending"); expect(conversation.busy).toBe(true);
    frame("status.update", { kind: "compacted", text: "done" }, "other");
    expect(conversation.getProgress().compression?.phase).toBe("pending");
    frame("session.info", { stored_session_id: "rotated", running: false });
    frame("status.update", { kind: "compressing", text: "working" });
    frame("status.update", { kind: "status", text: "ready" });
  }
  await vi.waitFor(() => expect(conversation.getProgress().compression?.phase).toBe("settled"));
  expect(conversation.getProgress().compression?.text).toContain("상세 압축 결과는 서버가 제공하지 않았어");
  expect(conversation.getDisplay()?.messages[0].text).toBe("late official summary");
  expect(conversation.busy).toBe(false);
  expect(request.mock.calls.filter(([method]) => method === "session.compress")).toHaveLength(1);
});

it("does not roll newer realtime info back from the RPC receipt", async () => {
  const { conversation, request, frame } = fixture(); await conversation.open(); const base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params, timeout) => {
    if (method === "session.compress") frame("session.info", { stored_session_id: "newest", running: false, model: "reported" });
    return base(method, params, timeout);
  });
  await conversation.compressSession("");
  expect(conversation.identity).toMatchObject({ storedId: "newest", info: { model: "reported", running: false } });
});

it("finishes deferred hydration after a new turn races its terminal history read", async () => {
  const { conversation, request, state, frame } = fixture(); state.result = { status: "pending" }; await conversation.open();
  await conversation.compressSession("");
  let finish!: (value: Row) => void; request.mockImplementationOnce(() => new Promise(done => { finish = done; }));
  frame("status.update", { kind: "compressing", text: "working" });
  frame("status.update", { kind: "ready", text: "done" });
  frame("message.start", {});
  finish({ messages: [{ role: "assistant", text: "old snapshot" }] });
  await vi.waitFor(() => expect(conversation.getProgress().compression?.phase).toBe("pending"));
  frame("message.complete", { status: "complete", text: "new turn" });
  await vi.waitFor(() => expect(conversation.getProgress().compression?.phase).toBe("settled"));
  expect(conversation.getDisplay()?.messages[0].text).toBe("late official summary"); expect(conversation.busy).toBe(false);
});

it.each(["message.complete", "error"])("preserves a queued turn before synchronous compression receipt and refreshes after %s", async terminal => {
  const { conversation, request, frame } = fixture(); await conversation.open(); const base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params, timeout) => {
    if (method === "session.compress") { frame("message.start", {}); frame("message.delta", { text: "queued answer" }); }
    return base(method, params, timeout);
  });
  await conversation.compressSession("");
  expect(conversation.getDisplay()?.messages.at(-1)?.text).toBe("queued answer"); expect(conversation.runId).toBeTruthy();
  frame(terminal, { status: "complete", text: "queued answer", message: "queued failure" });
  await vi.waitFor(() => expect(conversation.getDisplay()?.messages[0].text).toBe("late official summary"));
  expect(request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(1);
  expect(conversation.busy).toBe(false);
});

it("reads fresh history when a queued turn also finished before the compression receipt", async () => {
  const { conversation, request, frame } = fixture(); await conversation.open(); const base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params, timeout) => {
    if (method === "session.history") return { messages: [{ role: "assistant", row_id: 70, text: "queued completed answer" }] };
    if (method === "session.compress") {
      frame("message.start", {}); frame("message.delta", { text: "queued completed answer" });
      frame("message.complete", { status: "complete", text: "queued completed answer" });
      // 완료가 시작한 자동 history 읽기가 먼저 정착하는 순서도 보존한다.
      await Promise.resolve(); await Promise.resolve();
      expect(conversation.getDisplay()?.messages.at(-1)?.text).toBe("queued completed answer");
    }
    return base(method, params, timeout);
  });
  await conversation.compressSession("");
  expect(conversation.getDisplay()?.messages).toMatchObject([{ rowId: 70, text: "queued completed answer" }]);
  expect(conversation.runId).toBeUndefined();
  expect(request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(2);
});

it("never resends a timed-out compression and can reconcile a later terminal via official history", async () => {
  const { conversation, request, frame } = fixture(); await conversation.open(); request.mockRejectedValueOnce(new Error("timeout"));
  await expect(conversation.compressSession("")).rejects.toThrow("자동으로 다시 요청하지 않았어");
  expect(conversation.uncertain).toBe(true); expect(conversation.getProgress().compression?.phase).toBe("unknown");
  expect(() => conversation.startSubmission("new")).toThrow();
  frame("status.update", { kind: "compressing", text: "working" });
  frame("status.update", { kind: "compacted", text: "done" });
  await vi.waitFor(() => expect(conversation.getProgress().compression?.phase).toBe("settled"));
  expect(conversation.uncertain).toBe(false);
  expect(request.mock.calls.filter(([method]) => method === "session.compress")).toHaveLength(1);
});

it.each([-32601, 4009, 5005, 5019])("keeps authoritative RPC failure %s distinct from a missing response", async code => {
  const { conversation, request } = fixture(); await conversation.open(); request.mockRejectedValueOnce(new GatewayRpcError(code));
  const message = code === -32601 ? "지원하지 않아" : code === 4009 ? "거절했어" : "서버가 압축 실패를 보고했어";
  await expect(conversation.compressSession("")).rejects.toThrow(message);
  expect(conversation.getProgress().compression?.phase).toBe("failed");
  expect(conversation.getProgress().compression?.text).toContain(message);
  expect(conversation.busy).toBe(false); expect(conversation.uncertain).toBe(false);
  expect(request.mock.calls.filter(([method]) => method === "session.compress")).toHaveLength(1);
  if (code >= 5000) await vi.waitFor(() => expect(conversation.getDisplay()?.messages[0].text).toBe("late official summary"));
});

it("keeps an acknowledged compression's failed readback uncertain even if the read error is an RPC rejection", async () => {
  const { conversation, request, state } = fixture(); state.result = { status: "compressed" }; await conversation.open();
  const base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params, timeout) => {
    if (method === "session.history") throw new GatewayRpcError(4002);
    return base(method, params, timeout);
  });
  await expect(conversation.compressSession("")).rejects.toThrow("결과를 확인하지 못했어");
  expect(conversation.getProgress().compression?.phase).toBe("unknown"); expect(conversation.uncertain).toBe(true);
  expect(request.mock.calls.filter(([method]) => method === "session.compress")).toHaveLength(1);
});

it("does not apply a late result after reconnect or an unsupported-RPC fallback", async () => {
  const { conversation, request, state } = fixture(); await conversation.open();
  let finish!: (value: Row) => void; request.mockImplementationOnce(() => new Promise(done => { finish = done; }));
  const pending = conversation.compressSession(""); await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await conversation.open("stored"); finish(state.result);
  await expect(pending).rejects.toThrow("자동으로 다시 요청하지 않았어");
  expect(conversation.getProgress().compression?.phase).toBe("settled"); expect(conversation.getDisplay()?.messages).toEqual([]);
  request.mockRejectedValueOnce(new GatewayRpcError(-32601));
  await expect(conversation.compressSession("")).rejects.toThrow();
  expect(conversation.getProgress().compression).toMatchObject({ phase: "failed", text: "이 서버는 수동 압축을 지원하지 않아요." });
  expect(request.mock.calls.some(([method]) => method === "command.dispatch" || method === "prompt.submit")).toBe(false);
});

it("retains pending compression on reopen without inventing an assistant run for running-only metadata", async () => {
  const { conversation, request, state, frame } = fixture(); state.result = { status: "pending" }; await conversation.open();
  await conversation.compressSession(""); const base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params, timeout) => method === "session.resume"
    ? { session_id: "live", stored_session_id: "stored", running: true, inflight: null, messages: [], info: { running: true } }
    : base(method, params, timeout));
  await conversation.open("stored");
  expect(conversation.runId).toBeUndefined(); expect(conversation.getProgress().compression?.phase).toBe("pending"); expect(conversation.busy).toBe(true);
  frame("status.update", { kind: "status", text: "ready" });
  await vi.waitFor(() => expect(conversation.getProgress().compression?.phase).toBe("settled"));
  expect(conversation.runId).toBeUndefined(); expect(conversation.busy).toBe(false);
  expect(request.mock.calls.filter(([method]) => method === "session.compress")).toHaveLength(1);
});

it.each(["message.complete", "error"])("keeps compression uncertainty through a queued turn's %s until its history read succeeds", async terminal => {
  const { conversation, request, frame } = fixture(); await conversation.open(); request.mockRejectedValueOnce(new Error("timeout"));
  await expect(conversation.compressSession("")).rejects.toThrow(); const base = request.getMockImplementation()!;
  frame("status.update", { kind: "compressing", text: "working" });
  frame("message.start", {}); frame("status.update", { kind: "compacted", text: "done" });
  expect(conversation.uncertain).toBe(true); expect(conversation.getProgress().compression?.phase).toBe("pending");
  // 실제 새 턴의 중단·승인 경로는 압축 결과 확인 잠금과 분리한다.
  await conversation.interrupt(); expect(request).toHaveBeenCalledWith("session.interrupt", { session_id: "live" });
  request.mockImplementation(async (method, params, timeout) => {
    if (method === "session.history") throw new Error("history unavailable");
    return base(method, params, timeout);
  });
  const reads = request.mock.calls.filter(([method]) => method === "session.history").length;
  frame(terminal, { status: "complete", text: "queued answer", message: "queued turn failed" });
  await vi.waitFor(() => expect(conversation.getProgress().compression?.phase).toBe("unknown"));
  expect(request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(reads + 1);
  expect(conversation.uncertain).toBe(true); expect(() => conversation.startSubmission("new")).toThrow();
  request.mockImplementation(base); frame("status.update", { kind: "ready", text: "done" });
  await vi.waitFor(() => expect(conversation.getProgress().compression?.phase).toBe("settled"));
  expect(conversation.uncertain).toBe(false); expect(conversation.busy).toBe(false);
  expect(request.mock.calls.filter(([method]) => method === "session.compress")).toHaveLength(1);
});

it("reconciles a known pending compression from a fresh idle reopen snapshot without resending", async () => {
  const { conversation, request, state } = fixture(); state.result = { status: "pending" }; await conversation.open();
  await conversation.compressSession(""); await conversation.open("stored");
  expect(conversation.getProgress().compression?.phase).toBe("settled");
  expect(conversation.runId).toBeUndefined(); expect(conversation.uncertain).toBe(false); expect(conversation.busy).toBe(false);
  expect(request.mock.calls.filter(([method]) => method === "session.compress")).toHaveLength(1);
});

it.each(["status", "compacted"])("does not mistake a preceding turn's trailing %s for the new compression's terminal", async kind => {
  const { conversation, request, state, frame } = fixture(); await conversation.open();
  frame("message.start", {}); frame("message.complete", { status: "complete", text: "preceding answer" });
  await vi.waitFor(() => expect(conversation.getDisplay()?.messages[0].text).toBe("late official summary"));
  const reads = request.mock.calls.filter(([method]) => method === "session.history").length;
  const base = request.getMockImplementation()!; state.result = { status: "pending" };
  request.mockImplementation(async (method, params, timeout) => {
    if (method === "session.compress") frame("status.update", { kind, text: kind === "status" ? "ready" : "previous compression done" });
    return base(method, params, timeout);
  });
  await conversation.compressSession("");
  expect(conversation.getProgress().compression?.phase).toBe("pending"); expect(conversation.busy).toBe(true);
  expect(request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(reads);
  frame("status.update", { kind: "compressing", text: "working" }); frame("status.update", { kind: "status", text: "ready" });
  await vi.waitFor(() => expect(conversation.getProgress().compression?.phase).toBe("settled"));
});

it("ignores unrelated compression start and terminal frames while awaiting write authority", async () => {
  let release!: () => void;
  const { conversation, request, state, frame } = fixture(() => new Promise(done => { release = done; }));
  await conversation.open(); state.result = { status: "pending" };
  const pending = conversation.compressSession("topic");
  frame("status.update", { kind: "compressing", text: "other compression" });
  frame("status.update", { kind: "compacted", text: "other completion" });
  release(); await pending;
  expect(conversation.getProgress().compression?.phase).toBe("pending");
  expect(request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(0);
  frame("status.update", { kind: "status", text: "ready" });
  expect(conversation.getProgress().compression?.phase).toBe("pending");
  frame("status.update", { kind: "compressing", text: "our compression" });
  frame("status.update", { kind: "status", text: "ready" });
  await vi.waitFor(() => expect(conversation.getProgress().compression?.phase).toBe("settled"));
});

it("does not restore server compression when disconnected before the RPC was issued", async () => {
  let release!: () => void;
  const { conversation, request } = fixture(() => new Promise(done => { release = done; })); await conversation.open();
  const pending = conversation.compressSession("topic"), rejected = expect(pending).rejects.toThrow("제출하지 않았어");
  expect(conversation.getCompressionResume()).toBeUndefined(); conversation.detach();
  expect(conversation.getCompressionResume()).toBeUndefined(); release(); await rejected;
  expect(request.mock.calls.filter(([method]) => method === "session.compress")).toHaveLength(0);
});

it("coalesces same-boundary terminal and info reconciliation triggers", async () => {
  const { conversation, request, state, frame } = fixture(); await conversation.open(); state.result = { status: "pending" };
  await conversation.compressSession(""); const base = request.getMockImplementation()!; let complete!: (value: Row) => void;
  request.mockImplementation(async (method, params, timeout) => method === "session.history"
    ? new Promise(done => { complete = done; }) : base(method, params, timeout));
  frame("status.update", { kind: "compressing", text: "working" });
  frame("status.update", { kind: "compacted", text: "done" });
  frame("session.info", { running: false }); frame("status.update", { kind: "status", text: "ready" });
  expect(request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(1);
  complete({ messages: [{ role: "assistant", text: "canonical" }] });
  await vi.waitFor(() => expect(conversation.getProgress().compression?.phase).toBe("settled"));
  expect(conversation.uncertain).toBe(false); expect(conversation.busy).toBe(false);
  expect(conversation.getDisplay()?.messages[0].text).toBe("canonical");
});
