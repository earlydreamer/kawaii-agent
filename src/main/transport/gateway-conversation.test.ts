import { CanonicalFenceStore } from "../../shared/canonical-protocol";
import { describe, expect, it, vi } from "vitest";
import type { HarnessEvent } from "../../shared/events";
import { compressionIsBusy } from "../../shared/session-progress";
import { GatewayConversation, type GatewayRequest } from "./gateway-conversation";
import { GatewayRpcError } from "./gateway-rpc";

function setup(beforeSubmit?: () => Promise<void>) {
  const events: HarnessEvent[] = [];
  const identity = vi.fn(async () => undefined);
  const request = vi.fn(async (method: string, _params?: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (method === "session.create") return { session_id: "live-1", stored_session_id: "stored-1", messages: [], info: {} };
    if (method === "session.resume") return { session_id: "live-2", session_key: "stored-tip", messages: [{ role: "user", text: "previous" }], running: false, info: {} };
    if (method === "session.history") return { messages: [{ role: "user", text: "hello" }, { role: "assistant", text: "done" }] };
    return { status: "streaming" };
  });
  const conversation = new GatewayConversation(request as GatewayRequest, (event) => events.push(event), identity, "charlotte",
    undefined, undefined, undefined, undefined, beforeSubmit);
  return { conversation, request, identity, events };
}

const image = { contentBase64: "c2Vuc2l0aXZl", filename: "attachment.png", name: "example.png", previewUrl: "data:image/jpeg;base64,dGlueQ==" };

it("ignores empty message deltas with or without a segment stamp", async () => {
  const { conversation, events } = setup();
  await conversation.open();
  await conversation.submit("hello");
  conversation.event({ type: "message.delta", session_id: "live-1", payload: { text: null } });
  conversation.event({ type: "message.delta", session_id: "live-1", payload: { text: "", turn_id: "turn-1", segment: 0, offset: 0 } });
  expect(events.filter((event) => event.type === "conversation.delta")).toEqual([]);
});

it("preserves notification presentation when restoring an in-flight background process turn", async () => {
  const { conversation, request, events } = setup();
  request.mockResolvedValueOnce({ session_id: "live-2", session_key: "stored-1", messages: [], running: true,
    inflight: { user: "[IMPORTANT: Background process proc_example completed normally. Command: private command]",
      display_kind: "process_complete", display_metadata: { display_text: "백그라운드 작업 완료" },
      assistant: "결과를 확인할게.", streaming: true }, info: {} });
  await conversation.open("stored-1");
  expect(events).toContainEqual(expect.objectContaining({ type: "conversation.user", displayKind: "process_complete",
    displayMetadata: { display_text: "백그라운드 작업 완료" } }));
  expect(conversation.getDisplay()?.messages).toEqual([
    expect.objectContaining({ role: "system", text: "백그라운드 작업 완료" }),
    expect.objectContaining({ role: "assistant", text: "결과를 확인할게." }),
  ]);
});

function rewriteSetup(beforeSubmit?: () => Promise<void>) {
  const fixture = setup(beforeSubmit), base = fixture.request.getMockImplementation()!;
  const state = { history: [
    { role: "user", row_id: 10, text: "first" }, { role: "assistant", row_id: 11, text: "first answer" },
    { role: "user", row_id: 20, text: '@image:"/server/a b.png"\n@file:/server/a.txt\nlast question' },
    { role: "assistant", row_id: 21, text: "old answer" },
  ] };
  fixture.request.mockImplementation(async (method, params) => method === "session.history" ? { messages: state.history }
    : method === "image.attach" ? { attached: true, path: params?.path }
    : method === "image.detach" ? { detached: true }
    : method === "session.undo" ? { removed: 2 }
    : method === "prompt.submit" ? { status: "streaming", user_row_id: 50, survivor_row_id_map: { "10": 40, "11": 41 } }
    : base(method, params));
  return { ...fixture, state };
}

it("sends one official truncating replay and keeps pre-reply output with remapped IDs", async () => {
  const { conversation, request, state } = rewriteSetup(); await conversation.open(); await conversation.refreshHistory();
  const prepared = await conversation.prepareLastReply(20), base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (method === "prompt.submit") {
      conversation.event({ type: "message.start", session_id: "live-1" });
      conversation.event({ type: "reasoning.delta", session_id: "live-1", payload: { text: "new thought" } });
      conversation.event({ type: "message.delta", session_id: "live-1", payload: { text: "new answer" } });
    }
    return base(method, params);
  });
  const { runId } = await conversation.regenerateLastReply(prepared);
  expect(request.mock.calls.filter(([method]) => method === "prompt.submit")).toEqual([["prompt.submit", {
    session_id: "live-1", text: "@file:/server/a.txt\nlast question", truncate_before_row_id: 20, confirm_truncate: true,
    confirm_empty_truncate: true, rebind_survivor_row_ids: [10, 11],
  }]]);
  expect(conversation.getDisplay()?.messages).toEqual(expect.arrayContaining([
    expect.objectContaining({ rowId: 40, text: "first" }), expect.objectContaining({ rowId: 50, role: "user" }),
    expect.objectContaining({ runId, text: "new answer", reasoning: "new thought" }),
  ]));
  expect(conversation.getDisplay()?.messages.some(message => message.text === "old answer")).toBe(false);
});

it("hydrates the new canonical history when regeneration finishes before its submit receipt", async () => {
  const { conversation, request, state } = rewriteSetup(); await conversation.open(); await conversation.refreshHistory();
  const prepared = await conversation.prepareLastReply(20), base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (method === "prompt.submit") {
      state.history = [...state.history.slice(0, 2), { role: "user", row_id: 50, text: "last question" }, { role: "assistant", row_id: 51, text: "new answer" }];
      conversation.event({ type: "message.start", session_id: "live-1" });
      conversation.event({ type: "message.complete", session_id: "live-1", payload: { status: "complete", text: "new answer" } });
    }
    return base(method, params);
  });
  await conversation.regenerateLastReply(prepared);
  await vi.waitFor(() => expect(conversation.getDisplay()?.messages.at(-1)).toMatchObject({ rowId: 51, text: "new answer" }));
  expect(conversation.getDisplay()?.messages.some(message => message.text === "old answer")).toBe(false);
});

it("keeps original history when confirmation became stale or authority refuses submission", async () => {
  const { conversation, request, state } = rewriteSetup(); await conversation.open(); await conversation.refreshHistory();
  const prepared = await conversation.prepareLastReply(20);
  state.history = state.history.map(row => row.row_id === 21 ? { ...row, text: "changed answer" } : row);
  await expect(conversation.regenerateLastReply(prepared)).rejects.toThrow("마지막 답변이 바뀌었어");
  expect(request.mock.calls.some(([method]) => method === "prompt.submit")).toBe(false);
  const refused = rewriteSetup(async () => { throw new Error("cron ownership refused"); });
  await refused.conversation.open(); await refused.conversation.refreshHistory();
  const current = await refused.conversation.prepareLastReply(20);
  await expect(refused.conversation.regenerateLastReply(current)).rejects.toThrow("cron ownership refused");
  expect(refused.request.mock.calls.some(([method]) => method === "prompt.submit")).toBe(false);
  expect(refused.conversation.getDisplay()?.messages.at(-1)?.text).toBe("old answer");
});

it("never retries an uncertain rewrite and blocks another send until reconciliation", async () => {
  const { conversation, request } = rewriteSetup(); await conversation.open(); await conversation.refreshHistory();
  const prepared = await conversation.prepareLastReply(20), base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => { if (method === "prompt.submit") throw new Error("response lost"); return base(method, params); });
  await expect(conversation.regenerateLastReply(prepared)).rejects.toThrow("자동으로 재전송하지 않았어");
  expect(conversation.uncertain).toBe(true);
  expect(() => conversation.startSubmission("new prompt")).toThrow("불확실");
  expect(request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(1);
  expect(conversation.getDisplay()?.messages.some(message => message.text === "old answer")).toBe(true);
});

it("preserves an independently started turn when the truncation is definitely refused", async () => {
  const { conversation, request, events } = rewriteSetup(); await conversation.open();
  const prepared = await conversation.prepareLastReply(20), base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (method === "prompt.submit") { conversation.event({ type: "message.start", session_id: "live-1" }); throw new GatewayRpcError(4009); }
    return base(method, params);
  });
  await expect(conversation.regenerateLastReply(prepared)).rejects.toMatchObject({ code: 4009 });
  expect(conversation.runId).toBeTruthy();
  expect(events.some(event => event.type === "run.failed")).toBe(false);
});

it("uses session.undo and refreshes authoritative history after its acknowledged result", async () => {
  const { conversation, request, state } = rewriteSetup(); await conversation.open(); await conversation.refreshHistory();
  const base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (method === "session.undo") { state.history = state.history.slice(0, 2); return { removed: 2 }; }
    return base(method, params);
  });
  await conversation.undoLastTurn();
  expect(request).toHaveBeenCalledWith("session.undo", { session_id: "live-1", intent: "undo" });
  expect(conversation.getDisplay()?.messages.map(message => message.text)).toEqual(["first", "first answer"]);
  expect(request.mock.calls.some(([method]) => method === "prompt.submit")).toBe(false);
});

it("does not repeat an accepted undo when its history readback fails", async () => {
  const { conversation, request } = rewriteSetup(); await conversation.open(); await conversation.refreshHistory();
  request.mockResolvedValueOnce({ removed: 2 }).mockRejectedValueOnce(new GatewayRpcError(4002));
  await expect(conversation.undoLastTurn()).rejects.toThrow("서버가 되돌리기를 접수했지만");
  expect(conversation.uncertain).toBe(true);
  expect(() => conversation.startSubmission("new prompt")).toThrow("불확실");
  expect(request.mock.calls.filter(([method]) => method === "session.undo")).toHaveLength(1);
  expect(conversation.getDisplay()?.messages.some(message => message.text === "old answer")).toBe(true);
});

it("fences a pre-undo history reply even after the undo readback has finished", async () => {
  const { conversation, request, state } = rewriteSetup(); await conversation.open(); await conversation.refreshHistory();
  const previous = [...state.history], base = request.getMockImplementation()!;
  let resolve!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const reading = conversation.refreshHistory();
  request.mockImplementation(async (method, params) => {
    if (method === "session.undo") { state.history = state.history.slice(0, 2); return { removed: 2 }; }
    return base(method, params);
  });
  await conversation.undoLastTurn();
  resolve({ messages: previous }); await reading;
  expect(conversation.getDisplay()?.messages.map(message => message.text)).toEqual(["first", "first answer"]);
});

it("does not equate a non-truncating queued receipt with a confirmed stable rewind", async () => {
  const { conversation, request } = rewriteSetup(); await conversation.open(); await conversation.refreshHistory();
  const prepared = await conversation.prepareLastReply(20), base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => method === "prompt.submit" ? { status: "queued" } : base(method, params));
  await expect(conversation.regenerateLastReply(prepared)).rejects.toThrow("재생성 요청 결과");
  expect(conversation.uncertain).toBe(true);
  expect(request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(1);
  expect(conversation.getDisplay()?.messages.some(message => message.text === "old answer")).toBe(true);
});

it("does not discard a durable history reply after a title-only frame", async () => {
  const { conversation, request } = setup(); await conversation.open();
  let resolve!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const reading = conversation.refreshHistory();
  conversation.event({ type: "session.title", session_id: "live-1", payload: { title: "late title" } });
  resolve({ messages: [{ role: "user", row_id: 10, text: "question" }, { role: "assistant", row_id: 11, text: "answer" }] });
  await reading;
  expect(conversation.getDisplay()?.messages).toMatchObject([{ rowId: 10 }, { rowId: 11 }]);
});

it("detaches replay images on a definite preparation refusal and never truncates", async () => {
  const { conversation, request, state } = rewriteSetup();
  state.history[2].text = '@image:"/server/a.png"\n@image:"/server/b.png"\nquestion';
  await conversation.open(); await conversation.refreshHistory();
  const prepared = await conversation.prepareLastReply(20), base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (method === "image.attach" && params?.path === "/server/b.png") throw new GatewayRpcError(4016);
    return base(method, params);
  });
  await expect(conversation.regenerateLastReply(prepared)).rejects.toMatchObject({ code: 4016 });
  expect(request).toHaveBeenCalledWith("image.detach", { session_id: "live-1", path: "/server/a.png" });
  expect(request.mock.calls.some(([method]) => method === "prompt.submit")).toBe(false);
  expect(conversation.uncertain).toBe(false);
  expect(conversation.getDisplay()?.messages.some(message => message.text === "old answer")).toBe(true);
});

it("blocks replay and subsequent sends when image staging is uncertain", async () => {
  const { conversation, request } = rewriteSetup(); await conversation.open();
  const prepared = await conversation.prepareLastReply(20), base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => { if (method === "image.attach") throw new Error("timeout"); return base(method, params); });
  await expect(conversation.regenerateLastReply(prepared)).rejects.toThrow("이미지 참조 준비 결과가 불확실");
  expect(conversation.uncertain).toBe(true);
  expect(request.mock.calls.some(([method]) => method === "prompt.submit")).toBe(false);
  expect(() => conversation.startSubmission("another prompt")).toThrow("불확실");
});

it("projects scoped reasoning and idle compression without spinner transcript", async () => {
  const { conversation, events } = setup(); await conversation.open();
  const frame = (type: string, payload: Record<string, unknown>, session_id = "live-1") => conversation.event({ type, payload, session_id });
  for (const [start, end] of [["compacting", "compacted"], ["compressing", "ready"]]) {
    frame("status.update", { kind: start, text: "working" });
    expect(conversation.getProgress().status?.kind).toBe(start);
    frame("status.update", { kind: end, text: "done" });
    expect(conversation.getProgress().status).toBeUndefined();
  }
  frame("status.update", { kind: "compressing", text: "working" });
  frame("status.update", { kind: "status", text: "already ready soon" });
  expect(conversation.getProgress().status?.text).toBe("already ready soon");
  frame("status.update", { kind: "status", text: "ready" });
  expect(conversation.getProgress().status).toBeUndefined();
  frame("status.update", { kind: "compressing", text: "other session" }, "other");
  expect(conversation.getProgress().status).toBeUndefined();
  await conversation.submit("hello");
  frame("thinking.delta", { text: "spinner only" });
  expect(conversation.getProgress().status).toBeUndefined();
  frame("thinking.delta", { text: "⏳ waiting on fixture provider" });
  expect(conversation.getProgress().status?.kind).toBe("provider.wait");
  frame("reasoning.delta", { text: "reason A" });
  expect(conversation.getProgress().status).toBeUndefined();
  frame("reasoning.available", { text: "reason full" });
  frame("message.delta", { text: "answer" });
  expect(conversation.getDisplay()?.messages.at(-1)).toMatchObject({ reasoning: "reason full", text: "answer" });
  expect(JSON.stringify(conversation.getDisplay())).not.toContain("spinner only");
  expect(events.filter(event => event.type === "conversation.reasoning")).toHaveLength(2);
});

