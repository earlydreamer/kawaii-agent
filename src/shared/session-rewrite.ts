import type { HermesMessage } from "./protocol";
import { userMessageDisplayText } from "./user-message-text";

/** v0.22.2 session.history의 durable row와 Desktop rewind.ts의 마지막 턴 재생 경계. */
export interface LastReplyTarget {
  rowId: number;
  text: string;
  imagePaths: string[];
  userIndex: number;
  survivors: number[];
}

export function durableRowId(message: HermesMessage): number | undefined {
  const value = message.row_id ?? message._row_id ?? (typeof message.id === "number" ? message.id : undefined);
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function lastReplyTarget(messages: HermesMessage[], expectedRowId?: number): LastReplyTarget {
  const fromEnd = [...messages].reverse().findIndex(message => message.role === "user" && message.display_kind !== "hidden");
  const userIndex = fromEnd < 0 ? -1 : messages.length - 1 - fromEnd;
  const user = messages[userIndex], rowId = user && durableRowId(user);
  if (!user || rowId === undefined || (expectedRowId !== undefined && expectedRowId !== rowId)) {
    throw new Error("마지막 질문의 서버 기록 ID를 확인하지 못했어요. 기록을 새로 읽고 다시 선택해주세요.");
  }
  if (user.display_kind && user.display_kind !== "skill_invocation") throw new Error("이 종류의 입력은 마지막 답변 재생성을 지원하지 않아요. 원본 기록을 유지했어요.");
  if (!messages.slice(userIndex + 1).some(message => message.role === "assistant" && typeof message.text === "string" && message.text.trim())) {
    throw new Error("재생성할 마지막 답변을 서버 기록에서 확인하지 못했어요.");
  }
  if (typeof user.text !== "string") throw new Error("원래 질문을 재구성할 수 없어요. 원본 기록을 유지했어요.");
  // 공식 Desktop처럼 확장 Context 본문은 제거하고 원문과 @file/@image 참조를 재생한다.
  const projected = userMessageDisplayText(user.text);
  if (!projected.trim() || /data:image\/|\[이미지 데이터 생략\]|\[screenshot\]/i.test(projected)) {
    throw new Error("첨부의 원래 참조를 재구성할 수 없어요. 원본 기록을 유지했어요.");
  }
  const imagePaths: string[] = [];
  const text = projected.replace(/^@image:(?:"([^"\r\n]+)"|'([^'\r\n]+)'|`([^`\r\n]+)`|([^\r\n]+))\r?$|^\[Image attached at: ([^\]\r\n]+)\]\r?$/gm, (_match, double, single, code, plain, legacy) => {
    const path = String(double || single || code || plain || legacy).trim();
    if (path) imagePaths.push(path);
    return "";
  }).trim();
  if (/\[Image attached(?: at)?:/i.test(text)) throw new Error("이미지의 원래 참조를 재구성할 수 없어요. 원본 기록을 유지했어요.");
  if (!text && !imagePaths.length) throw new Error("원래 질문을 재구성할 수 없어요. 원본 기록을 유지했어요.");
  return { rowId, text, imagePaths, userIndex, survivors: [...new Set(messages.slice(0, userIndex).flatMap(message => {
    const id = durableRowId(message); return id === undefined ? [] : [id];
  }))] };
}

/** 같은 버전 Desktop처럼 공식 old→new map에 없는 계보 row는 유지하고 null만 지운다. */
export function rebindSurvivors(messages: HermesMessage[], raw: unknown): HermesMessage[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return messages.map(message => ({ ...message, row_id: undefined, _row_id: undefined, id: typeof message.id === "number" ? undefined : message.id }));
  const map = raw as Record<string, unknown>;
  return messages.map(message => {
    const id = durableRowId(message);
    if (id === undefined || !Object.hasOwn(map, String(id))) return message;
    const next = map[String(id)];
    const valid = typeof next === "number" && Number.isSafeInteger(next) && next > 0 ? next : undefined;
    return { ...message, row_id: valid, ...(Object.hasOwn(message, "_row_id") ? { _row_id: valid } : {}), ...(typeof message.id === "number" ? { id: valid } : {}) };
  });
}
