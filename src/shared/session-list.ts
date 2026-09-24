/**
 * `session.list`는 offset·cursor 없이 최근 활동순 limit만 받는다. 목록은 이 단위로 limit을 늘려
 * 다시 조회하고, 앱 상한에서 멈춘다.
 */
export const SESSION_LIST_STEP = 200;
export const SESSION_LIST_MAX = 1000;

export interface SessionListItem {
  id: string;
  title?: string | null;
  model?: string;
  parentSessionId?: string;
  preview?: string;
  /** 이 프로세스가 소유한 live 세션에 진행 중인 run이 있음 */
  running?: boolean;
  /** 이 프로세스가 소유한 live 세션에 대기 중인 승인·질의가 있음 */
  pendingAction?: boolean;
  /** live 상태를 확인하지 못한 세션 (재개 실패·단절·불확실) */
  uncertain?: boolean;
  /** 서버에는 활성이지만 이 프로세스가 소유하지 않는 세션 (active_list 대조) */
  externalActive?: boolean;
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