it("keeps children independent of parent terminal and accepts late child completion", async () => {
  const { conversation, request } = setup(); await conversation.open(); await conversation.submit("delegate");
  request.mockImplementationOnce(() => new Promise(() => {}));
  const frame = (type: string, payload: Record<string, unknown>) => conversation.event({ type, payload, session_id: "live-1" });
  frame("subagent.start", { subagent_id: "child", parent_id: "parent", status: "running", goal: "audit" });
  frame("status.update", { kind: "compacting", text: "compressing" });
  frame("message.complete", { status: "interrupted", text: "" });
  expect(conversation.getProgress()).toMatchObject({ status: undefined, subagents: [{ id: "child", terminal: false, status: "running", parentEnded: true }] });
  frame("tool.generating", { name: "late" });
  expect(conversation.getProgress().status).toBeUndefined();
  frame("subagent.complete", { subagent_id: "child", status: "completed", summary: "child done" });
  frame("subagent.progress", { subagent_id: "child", status: "running" });
  expect(conversation.getProgress().subagents).toEqual([expect.objectContaining({ terminal: true, status: "completed" })]);
});

it("reconciles the roster without replacing frames received while it was requested", async () => {
  const { conversation, request } = setup(); await conversation.open();
  conversation.event({ type: "subagent.start", session_id: "live-1", payload: { subagent_id: "one", goal: "first" } });
  let resolve!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const reading = conversation.refreshProgress();
  conversation.event({ type: "subagent.complete", session_id: "live-1", payload: { subagent_id: "one", status: "failed" } });
  resolve({ subagents: [{ subagent_id: "one", status: "running" }, { subagent_id: "two", status: "running", goal: "second" }], delegations: [] });
  await reading;
  expect(conversation.getProgress().subagents).toEqual(expect.arrayContaining([expect.objectContaining({ id: "one", status: "failed" }), expect.objectContaining({ id: "two", status: "running" })]));
  request.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const stale = conversation.refreshProgress(); await conversation.open("next");
  resolve({ subagents: [{ subagent_id: "old", status: "running" }] }); await stale;
  expect(conversation.getProgress().subagents).toEqual([]);
});

it("does not end a newer turn when refused-submission image cleanup completes late", async () => {
  const beforeSubmit = vi.fn().mockRejectedValueOnce(new Error("read-only")).mockResolvedValue(undefined);
  const { conversation, request, events } = setup(beforeSubmit); await conversation.open();
  const base = request.getMockImplementation()!;
  let detach!: (value: Record<string, unknown>) => void;
  request.mockImplementation(async (method, params) => method === "image.attach_bytes" ? { attached: true, path: "/server/a.png" }
    : method === "image.detach" ? new Promise(resolve => { detach = resolve; }) : base(method, params));
  const old = conversation.submit("refused", undefined, image), rejected = expect(old).rejects.toThrow("read-only");
  await vi.waitFor(() => expect(detach).toBeTypeOf("function"));
  await conversation.interrupt();
  await conversation.submit("next turn");
  const nextRun = conversation.runId;
  expect(nextRun).toBeTruthy();
  detach({ detached: true }); await rejected;
  expect(conversation.runId).toBe(nextRun);
  expect(events).not.toContainEqual(expect.objectContaining({ type: "run.failed", runId: nextRun }));
  expect(request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(1);
});

it("uploads every mixed attachment before exactly one submit and retains every image preview", async () => {
  const { conversation, request, events } = setup(); await conversation.open(); request.mockClear();
  request.mockResolvedValueOnce({ attached: true, path: "/server/a.png" })
    .mockResolvedValueOnce({ attached: true, path: "/server/b.png" })
    .mockResolvedValueOnce({ attached: true, ref_text: "@file:/server/a.txt" })
    .mockResolvedValueOnce({ attached: true, ref_text: "@file:/server/b.txt" });
  await conversation.submit("read all", undefined, [image, { ...image, name: "second.png" }], [{ name: "a.txt", dataUrl: "data:text/plain;base64,YQ==" }, { name: "b.txt", dataUrl: "data:text/plain;base64,Yg==" }]);
  expect(request.mock.calls.map(([method]) => method)).toEqual(["image.attach_bytes", "image.attach_bytes", "file.attach", "file.attach", "prompt.submit"]);
  expect(request).toHaveBeenLastCalledWith("prompt.submit", { session_id: "live-1", text: "@file:/server/a.txt\n\n@file:/server/b.txt\n\nread all" });
  expect(events).toContainEqual(expect.objectContaining({ type: "conversation.delivery", images: [expect.objectContaining({ path: "/server/a.png" }), expect.objectContaining({ path: "/server/b.png" })] }));
});

it("keeps a not-yet-uploaded image preview in the bubble while an earlier image has been attached", async () => {
  const { conversation, request, events } = setup(); await conversation.open(); request.mockClear();
  let releaseSecond!: (value: Record<string, unknown>) => void;
  request.mockResolvedValueOnce({ attached: true, path: "/server/a.png" })
    .mockImplementationOnce(() => new Promise((resolve) => { releaseSecond = resolve; }));
  const submitted = conversation.submit("read both", undefined, [image, { ...image, name: "second.png" }]);
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: "conversation.delivery", images: [
    expect.objectContaining({ path: "/server/a.png" }), expect.objectContaining({ path: "", name: "second.png" }),
  ] })));
  releaseSecond({ attached: true, path: "/server/b.png" });
  await submitted;
});

it.each(["second image", "file", "prompt"])("cleans every staged image when %s is explicitly rejected", async (stage) => {
  const { conversation, request } = setup(); await conversation.open(); request.mockClear();
  request.mockResolvedValueOnce({ attached: true, path: "/server/a.png" });
  if (stage !== "second image") request.mockResolvedValueOnce({ attached: true, path: "/server/b.png" });
  if (stage === "prompt") request.mockResolvedValueOnce({ attached: true, ref_text: "@file:/server/a.txt" });
  request.mockRejectedValueOnce(new GatewayRpcError(4008));
  request.mockImplementation(async (method) => method === "image.detach" ? { detached: true } : { status: "streaming" });
  await expect(conversation.submit("read", undefined, [image, image], { name: "a.txt", path: "C:/a.txt" })).rejects.toThrow();
  expect(request.mock.calls.filter(([method]) => method === "image.detach").map(([, params]) => params)).toEqual(
    (stage === "second image" ? ["/server/a.png"] : ["/server/a.png", "/server/b.png"]).map((path) => ({ session_id: "live-1", path })),
  );
  expect(conversation.busy).toBe(false);
  expect(request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(stage === "prompt" ? 1 : 0);
});

it("tracks completed and resumed assistant files, clearing them with new history or session", async () => {
  const { conversation, request } = setup();
  await conversation.open(); await conversation.submit("write report");
  request.mockImplementationOnce(() => new Promise(() => {}));
  conversation.event({ type: "message.complete", session_id: "live-1", payload: { status: "complete", text: "[report](/server/report.md)" } });
  expect(conversation.hasFile("/server/report.md")).toBe(true);
  expect(conversation.hasFile("/server/not-mentioned.md")).toBe(false);
  request.mockResolvedValueOnce({ messages: [{ role: "assistant", text: "[new](C:/output/new.txt)" }] });
  await conversation.refreshHistory();
  expect(conversation.hasFile("/server/report.md")).toBe(false);
  expect(conversation.hasFile("C:/output/new.txt")).toBe(true);
  await conversation.open("other-session");
  expect(conversation.hasFile("C:/output/new.txt")).toBe(false);
  conversation.detach();
  expect(conversation.hasFile("C:/output/new.txt")).toBe(false);
});

it("preserves Gateway duration seconds for the activity log and seconds-labelled renderer", async () => {
  const { conversation, events } = setup();
  await conversation.open();
  await conversation.submit("run tool");
  conversation.event({ type: "tool.complete", session_id: "live-1", payload: {
    tool_id: "tool-1", name: "terminal", duration_s: 0.1826, result: { output: "ok" },
  } });
  expect(events).toContainEqual(expect.objectContaining({ type: "activity.completed", duration: 0.1826 }));
});

it("does not let the previous turn's late history erase a newer failed submission", async () => {
  const { conversation, request, identity, events } = setup(); await conversation.open(); await conversation.submit("first");
  let history!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise((resolve) => { history = resolve; }));
  conversation.event({ type: "message.complete", session_id: "live-1", payload: { status: "complete", text: "first reply" } });
  const count = events.filter((event) => event.type === "session.history").length;
  identity.mockRejectedValueOnce(new Error("disk busy"));
  const receipt = conversation.startSubmission("restore this");
  await vi.waitFor(() => expect(events).toContainEqual({ type: "conversation.delivery", runId: receipt.runId, status: "failed" }));
  history({ messages: [{ role: "user", text: "first" }] });
  await Promise.resolve(); await Promise.resolve();
  expect(events.filter((event) => event.type === "session.history")).toHaveLength(count);
});

it.each([false, true])("keeps delivery separate from execution with delayed prompt replies (execution evidence=%s)", async (started) => {
  const { conversation, request, events } = setup(); await conversation.open();
  let reject!: (error: Error) => void;
  request.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  const receipt = conversation.startSubmission("hello");
  expect(events.at(-1)).toMatchObject({ type: "conversation.user", runId: receipt.runId, delivery: "sending" });
  await vi.waitFor(() => expect(reject).toBeTypeOf("function"));
  if (started) conversation.event({ type: "message.start", session_id: "live-1", payload: {} });
  reject(new Error("lost reply"));
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject(started
    ? { type: "conversation.delivery", status: "accepted" } : { type: "run.connection-gap" }));
  // Let the rejection handler settle even when message.start already satisfied the assertion.
  await Promise.resolve(); await Promise.resolve();
  expect(conversation.uncertain).toBe(!started);
  expect(events.filter((e) => e.type === "conversation.delivery").map((e) => e.status)).toEqual([started ? "accepted" : "uncertain"]);
  expect(() => conversation.startSubmission("no replay")).toThrow();
  expect(request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(1);
});

it("treats an owner-unconfirmed 4090 as uncertain delivery and never resends or fails it", async () => {
  const { conversation, request, events } = setup(); await conversation.open();
  request.mockImplementationOnce(async () => { throw new GatewayRpcError(4090, undefined, "SESSION_OWNER_UNCONFIRMED"); });
  const receipt = conversation.startSubmission("hello");
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "run.connection-gap", runId: receipt.runId,
    message: "소유자가 메시지 접수를 확인하지 못했어요. 이미 큐에 들어갔을 수 있으니 대화 기록을 먼저 확인해주세요. 자동으로 재전송하지 않았어요." }));
  expect(events).toContainEqual(expect.objectContaining({ type: "conversation.delivery", status: "uncertain" }));
  expect(events.some((event) => event.type === "conversation.delivery" && event.status === "failed")).toBe(false);
  expect(conversation.uncertain).toBe(true);
  expect(request.mock.calls.some(([method]) => method === "image.detach")).toBe(false);
  expect(() => conversation.startSubmission("retry")).toThrow("불확실");
  expect(request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(1);
});

it("keeps a busy-owner 4090 as a definite delivery failure", async () => {
  const { conversation, request, events } = setup(); await conversation.open();
  request.mockImplementationOnce(async () => { throw new GatewayRpcError(4090, "busy", "SESSION_OWNER_BUSY"); });
  conversation.startSubmission("hello");
  await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: "conversation.delivery", status: "failed" })));
  expect(conversation.uncertain).toBe(false);
  expect(events.some((event) => event.type === "run.connection-gap")).toBe(false);
});

it("marks cancelled preparation recoverable and ignores its late completion after a new submission", async () => {
  const { conversation, request, events } = setup(); await conversation.open();
  let prepared!: (text: string) => void;
  const first = conversation.startSubmission("/review", () => new Promise((resolve) => { prepared = resolve; }));
  await vi.waitFor(() => expect(prepared).toBeTypeOf("function"));
  await conversation.interrupt();
  expect(events).toContainEqual({ type: "conversation.delivery", runId: first.runId, status: "failed" });
  const second = conversation.startSubmission("next");
  prepared("must never send");
  await vi.waitFor(() => expect(events).toContainEqual({ type: "conversation.delivery", runId: second.runId, status: "accepted" }));
  expect(request.mock.calls.filter(([method]) => method === "prompt.submit")).toEqual([["prompt.submit", { session_id: "live-1", text: "next" }]]);
});

it.each(['look\n@image:"/server/images/a.png"', 'look\n\n[Image attached at: /server/images/a.png]\n[screenshot]'])("uploads before the same-session prompt and reconciles its thumbnail with canonical refs: %s", async (historyText) => {
  const { conversation, request, events } = setup(); await conversation.open();
  request.mockResolvedValueOnce({ attached: true, path: "/server/images/a.png" });
  await conversation.submit("look", undefined, image);
  expect(request.mock.calls.slice(-2)).toEqual([
    ["image.attach_bytes", { session_id: "live-1", content_base64: image.contentBase64, filename: image.filename }],
    ["prompt.submit", { session_id: "live-1", text: "look" }],
  ]);
  expect(events).toContainEqual(expect.objectContaining({ type: "conversation.user", delivery: "sending", images: [{ path: "", name: image.name, previewUrl: image.previewUrl }] }));
  expect(events).toContainEqual(expect.objectContaining({ type: "conversation.delivery", images: [{ path: "/server/images/a.png", name: image.name, previewUrl: image.previewUrl }] }));
  request.mockResolvedValueOnce({ messages: [{ role: "user", text: historyText }] });
  conversation.event({ type: "message.complete", session_id: "live-1", payload: { status: "complete", text: "done" } });
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "session.history", messages: [{ content: "look", images: [{ previewUrl: image.previewUrl }] }] }));
  expect(JSON.stringify(events)).not.toContain(image.contentBase64);
});

it("reserves image staging against duplicate sends, switching, interruption and steering", async () => {
  const { conversation, request } = setup(); await conversation.open();
  let finish!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const submit = conversation.submit("look", undefined, image);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await expect(conversation.submit("duplicate")).rejects.toThrow();
  await expect(conversation.open("other")).rejects.toThrow();
  await expect(conversation.interrupt()).rejects.toThrow("업로드");
  await expect(conversation.steer("steer")).rejects.toThrow("준비");
  conversation.detach(); finish({ attached: true, path: "/server/a.png" });
  await expect(submit).rejects.toThrow("연결이 바뀌었어");
  expect(request.mock.calls.some(([method]) => method === "prompt.submit")).toBe(false);
});

it("allows retry after explicit upload rejection but blocks unknown upload outcomes without exposing bytes", async () => {
  const { conversation, request, events } = setup(); await conversation.open();
  request.mockRejectedValueOnce(new GatewayRpcError(-32601));
  await expect(conversation.submit("look", undefined, image)).rejects.toThrow("지원하지");
  expect(conversation.busy).toBe(false);
  request.mockRejectedValueOnce(new Error(image.contentBase64));
  await expect(conversation.submit("look", undefined, image)).rejects.toThrow("불확실");
  expect(conversation.uncertain).toBe(true);
  await expect(conversation.submit("next")).rejects.toThrow();
  expect(events.filter((event) => event.type === "conversation.user")).toHaveLength(2);
  expect(events).toContainEqual(expect.objectContaining({ type: "conversation.delivery", status: "failed" }));
  expect(events).toContainEqual(expect.objectContaining({ type: "conversation.delivery", status: "uncertain" }));
  expect(JSON.stringify(events)).not.toContain(image.contentBase64);
});

