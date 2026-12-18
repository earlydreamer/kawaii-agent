import { expect, it, vi } from "vitest";
import { GatewayConversation, type GatewayRequest } from "./gateway-conversation";
import { GatewayRpcError } from "./gateway-rpc";

function setup(before?: () => Promise<void>) {
  const request = vi.fn(async (method: string): Promise<Record<string, unknown>> => {
    if (method === "session.create") return { session_id: "live", stored_session_id: "stored", messages: [], info: {} };
    if (method === "slash.exec") return { type: "prefill", message: "official original", notice: "undid" };
    if (method === "session.history") return { messages: [{ role: "user", row_id: 10, text: "remaining" }] };
    return {};
  });
  const conversation = new GatewayConversation(request as GatewayRequest, vi.fn(), vi.fn(async () => {}), undefined, undefined, undefined, undefined, undefined, before);
  return { conversation, request };
}
it("uses one official slash.exec undo with prefill and canonical history; never sends its output", async () => {
  const { conversation, request } = setup(); await conversation.open();
  expect(await conversation.executeHistoryCommand("undo", "2")).toEqual({ type: "prefill", message: "official original", notice: "undid" });
  expect(request).toHaveBeenCalledWith("slash.exec", { session_id: "live", command: "undo 2" });
  expect(conversation.getDisplay()?.messages[0]).toMatchObject({ rowId: 10, text: "remaining" });
  expect(request.mock.calls.map(([method]) => method)).toEqual(["session.create", "slash.exec", "session.history"]);
});
it.each(["send", "exec"])("keeps a retry %s response typed", async type => {
  const { conversation, request } = setup(); await conversation.open();
  request.mockResolvedValueOnce(type === "send" ? { type, message: "official retry" } : { type, output: "display only" });
  const result = await conversation.executeHistoryCommand("retry", ""); expect(result.type).toBe(type);
  expect(request.mock.calls.some(([method]) => method === "prompt.submit" || method === "command.dispatch" || method === "session.undo")).toBe(false);
});
it.each(["lost", "readback"])("keeps a %s result uncertain without retry/fallback", async failure => {
  const { conversation, request } = setup(); await conversation.open();
  if (failure === "lost") request.mockRejectedValueOnce(new Error("lost"));
  else { request.mockResolvedValueOnce({ type: "prefill", message: "official" }); request.mockRejectedValueOnce(new GatewayRpcError(4002)); }
  await expect(conversation.executeHistoryCommand("undo", "")).rejects.toThrow("자동");
  expect(conversation.uncertain).toBe(true); expect(() => conversation.startSubmission("unsafe")).toThrow();
  expect(request.mock.calls.filter(([method]) => method === "slash.exec")).toHaveLength(1);
});
it("rejects before dispatch when fresh ownership refuses or a new turn starts", async () => {
  const { conversation, request } = setup(async () => { throw new Error("read only"); }); await conversation.open();
  await expect(conversation.executeHistoryCommand("undo", "")).rejects.toThrow("read only");
  expect(request.mock.calls.some(([method]) => method === "slash.exec")).toBe(false); expect(conversation.uncertain).toBe(false);
});

// Canonical mutation coverage
import { CanonicalFenceStore } from "../../shared/canonical-protocol";
import { buildCanonicalMutationParams, canonicalMutate, ModelConfirmations } from "./gateway-canonical";

type CanonicalRow = Record<string, unknown>;
function canonicalFixture() {
  const fences = new CanonicalFenceStore();
  const context = { wireMode: () => "canonical" as const, fences, ensureExplicitAttachments: vi.fn(async () => undefined), readImage: vi.fn(async (): Promise<unknown> => ({ dataUrl: "data:image/png;base64,YWJj" })) };
  let history: CanonicalRow[] = [{ role: "user", row_id: 10, text: "hello" }, { role: "assistant", row_id: 11, text: "answer" }];
  const request = vi.fn(async (method: string, params?: CanonicalRow, _timeout?: number): Promise<CanonicalRow> => {
    if (method === "session.create" || method === "session.resume") return { session_id: params?.session_id ?? "s", messages: history, info: {}, revision: 2, execution_generation: 3 };
    if (method === "session.history") return { messages: history };
    if (method === "session.mutate") {
      if (params?.operation === "rewind") history = [];
      if (params?.operation === "branch") return { branched_session_id: "child", copied_messages: 2, revision: 3, execution_generation: 3 };
      return { revision: 3, execution_generation: 4 };
    }
    if (method === "image.attach_bytes") return { attached: true, path: "/new.png" };
    if (method === "prompt.submit") return { status: "started" };
    return {};
  });
  const conversation = new GatewayConversation(request as GatewayRequest, vi.fn(), async () => undefined, "p", undefined, undefined, undefined, undefined, undefined, context);
  return { fences, context, request, conversation, setHistory: (rows: CanonicalRow[]) => { history = rows; } };
}

