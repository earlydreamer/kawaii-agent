import type { ApprovalChoice, HermesMessage } from "../../shared/protocol";
import type { ChatMessage, WindowRole } from "../types";

export function resolveWindowRole(): WindowRole {
  const value = new URLSearchParams(window.location.search).get("window");
  return value === "activity" || value === "action" || value === "history" || value === "management" ? value : "character";
}

export function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function profileDisplayName(profileId?: string, model?: string): string {
  return profileId?.trim() || model?.trim() || "Hermes";
}

/** 서버가 session.info로 보고한 실제 프로필 — 고정 라벨과 다를 때만 ` → <실제>`를 붙인다. */
export function serverProfileSuffix(profileId: string | undefined, serverProfile: string | undefined): string {
  const actual = serverProfile?.trim();
  if (!actual || actual === profileId?.trim()) return "";
  return ` → ${actual}`;
}

export function appendAssistantDelta(
  messages: ChatMessage[],
  runId: string,
  delta: string,
): ChatMessage[] {
  const last = messages.at(-1);
  if (last?.role === "assistant" && last.runId === runId) {
    return [...messages.slice(0, -1), { ...last, text: `${last.text}${delta}` }];
  }
  return [...messages, { id: `assistant-${runId}`, role: "assistant", text: delta, runId }];
}

export function replaceAssistantFinal(
  messages: ChatMessage[],
  runId: string,
  output: string,
): ChatMessage[] {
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

export function toChatMessages(messages: HermesMessage[], keyPrefix = "history"): ChatMessage[] {
  return messages
    .map((message, index) => {
      const text = contentToText(message.content);
      const role = message.role === "user" || message.role === "assistant" ? message.role : undefined;
      const hermesId = typeof message.id === "string" && message.id.trim() ? message.id.trim() : undefined;
      return role && (text || message.images?.length)
        ? { id: hermesId ?? `${keyPrefix}-${index}`, role, text, ...(message.images ? { images: message.images } : {}) }
        : undefined;
    })
    .filter((message): message is ChatMessage => Boolean(message));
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

export function sanitizePreview(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 160);
}

export function characterStateLabel(state: string): string {
  return (
    {
      idle: "대기 중",
      thinking: "생각 중",
      speaking: "응답 중",
      working: "작업 중",
      "awaiting-action": "확인 필요",
      error: "연결 확인 필요",
      celebrating: "완료했어",
    }[state] ?? state
  );
}

export function approvalLabel(choice: ApprovalChoice): string {
  return {
    once: "이번 한 번 허용",
    session: "이 세션 동안 허용",
    always: "항상 허용",
    deny: "거부",
  }[choice];
}