it.each([true, false])("detaches a rejected prompt's staged image before allowing retry (cleanup=%s)", async (cleanup) => {
  const { conversation, request } = setup(); await conversation.open();
  request.mockResolvedValueOnce({ attached: true, path: "/server/a.png" }).mockRejectedValueOnce(new GatewayRpcError(4008));
  if (cleanup) request.mockResolvedValueOnce({ detached: true, count: 0 });
  else request.mockRejectedValueOnce(new Error("lost cleanup"));
  await expect(conversation.submit("look", undefined, image)).rejects.toThrow();
  expect(request).toHaveBeenLastCalledWith("image.detach", { session_id: "live-1", path: "/server/a.png" });
  expect(conversation.uncertain).toBe(!cleanup);
  expect(conversation.busy).toBe(!cleanup);
});

it("does not detach or retry after a lost prompt response which may already have consumed the image", async () => {
  const { conversation, request } = setup(); await conversation.open();
  request.mockResolvedValueOnce({ attached: true, path: "/server/a.png" }).mockRejectedValueOnce(new Error("lost prompt"));
  await expect(conversation.submit("look", undefined, image)).rejects.toThrow();
  expect(conversation.uncertain).toBe(true);
  expect(request.mock.calls.some(([method]) => method === "image.detach")).toBe(false);
});

it("closes an uncertain upload's old live record before a resume can reuse its queue", async () => {
  const { conversation, request } = setup(); await conversation.open();
  request.mockRejectedValueOnce(new Error("lost upload"));
  await expect(conversation.submit("look", undefined, image)).rejects.toThrow();
  request.mockResolvedValueOnce({ closed: true });
  await conversation.open("stored-1");
  expect(request.mock.calls.slice(-2).map(([method]) => method)).toEqual(["session.close", "session.resume"]);
  expect(conversation.uncertain).toBe(false);
  await conversation.submit("next text");
  expect(request).toHaveBeenLastCalledWith("prompt.submit", { session_id: "live-2", text: "next text" });
});

it("removes echoed multimodal source bytes before tool results can enter activity logs", async () => {
  const { conversation, events } = setup(); await conversation.open(); await conversation.submit("look");
  conversation.event({ type: "tool.complete", session_id: "live-1", payload: { tool_id: "vision", name: "vision_analyze", result: {
    _multimodal: true, text_summary: "red", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,cHJpdmF0ZQ==" } },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "sensitive" } }],
  } } });
  const result = events.at(-1);
  expect(result).toMatchObject({ type: "activity.completed", result: { text_summary: "red" } });
  expect(JSON.stringify(result)).not.toMatch(/cHJpdmF0ZQ|sensitive/);
});

it("prefers tool.complete is_error and parses JSON-string error envelopes for legacy events", async () => {
  const { conversation, events } = setup();
  await conversation.open();
  await conversation.submit("run");

  // Official SessionRelay emits is_error boolean alongside a JSON-encoded result string.
  conversation.event({ type: "tool.complete", session_id: "live-1", payload: {
    tool_id: "denied", name: "terminal", is_error: true,
    result: JSON.stringify({ output: "", exit_code: -1, error: "Command denied", status: "blocked" }),
  } });
  expect(events.at(-1)).toMatchObject({ type: "activity.completed", error: true });

  // Server verdict is_error: false takes precedence over an error field in result.
  conversation.event({ type: "tool.complete", session_id: "live-1", payload: {
    tool_id: "ok", name: "terminal", is_error: false,
    result: { error: "ignored" },
  } });
  expect(events.at(-1)).toMatchObject({ type: "activity.completed", error: false });

  // Legacy events without is_error fall back to inspecting object or JSON-string result.error.
  conversation.event({ type: "tool.complete", session_id: "live-1", payload: {
    tool_id: "legacy-str", name: "terminal",
    result: JSON.stringify({ error: "boom" }),
  } });
  expect(events.at(-1)).toMatchObject({ type: "activity.completed", error: true });
});

it("updates scoped usage ticks without treating them as turns", async () => {
  const { conversation, identity, events } = setup();
  await conversation.open();
  conversation.event({ type: "session.usage", session_id: "other", payload: { usage: { total: 900 } } });
  expect(identity).toHaveBeenCalledTimes(1);
  conversation.event({ type: "session.usage", session_id: "live-1", payload: { usage: { total: 100, context_used: 40, context_max: 200 } } });
  expect(identity).toHaveBeenLastCalledWith(expect.objectContaining({ info: { usage: { total: 100, context_used: 40, context_max: 200 } } }));
  expect(events.some((event) => event.type === "run.started")).toBe(false);
});

it("keeps known usage when a session.usage tick carries only top-level counters", async () => {
  const { conversation, identity } = setup();
  await conversation.open();
  conversation.event({ type: "session.usage", session_id: "live-1", payload: { usage: { context_used: 10, context_max: 100 } } });
  conversation.event({ type: "session.usage", session_id: "live-1", payload: { input_tokens: 5 } });
  expect(identity).toHaveBeenLastCalledWith(expect.objectContaining({ info: { usage: { context_used: 10, context_max: 100 } } }));
});

it("reserves the session while preparing a skill and never renders expanded scaffolding", async () => {
  const { conversation, request, events } = setup();
  await conversation.open();
  let resolve!: (text: string) => void;
  const submit = conversation.submit("/review task", () => new Promise((done) => { resolve = done; }));
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  await expect(conversation.submit("duplicate")).rejects.toThrow();
  await expect(conversation.open()).rejects.toThrow();
  resolve("expanded secret scaffold"); await submit;
  expect(request).toHaveBeenLastCalledWith("prompt.submit", { session_id: "live-1", text: "expanded secret scaffold" });
  expect(events.filter((event) => event.type === "conversation.user")).toEqual([expect.objectContaining({ text: "/review task" })]);
});

it("does not send a prepared skill after detachment or treat preparation failure as uncertain acceptance", async () => {
  const { conversation, request } = setup();
  await conversation.open();
  await expect(conversation.submit("/review", async () => { throw new Error("catalog failed"); })).rejects.toThrow("catalog failed");
  expect(conversation.busy).toBe(false); expect(conversation.uncertain).toBe(false);
  await expect(conversation.submit("/review", async () => { conversation.detach(); return "expanded"; })).rejects.toThrow();
  expect(request.mock.calls.some(([method]) => method === "prompt.submit")).toBe(false);
});