it("builds closed mutation parameters without an empty profile", () => {
  const f = canonicalFixture(); f.fences.adopt(undefined, "s", { revision: 2, executionGeneration: 3 });
  expect(buildCanonicalMutationParams(f.context, { profile: "", sessionId: "s", operation: "rewind", payload: {}, withGeneration: true })).toEqual({ session_id: "s", request_id: expect.any(String), expected_revision: 2, expected_generation: 3, operation: "rewind", payload: {} });
});
it.each(["revision_conflict", "stale_generation", "session_busy"])("adopts %s without retrying a rewind", async reason => {
  const f = canonicalFixture(); f.fences.adopt("p", "s", { revision: 2, executionGeneration: 3 });
  const req = vi.fn().mockRejectedValue(new GatewayRpcError(4001, undefined, undefined, { reason, revision: 4, execution_generation: 5 }));
  await expect(canonicalMutate(f.context, req, { profile: "p", sessionId: "s", operation: "rewind", payload: {}, withGeneration: true, retryOnFence: true })).rejects.toBeInstanceOf(GatewayRpcError);
  expect(req).toHaveBeenCalledTimes(1); expect(f.fences.get("p", "s")).toMatchObject({ revision: 4, executionGeneration: 5 });
});
it.each(["revision_conflict", "stale_generation"])("retries model once on %s with new fences and id", async reason => {
  const f = canonicalFixture(); f.fences.adopt("p", "s", { revision: 2, executionGeneration: 3 });
  const req = vi.fn().mockRejectedValueOnce(new GatewayRpcError(4001, undefined, undefined, { reason, revision: 4, execution_generation: 5 })).mockResolvedValueOnce({ revision: 6 });
  await canonicalMutate(f.context, req, { profile: "p", sessionId: "s", operation: "model", payload: {}, withGeneration: true, retryOnFence: true });
  expect(req).toHaveBeenCalledTimes(2); expect(req.mock.calls[1][1]).toMatchObject({ expected_revision: 4, expected_generation: 5 });
  expect(req.mock.calls[0][1].request_id).not.toBe(req.mock.calls[1][1].request_id); expect(f.fences.get("p", "s")?.revision).toBe(6);
});
it("consumes and clears confirmation tokens", () => {
  const tokens = new ModelConfirmations(); tokens.set("p", "s", "t"); expect(tokens.consume("p", "s")).toBe("t"); expect(tokens.consume("p", "s")).toBeUndefined();
  tokens.set("p", "s", "t"); tokens.clearConnectionState(); expect(tokens.consume("p", "s")).toBeUndefined();
});
it("branches and resumes the returned child", async () => {
  const f = canonicalFixture(); await f.conversation.open(); await f.conversation.fork();
  expect(f.request).toHaveBeenCalledWith("session.mutate", expect.objectContaining({ operation: "branch", payload: {}, expected_revision: 2, expected_generation: 3 }), undefined);
  expect(f.request).toHaveBeenCalledWith("session.resume", { session_id: "child", source: "gui", profile: "p" }); expect(f.conversation.identity?.liveId).toBe("child");
});
it("resumes the logical session after compression and adopts its fences", async () => {
  const f = canonicalFixture(); await f.conversation.open();
  f.request.mockImplementation(async (method) => method === "session.mutate" ? { revision: 3, execution_generation: 4 } : method === "session.resume" ? { session_id: "s", messages: [], info: {}, revision: 4, execution_generation: 5 } : {});
  await f.conversation.compressSession("focus");
  expect(f.request).toHaveBeenCalledWith("session.resume", { session_id: "s", source: "gui", profile: "p" }, 660000); expect(f.fences.get("p", "s")).toMatchObject({ revision: 4, executionGeneration: 5 });
});
it("rewinds the last durable user row and reads history again", async () => {
  const f = canonicalFixture(); await f.conversation.open(); await f.conversation.undoLastTurn();
  expect(f.request).toHaveBeenCalledWith("session.mutate", expect.objectContaining({ operation: "rewind", payload: { target_message_id: 10 } }), undefined);
  expect(f.request.mock.calls.filter(([method]) => method === "session.history")).toHaveLength(2);
});
it("does not rewind without a durable row", async () => {
  const f = canonicalFixture(); await f.conversation.open(); f.setHistory([{ role: "user", text: "hello" }]);
  await expect(f.conversation.undoLastTurn()).rejects.toThrow("ID"); expect(f.request.mock.calls.some(([method]) => method === "session.mutate")).toBe(false);
});
it("preserves history when image preparation fails", async () => {
  const f = canonicalFixture(); f.setHistory([{ role: "user", row_id: 10, text: "hello\n@image:/old.png" }, { role: "assistant", row_id: 11, text: "answer" }]); await f.conversation.open();
  const prepared = await f.conversation.prepareLastReply(10); f.context.readImage.mockRejectedValueOnce(new Error("lost"));
  await expect(f.conversation.regenerateLastReply(prepared)).rejects.toThrow("원본 기록"); expect(f.request.mock.calls.some(([method]) => method === "session.mutate")).toBe(false);
});
it.each([new GatewayRpcError(4001), new Error("timeout")])("reads history after a failed submit without repeating rewind", async error => {
  const f = canonicalFixture(); await f.conversation.open(); const prepared = await f.conversation.prepareLastReply(10);
  const base = f.request.getMockImplementation()!; f.request.mockImplementation(async (method, params, timeout) => method === "prompt.submit" ? Promise.reject(error) : base(method, params, timeout));
  await expect(f.conversation.regenerateLastReply(prepared)).rejects.toThrow("되감기");
  expect(f.request.mock.calls.filter(([method]) => method === "session.mutate")).toHaveLength(1); expect(f.request.mock.calls.filter(([method]) => method === "session.history").length).toBeGreaterThanOrEqual(3);
});
it.each(["branch", "compress"])("does not retry a refused %s", async operation => {
  const f = canonicalFixture(); f.fences.adopt("p", "s", { revision: 2, executionGeneration: 3 });
  const req = vi.fn().mockRejectedValue(new GatewayRpcError(4001, undefined, undefined, { reason: "revision_conflict", revision: 4, execution_generation: 5 }));
  await expect(canonicalMutate(f.context, req, { profile: "p", sessionId: "s", operation, payload: {}, withGeneration: true, retryOnFence: true })).rejects.toBeInstanceOf(GatewayRpcError);
  expect(req).toHaveBeenCalledTimes(1);
});
it("restages image bytes before rewind and submits explicit attachments", async () => {
  const f = canonicalFixture(); f.setHistory([{ role: "user", row_id: 10, text: "hello\n@image:/old.png" }, { role: "assistant", row_id: 11, text: "answer" }]);
  await f.conversation.open(); const prepared = await f.conversation.prepareLastReply(10); await f.conversation.regenerateLastReply(prepared);
  const names = f.request.mock.calls.map(([method]) => method);
  expect(names.indexOf("image.attach_bytes")).toBeLessThan(names.indexOf("session.mutate"));
  expect(f.request).toHaveBeenCalledWith("prompt.submit", expect.objectContaining({ text: "hello", submission_id: expect.any(String), attachments: [{ path: "/new.png", mime: "image/png" }] }));
  expect(names).not.toContain("image.attach");
});
it("handles canonical slash undo through rewind", async () => {
  const f = canonicalFixture(); await f.conversation.open();
  expect(await f.conversation.executeHistoryCommand("undo", "")).toEqual({ type: "prefill", message: "hello" });
  expect(f.request.mock.calls.some(([method]) => method === "slash.exec")).toBe(false);
});
it.each([["revision_conflict", false], ["session_busy", true]] as const)("does not retry model for %s with retry=%s", async (reason, retryOnFence) => {
  const f = canonicalFixture(); f.fences.adopt("p", "s", { revision: 2, executionGeneration: 3 });
  const req = vi.fn().mockRejectedValue(new GatewayRpcError(4001, undefined, undefined, { reason, revision: 4, execution_generation: 5 }));
  await expect(canonicalMutate(f.context, req, { profile: "p", sessionId: "s", operation: "model", payload: {}, withGeneration: true, retryOnFence })).rejects.toBeInstanceOf(GatewayRpcError);
  expect(req).toHaveBeenCalledTimes(1);
});
it("keeps a lost submit uncertain after reconciling rewind history", async () => {
  const f = canonicalFixture(); await f.conversation.open(); const prepared = await f.conversation.prepareLastReply(10);
  const base = f.request.getMockImplementation()!; f.request.mockImplementation(async (method, params, timeout) => method === "prompt.submit" ? Promise.reject(new Error("timeout")) : base(method, params, timeout));
  await expect(f.conversation.regenerateLastReply(prepared)).rejects.toThrow(); expect(f.conversation.uncertain).toBe(true);
});
it("treats a queued canonical regenerate as admitted", async () => {
  const f = canonicalFixture(); await f.conversation.open(); const prepared = await f.conversation.prepareLastReply(10);
  const base = f.request.getMockImplementation()!; f.request.mockImplementation(async (method, params, timeout) => method === "prompt.submit" ? { status: "queued" } : base(method, params, timeout));
  await expect(f.conversation.regenerateLastReply(prepared)).resolves.toEqual({ runId: expect.any(String) });
  expect(f.conversation.uncertain).toBe(false);
});
it("reports a terminal canonical regenerate as a definite failure", async () => {
  const f = canonicalFixture(); await f.conversation.open(); const prepared = await f.conversation.prepareLastReply(10);
  const base = f.request.getMockImplementation()!; f.request.mockImplementation(async (method, params, timeout) => method === "prompt.submit" ? { status: "terminal" } : base(method, params, timeout));
  await expect(f.conversation.regenerateLastReply(prepared)).rejects.toThrow("되감기");
  expect(f.conversation.uncertain).toBe(false);
  expect(f.request.mock.calls.filter(([method]) => method === "session.mutate")).toHaveLength(1);
});
it("defers a replay gap re-snapshot until a rewrite finishes", async () => {
  const f = canonicalFixture(); await f.conversation.open(); const prepared = await f.conversation.prepareLastReply(10);
  const base = f.request.getMockImplementation()!;
  f.request.mockImplementation(async (method, params, timeout) => {
    if (method === "session.mutate") f.conversation.event({ type: "session.replay_gap", session_id: "s", payload: {} });
    return base(method, params, timeout);
  });
  const resumesBefore = f.request.mock.calls.filter(([method]) => method === "session.resume").length;
  await f.conversation.regenerateLastReply(prepared);
  await vi.waitFor(() => expect(f.request.mock.calls.filter(([method]) => method === "session.resume").length).toBe(resumesBefore + 1));
});
it("lets a fork's own snapshot supersede a replay gap", async () => {
  const f = canonicalFixture(); await f.conversation.open();
  const base = f.request.getMockImplementation()!;
  f.request.mockImplementation(async (method, params, timeout) => {
    if (method === "session.mutate" && params?.operation === "branch") f.conversation.event({ type: "session.replay_gap", session_id: "s", payload: {} });
    return base(method, params, timeout);
  });
  await f.conversation.fork();
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(f.conversation.identity?.storedId).toBe("child");
  expect(f.request.mock.calls.filter(([method, params]) => method === "session.resume" && params?.session_id === "s")).toHaveLength(0);
});
it("completes a compression before re-snapshotting a replay gap", async () => {
  const f = canonicalFixture(); await f.conversation.open();
  const base = f.request.getMockImplementation()!;
  f.request.mockImplementation(async (method, params, timeout) => {
    if (method === "session.mutate" && params?.operation === "compress") f.conversation.event({ type: "session.replay_gap", session_id: "s", payload: {} });
    return base(method, params, timeout);
  });
  const resumes = () => f.request.mock.calls.filter(([method]) => method === "session.resume").length;
  await f.conversation.compressSession("");
  expect(f.conversation.getProgress().compression?.phase).not.toBe("failed");
  const afterCompression = resumes();
  await vi.waitFor(() => expect(resumes()).toBe(afterCompression + 1));
});
