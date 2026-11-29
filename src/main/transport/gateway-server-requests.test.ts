import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { GatewayRpc, serverRequestEvent } from "./gateway-rpc";
import { GatewayConversation, type GatewayRequest } from "./gateway-conversation";
import type { HarnessEvent } from "../../shared/events";

class Socket extends EventTarget {
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  send(text: string) { this.sent.push(JSON.parse(text)); }
  close() { this.readyState = 3; this.dispatchEvent(new Event("close")); }
  receive(frame: unknown) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) })); }
}
const rpcs: GatewayRpc[] = [];
afterEach(() => { for (const rpc of rpcs.splice(0)) rpc.close(); });
const approval = (id = "srq-a", queue = "queue-a", sid = "live-a") => ({ id, method: "approval", params: {
  session_id: sid, request_id: queue, command: "rm -rf -- /tmp/disposable-canary", choices: ["once", "deny"],
} });
async function connected() {
  const socket = new Socket(), rpc = new GatewayRpc({ socketFactory: () => socket as unknown as WebSocket });
  rpcs.push(rpc);
  const pending = rpc.connect("ws://test");
  socket.receive({ method: "event", params: { type: "gateway.ready" } });
  await pending;
  return { rpc, socket };
}
function conversation() {
  const events: HarnessEvent[] = [], answer = vi.fn(async () => undefined);
  const request = vi.fn(async (_method: string, _params?: Record<string, unknown>): Promise<Record<string, unknown>> => ({
    session_id: "live-a", stored_session_id: "stored-a", messages: [], running: true, info: {}, open_requests: [],
  }));
  const c = new GatewayConversation(request as GatewayRequest, e => events.push(e), async () => undefined,
    undefined, undefined, undefined, undefined, answer);
  return { c, request, answer, events };
}

it("declares support, keeps wire IDs separate from client RPCs, and answers only the owned request", async () => {
  const { rpc, socket } = await connected(), event = vi.fn(); rpc.onEvent(event);
  rpc.advertiseServerRequests();
  expect(socket.sent[0]).toMatchObject({ method: "client.capabilities", params: { server_requests: true } });
  const pending = rpc.request("session.list");
  const numericId = socket.sent[1].id;
  socket.receive(approval());
  expect(event).toHaveBeenCalledWith(expect.objectContaining({ type: "approval.request", serverRequestId: "srq-a",
    payload: expect.objectContaining({ request_id: "queue-a" }) }));
  expect(() => rpc.respondToServerRequest("srq-a", "other-session", { choice: "deny" })).toThrow();
  rpc.respondToServerRequest("srq-a", "live-a", { choice: "deny", all: false });
  expect(socket.sent.at(-1)).toEqual({ jsonrpc: "2.0", id: "srq-a", result: { choice: "deny", all: false } });
  expect(() => rpc.respondToServerRequest("srq-a", "live-a", { choice: "once" })).toThrow();
  socket.receive({ id: numericId, result: { ok: true } });
  expect(await pending).toEqual({ ok: true });
});

it("rejects unsupported and malformed requests without exposing params or treating them as client replies", async () => {
  const privateMarker = randomUUID();
  const { rpc, socket } = await connected(), event = vi.fn(); rpc.onEvent(event);
  const pending = rpc.request("session.list"), id = socket.sent[0].id;
  socket.receive({ id, method: "secret", params: { session_id: "live-a", secret: privateMarker } });
  socket.receive({ id: "bad", method: "approval", params: { session_id: "live-a" } });
  expect(event).not.toHaveBeenCalled();
  expect(socket.sent.at(-2)).toMatchObject({ error: { code: -32601 } });
  expect(socket.sent.at(-1)).toMatchObject({ error: { code: -32602 } });
  expect(JSON.stringify(socket.sent)).not.toContain(privateMarker);
  socket.receive({ id, result: {} }); await pending;
});

it("restores a response identity from open_requests and respects same-session cancellation", async () => {
  const { rpc, socket } = await connected();
  const resume = rpc.request("session.resume");
  socket.receive({ id: socket.sent[0].id, result: { open_requests: [approval()] } }); await resume;
  socket.receive({ method: "event", params: { type: "request.cancel", session_id: "other", payload: { id: "srq-a", method: "approval" } } });
  rpc.respondToServerRequest("srq-a", "live-a", { choice: "deny" });
  socket.receive({ method: "event", params: { type: "request.cancel", session_id: "live-a", payload: { id: "srq-a", method: "approval" } } });
  expect(() => rpc.respondToServerRequest("srq-a", "live-a", { choice: "deny" })).toThrow();
});

it("declines an unsupported prompt restored after disconnect and never recreates a cancelled wire ID", async () => {
  const { rpc, socket } = await connected(), event = vi.fn();rpc.onEvent(event);
  socket.receive({ method: "event", params: { type: "request.cancel", session_id: "live-a", payload: { id: "srq-a", method: "approval" } } });
  const resume=rpc.request("session.resume");
  socket.receive({ id: socket.sent[0].id, result: { open_requests: [approval(), { id: "srq-secret", method: "secret", params: { session_id: "live-a" } }] } });
  await resume;
  expect(socket.sent.at(-1)).toMatchObject({ id: "srq-secret", error: { code: -32601 } });
  expect(() => rpc.respondToServerRequest("srq-a", "live-a", { choice: "deny" })).toThrow();
});

