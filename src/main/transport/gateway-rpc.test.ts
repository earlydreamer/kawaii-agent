import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayRpc, GatewayRpcError, GatewaySocketClosedError } from "./gateway-rpc";

class Socket extends EventTarget {
  readyState = 1;
  sent: Array<{ id: number; method: string; params: unknown }> = [];
  send(text: string) { this.sent.push(JSON.parse(text)); }
  close() { this.readyState = 3; this.dispatchEvent(new Event("close")); }
  receive(frame: unknown) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) })); }
}

afterEach(() => vi.useRealTimers());

async function connected(heartbeat = false) {
  const socket = new Socket();
  const onClose = vi.fn();
  const rpc = new GatewayRpc({ socketFactory: () => socket as unknown as WebSocket, timeoutMs: 100, onClose });
  const pending = rpc.connect("ws://example/api/ws?token=private");
  socket.receive({ method: "event", params: { type: "gateway.ready", payload: { heartbeat } } });
  await pending;
  return { rpc, socket, onClose };
}

describe("Gateway RPC", () => {
  it("does not publish ready or events from a socket closed during its handshake", async () => {
    const socket = new Socket();
    const rpc = new GatewayRpc({ socketFactory: () => socket as unknown as WebSocket });
    const events = vi.fn();
    rpc.onEvent(events);
    const pending = rpc.connect("ws://example");
    const rejected = expect(pending).rejects.toThrow("준비 직후");
    socket.receive({ method: "event", params: { type: "gateway.ready" } });
    socket.close();
    socket.receive({ method: "event", params: { type: "message.delta", session_id: "old" } });
    await rejected;
    expect(events).toHaveBeenCalledTimes(1);
  });
  it("waits for gateway.ready, correlates out-of-order responses, and preserves request identity in events", async () => {
    const { rpc, socket } = await connected();
    const events = vi.fn();
    rpc.onEvent(events);
    const first = rpc.request("session.list");
    const second = rpc.request("session.status", { session_id: "live-7" });
    socket.receive({ id: socket.sent[1].id, result: { running: true } });
    socket.receive({ method: "event", params: { type: "approval.request", session_id: "live-7", payload: { request_id: "approval-2" } } });
    socket.receive({ id: socket.sent[0].id, result: ["saved-4"] });
    expect(await first).toEqual(["saved-4"]);
    expect(await second).toEqual({ running: true });
    expect(events).toHaveBeenCalledWith({ type: "approval.request", session_id: "live-7", payload: { request_id: "approval-2" } });
    rpc.close();
  });

  it("rejects pending work on close without replay or leaking a server error", async () => {
    const { rpc, socket, onClose } = await connected();
    const failed = rpc.request("approval.respond", { request_id: "approval-2" });
    const assertion = expect(failed).rejects.toEqual(new GatewayRpcError(4004));
    socket.receive({ id: socket.sent[0].id, error: { code: 4004, message: "private-token secret text" } });
    await assertion;
    const pending = rpc.request("prompt.submit");
    const rejected = expect(pending).rejects.toThrow("접수 상태");
    socket.close();
    await rejected;
    rpc.close();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(socket.sent).toHaveLength(2);
  });

  it("keeps only the allowlisted owner reasons on a server error and drops any other free text", async () => {
    const { rpc, socket } = await connected();
    const known = rpc.request("prompt.submit").catch((error: GatewayRpcError) => error);
    socket.receive({ id: socket.sent[0].id, error: { code: 4090, message: "queued elsewhere", data: { reason: "SESSION_OWNER_UNCONFIRMED" } } });
    const knownError = await known as GatewayRpcError;
    expect(knownError).toBeInstanceOf(GatewayRpcError);
    expect(knownError.code).toBe(4090);
    expect(knownError.reason).toBe("SESSION_OWNER_UNCONFIRMED");
    const unknown = rpc.request("prompt.submit").catch((error: GatewayRpcError) => error);
    socket.receive({ id: socket.sent[1].id, error: { code: 4090, message: "x", data: { reason: "SOMETHING_ELSE" } } });
    expect((await unknown as GatewayRpcError).reason).toBeUndefined();
    rpc.close();
  });

  it("times out unknown submissions and ignores late acknowledgements", async () => {
    vi.useFakeTimers();
    const { rpc, socket } = await connected();
    const pending = rpc.request("prompt.submit");
    const rejected = expect(pending).rejects.toThrow("접수 여부");
    await vi.advanceTimersByTimeAsync(101);
    await rejected;
    socket.receive({ id: socket.sent[0].id, result: { accepted: true } });
    expect(socket.sent).toHaveLength(1);
    rpc.close();
  });

  it("fails a socket that opens without ready and detects a stalled advertised heartbeat", async () => {
    vi.useFakeTimers();
    const neverReady = new Socket();
    const rpc = new GatewayRpc({ socketFactory: () => neverReady as unknown as WebSocket, timeoutMs: 100 });
    const rejected = expect(rpc.connect("ws://example")).rejects.toThrow("연결이 종료");
    await vi.advanceTimersByTimeAsync(101);
    await rejected;
    const active = await connected(true);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(active.onClose).toHaveBeenCalledTimes(1);
    expect(active.socket.sent.every((frame) => frame.method === "gateway.ping")).toBe(true);
  });

  it("probes liveness even when the server does not advertise heartbeat", async () => {
    vi.useFakeTimers();
    const { socket, onClose } = await connected(false);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(socket.sent.some((frame) => frame.method === "gateway.ping")).toBe(true);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("counts an error response to gateway.ping as proof of liveness", async () => {
    vi.useFakeTimers();
    const { socket, onClose } = await connected(false);
    await vi.advanceTimersByTimeAsync(15_000);
    socket.receive({ id: "heartbeat", error: { code: -32601, message: "Method not found" } });
    await vi.advanceTimersByTimeAsync(44_000);
    expect(onClose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});


it("preserves close details after a handshake error and falls back when no close follows", async () => {
  vi.useFakeTimers();
  const socket = new Socket();
  const rpc = new GatewayRpc({ socketFactory: () => socket as unknown as WebSocket });
  const pending = rpc.connect("ws://example").catch((error) => error);
  socket.dispatchEvent(new Event("error"));
  const close = Object.assign(new Event("close"), { code: 4513, reason: "gateway_unavailable" });
  socket.dispatchEvent(close);
  expect(await pending).toMatchObject({ code: 4513, reason: "gateway_unavailable" });
  expect(await pending).toBeInstanceOf(GatewaySocketClosedError);
  const other = new Socket();
  const rpc2 = new GatewayRpc({ socketFactory: () => other as unknown as WebSocket });
  const failure = rpc2.connect("ws://example").catch((error) => error);
  other.dispatchEvent(new Event("error"));
  await vi.advanceTimersByTimeAsync(25);
  expect(await failure).not.toBeInstanceOf(GatewaySocketClosedError);
});

it.each([[true, "canonical"], [undefined, "legacy"], ["true", "legacy"]] as const)("selects wire mode for %s", async (authority, expected) => {
  const socket = new Socket();
  const rpc = new GatewayRpc({ socketFactory: () => socket as unknown as WebSocket });
  const pending = rpc.connect("ws://example");
  socket.receive({ method: "event", params: { type: "gateway.ready", payload: { session_authority: authority } } });
  await pending;
  expect(rpc.wireMode).toBe(expected);
  rpc.close();
});

it("sanitizes canonical error data and retains confirmation tokens", async () => {
  const { rpc, socket } = await connected();
  const result = rpc.request("session.mutate").catch((error) => error);
  socket.receive({ id: socket.sent[0].id, error: { code: 4001, message: "secret", data: {
    reason: "revision_conflict", revision: 3, execution_generation: 2, fields: ["model"], confirm: "token", private: "secret" } } });
  expect(await result).toMatchObject({ data: { reason: "revision_conflict", revision: 3, execution_generation: 2, fields: ["model"], confirm: "token" } });
  expect((await result as GatewayRpcError).serverMessage).toBeUndefined();
  const invalid = rpc.request("x").catch((error) => error);
  socket.receive({ id: socket.sent[1].id, error: { code: 4001, data: { reason: "free text", revision: 1.5, execution_generation: 1e100, fields: ["free text"] } } });
  expect((await invalid as GatewayRpcError).data).toBeUndefined();
  rpc.close();
});

it.each(["SESSION_OWNER_BUSY", "SESSION_OWNER_UNCONFIRMED", "SESSION_NOT_OWNED"] as const)("retains legacy reason %s", async (reason) => {
  const { rpc, socket } = await connected();
  const result = rpc.request("prompt.submit").catch((error) => error as GatewayRpcError);
  socket.receive({ id: socket.sent[0].id, error: { code: 4001, data: { reason } } });
  expect((await result as GatewayRpcError).reason).toBe(reason);
  rpc.close();
});
