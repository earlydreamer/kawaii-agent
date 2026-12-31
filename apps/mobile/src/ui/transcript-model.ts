import type { TranscriptMessage } from '../../../../vendor/hermes-shared/src/gateway-events';
import { sessionDisplayText } from '../../../../src/shared/session-display';
import { displayPreview, visibleMessages, type VisibleMessage } from './inbox-model';

export type ConversationRow = ({ kind: 'message' } & VisibleMessage)
  | { kind: 'tool'; key: string; name: string; status: '결과 확인 전' | '결과 도착' | '오류' };
export type ConversationItem = Extract<ConversationRow, { kind: 'message' }>
  | { kind: 'toolGroup'; key: string; tools: Extract<ConversationRow, { kind: 'tool' }>[] };

/** 연속한 도구 기록은 본문의 위치를 유지한 채 하나의 접힌 묶음으로 표시한다. */
export function groupConversationRows(rows: ConversationRow[]): ConversationItem[] {
  const items: ConversationItem[] = [];
  for (const row of rows) {
    if (row.kind === 'message') { items.push(row); continue; }
    const last = items.at(-1);
    if (last?.kind === 'toolGroup') last.tools.push(row);
    else items.push({ kind: 'toolGroup', key: `group:${row.key}`, tools: [row] });
  }
  return items;
}

// Return newest-first items for an inverted FlatList where offset 0 is the conversation bottom.
export function invertedConversationItems(items: readonly ConversationItem[]): ConversationItem[] {
  return [...items].reverse();
}

// In an inverted FlatList, offset 0 is always the latest bottom regardless of total content height.
export function isNearConversationBottom(offsetY: number, threshold = 64): boolean {
  return !Number.isFinite(offsetY) || offsetY <= threshold;
}

/** 접어 둔 도구 기록은 본문에서 빼되, 펼치면 원래 순서와 상태를 복원한다. */
export function visibleConversationRows(rows: ConversationRow[], showTools: boolean): ConversationRow[] {
  return showTools ? rows : rows.filter(row => row.kind !== 'tool');
}

/** Desktop의 hidden/model_only 표시 경계. 내부 행은 도구를 포함해 화면에 내보내지 않는다. */
function painted(message: TranscriptMessage): boolean {
  const text = typeof message.text === 'string' ? message.text : typeof message.content === 'string' ? message.content : '';
  return sessionDisplayText(message.role, text, message.display_kind, message.display_metadata) !== null;
}

const safeName = (value: unknown): string => typeof value === 'string' && value.trim() ? value.trim().slice(0, 100) : '도구';
const resultId = (message: TranscriptMessage): string | undefined =>
  typeof message.tool_call_id === 'string' && message.tool_call_id ? message.tool_call_id : undefined;
const isError = (message: TranscriptMessage): boolean => message.is_error === true || message.error === true || message.display_kind === 'error';

/** 영속된 호출과 결과는 이름·서버가 남긴 오류 여부만 보이고 인자·결과 본문은 사용하지 않는다. */
export function conversationRows(messages: TranscriptMessage[]): ConversationRow[] {
  const rows = messages.filter(painted);
  const pending = new Map<string, string>();
  const results = new Map<string, TranscriptMessage>();
  const matchedResults = new Set<number>();
  rows.forEach((row, index) => {
    if (row.role === 'user' || row.role === 'system') pending.clear();
    if (row.role === 'assistant' && Array.isArray(row.tool_calls)) row.tool_calls.forEach((value: unknown, callIndex: number) => {
      if (!value || typeof value !== 'object') return;
      const call = value as Record<string, unknown>;
      const callId = typeof call.call_id === 'string' ? call.call_id : typeof call.id === 'string' ? call.id : undefined;
      if (callId) pending.set(callId, `${index}:${callIndex}`);
    });
    const id = row.role === 'tool' ? resultId(row) : undefined;
    const owner = id ? pending.get(id) : undefined;
    if (owner && id) { results.set(owner, row); matchedResults.add(index); pending.delete(id); }
  });
  const out: ConversationRow[] = [];
  rows.forEach((message, index) => {
    const key = typeof message.row_id === 'number' ? `row:${message.row_id}` : `local:${index}`;
    if (message.role === 'tool') {
      if (!matchedResults.has(index)) out.push({ kind: 'tool', key: `${key}:result`, name: safeName(message.name),
        status: isError(message) ? '오류' : '결과 도착' });
      return;
    }
    const text = typeof message.text === 'string' ? message.text : typeof message.content === 'string' ? message.content : '';
    const display = sessionDisplayText(message.role, text, message.display_kind, message.display_metadata);
    const body = message.role === 'user' && display?.trimStart().startsWith('[OUT-OF-BAND USER MESSAGE')
      ? displayPreview(display) : display;
    const bubble = visibleMessages([{ ...message, text: body ?? '', content: undefined }])[0];
    if (bubble) out.push({ kind: 'message', ...bubble, key });
    if (message.role !== 'assistant' || !Array.isArray(message.tool_calls)) return;
    message.tool_calls.forEach((value: unknown, callIndex: number) => {
      if (!value || typeof value !== 'object') return;
      const call = value as Record<string, unknown>;
      const fn = call.function && typeof call.function === 'object' ? call.function as Record<string, unknown> : {};
      const result = results.get(`${index}:${callIndex}`);
      out.push({ kind: 'tool', key: `${key}:tool:${callIndex}`, name: safeName(fn.name ?? call.name ?? result?.name),
        status: result ? isError(result) ? '오류' : '결과 도착' : '결과 확인 전' });
    });
  });
  return out;
}
