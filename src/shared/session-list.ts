/**
 * `session.list`는 offset·cursor 없이 최근 활동순 limit만 받는다. 목록은 이 단위로 limit을 늘려
 * 다시 조회하고, 앱 상한에서 멈춘다.
 */
export const SESSION_LIST_STEP = 200;
export const SESSION_LIST_MAX = 1000;
/**
 * 원격 REST 목록(`/api/profiles/sessions`)은 페이지 크기·프로필당 과조회 모두
 * 500에서 잘린다. 이 값을 넘는 조회는 서버가 더 오래된 행을 돌려주지 않는다.
 */
export const SESSION_LIST_REST_MAX = 500;
/** 서버 인간 목록에서 빠지는 내부 출처. REST 목록의 '대화' 슬라이스에서도 제외한다. */
export const SESSION_LIST_INTERNAL_SOURCES = ["kanban", "tool", "oneshot"] as const;
/** `source="cron"` 실행 세션은 별도 슬라이스로 조회해 대화 목록을 밀어내지 않게 한다. */
export const SESSION_LIST_CRON_SOURCE = "cron";

export interface SessionOrigin {
  platform?: string;
  transportProfile?: string;
  chatId?: string;
  chatType?: string;
  chatName?: string;
  threadId?: string;
  /** origin_json의 토픽 기술문. 서버가 보장하는 주제 이름이 아니라 표시용 보조 텍스트다. */
  chatTopic?: string;
}

export interface SessionListItem {
  id: string;
  title?: string | null;
  model?: string;
  parentSessionId?: string;
  preview?: string;
  /** 서버가 보고한 출처(source). 목록 분류에 쓴다. 없으면 구버전 서버의 행이다. */
  source?: string;
  /** 라우팅 세션 키(프로필 네임스페이스·플랫폼·방·토픽이 담긴 결정론적 문자열). */
  sessionKey?: string;
  /** 메시지 채널 출처 메타데이터. origin_json의 필요 키만 추출한 것. */
  origin?: SessionOrigin;
  /** 정규화된 epoch ms. REST 목록만 제공한다. */
  startedAt?: number;
  lastActive?: number;
  pinned?: boolean;
  hidden?: boolean;
  archived?: boolean;
  /** 이 프로세스가 소유한 live 세션에 진행 중인 run이 있음 */
  running?: boolean;
  /** 이 프로세스가 소유한 live 세션에 대기 중인 승인·질의가 있음 */
  pendingAction?: boolean;
  /** live 상태를 확인하지 못한 세션 (재개 실패·단절·불확실) */
  uncertain?: boolean;
  /** 서버에는 활성이지만 이 프로세스가 소유하지 않는 세션 (active_list 대조) */
  externalActive?: boolean;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function epochMs(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  // 서버 시각은 초 단위 epoch다.
  return value * 1000;
}

/** `origin_json` 문자열에서 목록 분류에 필요한 키만 골라낸다. 원문은 renderer로 통째로 넘기지 않는다. */
function parseOrigin(value: unknown): SessionOrigin | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  let row: unknown;
  try { row = JSON.parse(value); } catch { return undefined; }
  if (!row || typeof row !== "object") return undefined;
  const record = row as Record<string, unknown>;
  const origin: SessionOrigin = {
    platform: text(record.platform),
    chatId: text(record.chat_id),
    chatType: text(record.chat_type),
    chatName: text(record.chat_name),
    threadId: text(record.thread_id),
    chatTopic: text(record.chat_topic),
  };
  return Object.values(origin).some(Boolean) ? origin : undefined;
}

export function parseGatewaySessionList(payload: unknown): SessionListItem[] {
  const rows = (payload as { sessions?: unknown } | null)?.sessions;
  if (!Array.isArray(rows)) throw new Error("서버의 세션 목록을 확인하지 못했어요.");
  const sessions: SessionListItem[] = [];
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !row.id.trim()) throw new Error("서버의 세션 식별자를 확인하지 못했어요.");
    const id = typeof row.resolved_id === "string" && row.resolved_id.trim() ? row.resolved_id : row.id;
    if (sessions.some((session) => session.id === id)) continue;
    sessions.push({ id, title: typeof row.title === "string" ? row.title : null,
      preview: typeof row.preview === "string" ? row.preview : undefined,
      source: text(row.source), startedAt: epochMs(row.started_at) });
  }
  return sessions;
}

export interface ProfilesSessionList {
  sessions: SessionListItem[];
  /** 서버가 보고한 필터 적용 후 전체 행 수. */
  total: number;
  /** 프로필별 실패가 담긴 서버 응답. 부분 실패는 빈 목록이 아니라 오류로 다룬다. */
  errors: Array<{ profile?: string; error?: string }>;
}

/**
 * `GET /api/profiles/sessions` 응답을 세션 목록으로 정규화한다.
 * REST 행은 압축 계보가 이미 tip으로 투영돼 resolved_id가 없으므로 id로만 중복을 제거한다.
 */
export function parseProfilesSessionList(payload: unknown): ProfilesSessionList {
  const body = payload as Record<string, unknown> | null;
  const rows = body?.sessions;
  if (!Array.isArray(rows)) throw new Error("서버의 세션 목록을 확인하지 못했어요.");
  const sessions: SessionListItem[] = [];
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !row.id.trim()) throw new Error("서버의 세션 식별자를 확인하지 못했어요.");
    if (sessions.some((session) => session.id === row.id)) continue;
    const origin = parseOrigin(row.origin_json);
    const transportProfile = text(row.transport_profile);
    if (origin && transportProfile) origin.transportProfile = transportProfile;
    sessions.push({
      id: row.id,
      title: typeof row.title === "string" ? row.title : null,
      preview: text(row.preview),
      source: text(row.source),
      sessionKey: text(row.session_key),
      origin: origin ?? (transportProfile ? { transportProfile } : undefined),
      startedAt: epochMs(row.started_at),
      lastActive: epochMs(row.last_active ?? row.last_activity_at),
      pinned: row.pinned === true || undefined,
      hidden: row.hidden === true || row.hidden === 1 || undefined,
      archived: row.archived === true || undefined,
    });
  }
  const errors = Array.isArray(body?.errors)
    ? body.errors.filter((entry): entry is { profile?: string; error?: string } => Boolean(entry) && typeof entry === "object")
    : [];
  return { sessions, total: typeof body?.total === "number" ? body.total : sessions.length, errors };
}