it("cancels a pending skill locally and ignores its late result without cancelling the next turn", async () => {
  const { conversation, request, events } = setup();
  await conversation.open();
  let finish!: (text: string) => void;
  const preparing = conversation.submit("/review", () => new Promise((resolve) => { finish = resolve; }));
  const rejected = expect(preparing).rejects.toThrow("중단");
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await conversation.interrupt();
  expect(events.some((event) => event.type === "run.cancelled")).toBe(true);
  expect(conversation.busy).toBe(false);
  expect(request.mock.calls.some(([method]) => method === "session.interrupt")).toBe(false);
  await conversation.submit("next");
  const nextRunId = conversation.runId;
  finish("cancelled scaffold"); await rejected;
  expect(request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(1);
  expect(request).toHaveBeenLastCalledWith("prompt.submit", { session_id: "live-1", text: "next" });
  expect(conversation.runId).toBe(nextRunId);
});

describe("Gateway conversation contract", () => {
  it("uses runtime IDs for RPCs and server compression successors for retained identity", async () => {
    const { conversation, request, identity, events } = setup();
    await conversation.open("stored-original");
    expect(request).toHaveBeenCalledWith("session.resume", { session_id: "stored-original", profile: "charlotte" });
    expect(request.mock.calls.some(([method]) => method === "session.status")).toBe(false);
    expect(identity).toHaveBeenLastCalledWith(expect.objectContaining({ liveId: "live-2", storedId: "stored-tip", retain: true }), "stored-original");
    expect(events).toContainEqual(expect.objectContaining({ type: "session.history", sessionId: "stored-tip", messages: [expect.objectContaining({ content: "previous" })] }));
    conversation.event({ type: "session.info", session_id: "live-2", payload: { stored_session_id: "next-tip" } });
    expect(identity).toHaveBeenLastCalledWith(expect.objectContaining({ storedId: "next-tip" }), "stored-tip");
    await conversation.submit("follow-up");
    expect(request).toHaveBeenCalledWith("prompt.submit", { session_id: "live-2", text: "follow-up" });
    expect(events.some((e) => e.type === "run.completed")).toBe(false);
  });

  it("does not create a replacement when the stored session is missing", async () => {
    const { conversation, request } = setup();
    request.mockRejectedValueOnce(new GatewayRpcError(4001));
    await expect(conversation.open("missing")).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
    expect(conversation.identity).toBeUndefined();
  });

  it("keeps new empty sessions transient and serializes submissions before acceptance", async () => {
    const { conversation, request, identity, events } = setup();
    await conversation.open();
    expect(identity).toHaveBeenLastCalledWith(expect.objectContaining({ retain: false }), undefined);
    let accept!: (result: Record<string, unknown>) => void;
    request.mockImplementationOnce(() => new Promise((resolve) => { accept = resolve; }));
    const sending = conversation.submit("hello");
    await vi.waitFor(() => expect(accept).toBeTypeOf("function"));
    await expect(conversation.submit("duplicate")).rejects.toThrow();
    const runId = conversation.runId;
    conversation.event({ type: "message.start", session_id: "live-1" });
    conversation.event({ type: "message.delta", session_id: "other-session", payload: { text: "foreign" } });
    conversation.event({ type: "message.delta", session_id: "live-1", payload: { text: "done" } });
    conversation.event({ type: "message.complete", session_id: "live-1", payload: { status: "complete", text: "done" } });
    conversation.event({ type: "message.complete", session_id: "live-1", payload: { status: "complete", text: "duplicate" } });
    accept({ status: "streaming" });
    await sending;
    expect(events.filter((e) => e.type === "run.started")).toHaveLength(1);
    expect(events.filter((e) => e.type === "run.completed")).toEqual([{ type: "run.completed", runId, output: "done" }]);
    expect(events).not.toContainEqual(expect.objectContaining({ text: "foreign" }));
    expect(conversation.runId).toBeUndefined();
  });

  it("does not replay a timed-out submission and reconciles an idle server without claiming completion", async () => {
    const { conversation, request, events } = setup();
    await conversation.open();
    request.mockRejectedValueOnce(new Error("timeout"));
    await expect(conversation.submit("uncertain")).rejects.toThrow("timeout");
    expect(conversation.uncertain).toBe(true);
    await expect(conversation.submit("retry")).rejects.toThrow();
    await conversation.open("stored-1");
    expect(request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(1);
    expect(conversation.busy).toBe(false);
    expect(events.some((e) => e.type === "run.completed")).toBe(false);
  });

  it("restores pending IDs from resume and does not resolve a different session's action", async () => {
    const { conversation, request, events } = setup();
    request.mockResolvedValueOnce({ session_id: "live-2", session_key: "stored-1", messages: [], running: true,
      pending_approval: { request_id: "approve-1", command: "safe command", choices: ["once", "deny"] }, info: {} });
    await conversation.open("stored-1");
    await expect(conversation.respondApproval("wrong", "once")).rejects.toThrow();
    await expect(conversation.respondApproval("approve-1", "always")).rejects.toThrow();
    request.mockResolvedValueOnce({ resolved: true });
    await conversation.respondApproval("approve-1", "deny");
    expect(request).toHaveBeenLastCalledWith("approval.respond", { session_id: "live-2", request_id: "approve-1", choice: "deny", all: false });
    expect(events).toContainEqual(expect.objectContaining({ type: "action.resolved", actionId: "approve-1" }));
    expect(conversation.busy).toBe(true);
  });

  it("keeps rejected approval responses visible and sends clarify with each original question ID", async () => {
    const { conversation, request, events } = setup();
    await conversation.open();
    conversation.event({ type: "approval.request", session_id: "live-1", payload: { request_id: "a", choices: ["deny"] } });
    request.mockResolvedValueOnce({ resolved: false });
    await expect(conversation.respondApproval("a", "deny")).rejects.toThrow();
    expect(events.some((e) => e.type === "action.resolved")).toBe(false);
    conversation.event({ type: "clarify.request", session_id: "live-1", payload: { request_id: "q", questions: [
      { qid: "first", question: "Which?", choices: ["A", "B"] }, { qid: "second", question: "Why?" },
    ] } });
    request.mockResolvedValueOnce({ status: "ok", remaining: ["second"] }).mockResolvedValueOnce({ status: "ok", remaining: [] });
    await conversation.respondClarify("q", { first: "A", second: "because" });
    expect(request).toHaveBeenCalledWith("clarify.respond", { session_id: "live-1", request_id: "q", question_id: "first", answer: "A" });
    expect(request).toHaveBeenLastCalledWith("clarify.respond", { session_id: "live-1", request_id: "q", question_id: "second", answer: "because" });
  });

  it("consumes global approval.cancelled events with empty outer session_id for legacy approvals", async () => {
    const legacy = setup();
    await legacy.conversation.open();
    legacy.conversation.event({ type: "approval.request", session_id: "live-1", payload: { request_id: "leg-cancel", command: "ls", choices: ["once", "deny"] } });
    legacy.conversation.event({
      type: "approval.cancelled",
      session_id: "",
      payload: { session_id: "live-1", stored_session_id: "stored-1", reason: "timeout", cancelled_count: 1, request_ids: ["leg-cancel"] },
    });
    expect(legacy.conversation.getPendingActions()).toEqual([]);
    expect(legacy.events).toContainEqual(expect.objectContaining({ type: "action.resolved", actionId: "leg-cancel", kind: "approval" }));
    // Ignore global cancellation targeting a different session.
    legacy.conversation.event({ type: "approval.request", session_id: "live-1", payload: { request_id: "leg-other", command: "pwd", choices: ["once", "deny"] } });
    legacy.conversation.event({
      type: "approval.cancelled",
      session_id: "",
      payload: { session_id: "other-live", stored_session_id: "other-stored", reason: "timeout", cancelled_count: 1, request_ids: ["leg-other"] },
    });
    expect(legacy.conversation.getPendingActions().map((a) => a.actionId)).toEqual(["leg-other"]);
  });

  it("separates interrupt and steer acknowledgement from terminal effects", async () => {
    const { conversation, request, events } = setup();
    await conversation.open();
    await conversation.submit("hello");
    request.mockResolvedValueOnce({ status: "queued" });
    await conversation.steer("correction");
    expect(conversation.busy).toBe(true);
    request.mockResolvedValueOnce({ status: "interrupted" });
    await conversation.interrupt();
    expect(events.some((e) => e.type === "run.cancelled")).toBe(false);
    conversation.event({ type: "message.complete", session_id: "live-1", payload: { status: "interrupted" } });
    expect(events.filter((e) => e.type === "run.cancelled")).toHaveLength(1);
  });

  it("returns a rejected steer to the caller instead of failing it", async () => {
    const { conversation, request, events } = setup();
    await conversation.open();
    await conversation.submit("hello");
    request.mockResolvedValueOnce({ status: "rejected", text: "correction" });
    await expect(conversation.steer("correction")).resolves.toBe("rejected");
    expect(conversation.busy).toBe(true);
    expect(events.some((e) => e.type === "run.connection-gap")).toBe(false);
    request.mockResolvedValueOnce({ status: "queued" });
    await expect(conversation.steer("again")).resolves.toBe("queued");
    request.mockResolvedValueOnce({ status: "unknown" });
    await expect(conversation.steer("odd")).rejects.toThrow("받아들이지");
  });

  it("ignores history that arrives after a new turn and late events after detach", async () => {
    const { conversation, request, events } = setup();
    await conversation.open();
    let finish!: (value: Record<string, unknown>) => void;
    request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const loading = conversation.refreshHistory();
    await conversation.submit("new");
    const count = events.filter((e) => e.type === "session.history").length;
    finish({ messages: [{ role: "assistant", text: "stale" }] });
    await loading;
    expect(events.filter((e) => e.type === "session.history")).toHaveLength(count);
    conversation.detach();
    const afterDetach = events.length;
    conversation.event({ type: "message.complete", session_id: "live-1", payload: { status: "complete", text: "late" } });
    expect(events).toHaveLength(afterDetach);
  });

  it("does not duplicate resumed streaming text when snapshot and live deltas overlap", async () => {
    const { conversation, request, events } = setup();
    let resume!: (result: Record<string, unknown>) => void;
    request.mockImplementationOnce(() => new Promise((resolve) => { resume = resolve; }));
    const opening = conversation.open("stored-1");
    conversation.event({ type: "message.delta", session_id: "live-2", payload: { text: "안녕 🙂" } });
    resume({ session_id: "live-2", session_key: "stored-1", messages: [], running: true,
      inflight: { user: "hello", assistant: "안녕 🙂", streaming: true }, info: {} });
    await opening;
    conversation.event({ type: "message.delta", session_id: "live-2", payload: { text: " 다음" } });
    expect(events.filter((event) => event.type === "conversation.delta").map((event) => event.text).join("")).toBe("안녕 🙂 다음");
  });

  it("drops re-sent stamped deltas, seals and starts of the same turn (v0.22.7 stream segments)", async () => {
    const { conversation, events } = setup();
    await conversation.open();
    await conversation.submit("hello");
    const send = (type: string, payload: Record<string, unknown>) => conversation.event({ type, session_id: "live-1", payload });
    const turn = { turn_id: "t1" };
    send("message.start", turn);
    send("message.delta", { ...turn, segment: 0, offset: 0, text: "안녕 🙂" });
    send("message.delta", { ...turn, segment: 0, offset: 0, text: "안녕 🙂" }); // 대체된 시도의 재전송
    send("message.delta", { ...turn, segment: 0, offset: 3, text: "🙂 하나" }); // 겹침: 뒷부분만
    send("message.interim", { ...turn, segment: 0, text: "안녕 🙂 하나" });
    send("message.interim", { ...turn, segment: 0, text: "안녕 🙂 하나" }); // 봉인 재전송
    send("message.start", turn); // 같은 턴의 start 재전송
    send("message.delta", { ...turn, segment: 1, offset: 0, text: "둘" });
    send("message.delta", { ...turn, segment: 0, offset: 0, text: "안녕" }); // 봉인된 segment의 늦은 조각
    send("message.complete", { status: "complete", text: "안녕 🙂 하나둘" });
    const deltas = events.filter((event) => event.type === "conversation.delta").map((event) => event.text);
    expect(deltas).toEqual(["안녕 🙂", " 하나", "둘"]);
    expect(events.filter((event) => event.type === "conversation.interim")).toHaveLength(1);
    expect(events.filter((event) => event.type === "run.completed")).toHaveLength(1);
    const started = events.filter((event) => event.type === "run.started").length;
    send("message.start", turn); // 끝난 턴의 start 재생은 새 턴을 열지 않는다
    expect(conversation.busy).toBe(false);
    expect(events.filter((event) => event.type === "run.started")).toHaveLength(started);
  });

  it("keeps unstamped deltas unchanged", async () => {
    const { conversation, events } = setup();
    await conversation.open();
    await conversation.submit("hello");
    for (const text of ["같은", "같은"]) conversation.event({ type: "message.delta", session_id: "live-1", payload: { text } });
    expect(events.filter((event) => event.type === "conversation.delta").map((event) => event.text)).toEqual(["같은", "같은"]);
  });

  it("moves a trimmed resume delta's offset so a later re-send is still dropped", async () => {
    const { conversation, request, events } = setup();
    let resume!: (result: Record<string, unknown>) => void;
    request.mockImplementationOnce(() => new Promise((resolve) => { resume = resolve; }));
    const opening = conversation.open("stored-1");
    conversation.event({ type: "message.delta", session_id: "live-2", payload: { turn_id: "t9", segment: 0, offset: 0, text: "안녕 다음" } });
    resume({ session_id: "live-2", session_key: "stored-1", messages: [], running: true,
      inflight: { user: "hello", assistant: "안녕", streaming: true }, info: {} });
    await opening;
    conversation.event({ type: "message.delta", session_id: "live-2", payload: { turn_id: "t9", segment: 0, offset: 0, text: "안녕 다음" } });
    expect(events.filter((event) => event.type === "conversation.delta").map((event) => event.text).join("")).toBe("안녕 다음");
  });
});

it("adopts official fork IDs and history while reserving the transition and preserving its parent on failure", async () => {
  const { conversation, request, events, identity } = setup();
  await conversation.open();
  const parent = conversation.identity;
  let finish!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const fork = conversation.fork();
  await expect(conversation.fork()).rejects.toThrow("기다려");
  await expect(conversation.submit("during fork")).rejects.toThrow("현재 실행");
  expect(request).toHaveBeenLastCalledWith("session.branch", { session_id: "live-1" });
  finish({ session_id: "live-child", stored_session_id: "stored-child", parent: "stored-1",
    messages: [{ role: "user", text: "seed" }, { role: "assistant", text: "reply" }], info: { model: "gpt-5.6-luna" } });
  await fork;
  expect(conversation.identity).toMatchObject({ liveId: "live-child", storedId: "stored-child", retain: true });
  expect(parent?.storedId).toBe("stored-1");
  expect(events).toContainEqual(expect.objectContaining({ type: "session.history", sessionId: "stored-child", messages: expect.arrayContaining([expect.objectContaining({ content: "seed" })]) }));
  const child = conversation.identity;
  request.mockRejectedValueOnce(new GatewayRpcError(4008));
  await expect(conversation.fork()).rejects.toThrow();
  expect(conversation.identity).toBe(child);
  request.mockResolvedValueOnce({ session_id: "live-failed", stored_session_id: "stored-failed", messages: [], info: {} });
  identity.mockRejectedValueOnce(new Error("disk full"));
  await expect(conversation.fork()).rejects.toThrow("disk full");
  expect(conversation.identity).toBe(child);
  await conversation.submit("child continuation");
  expect(request).toHaveBeenLastCalledWith("prompt.submit", { session_id: "live-child", text: "child continuation" });
  await expect(conversation.fork()).rejects.toThrow("실행 중");
});

it("keeps the parent selected when a Gateway fork reply omits the stored identity", async () => {
  const { conversation, request } = setup();
  await conversation.open();
  const parent = conversation.identity;
  request.mockResolvedValueOnce({ session_id: "new-live-only", title: "branch", parent: "stored-1" });
  await expect(conversation.fork()).rejects.toThrow("목록에서 생성 여부");
  expect(conversation.identity).toBe(parent);
});

it("invalidates a closed runtime ID even if the close reply is lost, and permits an explicit recovery resume", async () => {
  const { conversation, request } = setup(); await conversation.open();
  request.mockRejectedValueOnce(new Error("lost close reply"));
  await expect(conversation.closeForDeletion()).rejects.toThrow("lost close reply");
  expect(conversation.identity).toBeUndefined();
  await expect(conversation.submit("old runtime")).rejects.toThrow("세션에 연결되지");
  await conversation.open("stored-1");
  expect(conversation.identity?.liveId).toBe("live-2");
});

const localFile = { name: "notes.txt", path: "C:/docs/notes.txt" };
const remoteFile = { name: "report.bin", dataUrl: "data:application/octet-stream;base64,AAEC" };

it("stages a local file by path and prepends the returned @file: ref to the prompt", async () => {
  const { conversation, request, events } = setup(); await conversation.open();
  request.mockResolvedValueOnce({ attached: true, name: "notes.txt", path: "/gw/attachments/notes.txt",
    ref_path: "attachments/notes.txt", ref_text: "@file:attachments/notes.txt", uploaded: true });
  await conversation.submit("읽어줘", undefined, undefined, localFile);
  expect(request.mock.calls.slice(-2)).toEqual([
    ["file.attach", { session_id: "live-1", name: "notes.txt", path: "C:/docs/notes.txt" }],
    ["prompt.submit", { session_id: "live-1", text: "@file:attachments/notes.txt\n\n읽어줘" }],
  ]);
  // 라이브 표시는 저장 히스토리와 동일하게 ref + 본문이어야 한다.
  expect(events).toContainEqual(expect.objectContaining({ type: "conversation.delivery", status: "sending", text: "@file:attachments/notes.txt\n\n읽어줘" }));
  expect(events).toContainEqual(expect.objectContaining({ type: "conversation.delivery", status: "accepted" }));
});

it("sends uploaded bytes without a client path for a remote file", async () => {
  const { conversation, request } = setup(); await conversation.open();
  request.mockResolvedValueOnce({ attached: true, name: "report.bin", path: "/gw/attachments/report.bin",
    ref_path: "attachments/report.bin", ref_text: "@file:attachments/report.bin", uploaded: true });
  await conversation.submit("", undefined, undefined, remoteFile);
  expect(request.mock.calls.slice(-2)).toEqual([
    ["file.attach", { session_id: "live-1", name: "report.bin", data_url: remoteFile.dataUrl }],
    ["prompt.submit", { session_id: "live-1", text: "@file:attachments/report.bin" }],
  ]);
});

it("fails a rejected file.attach without submitting the prompt", async () => {
  const { conversation, request, events } = setup(); await conversation.open();
  request.mockRejectedValueOnce(new GatewayRpcError(-32601));
  await expect(conversation.submit("look", undefined, undefined, localFile)).rejects.toThrow("지원하지");
  expect(conversation.busy).toBe(false);
  expect(conversation.uncertain).toBe(false);
  expect(request.mock.calls.some(([method]) => method === "prompt.submit")).toBe(false);
  expect(events).toContainEqual(expect.objectContaining({ type: "conversation.delivery", status: "failed" }));
});

it("blocks retry after an uncertain file.attach without exposing the bytes", async () => {
  const { conversation, request, events } = setup(); await conversation.open();
  request.mockRejectedValueOnce(new Error(`lost ${remoteFile.dataUrl}`));
  await expect(conversation.submit("look", undefined, undefined, remoteFile)).rejects.toThrow("불확실");
  expect(conversation.uncertain).toBe(true);
  await expect(conversation.submit("next")).rejects.toThrow();
  expect(request.mock.calls.some(([method]) => method === "prompt.submit")).toBe(false);
  expect(events).toContainEqual(expect.objectContaining({ type: "conversation.delivery", status: "uncertain" }));
  expect(JSON.stringify(events)).not.toContain(remoteFile.dataUrl);
});

it("does not retry or detach after a rejected prompt following a staged file", async () => {
  const { conversation, request } = setup(); await conversation.open();
  request.mockResolvedValueOnce({ attached: true, ref_text: "@file:attachments/notes.txt" })
    .mockRejectedValueOnce(new GatewayRpcError(4008));
  await expect(conversation.submit("look", undefined, undefined, localFile)).rejects.toThrow();
  expect(conversation.uncertain).toBe(false);
  expect(conversation.busy).toBe(false);
  // file.detach는 없다 — 스테이징된 파일은 서버 attachments/에 남는다.
  expect(request.mock.calls.some(([method]) => /detach/.test(method))).toBe(false);
});

it("hides the stored attached-context block but keeps the @file: ref in history", async () => {
  const { conversation, request, events } = setup(); await conversation.open();
  request.mockResolvedValueOnce({ messages: [{ role: "user", text:
    '@file:attachments/notes.txt\n\n읽어줘\n\n--- Attached Context ---\n\n📄 `attachments/notes.txt` (12 B)\n```\nhello\n```' }] });
  await conversation.refreshHistory();
  expect(events.at(-1)).toMatchObject({ type: "session.history",
    messages: [{ content: "@file:attachments/notes.txt\n\n읽어줘" }] });
});


it("does not clear a new live request when the old approval reply finally arrives", async () => {
  const { conversation, request } = setup(); await conversation.open();
  conversation.event({ type: "approval.request", session_id: "live-1", payload: { request_id: "same", choices: ["deny"] } });
  let reply!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
  const response = conversation.respondApproval("same", "deny");
  const rejected = expect(response).rejects.toThrow("요청이 바뀌었어");
  request.mockResolvedValueOnce({ session_id: "live-next", stored_session_id: "stored-1", messages: [], info: {}, running: true,
    pending_approval: { request_id: "same", choices: ["deny"] } });
  await conversation.open("stored-1");
  reply({ resolved: true }); await rejected;
  expect(conversation.identity?.liveId).toBe("live-next");
  expect(conversation.getPendingActions()).toMatchObject([{ sessionId: "stored-1", actionId: "same", submission: undefined }]);
});

it("stops multi-question clarify after its epoch changes and never resends an uncertain answer", async () => {
  const { conversation, request } = setup(); await conversation.open();
  const payload = { request_id: "q", questions: [{ qid: "one", question: "one" }, { qid: "two", question: "two" }] };
  conversation.event({ type: "clarify.request", session_id: "live-1", payload });
  let reply!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
  const response = conversation.respondClarify("q", { one: "A", two: "B" });
  const rejected = expect(response).rejects.toThrow("요청이 바뀌었어");
  conversation.detach(); reply({ status: "ok" }); await rejected;
  expect(request.mock.calls.filter(([method]) => method === "clarify.respond")).toHaveLength(1);

  const next = setup(); await next.conversation.open();
  next.conversation.event({ type: "clarify.request", session_id: "live-1", payload });
  next.request.mockRejectedValueOnce(new Error("response lost"));
  await expect(next.conversation.respondClarify("q", { one: "A", two: "B" })).rejects.toThrow("response lost");
  expect(next.conversation.getPendingActions()[0].submission).toBe("uncertain");
  await expect(next.conversation.respondClarify("q", { one: "A", two: "B" })).rejects.toThrow("불확실");
  next.conversation.detach();
  expect(next.request.mock.calls.filter(([method]) => method === "clarify.respond")).toHaveLength(1);
});


it("keeps an in-flight request omitted by a same-live resume snapshot uncertain, without replay", async () => {
  const { conversation, request } = setup(); await conversation.open();
  conversation.event({ type: "approval.request", session_id: "live-1", payload: { request_id: "a", choices: ["deny"] } });
  conversation.event({ type: "approval.request", session_id: "live-1", payload: { request_id: "b", choices: ["deny"] } });
  let reply!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
  const response = conversation.respondApproval("b", "deny");
  const rejected = expect(response).rejects.toThrow("요청이 바뀌었어");
  request.mockResolvedValueOnce({ session_id: "live-1", stored_session_id: "stored-1", messages: [], info: {}, running: true,
    pending_approval: { request_id: "a", choices: ["deny"] } });
  await conversation.open("stored-1");
  reply({ resolved: true }); await rejected;
  expect(conversation.getPendingActions().map((action) => [action.actionId, action.submission])).toEqual([["a", undefined], ["b", "uncertain"]]);
  await expect(conversation.respondApproval("b", "deny")).rejects.toThrow("불확실");
  expect(request.mock.calls.filter(([method]) => method === "approval.respond")).toHaveLength(1);
});

it.each(["approval", "clarify"] as const)("reconciles earlier %s requests against a known oldest snapshot without reviving them", async (kind) => {
  const { conversation, request, events } = setup(); await conversation.open();
  const otherKind = kind === "approval" ? "clarify" : "approval";
  const payload = (id: string) => ({ request_id: id, choices: ["deny"], question: `Question ${id}` });
  const respond = (id: string) => kind === "approval"
    ? conversation.respondApproval(id, "deny") : conversation.respondClarify(id, { single: "answer" });
  const responseResult = kind === "approval" ? { resolved: true } : { status: "ok" };
  // Observation order deliberately differs from request ID lexical order.
  conversation.event({ type: `${kind}.request`, session_id: "live-1", payload: payload("z-old") });
  conversation.event({ type: `${otherKind}.request`, session_id: "live-1", payload: payload("z-old") });
  conversation.event({ type: `${kind}.request`, session_id: "live-1", payload: payload("a-oldest") });
  conversation.event({ type: `${kind}.request`, session_id: "live-1", payload: payload("m-later") });
  const background = setup();
  background.request.mockResolvedValueOnce({ session_id: "live-other", stored_session_id: "stored-other", messages: [], info: {} });
  await background.conversation.open();
  background.conversation.event({ type: `${kind}.request`, session_id: "live-other", payload: payload("z-old") });
  const backgroundPending = background.conversation.getPendingActions();

  let reply!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
  const lateResponse = expect(respond("z-old")).rejects.toThrow("요청이 바뀌었어");
  let resume!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise((resolve) => { resume = resolve; }));
  const opening = conversation.open("stored-1");
  conversation.event({ type: `${kind}.request`, session_id: "live-1", payload: payload("z-old") });
  resume({ session_id: "live-1", stored_session_id: "stored-1", messages: [], info: {}, running: true,
    [`pending_${kind}`]: payload("a-oldest") });
  await opening;
  const pending = conversation.getPendingActions();
  expect(pending.map((action) => [action.kind, action.actionId, action.submission])).toEqual([
    [otherKind, "z-old", undefined], [kind, "a-oldest", undefined], [kind, "m-later", undefined],
  ]);
  expect(background.conversation.getPendingActions()).toEqual(backgroundPending);
  expect(request.mock.calls.filter(([method]) => method === `${kind}.respond`)).toHaveLength(1);

  const afterResume = events.length;
  reply(responseResult); await lateResponse;
  conversation.event({ type: `${kind}.request`, session_id: "live-1", payload: payload("z-old") });
  expect(events).toHaveLength(afterResume);
  expect(conversation.getPendingActions()).toEqual(pending);
  await expect(respond("z-old")).rejects.toThrow("대기 요청이 아니에요");
  request.mockResolvedValueOnce(responseResult);
  await respond("a-oldest");
  expect(request).toHaveBeenLastCalledWith(`${kind}.respond`, expect.objectContaining({ session_id: "live-1", request_id: "a-oldest" }));
  expect(conversation.getPendingActions().map((action) => [action.kind, action.actionId])).toEqual([
    [otherKind, "z-old"], [kind, "m-later"],
  ]);
  expect(request.mock.calls.filter(([method]) => method === `${kind}.respond`)).toHaveLength(2);
});

it.each(["approval", "clarify"] as const)("reconciles a buffered oldest %s before applying the resume snapshot", async (kind) => {
  const { conversation, request, events } = setup(); await conversation.open();
  const otherKind = kind === "approval" ? "clarify" : "approval";
  const payload = (id: string) => ({ request_id: id, choices: ["deny"], question: id });
  conversation.event({ type: `${kind}.request`, session_id: "live-1", payload: payload("old") });
  conversation.event({ type: `${otherKind}.request`, session_id: "live-1", payload: payload("other-kind") });
  let resume!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise((resolve) => { resume = resolve; }));
  const opening = conversation.open("stored-1");
  const beforeResume = events.length;
  for (const id of ["old", "z-buffered-old", "a-oldest", "m-later"]) {
    conversation.event({ type: `${kind}.request`, session_id: "live-1", payload: payload(id) });
  }
  conversation.event({ type: `${kind}.request`, session_id: "other-live", payload: payload("foreign") });
  const snapshot = { session_id: "live-1", stored_session_id: "stored-1", messages: [], info: {}, running: true,
    [`pending_${kind}`]: payload("a-oldest") };
  resume(snapshot); await opening;
  const pending = conversation.getPendingActions();
  expect(pending.map((action) => [action.kind, action.actionId])).toEqual([
    [otherKind, "other-kind"], [kind, "a-oldest"], [kind, "m-later"],
  ]);
  expect(pending[1].order).toBeLessThan(pending[2].order);
  expect(events.slice(beforeResume).filter((event) => event.type === "action.required" || event.type === "clarify.required")
    .map((event) => event.actionId)).toEqual(["a-oldest", "m-later"]);
  request.mockResolvedValueOnce(snapshot); await conversation.open("stored-1");
  for (const id of ["old", "z-buffered-old"]) conversation.event({ type: `${kind}.request`, session_id: "live-1", payload: payload(id) });
  expect(conversation.getPendingActions().map((action) => action.actionId)).toEqual(["other-kind", "a-oldest", "m-later"]);
  expect(request.mock.calls.some(([method]) => method.endsWith(".respond"))).toBe(false);
  request.mockResolvedValueOnce(kind === "approval" ? { resolved: true } : { status: "ok" });
  if (kind === "approval") await conversation.respondApproval("a-oldest", "deny");
  else await conversation.respondClarify("a-oldest", { single: "answer" });
  expect(request).toHaveBeenLastCalledWith(`${kind}.respond`, expect.objectContaining({ session_id: "live-1", request_id: "a-oldest" }));
  expect(conversation.getPendingActions().map((action) => action.actionId)).toEqual(["other-kind", "m-later"]);
});

