/**
 * 모바일 세션 목록 조회. 데스크톱 `controller.ts`의 REST 슬라이스·WS 폴백 경로를 그대로 따른다.
 * REST 라우트가 없는 구버전 서버(404)만 WS `session.list`로 폴백하고, 인증·일시 오류는 감추지 않는다.
 */
import { HttpError } from '../auth/auth-owner';
import { parseGatewaySessionList, SESSION_LIST_CRON_SOURCE, SESSION_LIST_INTERNAL_SOURCES, SESSION_LIST_MAX, SESSION_LIST_REST_MAX, SESSION_LIST_STEP, type SessionListItem } from '../../../../../src/shared/session-list';
import { sortByActivity } from '../../../../../src/shared/session-groups';
import { parseMobileProfilesSessionList } from './mobile-session-list';

export interface SessionListResult {
  sessions: SessionListItem[];
  mayHaveMore: boolean;
  serverCapped: boolean;
  via: 'rest' | 'ws';
}

export interface SessionListDeps {
  /** AuthOwner.request 래핑. HttpError는 그대로 throw해야 404 폴백을 판단할 수 있다. */
  rest(path: string): Promise<unknown>;
  ws(method: 'session.list', params: object): Promise<unknown>;
}

export interface SessionListOptions {
  profile?: string;
  limit: number;
  /** 이전 조회에서 REST 라우트가 없다고 확인된 연결이면 true. REST를 건너뛴다. */
  restUnavailable: boolean;
}

/** 목록 한 번 조회의 결과. restUnavailable은 이번 조회 뒤 REST 사용 가능 여부를 기억하는 데 쓴다. */
export type SessionListFetch = SessionListResult & { restUnavailable: boolean };

const CONVERSATION_EXCLUDE_SOURCES = [SESSION_LIST_CRON_SOURCE, ...SESSION_LIST_INTERNAL_SOURCES].join(',');

/** 데스크톱 `GatewayConnection.listSessionsRest`와 같은 쿼리 문자열을 만든다. */
function restPath(profile: string, limit: number, slice: { source: string } | { excludeSources: string }): string {
  const params = [
    `profile=${encodeURIComponent(profile)}`,
    `limit=${limit}`,
    'source' in slice ? `source=${encodeURIComponent(slice.source)}` : `exclude_sources=${encodeURIComponent(slice.excludeSources)}`,
    'archived=exclude',
    'order=recent',
  ];
  return `/api/profiles/sessions?${params.join('&')}`;
}

async function fetchRestSessionSlices(deps: SessionListDeps, profile: string, limit: number): Promise<SessionListResult> {
  const sliceLimit = Math.min(limit, SESSION_LIST_REST_MAX);
  // 대화 슬라이스와 cron 슬라이스를 따로 조회해야 혼합 목록에서 대화가 밀려나지 않는다.
  const [conversations, runs] = await Promise.all([
    deps.rest(restPath(profile, sliceLimit, { excludeSources: CONVERSATION_EXCLUDE_SOURCES })),
    deps.rest(restPath(profile, sliceLimit, { source: SESSION_LIST_CRON_SOURCE })),
  ]);
  const conv = parseMobileProfilesSessionList(conversations);
  const cron = parseMobileProfilesSessionList(runs);
  if (conv.errors.length || cron.errors.length) throw new Error('세션 목록의 일부를 읽지 못했어요.');
  const merged = new Map<string, SessionListItem>();
  for (const session of [...conv.sessions, ...cron.sessions]) merged.set(session.id, session);
  const sessions = [...merged.values()].sort(sortByActivity);
  const mayHaveMore = conv.total > conv.sessions.length || cron.total > cron.sessions.length;
  // 서버는 프로필당 500행까지만 과조회한다. 더 오래된 행은 이 경로로 얻을 수 없다.
  return { sessions, mayHaveMore, serverCapped: sliceLimit >= SESSION_LIST_REST_MAX && mayHaveMore, via: 'rest' };
}

async function fetchWsSessionList(deps: SessionListDeps, opts: SessionListOptions): Promise<SessionListResult> {
  const payload = await deps.ws('session.list', {
    ...(opts.profile ? { profile: opts.profile } : {}), limit: opts.limit, include_hidden: false,
  });
  const sessions = parseGatewaySessionList(payload);
  // 압축 계보가 합쳐져 중복이 빠지기 전의 행 수로 서버가 limit을 채웠는지 판단한다.
  const returned = (payload as { sessions: unknown[] }).sessions.length;
  return { sessions, mayHaveMore: returned >= opts.limit, serverCapped: false, via: 'ws' };
}

/**
 * 세션 목록을 가져온다. profile이 있고 REST가 쓸 수 있으면 REST 슬라이스를 쓰고,
 * REST 404일 때만 WS로 폴백한다.
 */
export async function fetchSessionList(deps: SessionListDeps, opts: SessionListOptions): Promise<SessionListFetch> {
  if (!opts.profile || opts.restUnavailable) {
    return { ...(await fetchWsSessionList(deps, opts)), restUnavailable: opts.restUnavailable };
  }
  try {
    return { ...(await fetchRestSessionSlices(deps, opts.profile, opts.limit)), restUnavailable: false };
  } catch (error) {
    if (!(error instanceof HttpError && error.statusCode === 404)) throw error;
    return { ...(await fetchWsSessionList(deps, opts)), restUnavailable: true };
  }
}

/**
 * 다음 조회 limit. 상한(REST 500, WS 1000)에 닿았으면 null이다.
 * `session.list`에는 offset이 없으므로 limit을 늘려 다시 조회한다.
 */
export function nextLimit(shown: number, via: 'rest' | 'ws'): number | null {
  const cap = via === 'rest' ? SESSION_LIST_REST_MAX : SESSION_LIST_MAX;
  if (shown >= cap) return null;
  return Math.min(shown + SESSION_LIST_STEP, cap);
}