it("refuses a folder or site approval that names nothing and shows a named one with its target", async () => {
  const { rpc, socket } = await connected(), event = vi.fn(); rpc.onEvent(event);
  socket.receive({ id: "nameless", method: "approval", params: { session_id: "live-a", request_id: "q", choices: ["once", "deny"], kind: "access" } });
  expect(event).not.toHaveBeenCalled();
  expect(socket.sent.at(-1)).toMatchObject({ id: "nameless", error: { code: -32602 } });
  // The same request restored from a resume snapshot is refused the same way, not as an unknown method.
  const resume = rpc.request("session.resume");
  socket.receive({ id: socket.sent.find(f => f.method === "session.resume")!.id, result: { open_requests: [
    { id: "restored-nameless", method: "approval", params: { session_id: "live-a", request_id: "r", choices: ["once", "deny"], kind: "network" } }] } });
  await resume;
  expect(socket.sent.at(-1)).toMatchObject({ id: "restored-nameless", error: { code: -32602 } });

  const { c } = conversation(); await c.open();
  c.event({ type: "approval.request", session_id: "live-a", payload: { request_id: "legacy", kind: "network", choices: ["once", "deny"] } });
  expect(c.getPendingActions()).toHaveLength(0);
  c.event(serverRequestEvent({ id: "srq-f", method: "approval", params: { session_id: "live-a", request_id: "folder",
    choices: ["once", "always", "deny"], kind: "access", path: "/srv/data", access: "read_write", risk: "Can change files" } })!);
  expect(c.getPendingActions()).toEqual([expect.objectContaining({ actionId: "folder", command: "",
    target: { kind: "access", path: "/srv/data", access: "read_write", risk: "Can change files" } })]);
});

it("shows a modern approval once and uses its wire response instead of legacy approval.respond", async () => {
  const { c, answer, request, events } = conversation(); await c.open();
  c.event(serverRequestEvent(approval())!); c.event(serverRequestEvent(approval())!);
  expect(c.getPendingActions()).toHaveLength(1);
  await expect(c.respondApproval("queue-a", "always")).rejects.toThrow("선택");
  await c.respondApproval("queue-a", "deny");
  expect(answer).toHaveBeenCalledExactlyOnceWith("srq-a", "live-a", { choice: "deny", all: false });
  expect(request.mock.calls.some(([method]) => method === "approval.respond")).toBe(false);
  expect(c.getPendingActions()).toHaveLength(0);
  expect(events.filter(e => e.type === "action.required")).toHaveLength(2); // shown, then sending
});

it("clears only the cancelled wire ID, keeps the turn alive, and does not resurrect a duplicate", async () => {
  const { c } = conversation(); await c.open();
  c.event(serverRequestEvent(approval())!); c.event(serverRequestEvent(approval("srq-b", "queue-b"))!);
  c.event({ type: "request.cancel", session_id: "other", payload: { id: "srq-a", method: "approval" } });
  expect(c.getPendingActions()).toHaveLength(2);
  c.event({ type: "request.cancel", session_id: "live-a", payload: { id: "srq-a", method: "approval", reason: "timeout" } });
  c.event(serverRequestEvent(approval())!);
  expect(c.getPendingActions().map(p => p.actionId)).toEqual(["queue-b"]);
  expect(c.runId).toBeTruthy();
});

it("recovers every pending wire request from resume without replaying any answer", async () => {
  const { c, request, answer } = conversation();
  request.mockResolvedValueOnce({ session_id: "live-a", stored_session_id: "stored-a", messages: [], running: true,
    pending_approval: approval().params, pending_clarify: null, info: {}, open_requests: [approval(), approval("srq-b", "queue-b")] });
  await c.open("stored-a");
  expect(c.getPendingActions().map(p => p.actionId)).toEqual(["queue-a", "queue-b"]);
  expect(answer).not.toHaveBeenCalled();
  await c.respondApproval("queue-b", "deny");
  expect(answer).toHaveBeenCalledWith("srq-b", "live-a", { choice: "deny", all: false });
  expect(c.getPendingActions().map(p => p.actionId)).toEqual(["queue-a"]);
});

it("holds an uncertain answer until a fresh resume and never retries it automatically", async () => {
  const { c, request, answer } = conversation(); await c.open();c.event(serverRequestEvent(approval())!);
  answer.mockRejectedValueOnce(new Error("socket lost"));
  await expect(c.respondApproval("queue-a", "deny")).rejects.toThrow("socket lost");
  expect(c.getPendingActions()[0].submission).toBe("uncertain");
  await expect(c.respondApproval("queue-a", "deny")).rejects.toThrow("불확실");
  request.mockResolvedValueOnce({ session_id: "live-a", stored_session_id: "stored-a", messages: [], running: true, info: {}, open_requests: [approval()] });
  await c.open("stored-a");
  expect(c.getPendingActions()[0].submission).toBeUndefined();
  expect(answer).toHaveBeenCalledTimes(1);
  await c.respondApproval("queue-a", "deny");expect(answer).toHaveBeenCalledTimes(2);
});