it.each(["approval", "clarify"] as const)("does not infer %s order from another session or events after the snapshot boundary", async (kind) => {
  const { conversation, request, identity } = setup(); await conversation.open();
  const payload = (id: string) => ({ request_id: id, choices: ["deny"], question: id });
  conversation.event({ type: `${kind}.request`, session_id: "live-1", payload: payload("old") });
  let persist!: () => void;
  identity.mockImplementationOnce(() => new Promise<undefined>((resolve) => { persist = () => resolve(undefined); }));
  let resume!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise((resolve) => { resume = resolve; }));
  const opening = conversation.open("stored-1");
  conversation.event({ type: `${kind}.request`, session_id: "other-live", payload: payload("oldest") });
  resume({ session_id: "live-1", stored_session_id: "stored-1", messages: [], info: {}, running: true,
    [`pending_${kind}`]: payload("oldest") });
  await vi.waitFor(() => expect(persist).toBeTypeOf("function"));
  conversation.event({ type: `${kind}.request`, session_id: "live-1", payload: payload("oldest") });
  persist(); await opening;
  expect(conversation.getPendingActions().map((action) => action.actionId)).toEqual(["old", "oldest"]);
});

it.each(["approval", "clarify"] as const)("an idle snapshot expires buffered %s requests but preserves later arrivals", async (kind) => {
  const { conversation, request, identity } = setup(); await conversation.open();
  const payload = (id: string) => ({ request_id: id, choices: ["deny"], question: id });
  let persist!: () => void;
  identity.mockImplementationOnce(() => new Promise<undefined>((resolve) => { persist = () => resolve(undefined); }));
  let resume!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise((resolve) => { resume = resolve; }));
  const opening = conversation.open("stored-1");
  conversation.event({ type: `${kind}.request`, session_id: "live-1", payload: payload("before-snapshot") });
  resume({ session_id: "live-1", stored_session_id: "stored-1", messages: [], info: {}, running: false,
    pending_approval: null, pending_clarify: null });
  await vi.waitFor(() => expect(persist).toBeTypeOf("function"));
  conversation.event({ type: `${kind}.request`, session_id: "live-1", payload: payload("after-snapshot") });
  persist(); await opening;
  conversation.event({ type: `${kind}.request`, session_id: "live-1", payload: payload("before-snapshot") });
  expect(conversation.getPendingActions().map((action) => action.actionId)).toEqual(["after-snapshot"]);
});

it.each(["approval", "clarify"] as const)("preserves observed %s requests when the snapshot oldest has not been observed", async (kind) => {
  const { conversation, request } = setup(); await conversation.open();
  const payload = (id: string) => ({ request_id: id, choices: ["deny"], question: id });
  for (const id of ["z-old", "a-oldest", "m-later"]) {
    conversation.event({ type: `${kind}.request`, session_id: "live-1", payload: payload(id) });
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    request.mockResolvedValueOnce({ session_id: "live-1", stored_session_id: "stored-1", messages: [], info: {},
      [`pending_${kind}`]: payload("unobserved") });
    await conversation.open("stored-1");
    expect(conversation.getPendingActions().map((action) => action.actionId)).toEqual(["z-old", "a-oldest", "m-later", "unobserved"]);
  }
  expect(request.mock.calls.some(([method]) => method.endsWith(".respond"))).toBe(false);
});

it.each([
  { name: "omitted state fields", snapshot: {}, cleared: false },
  { name: "omitted approval", snapshot: { running: false, pending_clarify: null }, cleared: false },
  { name: "omitted clarify", snapshot: { running: false, pending_approval: null }, cleared: false },
  { name: "explicit idle", snapshot: { running: false, pending_approval: null, pending_clarify: null }, cleared: true },
  { name: "active run", snapshot: { running: true, pending_approval: null, pending_clarify: null }, cleared: false },
  { name: "active info", snapshot: { running: false, info: { running: true }, pending_approval: null, pending_clarify: null }, cleared: false },
  { name: "active stream", snapshot: { running: false, inflight: { streaming: true }, pending_approval: null, pending_clarify: null }, cleared: false },
])("clears all same-live requests only on confirmed idle: $name", async ({ snapshot, cleared }) => {
  const { conversation, request } = setup(); await conversation.open();
  const payload = { request_id: "same", choices: ["deny"], question: "question" };
  for (const kind of ["approval", "clarify"] as const) conversation.event({ type: `${kind}.request`, session_id: "live-1", payload });
  request.mockResolvedValueOnce({ session_id: "live-1", stored_session_id: "stored-1", messages: [], info: {}, ...snapshot });
  await conversation.open("stored-1");
  for (const kind of ["approval", "clarify"] as const) conversation.event({ type: `${kind}.request`, session_id: "live-1", payload });
  expect(conversation.getPendingActions().map((action) => action.kind)).toEqual(cleared ? [] : ["approval", "clarify"]);
  expect(conversation.busy).toBe(!cleared);
  expect(request.mock.calls.some(([method]) => method.endsWith(".respond"))).toBe(false);
});

it("v0.22.5 settles a status-less owner relay completion without failing it, then rereads history", async () => {
  // 공식 relay(owner_forward._Relay)는 소유자를 놓치면 {text: ""}만 보낸다. 공식 Desktop은 status "error"만 실패로 본다.
  const { conversation, request, events } = setup(); await conversation.open();
  request.mockImplementation(async (method) => method === "prompt.submit" ? { status: "queued", forwarded: true }
    : method === "session.history" ? { messages: [{ role: "user", text: "queued" }, { role: "assistant", text: "Gateway shutting down" }] } : { status: "streaming" });
  await conversation.submit("queued");
  const runId = events.find(event => event.type === "run.started")?.runId;
  conversation.event({ type: "message.complete", session_id: "live-1", payload: { text: "" } });
  expect(events.some(event => event.type === "run.failed")).toBe(false);
  expect(events).toContainEqual(expect.objectContaining({ type: "run.completed", runId, output: "" }));
  expect(conversation.busy).toBe(false);
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith("session.history", expect.anything()));
  await vi.waitFor(() => expect(conversation.getDisplay()?.messages.at(-1)).toMatchObject({ role: "assistant", text: "Gateway shutting down" }));
});

it("keeps a finished run bound to its stored user row after the history reread", async () => {
  // 공식 message.complete의 persisted_turn이 실행과 저장된 사용자 행을 잇는다(Desktop bindReceiptUserRows).
  const { conversation, request, events } = setup(); await conversation.open();
  request.mockImplementation(async (method) => method === "session.history"
    ? { messages: [{ role: "user", text: "older", row_id: 3 }, { role: "user", text: "ask", row_id: 7 }, { role: "assistant", text: "done", row_id: 8 }] }
    : { status: "streaming" });
  await conversation.submit("ask");
  const runId = events.find(event => event.type === "run.started")?.runId;
  conversation.event({ type: "message.complete", session_id: "live-1",
    payload: { text: "done", status: "complete", persisted_turn: { user_row_ids: [7], final_assistant_row_id: 8, complete: true } } });
  await vi.waitFor(() => expect(conversation.getDisplay()?.messages.find(message => message.rowId === 7)).toMatchObject({ role: "user", runId }));
  expect(conversation.getDisplay()?.messages.find(message => message.rowId === 3)?.runId).toBeUndefined();
  const history = events.filter(event => event.type === "session.history").at(-1);
  expect(history && "messages" in history ? history.messages.find(message => message.row_id === 7) : undefined).toMatchObject({ appRunId: runId });
});

