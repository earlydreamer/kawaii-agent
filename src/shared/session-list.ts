export interface SessionListItem {
  id: string;
  title?: string | null;
  model?: string;
  parentSessionId?: string;
  preview?: string;
}

export function parseGatewaySessionList(payload: unknown): SessionListItem[] {
  const rows = (payload as { sessions?: unknown } | null)?.sessions;
  if (!Array.isArray(rows)) throw new Error("서버의 세션 목록을 확인하지 못했어.");
  const sessions: SessionListItem[] = [];
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !row.id.trim()) throw new Error("서버의 세션 식별자를 확인하지 못했어.");
    const id = typeof row.resolved_id === "string" && row.resolved_id.trim() ? row.resolved_id : row.id;
    if (sessions.some((session) => session.id === id)) continue;
    sessions.push({ id, title: typeof row.title === "string" ? row.title : null,
      preview: typeof row.preview === "string" ? row.preview : undefined });
  }
  return sessions;
}
