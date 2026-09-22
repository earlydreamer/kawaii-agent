import type { HermesMessage } from "./protocol";
import type { DisplayMessage } from "./surface-state";
import type { HarnessEvent } from "./events";

/** Official history plus the current UI turn. This is not a stored transcript. */
export function applyDisplayEvent(messages: DisplayMessage[], event: HarnessEvent): DisplayMessage[] {
  switch (event.type) {
    case "session.ready": return [];
    case "session.history": {
      if (event.loading) return messages;
      const incoming = toChatMessages(event.messages, event.prepend ? `hist-${messages.length}` : "hist");
      return event.prepend ? uniqueMessages([...incoming, ...messages]) : incoming;
    }
    case "conversation.user": return uniqueMessages([...messages, {
      id: `user-${event.runId}`, role: "user", text: event.text, runId: event.runId,
      images: event.images, delivery: event.delivery,
    }]);
    case "conversation.delivery": return messages.map((message) => message.role === "user" && message.runId === event.runId
      ? { ...message, delivery: event.status, ...(event.images ? { images: event.images } : {}),
          ...(event.text !== undefined ? { text: event.text } : {}) } : message);
    case "conversation.delta": return appendAssistantDelta(messages, event.runId, event.text);
    case "conversation.interim": return replaceAssistantFinal(messages, event.runId, event.text).map((message, index) =>
      message.role === "assistant" && message.runId === event.runId
        ? { ...message, id: `interim-${event.runId}-${index}`, runId: undefined } : message);
    case "run.completed": return replaceAssistantFinal(messages, event.runId, event.output);
    case "run.failed": return uniqueMessages([...messages, { id: `error-${event.runId}`, role: "system", text: event.message, runId: event.runId }]);
    case "run.cancelled": return uniqueMessages([...messages, { id: `cancelled-${event.runId}`, role: "system", text: "실행을 중단했어.", runId: event.runId }]);
    default: return messages;
  }
}

function uniqueMessages(messages: DisplayMessage[]): DisplayMessage[] {
  const seen = new Set<string>();
  return messages.filter((message) => !seen.has(message.id) && Boolean(seen.add(message.id)));
}

export function appendAssistantDelta(
  messages: DisplayMessage[],
  runId: string,
  delta: string,
): DisplayMessage[] {
  const last = messages.at(-1);
  if (last?.role === "assistant" && last.runId === runId) {
    return [...messages.slice(0, -1), { ...last, text: `${last.text}${delta}` }];
  }
  return [...messages, { id: `assistant-${runId}`, role: "assistant", text: delta, runId }];
}

export function replaceAssistantFinal(
  messages: DisplayMessage[],
  runId: string,
  output: string,
): DisplayMessage[] {
  const index = messages.findIndex(
    (message) => message.role === "assistant" && message.runId === runId,
  );
  if (index < 0) {
    return output
      ? [...messages, { id: `assistant-${runId}`, role: "assistant", text: output, runId }]
      : messages;
  }
  const next = [...messages];
  next[index] = { ...next[index], text: output || next[index].text };
  return next;
}

export function toChatMessages(messages: HermesMessage[], keyPrefix = "history"): DisplayMessage[] {
  return messages
    .map((message, index) => {
      const text = contentToText(message.content);
      const role = message.role === "user" || message.role === "assistant" ? message.role : undefined;
      const hermesId = typeof message.id === "string" && message.id.trim() ? message.id.trim() : undefined;
      return role && (text || message.images?.length)
        ? { id: hermesId ?? `${keyPrefix}-${index}`, role, text, ...(message.images ? { images: message.images } : {}) }
        : undefined;
    })
    .filter((message): message is DisplayMessage => Boolean(message));
}

export function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((item) =>
        typeof item === "object" && item !== null && "text" in item ? String(item.text) : "",
      )
      .filter(Boolean)
      .join("\n");
  }
  return "";
}