it("removes stale pending on an authoritative empty inventory even while the run continues", async () => {
  const { c, request } = conversation(); await c.open();c.event(serverRequestEvent(approval())!);
  request.mockResolvedValueOnce({ session_id: "live-a", stored_session_id: "stored-a", messages: [], running: true, info: {}, open_requests: [] });
  await c.open("stored-a");expect(c.getPendingActions()).toEqual([]);expect(c.runId).toBeTruthy();
});

it("handles cancellation while an answer readback is in flight without resolving a different card", async () => {
  const { c, answer } = conversation(); await c.open();c.event(serverRequestEvent(approval())!);
  let ack!: () => void; answer.mockImplementationOnce(() => new Promise(resolve => { ack = () => resolve(undefined); }));
  const pending = c.respondApproval("queue-a", "deny");
  c.event({ type: "request.cancel", session_id: "live-a", payload: { id: "srq-a", method: "approval", reason: "resolved" } });
  c.event(serverRequestEvent(approval("srq-b", "queue-b"))!);
  ack();await expect(pending).resolves.toBeUndefined();
  expect(c.getPendingActions().map(p => p.actionId)).toEqual(["queue-b"]);
});

it("retains the existing clarify surface for modern server requests", async () => {
  const { c, answer } = conversation();await c.open();
  c.event(serverRequestEvent({ id: "srq-q", method: "clarify", params: { session_id: "live-a",
    questions: [{ qid: "q1", question: "Choose", choices: ["A", "B"] }] } })!);
  await c.respondClarify("srq-q", { q1: "A" });
  expect(answer).toHaveBeenCalledExactlyOnceWith("srq-q", "live-a", { answers: { q1: "A" } });
});

it("applies a cancellation buffered during resume after restoring the snapshot without leaving a stale card", async () => {
  const { c, request } = conversation();
  let release!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise(resolve => { release=resolve; }));
  const opening=c.open("stored-a");
  c.event({ type: "request.cancel", session_id: "live-a", payload: { id: "srq-a", method: "approval", reason: "interrupted" } });
  release({ session_id: "live-a", stored_session_id: "stored-a", messages: [], running: true, info: {}, open_requests: [approval()] });
  await opening;expect(c.getPendingActions()).toEqual([]);
  c.event(serverRequestEvent(approval())!);expect(c.getPendingActions()).toEqual([]);
});

it("restores locked and skipped clarify answers and sends only the unanswered tail", async () => {
  const { c, request, answer, events } = conversation();
  request.mockResolvedValueOnce({ session_id: "live-a", stored_session_id: "stored-a", messages: [], running: true, info: {},
    open_requests: [{ id: "srq-q", method: "clarify", params: { session_id: "live-a", questions: [
      { qid: "q0", question: "Locked", choices: ["A", "B"] },
      { qid: "q1", question: "Skipped" },
      { qid: "q2", question: "Remaining", choices: ["X", "Y"], multi_select: true },
    ], answers: { q0: "A", q1: null } } }] });
  await c.open("stored-a");
  expect(c.getPendingActions()[0].questions?.map(q => [q.id, q.answer])).toEqual([["q0", "A"], ["q1", null], ["q2", undefined]]);
  expect(events.find(e => e.type === "clarify.required")).toMatchObject({ questions: [
    { id: "q0", answer: "A" }, { id: "q1", answer: null }, { id: "q2" },
  ] });
  await expect(c.respondClarify("srq-q", { q0: "B" })).rejects.toThrow("각 질문");
  await c.respondClarify("srq-q", { q0: "B", q1: "override", q2: "X\nY" });
  expect(answer).toHaveBeenCalledExactlyOnceWith("srq-q", "live-a", { answers: { q2: '["X","Y"]' } });
});

it.each([true, false])("preserves new server requests buffered after a running=%s resume snapshot", async (running) => {
  const { c, request, answer } = conversation();
  await c.open();
  c.event(serverRequestEvent(approval("old-wire", "old-queue"))!);
  let release!: (value: Record<string, unknown>) => void;
  request.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const opening = c.open("stored-a");
  c.event(serverRequestEvent(approval("new-wire", "new-queue"))!);
  c.event(serverRequestEvent({ id: "new-question", method: "clarify", params: { session_id: "live-a",
    questions: [{ qid: "q0", question: "New question" }] } })!);
  release({ session_id: "live-a", stored_session_id: "stored-a", messages: [], running, info: {},
    pending_approval: null, pending_clarify: null, open_requests: [] });
  await opening;
  expect(c.getPendingActions().map(p => p.actionId)).toEqual(["new-queue", "new-question"]);
  expect(answer).not.toHaveBeenCalled();
  await c.respondApproval("new-queue", "deny");
  expect(answer).toHaveBeenCalledExactlyOnceWith("new-wire", "live-a", { choice: "deny", all: false });
  expect(c.getPendingActions().map(p => p.actionId)).toEqual(["new-question"]);
});
