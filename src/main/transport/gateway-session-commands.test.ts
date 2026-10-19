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
