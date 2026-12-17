import { parseProfilesSessionList, type ProfilesSessionList } from '../../../../../src/shared/session-list';

const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined;

/** origin_json에 빠진 방·토픽 값은 서버의 정규 세션 열에서 보충한다. */
export function parseMobileProfilesSessionList(payload: unknown): ProfilesSessionList {
  const parsed = parseProfilesSessionList(payload);
  const rows = (payload as { sessions: Record<string, unknown>[] }).sessions;
  const byId = new Map(rows.filter(row => row && typeof row.id === 'string').map(row => [row.id, row]));
  return {
    ...parsed,
    sessions: parsed.sessions.map(item => {
      const row = byId.get(item.id);
      if (!row) return item;
      const chatId = item.origin?.chatId ?? text(row.chat_id);
      const chatType = item.origin?.chatType ?? text(row.chat_type);
      const threadId = item.origin?.threadId ?? text(row.thread_id);
      if (!chatId && !chatType && !threadId) return item;
      return { ...item, origin: { ...item.origin, ...(chatId ? { chatId } : {}),
        ...(chatType ? { chatType } : {}), ...(threadId ? { threadId } : {}) } };
    }),
  };
}
