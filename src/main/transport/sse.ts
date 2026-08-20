import { createParser, type EventSourceMessage } from "eventsource-parser";

export class SseStreamGapError extends Error {
  constructor(message = "Hermes SSE stream ended before a terminal event was received.") {
    super(message);
    this.name = "SseStreamGapError";
  }
}

export async function consumeJsonSse<T>(
  response: Response,
  onMessage: (message: T) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (!response.body) {
    throw new SseStreamGapError("Hermes returned an SSE response without a readable body.");
  }

  const decoder = new TextDecoder();
  let parseError: Error | undefined;
  const parser = createParser({
    maxBufferSize: 2_000_000,
    onEvent: (message: EventSourceMessage) => {
      if (!message.data || message.data === "[DONE]") {
        return;
      }
      try {
        onMessage(JSON.parse(message.data) as T);
      } catch (error) {
        parseError = new Error(
          `Hermes SSE event was not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    onError: (error) => {
      parseError = new Error(`Hermes SSE parse error: ${error.message}`);
    },
  });

  for await (const chunk of response.body) {
    if (signal?.aborted) {
      return;
    }
    parser.feed(decoder.decode(chunk, { stream: true }));
    if (parseError) {
      throw parseError;
    }
  }

  parser.feed(decoder.decode());
  parser.reset({ consume: true });
  if (parseError) {
    throw parseError;
  }
}
