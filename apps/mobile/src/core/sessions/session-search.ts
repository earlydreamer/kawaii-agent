import { parseProfilesSessionList, SESSION_LIST_INTERNAL_SOURCES, type SessionListItem } from '../../../../../src/shared/session-list';
import type { CronJobRow } from './cron';
import type { SessionPin } from './pins';
import { parseMobileProfilesSessionList } from './mobile-session-list';

export const SESSION_SEARCH_LIMIT = 100;
export type SessionSearchFilter = 'all' | 'conversation' | 'telegram' | 'messaging' | 'api' | 'cron' | 'other';
export type SessionSearchHit = SessionListItem & { searchProfile?: string };

// sessionArea의 출처 분류와 같은 값이다. origin만 Telegram인 기록은 서버 source 필터가 알 수 없으므로 로컬 목록에서 추가한다.
const sources: Record<Exclude<SessionSearchFilter, 'all' | 'other'>, readonly string[]> = {
  conversation: ['cli', 'codex', 'desktop', 'gateway', 'gui', 'local', 'tui'],
  telegram: ['telegram'],
  messaging: ['discord', 'slack', 'mattermost', 'matrix', 'signal', 'whatsapp', 'bluebubbles', 'photon',
    'homeassistant', 'email', 'sms', 'weixin', 'wecom', 'qqbot', 'yuanbao', 'dingtalk', 'feishu'],
  api: ['api', 'api_server', 'webhook'],
  cron: ['cron'],
};

/** 공식 검색은 세션 ID와 저장된 메시지·제목을 찾고 최대 100건을 반환한다. */
export function sessionSearchPath(query: string, profile: string, filter: SessionSearchFilter = 'all'): string {
  const included = filter !== 'all' && filter !== 'other' ? sources[filter] : [];
  const excluded = filter === 'other'
    ? [...SESSION_LIST_INTERNAL_SOURCES, ...Object.values(sources).flat()]
    : [...SESSION_LIST_INTERNAL_SOURCES];
  return `/api/sessions/search?q=${encodeURIComponent(query)}&limit=${SESSION_SEARCH_LIMIT}`
    + `&exclude_sources=${encodeURIComponent(excluded.join(','))}`
    + (included.length ? `&sources=${encodeURIComponent(included.join(','))}` : '')
    + (profile ? `&profile=${encodeURIComponent(profile)}` : '');
}

/** 검색 결과에는 메시지 조각도 있지만 앱은 도구 원문을 표시하지 않으므로 목록 메타데이터만 쓴다. */
export function parseSessionSearch(value: unknown, profile: string): SessionSearchHit[] {
  if (!value || typeof value !== 'object' || !Array.isArray((value as Record<string, unknown>).results)) {
    throw new Error('대화 검색 결과 형식을 확인하지 못했어.');
  }
  const results = (value as { results: unknown[] }).results;
  const rows = results.map(raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('대화 검색 결과 형식을 확인하지 못했어.');
    const row = raw as Record<string, unknown>;
    if (typeof row.session_id !== 'string' || !row.session_id.trim()
      || (profile && typeof row.profile === 'string' && row.profile !== profile)) {
      throw new Error('대화 검색 결과의 대상을 확인하지 못했어.');
    }
    const normalized: Record<string, unknown> = { ...row, id: row.session_id, started_at: row.started_at ?? row.session_started };
    return normalized;
  }).filter(row => row.archived !== true && row.archived !== 1 && row.hidden !== true && row.hidden !== 1);
  const profiles = new Map(rows.map(row => [row.id, typeof row.profile === 'string' ? row.profile : undefined]));
  return parseProfilesSessionList({ sessions: rows }).sessions.map(item => ({
    ...item, ...(profiles.get(item.id) ? { searchProfile: profiles.get(item.id) } : {}),
  }));
}

/** 목록 밖 검색 행은 단건 상세에서 숨김·보관·소속을 확인해야 표시할 수 있다. */
export async function verifySearchHits(
  hits: SessionSearchHit[], listed: readonly SessionListItem[], profile: string, read: (path: string) => Promise<unknown>,
): Promise<{ rows: SessionListItem[]; listedIds: string[]; failed: number }> {
  const listedSet = new Set(listed.map(item => item.id));
  const listedIds = hits.filter(hit => listedSet.has(hit.id)).map(hit => hit.id);
  const pending = hits.filter(hit => !listedSet.has(hit.id));
  const rows: SessionListItem[] = [];
  let failed = 0;
  let index = 0;
  const readNext = async () => {
    for (;;) {
      const hit = pending[index++];
      if (!hit) return;
      try {
        const expectedProfile = profile || hit.searchProfile;
        if (!expectedProfile) throw new Error('프로필 미확인');
        const value = await read(`/api/sessions/${encodeURIComponent(hit.id)}${profile ? `?profile=${encodeURIComponent(profile)}` : ''}`);
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('상세 형식 오류');
        const row = value as Record<string, unknown>;
        const flag = (v: unknown) => v === true || v === false || v === 1 || v === 0;
        if (row.id !== hit.id || row.profile !== expectedProfile || !flag(row.hidden) || !flag(row.archived)
          || !('source' in row) || (row.source !== null && typeof row.source !== 'string')
          || (hit.source && hit.source !== row.source)) throw new Error('상세 대상 미확인');
        if (row.hidden === true || row.hidden === 1 || row.archived === true || row.archived === 1
          || (typeof row.source === 'string' && (SESSION_LIST_INTERNAL_SOURCES as readonly string[]).includes(row.source))) continue;
        const verified = parseMobileProfilesSessionList({ sessions: [row] }).sessions[0];
        if (!verified) throw new Error('상세 행 미확인');
        rows.push(verified);
      } catch { failed++; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(5, pending.length) }, () => readNext()));
  return { rows, listedIds, failed };
}

/** 서버 검색과 이미 불러온 제목·출처 정보를 합친다. 목록 밖 고정도 검색어에 맞을 때만 보인다. */
export function selectInboxSearch(
  query: string, sessions: SessionListItem[], jobs: CronJobRow[] | null, pins: SessionPin[], serverResults: SessionListItem[],
): { sessions: SessionListItem[]; jobs: CronJobRow[] | null; pins: SessionPin[] } {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return { sessions, jobs, pins };
  const matches = (...values: unknown[]) => values.some(value => typeof value === 'string' && value.toLocaleLowerCase().includes(needle));
  const remoteIds = new Set(serverResults.map(item => item.id));
  const rows = new Map(sessions.map(item => [item.id, item]));
  for (const item of serverResults) if (!rows.has(item.id)) rows.set(item.id, item);
  const selected = [...rows.values()].filter(item => remoteIds.has(item.id) || matches(
    item.id, item.title, item.preview, item.source, item.origin?.transportProfile,
    item.origin?.chatId, item.origin?.chatName, item.origin?.threadId, item.origin?.chatTopic,
  ));
  const selectedIds = new Set(selected.map(item => item.id));
  return {
    sessions: selected,
    jobs: jobs?.filter(job => matches(job.id, job.name, job.scheduleDisplay, job.deliver, job.failureDeliver)) ?? null,
    pins: pins.filter(pin => selectedIds.has(pin.id) || matches(pin.id, pin.title, pin.preview, pin.source)),
  };
}
