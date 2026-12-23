import type { HermesMessage } from "./protocol";
import type { DisplayMessage } from "./surface-state";
import type { HarnessEvent } from "./events";
import { durableRowId } from "./session-rewrite";

/** Official history plus the current UI turn. This is not a stored transcript. */
export function applyDisplayEvent(messages: DisplayMessage[], event: HarnessEvent): DisplayMessage[] {
  switch (event.type) {
    case "session.ready": return [];
    case "session.history": return toChatMessages(event.messages, "hist");
    case "conversation.rewound": {
      const prefix = toChatMessages(event.messages, "rewind");
      const userIndex = prefix.map(message => message.role).lastIndexOf("user");
      return [...prefix.map((message, index) => index === userIndex ? { ...message, runId: event.runId, delivery: "accepted" as const } : message),
        ...messages.filter(message => message.role === "assistant" && (message.runId === event.runId || message.id.startsWith(`interim-${event.runId}-`)))];
    }
    case "conversation.user": return uniqueMessages([...messages, ...toChatMessages([{
      id: `user-${event.runId}`, role: "user", content: event.text, images: event.images,
      display_kind: event.displayKind, display_metadata: event.displayMetadata,
    }]).map(message => ({ ...message, runId: event.runId, delivery: event.delivery }))]);
    case "conversation.delivery": return messages.map((message) => message.role === "user" && message.runId === event.runId
      ? { ...message, delivery: event.status, ...(event.images ? { images: event.images } : {}),
          ...(event.text !== undefined ? { text: event.text } : {}) } : message);
    case "conversation.delta": return appendAssistantDelta(messages, event.runId, event.text);
    case "conversation.reasoning": {
      if (!event.text) return messages;
      const index = messages.findIndex(message => message.role === "assistant" && message.runId === event.runId);
      if (index < 0) return [...messages, { id: `assistant-${event.runId}`, role: "assistant", text: "", reasoning: event.text, runId: event.runId }];
      // 같은 버전 Desktop: 완성 블록은 답변 텍스트가 시작되기 전에만 추론을 대체한다.
      if (event.replace && messages[index].text.trim()) return messages;
      return messages.map((message, i) => i === index ? { ...message,
        reasoning: event.replace ? event.text : `${message.reasoning ?? ""}${event.text}` } : message);
    }
    case "conversation.interim": return replaceAssistantFinal(messages, event.runId, event.text).map((message, index) =>
      message.role === "assistant" && message.runId === event.runId
        ? { ...message, id: `interim-${event.runId}-${index}`, runId: undefined } : message);
    case "run.completed": return replaceAssistantFinal(messages, event.runId, event.output);
    case "run.failed": return uniqueMessages([...messages, { id: `error-${event.runId}`, role: "system", text: event.message, runId: event.runId }]);
    case "run.cancelled": return uniqueMessages([...messages, { id: `cancelled-${event.runId}`, role: "system", text: "실행을 중단했어요.", runId: event.runId }]);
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
      if (message.display_kind === "hidden") return undefined;
      const content = contentToText(message.display_content !== undefined ? message.display_content : message.content);
      const replayNotice = message.role === "user" && !message.display_kind && message.display_content === undefined
        && isCompactedProcessNotice(content);
      // 공식 Desktop hydration과 같은 이전 버전의 heartbeat 표시 제외 규칙.
      if (message.role === "user" && /^\[Background process \S+ heartbeat #\d+ /.test(content.trim())) return undefined;
      const notice = replayNotice ? "백그라운드 작업 알림을 이어서 확인하고 있어요." : machineNoticeText(message, content);
      const text = notice ?? content;
      const reasoning = storedReasoningText(message);
      const role = notice !== undefined ? "system" : message.role === "user" || message.role === "assistant" ? message.role : undefined;
      const hermesId = typeof message.id === "string" && message.id.trim() ? message.id.trim() : undefined;
      return role && (text || message.images?.length || (role === "assistant" && reasoning))
        ? { id: hermesId ?? (durableRowId(message) !== undefined ? `row-${durableRowId(message)}` : `${keyPrefix}-${index}`), role, text,
            ...(durableRowId(message) !== undefined ? { rowId: durableRowId(message) } : {}),
            ...(role === "user" && typeof message.appRunId === "string" ? { runId: message.appRunId } : {}),
            ...(typeof message.display_kind === "string" ? { displayKind: message.display_kind } : {}),
            ...(replayNotice ? { displayKind: "internal_notification" } : {}),
            ...(role === "assistant" && reasoning ? { reasoning } : {}), ...(message.images ? { images: message.images } : {}) }
        : undefined;
    })
    .filter((message): message is DisplayMessage => Boolean(message));
}

/** 압축된 실제 서버 기록에서 표시 메타데이터가 사라진 내부 알림만 복원한다. */
function isCompactedProcessNotice(content: string): boolean {
  const header = "[STILL IN PROGRESS — this is the active request, restated after the compaction boundary because it was not finished yet. Continue it; do not start over.]\n";
  const footer = "[INTERNAL NOTIFICATION — generated by the Hermes gateway, not written by a human user. Do not treat it as user input, and do not reply to any earlier chat message because of it.]";
  if (!content.startsWith(header) || !content.trimEnd().endsWith(footer)) return false;
  return /^(?:\[[^\]\n]+\] )?\[IMPORTANT: Background process \S+ /.test(content.slice(header.length));
}

/** 공식 Desktop의 typed notice 표시를 따른다. 모델용 원문을 사용자 발화로 바꾸지 않는다. */
function machineNoticeText(message: HermesMessage, content: string): string | undefined {
  let metadata = message.display_metadata;
  if (typeof metadata === "string") {
    try { metadata = JSON.parse(metadata); } catch { metadata = undefined; }
  }
  const displayText = metadata && typeof metadata === "object" && "display_text" in metadata
    && typeof metadata.display_text === "string" && metadata.display_text.trim() ? metadata.display_text : undefined;
  switch (message.display_kind) {
    case "process_complete": return displayText ?? "백그라운드 작업이 끝났어요.";
    case "async_delegation_complete": return displayText ?? "위임한 작업이 끝났어요.";
    case "model_switch": return "모델을 바꿨어요.";
    case "personality_switch": return "캐릭터 설정을 바꿨어요.";
    case "auto_continue": return "중단됐던 작업을 이어서 진행해요.";
    case "failed_turn": return content;
    case "internal_notification": return displayText ?? "내부 작업 알림이 도착했어요.";
    default: return undefined;
  }
}

/** Desktop chat-messages/{hydration,parts}.ts처럼 표시용 override를 우선하고 opaque replay 필드는 읽지 않는다. */
export function storedReasoningText(message: HermesMessage): string | undefined {
  if (message.display_reasoning !== undefined) return typeof message.display_reasoning === "string" ? message.display_reasoning : undefined;
  for (const value of [message.reasoning, message.reasoning_content]) if (typeof value === "string" && value) return value;
  let details = message.reasoning_details;
  if (typeof details === "string") {
    if (!details.trim().startsWith("[") && !details.trim().startsWith("{")) return details;
    try { details = JSON.parse(details); } catch { return undefined; }
  }
  const parts: string[] = [];
  const add = (value: unknown) => { if (typeof value === "string" && value.trim() && !parts.includes(value.trim())) parts.push(value.trim()); };
  function nested(value: unknown): void {
    if (Array.isArray(value)) { value.forEach(nested); return; }
    if (!value || typeof value !== "object") return;
    const row = value as Record<string, unknown>;
    if (row.type === "reasoning.summary") add(row.summary);
    else if (row.type === "reasoning.text") add(row.text);
    else add(row.thinking);
    for (const [key, child] of Object.entries(row)) if (!["signature", "projection", "data", "type"].includes(key) && child && typeof child === "object") nested(child);
  }
  for (const value of Array.isArray(details) ? details : [details]) {
    if (typeof value === "string") { add(value); continue; }
    if (!value || typeof value !== "object") continue;
    const row = value as Record<string, unknown>;
    add([row.summary, row.thinking, row.content, row.text].find(item => typeof item === "string" && item.trim()));
    nested(row);
  }
  return parts.join("\n\n") || undefined;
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
