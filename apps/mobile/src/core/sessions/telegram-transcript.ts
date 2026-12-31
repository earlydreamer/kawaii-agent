import type { TranscriptMessage } from '../../../../../vendor/hermes-shared/src/gateway-events';
import { parseSessionTranscriptRows } from '../../../../../src/shared/session-history';

export const TELEGRAM_TAIL_LIMIT = 500;
export const TELEGRAM_TAIL_MAX_PAGES = 4;

/** REST의 표시 행을 RPC 이력과 같은 형태로 옮긴다. 도구 인자와 결과 본문은 보존하지 않는다. */
export function restTranscript(value: unknown): TranscriptMessage[] {
  return parseSessionTranscriptRows(value).sort((a, b) => a.id - b.id).map(message => ({
    role: message.role, row_id: message.id,
    text: message.role === 'tool' ? '' : message.text,
    ...(message.displayKind ? { display_kind: message.displayKind } : {}),
    ...(message.toolName ? { name: message.toolName } : {}),
    ...(message.toolCallId ? { tool_call_id: message.toolCallId } : {}),
    ...(message.toolCalls ? { tool_calls: message.toolCalls.map(call => ({
      ...(call.callId ? { id: call.callId } : {}), ...(call.name ? { function: { name: call.name } } : {}),
    })) } : {}),
    ...(message.error ? { is_error: true } : {}),
    ...(message.at !== undefined ? { timestamp: message.at / 1000 } : {}),
  }));
}

/** 응답이 요청한 저장 세션·프로필·최신 페이지에 속할 때만 표시용 행으로 바꾼다. */
export function telegramTranscript(value: unknown, storedId: string, profile: string, expectedOffset = 0): TranscriptMessage[] {
  if (!Number.isSafeInteger(expectedOffset) || expectedOffset < 0) throw new Error('메시지 페이지 오프셋이 올바르지 않아요.');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('메시지 응답 형식 오류');
  const body = value as Record<string, unknown>;
  if (body.session_id !== storedId || (body.profile != null && body.profile !== profile) || !Array.isArray(body.messages)) {
    throw new Error('메시지 응답의 대상이 달라요.');
  }
  if (!body.pagination || typeof body.pagination !== 'object' || Array.isArray(body.pagination)) throw new Error('메시지 페이지 형식 오류');
  const page = body.pagination as Record<string, unknown>;
  if ((page.limit !== undefined && page.limit !== TELEGRAM_TAIL_LIMIT)
    || (page.offset !== undefined && page.offset !== expectedOffset) || page.order !== 'latest'
    || (page.returned !== undefined && page.returned !== body.messages.length)
    || body.messages.length > TELEGRAM_TAIL_LIMIT) throw new Error('메시지 페이지가 요청과 달라요.');
  return restTranscript(value);
}

// Merge newest-first REST pages into a single ascending row_id list, preferring fresher pages on overlap.
export function concatTelegramPages(pagesNewestFirst: readonly TranscriptMessage[][]): TranscriptMessage[] {
  const byId = new Map<number, TranscriptMessage>();
  const withoutId: TranscriptMessage[] = [];
  for (const pageRows of pagesNewestFirst) {
    for (const row of pageRows) {
      if (typeof row.row_id === 'number' && Number.isSafeInteger(row.row_id)) {
        if (!byId.has(row.row_id)) byId.set(row.row_id, row);
      } else {
        withoutId.push(row);
      }
    }
  }
  return [...[...byId.entries()].sort((a, b) => a[0] - b[0]).map(([, row]) => row), ...withoutId];
}

/** REST 최신 페이지가 실제로 덮는 지점부터 기존 REST 행을 교체한다(되감기도 반영). */
export function replaceStoredTelegramTail(previous: TranscriptMessage[], latest: TranscriptMessage[]): TranscriptMessage[] {
  if (!latest.length) return previous;
  const floor = Math.min(...latest.map(row => row.row_id!));
  return [...previous.filter(row => typeof row.row_id === 'number' && row.row_id < floor), ...latest];
}

/** 서버 행은 row_id로 교체하고, 기존의 앞쪽 행과 식별자 없는 로컬 행은 보존한다. */
export function mergeTelegramTail(previous: TranscriptMessage[], latest: TranscriptMessage[]): TranscriptMessage[] {
  if (!latest.length) return previous;
  const idOf = (row: TranscriptMessage) => typeof row.row_id === 'number' && Number.isSafeInteger(row.row_id) ? row.row_id : undefined;
  const latestIds = new Set(latest.flatMap(row => idOf(row) === undefined ? [] : [idOf(row)!]));
  if (!latestIds.size) return previous;
  const low = Math.min(...latestIds);
  const high = Math.max(...latestIds);
  const matchedTools = new Set<number>();
  const coveredTool = (row: TranscriptMessage, index: number): boolean => {
    if (row.role !== 'tool' || typeof row.tool_call_id !== 'string' || !row.tool_call_id) return false;
    const before = previous.slice(0, index).reverse().map(idOf).find(id => id !== undefined);
    const after = previous.slice(index + 1).map(idOf).find(id => id !== undefined);
    if (before === undefined && after === undefined) return false;
    const matches = latest.filter(candidate => {
      const id = idOf(candidate);
      if (candidate.role !== 'tool' || candidate.tool_call_id !== row.tool_call_id || id === undefined
        || matchedTools.has(id) || (before !== undefined && id <= before) || (after !== undefined && id >= after)
        || (row.name && candidate.name && row.name !== candidate.name)) return false;
      return !latest.some(boundary => {
        const boundaryId = idOf(boundary);
        return (boundary.role === 'user' || boundary.role === 'system') && boundaryId !== undefined
          && ((before !== undefined && boundaryId > before && boundaryId < id)
            || (after !== undefined && boundaryId > id && boundaryId < after));
      });
    });
    if (matches.length !== 1) return false;
    matchedTools.add(idOf(matches[0])!);
    return true;
  };
  const stored = new Map<number, { message: TranscriptMessage; leading: TranscriptMessage[] }>();
  let leading: TranscriptMessage[] = [];
  previous.forEach((message, index) => {
    const id = idOf(message);
    if (id === undefined) {
      if (!coveredTool(message, index)) leading.push(message);
      return;
    }
    // 최신 페이지가 덮는 구간에서 사라진 행은 이전 투영을 남기지 않는다.
    if (id >= low && id <= high && !latestIds.has(id)) {
      return;
    }
    stored.set(id, { message, leading });
    leading = [];
  });
  const trailing = leading;
  for (const message of latest) {
    const id = message.row_id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) { trailing.push(message); continue; }
    stored.set(id, { message, leading: stored.get(id)?.leading ?? [] });
  }
  return [...[...stored.entries()].sort((a, b) => a[0] - b[0]).flatMap(([, row]) => [...row.leading, row.message]), ...trailing];
}
