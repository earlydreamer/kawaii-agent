export const SESSION_HISTORY_PAGE_SIZE = 20;

export interface SessionListItem {
  id: string;
  title?: string | null;
  model?: string;
  parentSessionId?: string;
}

export function parseSessionList(payload: unknown): SessionListItem[] {
  if (typeof payload !== "object" || payload === null) {
    return [];
  }
  const record = payload as Record<string, unknown>;
  const rows = Array.isArray(record.data) ? record.data : [];
  const sessions: SessionListItem[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) {
      continue;
    }
    const session = row as Record<string, unknown>;
    if (typeof session.id !== "string" || !session.id) {
      continue;
    }
    sessions.push({
      id: session.id,
      title: typeof session.title === "string" ? session.title : null,
      model: typeof session.model === "string" ? session.model : undefined,
      parentSessionId: typeof session.parent_session_id === "string"
        ? session.parent_session_id
        : undefined,
    });
  }
  return sessions;
}