it("moves saved run bindings with the official survivor map when the last reply is regenerated", async () => {
  const { conversation, events, state } = rewriteSetup(); await conversation.open();
  await conversation.submit("first");
  const first = events.find(event => event.type === "run.started")?.runId;
  conversation.event({ type: "message.complete", session_id: "live-1", payload: { text: "first answer", status: "complete", persisted_turn: { user_row_ids: [10] } } });
  await vi.waitFor(() => expect(conversation.getDisplay()?.messages.find(message => message.rowId === 10)).toMatchObject({ runId: first }));
  const prepared = await conversation.prepareLastReply(20);
  await conversation.regenerateLastReply(prepared);
  // 서버가 survivor 10을 40으로 바꿨다. 같은 실행 요약이 바뀐 행에 남아야 한다.
  expect(conversation.getDisplay()?.messages.find(message => message.rowId === 40)).toMatchObject({ text: "first", runId: first });
  state.history = [{ role: "user", row_id: 40, text: "first" }, { role: "assistant", row_id: 41, text: "first answer" }, { role: "user", row_id: 50, text: "last question" }];
  conversation.event({ type: "message.complete", session_id: "live-1", payload: { text: "new answer", status: "complete" } });
  await vi.waitFor(() => expect(conversation.getDisplay()?.messages.find(message => message.rowId === 50)).toBeDefined());
  expect(conversation.getDisplay()?.messages.find(message => message.rowId === 40)).toMatchObject({ runId: first });
});

it("rereads history with the moved bindings when the regenerated run finished before its receipt", async () => {
  const { conversation, request, events, state } = rewriteSetup(); await conversation.open();
  await conversation.submit("first");
  const first = events.find(event => event.type === "run.started")?.runId;
  conversation.event({ type: "message.complete", session_id: "live-1", payload: { text: "first answer", status: "complete", persisted_turn: { user_row_ids: [10] } } });
  await vi.waitFor(() => expect(conversation.getDisplay()?.messages.find(message => message.rowId === 10)).toMatchObject({ runId: first }));
  const prepared = await conversation.prepareLastReply(20), base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (method === "prompt.submit") {
      // 접수 응답보다 완료와 기록 재조회가 먼저 끝나는 경우.
      state.history = [{ role: "user", row_id: 40, text: "first" }, { role: "assistant", row_id: 41, text: "first answer" }, { role: "user", row_id: 50, text: "last question" }];
      conversation.event({ type: "message.start", session_id: "live-1" });
      conversation.event({ type: "message.complete", session_id: "live-1", payload: { text: "new answer", status: "complete" } });
      await vi.waitFor(() => expect(conversation.getDisplay()?.messages.find(message => message.rowId === 50)).toBeDefined());
      expect(conversation.getDisplay()?.messages.find(message => message.rowId === 40)?.runId).toBeUndefined();
    }
    return base(method, params);
  });
  await conversation.regenerateLastReply(prepared);
  await vi.waitFor(() => expect(conversation.getDisplay()?.messages.find(message => message.rowId === 40)).toMatchObject({ runId: first }));
});

it("shows a queued receipt as waiting until the owner's turn actually starts", async () => {
  // v0.22.5: 소유자 FIFO에 넘어간 메시지는 {status: "queued", forwarded: true}로 접수되고, 소유자 턴이 끝난 뒤 시작한다.
  const { conversation, request, events } = setup(); await conversation.open();
  request.mockImplementation(async (method) => method === "prompt.submit" ? { status: "queued", admission_id: "a1", forwarded: true } : { status: "streaming" });
  await conversation.submit("queued text");
  const runId = events.find(event => event.type === "run.started")?.runId;
  expect(events.filter(event => event.type === "conversation.delivery").map(event => "status" in event ? event.status : undefined)).toEqual(["queued"]);
  expect(conversation.getDisplay()?.messages.find(message => message.role === "user")).toMatchObject({ runId, delivery: "queued" });
  conversation.event({ type: "message.start", session_id: "live-1" });
  expect(conversation.getDisplay()?.messages.find(message => message.role === "user")).toMatchObject({ runId, delivery: "accepted" });
});

