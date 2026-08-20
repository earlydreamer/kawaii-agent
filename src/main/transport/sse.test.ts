import { describe, expect, it } from "vitest";
import { consumeJsonSse } from "./sse";

describe("consumeJsonSse", () => {
  it("parses comments, split data lines, and JSON payloads", async () => {
    const messages: Array<{ event: string; delta?: string }> = [];
    const encoder = new TextEncoder();
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(": keepalive\n\ndata: {\"event\":\"message."));
        controller.enqueue(encoder.encode("delta\",\"delta\":\"hello\"}\n\n"));
        controller.close();
      },
    }), { headers: { "Content-Type": "text/event-stream" } });

    await consumeJsonSse<{ event: string; delta?: string }>(response, (message) => messages.push(message));

    expect(messages).toEqual([{ event: "message.delta", delta: "hello" }]);
  });
});