it("v1.0.6 surfaces unsaved reply warnings in progress notices without overwriting the reply via history reread", async () => {
  const { conversation, request, events } = setup();
  await conversation.open();
  const initialHistoryCalls = request.mock.calls.filter(([method]) => method === "session.history").length;
  await conversation.submit("save check");
  conversation.event({ type: "message.delta", session_id: "live-1", payload: { text: "미저장 답변" } });
  conversation.event({
    type: "message.complete",
    session_id: "live-1",
    payload: { status: "complete", text: "미저장 답변", unsaved: "disk", warning: "Disk full" },
  });
  expect(events).toContainEqual(expect.objectContaining({ type: "run.completed", output: "미저장 답변" }));
  expect(events).toContainEqual({ type: "diagnostic", message: "Disk full" });
  expect(conversation.getProgress().notices).toContainEqual({ id: "turn-unsaved", text: "Disk full", level: "warn" });
  expect(request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(initialHistoryCalls);
  expect(conversation.getDisplay()?.messages.at(-1)).toMatchObject({ role: "assistant", text: "미저장 답변" });

  // Explicit history refresh clears the unsaved notice once server history replaces the screen.
  await conversation.refreshHistory();
  expect(conversation.getProgress().notices.some((notice) => notice.id === "turn-unsaved")).toBe(false);
});

it("v1.0.6 uses a default unsaved warning when warning text is absent", async () => {
  const { conversation, request, events } = setup();
  await conversation.open();
  const initialHistoryCalls = request.mock.calls.filter(([method]) => method === "session.history").length;
  await conversation.submit("unsaved default");
  conversation.event({
    type: "message.complete",
    session_id: "live-1",
    payload: { status: "complete", text: "임시 답변", unsaved: "disk" },
  });
  expect(events).toContainEqual({
    type: "diagnostic",
    message: "이 답변이 서버 세션 저장소에 저장되지 않았어요. 다시 연결하거나 대화를 다시 열면 남지 않을 수 있어요.",
  });
  expect(conversation.getProgress().notices).toContainEqual({
    id: "turn-unsaved",
    text: "이 답변이 서버 세션 저장소에 저장되지 않았어요. 다시 연결하거나 대화를 다시 열면 남지 않을 수 있어요.",
    level: "warn",
  });
  expect(request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(initialHistoryCalls);
});

it("v1.0.6 preserves warning-only notices across immediate history reread and clears them on the next turn", async () => {
  const { conversation, request, events } = setup();
  await conversation.open();
  const initialHistoryCalls = request.mock.calls.filter(([method]) => method === "session.history").length;
  await conversation.submit("warn check");
  conversation.event({
    type: "message.complete",
    session_id: "live-1",
    payload: { status: "complete", text: "저장된 답변", warning: "주의가 필요해" },
  });
  expect(events).toContainEqual({ type: "diagnostic", message: "주의가 필요해" });
  expect(conversation.getProgress().notices).toContainEqual({ id: "turn-warning", text: "주의가 필요해", level: "warn" });
  await vi.waitFor(() => expect(request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(initialHistoryCalls + 1));
  expect(conversation.getProgress().notices).toContainEqual({ id: "turn-warning", text: "주의가 필요해", level: "warn" });

  await conversation.submit("next turn");
  expect(conversation.getProgress().notices.some((notice) => notice.id === "turn-warning")).toBe(false);
});

it("v1.0.6 keeps unsaved reply and notice across deferred compression settlement", async () => {
  const { conversation, request } = setup();
  await conversation.open();
  const base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => method === "session.compress"
    ? { status: "pending" } : base(method, params));
  await conversation.compressSession("");
  const historyCallsBeforeTurn = request.mock.calls.filter(([method]) => method === "session.history").length;

  conversation.event({ type: "message.start", session_id: "live-1" });
  conversation.event({ type: "status.update", session_id: "live-1", payload: { kind: "compressing", text: "working" } });
  conversation.event({ type: "status.update", session_id: "live-1", payload: { kind: "compacted", text: "compacted" } });
  expect(conversation.getProgress().compression?.phase).toBe("pending");

  conversation.event({ type: "message.delta", session_id: "live-1", payload: { text: "미저장 압축 답변" } });
  conversation.event({
    type: "message.complete",
    session_id: "live-1",
    payload: { status: "complete", text: "미저장 압축 답변", unsaved: "disk", warning: "Disk full" },
  });

  expect(request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(historyCallsBeforeTurn);
  expect(conversation.getProgress().notices).toContainEqual({ id: "turn-unsaved", text: "Disk full", level: "warn" });
  expect(conversation.getProgress().compression?.phase).toBe("unknown");
  expect(conversation.uncertain).toBe(true);
  expect(conversation.getDisplay()?.messages.at(-1)).toMatchObject({ role: "assistant", text: "미저장 압축 답변" });

  // A subsequent session.info event re-entering settleDeferredCompression must also preserve the unsaved reply.
  conversation.event({ type: "session.info", session_id: "live-1", payload: { stored_session_id: "stored-1" } });
  expect(request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(historyCallsBeforeTurn);
  expect(conversation.getProgress().notices).toContainEqual({ id: "turn-unsaved", text: "Disk full", level: "warn" });
  expect(conversation.getDisplay()?.messages.at(-1)).toMatchObject({ role: "assistant", text: "미저장 압축 답변" });
});

it("v1.0.6 keeps unsaved reply and notice across synchronous compression receipt", async () => {
  const { conversation, request } = setup();
  await conversation.open();
  const base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (method === "session.compress") {
      conversation.event({ type: "message.start", session_id: "live-1" });
      conversation.event({ type: "message.delta", session_id: "live-1", payload: { text: "미저장 동기 압축 답변" } });
      conversation.event({
        type: "message.complete",
        session_id: "live-1",
        payload: { status: "complete", text: "미저장 동기 압축 답변", unsaved: "disk", warning: "Disk full" },
      });
      return {
        status: "compressed",
        messages: [{ role: "assistant", text: "stale compressed" }],
        summary: { headline: "압축 완료" },
      };
    }
    return base(method, params);
  });

  const historyCallsBeforeCompression = request.mock.calls.filter(([method]) => method === "session.history").length;
  await conversation.compressSession("");

  expect(request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(historyCallsBeforeCompression);
  expect(conversation.getProgress().notices).toContainEqual({ id: "turn-unsaved", text: "Disk full", level: "warn" });
  expect(conversation.getProgress().compression?.phase).toBe("completed");
  expect(compressionIsBusy(conversation.getProgress())).toBe(false);
  expect(conversation.busy).toBe(false);
  expect(conversation.getDisplay()?.messages.at(-1)).toMatchObject({ role: "assistant", text: "미저장 동기 압축 답변" });
});

it("v1.0.6 keeps unsaved reply and notice when synchronous compression fails with 5xxx", async () => {
  const { conversation, request } = setup();
  await conversation.open();
  const base = request.getMockImplementation()!;
  request.mockImplementation(async (method, params) => {
    if (method === "session.compress") {
      conversation.event({ type: "message.start", session_id: "live-1" });
      conversation.event({ type: "message.delta", session_id: "live-1", payload: { text: "미저장 5xxx 압축 답변" } });
      conversation.event({
        type: "message.complete",
        session_id: "live-1",
        payload: { status: "complete", text: "미저장 5xxx 압축 답변", unsaved: "disk", warning: "Disk full" },
      });
      throw new GatewayRpcError(5000, "compression failed");
    }
    return base(method, params);
  });

  const historyCallsBeforeCompression = request.mock.calls.filter(([method]) => method === "session.history").length;
  await expect(conversation.compressSession("")).rejects.toThrow("서버가 압축 실패를 보고했어");
  await Promise.resolve();

  expect(request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(historyCallsBeforeCompression);
  expect(conversation.getProgress().notices).toContainEqual({ id: "turn-unsaved", text: "Disk full", level: "warn" });
  expect(conversation.getProgress().compression?.phase).toBe("failed");
  expect(conversation.getDisplay()?.messages.at(-1)).toMatchObject({ role: "assistant", text: "미저장 5xxx 압축 답변" });
});

it("v1.0.6 preserves unsaved reply when regeneration completes before its submit receipt", async () => {
  const { conversation, request, state } = rewriteSetup();
  await conversation.open();
  await conversation.refreshHistory();
  const prepared = await conversation.prepareLastReply(20);
  const base = request.getMockImplementation()!;
  let historyCallsAtSubmit = 0;
  request.mockImplementation(async (method, params) => {
    if (method === "prompt.submit") {
      historyCallsAtSubmit = request.mock.calls.filter(([called]) => called === "session.history").length;
      state.history = [
        ...state.history.slice(0, 2),
        { role: "user", row_id: 50, text: "last question" },
        { role: "assistant", row_id: 51, text: "stale server history" },
      ];
      conversation.event({ type: "message.start", session_id: "live-1" });
      conversation.event({
        type: "message.complete",
        session_id: "live-1",
        payload: { status: "complete", text: "미저장 재생성 답변", unsaved: "disk", warning: "Disk full" },
      });
    }
    return base(method, params);
  });

  await conversation.regenerateLastReply(prepared);
  await Promise.resolve();

  expect(historyCallsAtSubmit).toBeGreaterThan(0);
  expect(request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(historyCallsAtSubmit);
  expect(conversation.getProgress().notices).toContainEqual({ id: "turn-unsaved", text: "Disk full", level: "warn" });
  expect(conversation.getDisplay()?.messages.at(-1)).toMatchObject({ role: "assistant", text: "미저장 재생성 답변" });
});


describe("canonical conversation wire", () => {
  function canonicalSetup(status = "started") {
    const fences = new CanonicalFenceStore();
    const ensure = vi.fn(async () => undefined);
    const events: HarnessEvent[] = [];
    const request = vi.fn(async (method: string, _params?: Record<string, unknown>): Promise<Record<string, unknown>> => {
      if (method === "session.create" || method === "session.resume") return { session_id: "s1", messages: [], info: {}, revision: 2, execution_generation: 4, subscription_id: "sub1" };
      if (method === "image.attach_bytes") return { attached: true, path: "/img.png" };
      if (method === "session.detach") return { detached: true };
      if (method === "session.steer") return { status: "queued" };
      if (method === "prompt.submit") return { status };
      return {};
    });
    const conversation = new GatewayConversation(request as GatewayRequest, event => events.push(event), async () => undefined,
      "profile", undefined, undefined, undefined, undefined, undefined, { wireMode: () => "canonical", fences, ensureExplicitAttachments: ensure });
    return { conversation, request, fences, ensure, events };
  }

  it("restores snapshot prompts, filters old events, and settles later prompts", async () => {
    const f = canonicalSetup();
    f.request.mockResolvedValueOnce({ session_id: "s1", messages: [], execution_generation: 4, replay_epoch: "e", last_sequence: 10,
      prompts: [{ kind: "approval", prompt_id: "a", execution_generation: 4, command: "ls", choices: ["once", "deny"] },
        { kind: "clarify", prompt_id: "q", execution_generation: 4, question: "왜?" }] });
    await f.conversation.open();
    expect(f.conversation.getPendingActions().map(a => a.actionId)).toEqual(["a", "q"]);
    const send = (type: string, seq: number, payload: Record<string, unknown>) => f.conversation.event(
      { type, session_id: "s1", replay_epoch: "e", seq, execution_generation: 4, payload } as never);
    send("approval.request", 9, { prompt_id: "old", execution_generation: 4, command: "ls", choices: ["once"] });
    send("approval.settled", 10, { prompt_id: "a", execution_generation: 4 });
    expect(f.conversation.getPendingActions().map(a => a.actionId)).toEqual(["a", "q"]);
    send("approval.request", 11, { prompt_id: "new", execution_generation: 4, command: "ls", choices: ["once"] });
    send("approval.settled", 12, { prompt_id: "a", execution_generation: 4 });
    send("approval.settled", 14, { prompt_id: "late", execution_generation: 4 });
    send("approval.request", 13, { prompt_id: "late", execution_generation: 4, command: "ls", choices: ["once"] });
    expect(f.conversation.getPendingActions().map(a => a.actionId)).toEqual(["q", "new"]);
    expect(f.events).toContainEqual(expect.objectContaining({ type: "action.resolved", actionId: "a" }));
  });

  it("reconciles buffered settled and request frames against the snapshot cursor", async () => {
    const f = canonicalSetup();
    let resume!: (value: Record<string, unknown>) => void;
    f.request.mockImplementationOnce(() => new Promise(done => { resume = done; }));
    const opening = f.conversation.open("s1");
    const send = (type: string, seq: number, payload: Record<string, unknown>) => f.conversation.event(
      { type, session_id: "s1", replay_epoch: "e", seq, execution_generation: 4, payload } as never);
    send("approval.request", 8, { prompt_id: "ended", execution_generation: 4, command: "ls", choices: ["once"] });
    send("approval.settled", 9, { prompt_id: "ended", execution_generation: 4 });
    send("approval.request", 11, { prompt_id: "new", execution_generation: 4, command: "ls", choices: ["once"] });
    resume({ session_id: "s1", messages: [], execution_generation: 4, replay_epoch: "e", last_sequence: 10, prompts: [] });
    await opening;
    expect(f.conversation.getPendingActions().map(a => a.actionId)).toEqual(["new"]);
  });

  it("sends canonical responses and retains a card until the RPC succeeds", async () => {
    const f = canonicalSetup();
    f.request.mockResolvedValueOnce({ session_id: "s1", messages: [], execution_generation: 4, prompts: [
      { kind: "approval", prompt_id: "a", execution_generation: 4, command: "ls", choices: ["once"] },
      { kind: "clarify", prompt_id: "q", execution_generation: 4, question: "왜?" }] });
    await f.conversation.open();
    let resolve!: (value: Record<string, unknown>) => void;
    f.request.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const sending = f.conversation.respondApproval("a", "once");
    expect(f.conversation.getPendingActions().find(a => a.actionId === "a")?.submission).toBe("sending");
    expect(f.request).toHaveBeenLastCalledWith("approval.respond", { session_id: "s1", execution_generation: 4, prompt_id: "a", choice: "once", profile: "profile" });
    resolve({ status: "resolved" }); await sending;
    await f.conversation.respondClarify("q", { q: "답" });
    expect(f.request).toHaveBeenLastCalledWith("clarify.respond", { session_id: "s1", execution_generation: 4, prompt_id: "q", answer: "답", profile: "profile" });
    expect(f.conversation.getPendingActions()).toEqual([]);
  });

  it("adopts a refusal fence and removes an expired canonical prompt", async () => {
    const f = canonicalSetup();
    f.request.mockResolvedValueOnce({ session_id: "s1", messages: [], execution_generation: 4, prompts: [
      { kind: "approval", prompt_id: "a", execution_generation: 4, command: "ls", choices: ["once"] }] });
    await f.conversation.open();
    f.request.mockRejectedValueOnce(new GatewayRpcError(4001, "refused", undefined, { reason: "stale_generation", revision: 8, execution_generation: 5 }));
    await expect(f.conversation.respondApproval("a", "once")).rejects.toThrow("stale_generation");
    expect(f.conversation.getPendingActions()).toEqual([]);
    expect(f.fences.get("profile", "s1")).toMatchObject({ revision: 8, executionGeneration: 5 });
  });

  it("drops a canonical approval card on stale_epoch refusal with restart message", async () => {
    const f = canonicalSetup();
    f.request.mockResolvedValueOnce({ session_id: "s1", messages: [], execution_generation: 4, prompts: [
      { kind: "approval", prompt_id: "a", execution_generation: 4, command: "ls", choices: ["once"] }] });
    await f.conversation.open();
    f.request.mockRejectedValueOnce(new GatewayRpcError(4001, "refused", undefined, { reason: "stale_epoch" }));
    await expect(f.conversation.respondApproval("a", "once")).rejects.toThrow("서버가 다시 시작되어 이전 승인 요청이 만료됐어요. 현재 세션 상태를 확인해주세요.");
    expect(f.conversation.getPendingActions()).toEqual([]);
    expect(f.events.some((event) => event.type === "action.resolved" && event.actionId === "a" && event.kind === "approval")).toBe(true);
  });

  it("does not resend an uncertain canonical response", async () => {
    const f = canonicalSetup();
    f.request.mockResolvedValueOnce({ session_id: "s1", messages: [], execution_generation: 4, prompts: [
      { kind: "approval", prompt_id: "a", execution_generation: 4, command: "ls", choices: ["once"] }] });
    await f.conversation.open();
    f.request.mockRejectedValueOnce(new Error("timeout"));
    await expect(f.conversation.respondApproval("a", "once")).rejects.toThrow("timeout");
    await expect(f.conversation.respondApproval("a", "once")).rejects.toThrow("불확실");
    expect(f.request.mock.calls.filter(([method]) => method === "approval.respond")).toHaveLength(1);
  });

  it("routes server requests and canonical prompts independently", async () => {
    const f = canonicalSetup();
    const answer = vi.fn(async () => undefined);
    const conversation = new GatewayConversation(f.request as GatewayRequest, () => undefined, async () => undefined,
      "profile", undefined, undefined, undefined, answer, undefined,
      { wireMode: () => "canonical", fences: f.fences, ensureExplicitAttachments: f.ensure });
    f.request.mockResolvedValueOnce({ session_id: "s1", messages: [], execution_generation: 4,
      prompts: [{ kind: "approval", prompt_id: "canonical", execution_generation: 4, command: "ls", choices: ["once"] }],
      open_requests: [{ id: "wire", method: "approval", params: { session_id: "s1", request_id: "server", command: "pwd", choices: ["once"] } }] });
    await conversation.open();
    expect(conversation.getPendingActions().map(a => a.actionId).sort()).toEqual(["canonical", "server"]);
    await conversation.respondApproval("server", "once");
    await conversation.respondApproval("canonical", "once");
    expect(answer).toHaveBeenCalledWith("wire", "s1", { choice: "once", all: false });
    expect(f.request).toHaveBeenCalledWith("approval.respond", { session_id: "s1", execution_generation: 4, prompt_id: "canonical", choice: "once", profile: "profile" });
  });

  it("consumes global approval.cancelled events with empty outer session_id for server-request approvals", async () => {
    const f = canonicalSetup();
    const answer = vi.fn(async () => undefined);
    const conversation = new GatewayConversation(f.request as GatewayRequest, (e) => f.events.push(e), async () => undefined,
      "profile", undefined, undefined, undefined, answer, undefined,
      { wireMode: () => "canonical", fences: f.fences, ensureExplicitAttachments: f.ensure });
    f.request.mockResolvedValueOnce({
      session_id: "s1", stored_session_id: "s1", messages: [], execution_generation: 4,
      open_requests: [
        { id: "srq-cancel", method: "approval", params: { session_id: "s1", request_id: "req-srq", command: "ls", choices: ["once", "deny"] } },
      ],
    });
    await conversation.open("s1");
    conversation.event({ type: "approval.request", session_id: "s1", serverRequestId: "srq-keep", payload: { request_id: "req-keep", command: "pwd", choices: ["once", "deny"] } });
    // Global v1.1.2 broadcast carries empty outer session_id and actual session IDs inside payload.
    conversation.event({
      type: "approval.cancelled",
      session_id: "",
      payload: { session_id: "s1", stored_session_id: "s1", reason: "timeout", cancelled_count: 1, request_ids: ["req-srq"] },
    });
    expect(conversation.getPendingActions().map((a) => a.actionId)).toEqual(["req-keep"]);
    expect(f.events).toContainEqual(expect.objectContaining({ type: "action.resolved", actionId: "req-srq", kind: "approval" }));
    // Cancelled server request must not re-open even if replayed.
    conversation.event({ type: "approval.request", session_id: "s1", serverRequestId: "srq-cancel", payload: { request_id: "req-srq", command: "ls", choices: ["once", "deny"] } });
    expect(conversation.getPendingActions().map((a) => a.actionId)).toEqual(["req-keep"]);
  });

  it("handles batched schedule approval cards with validated include and omits include on deny", async () => {
    const f = canonicalSetup();
    f.request.mockResolvedValueOnce({
      session_id: "s1",
      messages: [],
      execution_generation: 4,
      prompts: [
        {
          kind: "approval",
          approval_kind: "schedule",
          prompt_id: "sched-1",
          execution_generation: 4,
          command: "",
          description: "예약 작업을 만들까요?",
          why: "자동 제안",
          optional: true,
          jobs: [
            { index: 1, name: "아침 요약", summary: "매일 09:00" },
            { index: 3, name: "저녁 점검", summary: "매일 21:00" },
          ],
          choices: ["once", "session", "deny"],
        },
        {
          kind: "approval",
          approval_kind: "schedule",
          prompt_id: "sched-2",
          execution_generation: 4,
          command: "",
          jobs: [{ index: 1, name: "주간 점검", summary: "월요일 10:00" }],
          choices: ["once", "deny"],
        },
      ],
    });
    await f.conversation.open();
    expect(f.conversation.getPendingActions().find(a => a.actionId === "sched-1")).toMatchObject({
      approvalKind: "schedule",
      description: "예약 작업을 만들까요?",
      why: "자동 제안",
      optional: true,
      jobs: [{ index: 1, name: "아침 요약", summary: "매일 09:00" }, { index: 3, name: "저녁 점검", summary: "매일 21:00" }],
    });
    await expect(f.conversation.respondApproval("sched-1", "once")).rejects.toThrow("하나 이상 선택");
    expect(f.request.mock.calls.filter(([method]) => method === "approval.respond")).toHaveLength(0);
    f.request.mockResolvedValueOnce({ status: "resolved" });
    await f.conversation.respondApproval("sched-1", "once", [3, 1]);
    expect(f.request).toHaveBeenLastCalledWith("approval.respond", {
      session_id: "s1", execution_generation: 4, prompt_id: "sched-1", choice: "once", include: [1, 3], profile: "profile",
    });
    f.request.mockResolvedValueOnce({ status: "resolved" });
    await f.conversation.respondApproval("sched-2", "deny", []);
    expect(f.request).toHaveBeenLastCalledWith("approval.respond", {
      session_id: "s1", execution_generation: 4, prompt_id: "sched-2", choice: "deny", profile: "profile",
    });
  });

  it("uses canonical create, resume, submit and detach frames", async () => {
    const f = canonicalSetup();
    await f.conversation.open();
    expect(f.request).toHaveBeenCalledWith("session.create", { request_id: expect.any(String), source: "gui", profile: "profile" });
    await f.conversation.submit("hello");
    expect(f.request).toHaveBeenCalledWith("prompt.submit", { session_id: "s1", text: "hello", submission_id: expect.any(String), profile: "profile" });
    expect(f.fences.get("profile", "s1")).toEqual({ revision: 2, executionGeneration: 4, subscriptionId: "sub1" });
    const g = canonicalSetup(); await g.conversation.open("s1");
    expect(g.request).toHaveBeenCalledWith("session.resume", { session_id: "s1", source: "gui", profile: "profile" });
    await g.conversation.closeForDeletion();
    expect(g.request).toHaveBeenCalledWith("session.detach", { session_id: "s1", subscription_id: "sub1", profile: "profile" });
    expect(g.request.mock.calls.some(([method]) => method === "session.activate" || method === "session.close")).toBe(false);
  });

  it("skips detach without a subscription and rejects a false detach", async () => {
    const f = canonicalSetup(); await f.conversation.open(); f.fences.clearConnectionState(); await f.conversation.closeForDeletion();
    expect(f.request.mock.calls.some(([method]) => method === "session.detach")).toBe(false);
    const g = canonicalSetup(); await g.conversation.open();
    g.request.mockResolvedValueOnce({ detached: false });
    await expect(g.conversation.closeForDeletion()).rejects.toThrow();
  });

  it.each([["started", "accepted"], ["queued", "queued"], ["unknown", "uncertain"], ["terminal", "failed"]])
  ("maps admission %s to %s", async (status, delivery) => {
    const f = canonicalSetup(status); await f.conversation.open();
    await f.conversation.submit("hello").catch(() => undefined);
    expect(f.events).toContainEqual(expect.objectContaining({ type: "conversation.delivery", status: delivery }));
  });

  it("negotiates before images and submits explicit attachments", async () => {
    const f = canonicalSetup(); await f.conversation.open(); await f.conversation.submit("hello", undefined, image);
    expect(f.ensure).toHaveBeenCalledOnce();
    expect(f.request).toHaveBeenCalledWith("prompt.submit", expect.objectContaining({ attachments: [{ path: "/img.png", mime: "image/png" }] }));
    const g = canonicalSetup(); g.ensure.mockRejectedValueOnce(new Error("offline")); await g.conversation.open();
    await expect(g.conversation.submit("hello", undefined, image)).rejects.toThrow();
    expect(g.request.mock.calls.some(([method]) => ["image.attach_bytes", "prompt.submit"].includes(method))).toBe(false);
  });

  it("does not carry an image after cancelling preparation", async () => {
    const fences = new CanonicalFenceStore();
    let release!: () => void;
    let prepareCalls = 0;
    const request = vi.fn(async (method: string, _params?: Record<string, unknown>) => method === "session.create"
      ? { session_id: "s1", messages: [], info: {}, execution_generation: 1 }
      : method === "image.attach_bytes" ? { attached: true, path: "/img.png" } : { status: "started" });
    const conversation = new GatewayConversation(request as GatewayRequest, () => undefined, async () => undefined,
      undefined, undefined, undefined, undefined, undefined, async () => {
        if (++prepareCalls === 1) await new Promise<void>(resolve => { release = resolve; });
      }, { wireMode: () => "canonical", fences, ensureExplicitAttachments: async () => undefined });
    await conversation.open();
    const sending = conversation.submit("first", undefined, image);
    await vi.waitFor(() => expect(prepareCalls).toBe(1));
    await conversation.interrupt(); release(); await sending.catch(() => undefined);
    await conversation.submit("second");
    const submits = request.mock.calls.filter(([method]) => method === "prompt.submit");
    expect(submits).toHaveLength(1);
    expect(submits[0][1]).not.toHaveProperty("attachments");
    expect(request.mock.calls.some(([method]) => method === "image.detach")).toBe(false);
  });

  it("does not carry failed image attachments into a later plain submit", async () => {
    const f = canonicalSetup(); await f.conversation.open();
    f.request.mockImplementationOnce(async () => ({ attached: true, path: "/img.png", mime: "image/png" }))
      .mockRejectedValueOnce(new GatewayRpcError(4001, undefined, undefined, { reason: "invalid_params" }));
    await expect(f.conversation.submit("first", undefined, image)).rejects.toThrow();
    await f.conversation.submit("second");
    const submits = f.request.mock.calls.filter(([method]) => method === "prompt.submit");
    expect(submits).toHaveLength(2);
    expect(submits[1][1]).not.toHaveProperty("attachments");
    expect(f.request.mock.calls.some(([method]) => method === "image.detach")).toBe(false);
  });

  it("does not send execution controls without a generation", async () => {
    const f = canonicalSetup();
    f.request.mockResolvedValueOnce({ session_id: "s1", messages: [], info: {} });
    await f.conversation.open(); await f.conversation.submit("hello");
    await expect(f.conversation.interrupt()).rejects.toThrow();
    await expect(f.conversation.steer("change")).rejects.toThrow();
    expect(f.request.mock.calls.some(([method]) => ["session.interrupt", "session.steer"].includes(method))).toBe(false);
  });

  it("delivers stale-stamped idle events but drops stale prompts", async () => {
    const f = canonicalSetup(); await f.conversation.open();
    f.conversation.event({ type: "status.update", session_id: "s1", execution_generation: 3, payload: { kind: "status", text: "idle" } } as never);
    expect(f.conversation.getProgress().status).toEqual({ kind: "status", text: "idle" });
    f.conversation.event({ type: "approval.request", session_id: "s1", execution_generation: 3,
      payload: { prompt_id: "old", execution_generation: 3, command: "ls", choices: ["once", "deny"] } } as never);
    expect(f.conversation.getPendingActions()).toEqual([]);
    expect(f.fences.get("profile", "s1")?.executionGeneration).toBe(4);
  });

  it("re-snapshots on a replay gap and ignores one while a snapshot is in flight", async () => {
    const f = canonicalSetup(); await f.conversation.open();
    const resumes = () => f.request.mock.calls.filter(([method]) => method === "session.resume").length;
    f.conversation.event({ type: "session.replay_gap", session_id: "s1", payload: {} });
    await vi.waitFor(() => expect(resumes()).toBe(1));
    expect(f.request).toHaveBeenLastCalledWith("session.resume", { session_id: "s1", source: "gui", profile: "profile" });
    await vi.waitFor(() => expect(f.conversation["resyncing"]).toBe(false));
    let release!: () => void;
    f.request.mockImplementationOnce(async () => { await new Promise<void>(resolve => { release = resolve; });
      return { session_id: "s1", messages: [], info: {}, revision: 3, execution_generation: 4, subscription_id: "sub2" }; });
    f.conversation.event({ type: "session.replay_gap", session_id: "s1", payload: {} });
    await vi.waitFor(() => expect(resumes()).toBe(2));
    f.conversation.event({ type: "session.replay_gap", session_id: "s1", payload: {} });
    release(); await vi.waitFor(() => expect(f.fences.get("profile", "s1")?.subscriptionId).toBe("sub2"));
    expect(resumes()).toBe(2);
  });

  it("adds the profile envelope only to methods whose contract takes it", async () => {
    const f = canonicalSetup(); await f.conversation.open();
    await f.conversation.refreshHistory();
    expect(f.request).toHaveBeenLastCalledWith("session.history", { session_id: "s1", profile: "profile" });
    await f.conversation.refreshProgress();
    expect(f.request).toHaveBeenLastCalledWith("subagent.list", { session_id: "s1" });
  });

  it("replays stale-stamped buffered events after a snapshot but drops stale prompts", async () => {
    const f = canonicalSetup();
    f.request.mockImplementationOnce(async () => {
      f.conversation.event({ type: "status.update", session_id: "s1", execution_generation: 3, payload: { kind: "status", text: "idle" } } as never);
      f.conversation.event({ type: "approval.request", session_id: "s1", execution_generation: 3,
        payload: { prompt_id: "old", execution_generation: 3, command: "ls", choices: ["once", "deny"] } } as never);
      return { session_id: "s1", messages: [], info: {}, revision: 2, execution_generation: 4, subscription_id: "sub1" };
    });
    await f.conversation.open();
    expect(f.conversation.getProgress().status).toEqual({ kind: "status", text: "idle" });
    expect(f.conversation.getPendingActions()).toEqual([]);
  });

  it("defers a replay gap until a send in preparation has submitted", async () => {
    const f = canonicalSetup(); await f.conversation.open();
    const resumes = () => f.request.mock.calls.filter(([method]) => method === "session.resume").length;
    await f.conversation.submit("hello", async () => {
      f.conversation.event({ type: "session.replay_gap", session_id: "s1", payload: {} });
      await new Promise(resolve => setTimeout(resolve, 5));
      expect(resumes()).toBe(0);
      return "hello";
    });
    expect(f.request).toHaveBeenCalledWith("prompt.submit", expect.objectContaining({ text: "hello" }));
    await vi.waitFor(() => expect(resumes()).toBe(1));
  });

  it("fences execution controls, stale events and refusal data", async () => {
    const f = canonicalSetup(); await f.conversation.open(); await f.conversation.submit("hello");
    await f.conversation.interrupt(); await f.conversation.steer("change");
    expect(f.request).toHaveBeenCalledWith("session.interrupt", { session_id: "s1", execution_generation: 4, profile: "profile" });
    expect(f.request).toHaveBeenCalledWith("session.steer", { session_id: "s1", text: "change", execution_generation: 4, profile: "profile" });
    f.conversation.event({ type: "session.updated", session_id: "s1", payload: { revision: 9, execution_generation: 3 } });
    expect(f.fences.get("profile", "s1")?.revision).toBe(2);
    f.conversation.event({ type: "session.updated", session_id: "s1", execution_generation: 5, payload: { revision: 8 } } as Parameters<typeof f.conversation.event>[0]);
    f.conversation.event({ type: "session.updated", session_id: "s1", payload: { revision: 3, execution_generation: 5 } });
    expect(f.fences.get("profile", "s1")).toMatchObject({ revision: 8, executionGeneration: 5 });
    f.request.mockRejectedValueOnce(new GatewayRpcError(4001, undefined, undefined, { reason: "stale_generation", revision: 10, execution_generation: 6 }));
    await expect(f.conversation.interrupt()).rejects.toThrow();
    expect(f.fences.get("profile", "s1")).toMatchObject({ revision: 10, executionGeneration: 6 });
  });

  it("escapes canonical schedule text once and enforces include on legacy and server-request paths", async () => {
    const f = canonicalSetup();
    await f.conversation.open();
    await f.conversation.submit("schedule");
    f.conversation.event({
      type: "approval.request",
      session_id: "s1",
      execution_generation: 4,
      payload: {
        prompt_id: "sched-esc",
        execution_generation: 4,
        approval_kind: "schedule",
        command: "",
        description: "첫 줄\r\n둘째\u202e 줄",
        why: "이유\u200b",
        jobs: [{ index: 1, name: " 아침 요약 ", summary: "매일 09:00" }],
        choices: ["once", "deny"],
      },
    } as never);
    expect(f.conversation.getPendingActions()[0]).toMatchObject({
      actionId: "sched-esc",
      description: "첫 줄\n둘째\\u202e 줄",
      why: "이유\\u200b",
      jobs: [{ index: 1, name: "아침 요약", summary: "매일 09:00" }],
    });

    const answerServerRequest = vi.fn(async () => undefined);
    const events: HarnessEvent[] = [];
    const req = vi.fn(async (method: string) => {
      if (method === "session.create") return { session_id: "live-leg", stored_session_id: "stored-leg", messages: [], info: {} };
      if (method === "approval.respond") return { resolved: true };
      return { status: "streaming" };
    });
    const legacy = new GatewayConversation(req as GatewayRequest, (e) => events.push(e), async () => undefined, "charlotte", undefined, undefined, undefined, answerServerRequest);
    await legacy.open();
    await legacy.submit("hi");
    const jobs = [
      { index: 1, name: "하나", summary: "매일" },
      { index: 2, name: "둘", summary: "매주" },
    ];
    legacy.event({ type: "approval.request", session_id: "live-leg", payload: { request_id: "leg-1", kind: "schedule", jobs, choices: ["once", "deny"] } } as never);
    await expect(legacy.respondApproval("leg-1", "once", [])).rejects.toThrow("하나 이상 선택");
    await expect(legacy.respondApproval("leg-1", "once", [9])).rejects.toThrow("올바르지 않아요");
    await legacy.respondApproval("leg-1", "once", [2, 1, 2]);
    expect(req).toHaveBeenCalledWith("approval.respond", { session_id: "live-leg", request_id: "leg-1", choice: "once", all: false, include: [1, 2] });
    legacy.event({ type: "approval.request", session_id: "live-leg", payload: { request_id: "leg-2", kind: "schedule", jobs, choices: ["once", "deny"] } } as never);
    await legacy.respondApproval("leg-2", "deny", [1]);
    expect(req).toHaveBeenLastCalledWith("approval.respond", { session_id: "live-leg", request_id: "leg-2", choice: "deny", all: false });

    legacy.event({ type: "approval.request", session_id: "live-leg", serverRequestId: "srv-1", payload: { request_id: "srv-req-1", kind: "schedule", jobs, choices: ["once", "deny"] } } as never);
    await legacy.respondApproval("srv-req-1", "once", [2, 1, 2]);
    expect(answerServerRequest).toHaveBeenCalledWith("srv-1", "live-leg", { choice: "once", all: false, include: [1, 2] });
    legacy.event({ type: "approval.request", session_id: "live-leg", serverRequestId: "srv-2", payload: { request_id: "srv-req-2", kind: "schedule", jobs, choices: ["once", "deny"] } } as never);
    await legacy.respondApproval("srv-req-2", "deny", [2]);
    expect(answerServerRequest).toHaveBeenLastCalledWith("srv-2", "live-leg", { choice: "deny", all: false });
  });

  it("maps extended approval context and blocks allowing malformed jobs across all paths", async () => {
    const f = canonicalSetup();
    await f.conversation.open();
    await f.conversation.submit("check");
    const boundary = {
      host: "device",
      availability: "verified",
      mounts: { scope: "listed", source: "configured", paths: ["/work"] },
      network: { policy: "off", source: "verified" },
    };
    const effect = { action: "send", recipients: ["ops@example.com"], reversible: null };
    const malformedJobs = [{ index: 0, name: "invalid" }];
    f.conversation.event({
      type: "approval.request",
      session_id: "s1",
      execution_generation: 4,
      payload: {
        prompt_id: "bad-canon",
        execution_generation: 4,
        approval_kind: "schedule",
        runs_on: "user device",
        boundary,
        effect,
        jobs: malformedJobs,
        choices: ["once", "deny"],
      },
    } as never);
    expect(f.conversation.getPendingActions()[0]).toMatchObject({
      actionId: "bad-canon",
      runsOn: "user device",
      boundary,
      effect: { action: "send", recipients: ["ops@example.com"], reversible: null, unreadable: [] },
    });
    await expect(f.conversation.respondApproval("bad-canon", "once")).rejects.toThrow("거부만 할 수 있어요");
    await f.conversation.respondApproval("bad-canon", "deny");
    expect(f.request).toHaveBeenLastCalledWith("approval.respond", {
      session_id: "s1",
      prompt_id: "bad-canon",
      choice: "deny",
      execution_generation: 4,
      profile: "profile",
    });

    const answerServerRequest = vi.fn(async () => undefined);
    const req = vi.fn(async (method: string) => {
      if (method === "session.create") return { session_id: "live-bad", stored_session_id: "stored-bad", messages: [], info: {} };
      if (method === "approval.respond") return { resolved: true };
      return { status: "streaming" };
    });
    const legacy = new GatewayConversation(req as GatewayRequest, () => undefined, async () => undefined, "charlotte", undefined, undefined, undefined, answerServerRequest);
    await legacy.open();
    await legacy.submit("hi");
    legacy.event({ type: "approval.request", session_id: "live-bad", payload: { request_id: "leg-bad", kind: "schedule", jobs: malformedJobs, choices: ["once", "deny"] } } as never);
    await expect(legacy.respondApproval("leg-bad", "once")).rejects.toThrow("거부만 할 수 있어요");
    await legacy.respondApproval("leg-bad", "deny");
    expect(req).toHaveBeenLastCalledWith("approval.respond", { session_id: "live-bad", request_id: "leg-bad", choice: "deny", all: false });

    legacy.event({ type: "approval.request", session_id: "live-bad", serverRequestId: "srv-bad", payload: { request_id: "srv-req-bad", kind: "schedule", jobs: malformedJobs, choices: ["once", "deny"] } } as never);
    await expect(legacy.respondApproval("srv-req-bad", "once")).rejects.toThrow("거부만 할 수 있어요");
    await legacy.respondApproval("srv-req-bad", "deny");
    expect(answerServerRequest).toHaveBeenLastCalledWith("srv-bad", "live-bad", { choice: "deny", all: false });
  });

  it("emits run.connection-gap for unnamed canonical approval targets without locking idle sessions", async () => {
    const f = canonicalSetup();
    f.request.mockImplementation(async (method: string) => {
      if (method === "session.create" || method === "session.resume") {
        return {
          session_id: "s1",
          stored_session_id: "stored",
          messages: [],
          info: {},
          revision: 2,
          execution_generation: 4,
          subscription_id: "sub1",
          prompts: [{ kind: "approval", prompt_id: "snap-unnamed", execution_generation: 4, approval_kind: "access", choices: ["once", "deny"] }],
        };
      }
      if (method === "prompt.submit") return { status: "started", execution_generation: 5 };
      return {};
    });
    await f.conversation.open();
    const snapGap = f.events.find((event) => event.type === "run.connection-gap");
    expect(snapGap).toMatchObject({
      type: "run.connection-gap",
      message: "서버가 대상 경로·호스트 없는 권한 승인 요청을 보내 카드를 표시하지 못했어요.",
    });
    expect(f.events.findIndex((event) => event.type === "session.ready")).toBeLessThan(f.events.findIndex((event) => event.type === "run.connection-gap"));
    expect(f.conversation.getPendingActions()).toEqual([]);
    expect(f.conversation.busy).toBe(false);

    await f.conversation.submit("next turn");
    expect(f.request).toHaveBeenCalledWith("prompt.submit", expect.objectContaining({ session_id: "s1", text: "next turn" }));

    f.conversation.event({
      type: "approval.request",
      session_id: "s1",
      execution_generation: 5,
      payload: { prompt_id: "live-unnamed", execution_generation: 5, approval_kind: "network", choices: ["once", "deny"] },
    } as never);
    f.conversation.event({
      type: "approval.request",
      session_id: "s1",
      execution_generation: 5,
      payload: { prompt_id: "live-unnamed", execution_generation: 5, approval_kind: "network", choices: ["once", "deny"] },
    } as never);
    expect(f.events.filter((event) => event.type === "run.connection-gap")).toHaveLength(2);
    expect(f.conversation.getPendingActions()).toEqual([]);
  });
});
