import { describe, expect, it, vi } from 'vitest';
import { HttpError } from '../auth/auth-owner';
import { fetchSessionList, nextLimit, type SessionListDeps } from './session-list-fetch';

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  getRandomBytesAsync: async (length: number) => new Uint8Array(length),
  randomUUID: () => 'state-part',
  digestStringAsync: async () => 'digest',
}));

const CONV_PATH = '/api/profiles/sessions?profile=p1&limit=200&exclude_sources=cron%2Ckanban%2Ctool%2Coneshot&archived=exclude&order=recent';
const CRON_PATH = '/api/profiles/sessions?profile=p1&limit=200&source=cron&archived=exclude&order=recent';

/** REST 행. last_active는 서버 초 단위 epoch다. */
const row = (id: string, lastActive: number, extra: Record<string, unknown> = {}) => ({ id, last_active: lastActive, ...extra });
const restPage = (rows: unknown[], total = rows.length, errors: unknown[] = []) => ({ sessions: rows, total, errors });

/** 테스트별 응답을 덮어쓴 가짜 deps와, 검증에 쓸 같은 mock 참조를 돌려준다. */
function makeDeps(overrides: { rest?: SessionListDeps['rest']; ws?: SessionListDeps['ws'] } = {}) {
  const rest = vi.fn<SessionListDeps['rest']>(overrides.rest ?? (async () => restPage([])));
  const ws = vi.fn<SessionListDeps['ws']>(overrides.ws ?? (async () => ({ sessions: [] })));
  return { deps: { rest, ws } as SessionListDeps, rest, ws };
}

describe('fetchSessionList REST 경로', () => {
  it('origin에 빠진 Telegram 방·토픽은 공식 세션 열에서 보충한다', async () => {
    const { deps } = makeDeps({ rest: vi.fn(async (path: string) => path === CONV_PATH
      ? restPage([row('t', 100, { source: 'telegram', chat_id: 'room', thread_id: '7',
        origin_json: JSON.stringify({ platform: 'telegram', chat_name: '방 이름' }) })])
      : restPage([])) });
    const result = await fetchSessionList(deps, { profile: 'p1', limit: 200, restUnavailable: false });
    expect(result.sessions[0].origin).toMatchObject({ platform: 'telegram', chatId: 'room', chatName: '방 이름', threadId: '7' });
  });

  it('두 슬라이스를 id로 중복 제거하고 활동순으로 합친다', async () => {
    const { deps, rest } = makeDeps({
      rest: vi.fn(async (path: string) => path === CONV_PATH
        ? restPage([row('a', 100), row('b', 300)])
        : restPage([row('b', 300, { source: 'cron' }), row('c', 200, { source: 'cron' })])),
    });

    const result = await fetchSessionList(deps, { profile: 'p1', limit: 200, restUnavailable: false });

    expect(rest).toHaveBeenCalledWith(CONV_PATH);
    expect(rest).toHaveBeenCalledWith(CRON_PATH);
    expect(result.sessions.map(session => session.id)).toEqual(['b', 'c', 'a']);
    expect(result.via).toBe('rest');
    expect(result.restUnavailable).toBe(false);
  });

  it('슬라이스 total이 받은 수보다 크면 mayHaveMore이다', async () => {
    const { deps } = makeDeps({
      rest: vi.fn(async (path: string) => path === CONV_PATH
        ? restPage([row('a', 100)], 5)
        : restPage([row('c', 200)], 1)),
    });

    const result = await fetchSessionList(deps, { profile: 'p1', limit: 200, restUnavailable: false });

    expect(result.mayHaveMore).toBe(true);
    expect(result.serverCapped).toBe(false);
  });

  it('두 슬라이스 모두 total이 같으면 mayHaveMore이 아니다', async () => {
    const { deps } = makeDeps({
      rest: vi.fn(async (path: string) => path === CONV_PATH
        ? restPage([row('a', 100)], 1)
        : restPage([row('c', 200)], 1)),
    });

    const result = await fetchSessionList(deps, { profile: 'p1', limit: 200, restUnavailable: false });

    expect(result.mayHaveMore).toBe(false);
  });

  it('limit이 500 이상이고 더 있으면 serverCapped이다', async () => {
    const { deps, rest } = makeDeps({
      rest: vi.fn(async () => restPage([row('a', 100)], 900)),
    });

    const result = await fetchSessionList(deps, { profile: 'p1', limit: 500, restUnavailable: false });

    expect(rest).toHaveBeenCalledWith(CONV_PATH.replace('limit=200', 'limit=500'));
    expect(result.mayHaveMore).toBe(true);
    expect(result.serverCapped).toBe(true);
  });

  it('REST 슬라이스 limit은 500을 넘지 않는다', async () => {
    const { deps, rest } = makeDeps();

    await fetchSessionList(deps, { profile: 'p1', limit: 1000, restUnavailable: false });

    expect(rest).toHaveBeenCalledWith(CONV_PATH.replace('limit=200', 'limit=500'));
  });

  it('슬라이스 errors가 있으면 오류로 던진다', async () => {
    const { deps, ws } = makeDeps({
      rest: vi.fn(async (path: string) => path === CONV_PATH
        ? restPage([], 0, [{ profile: 'p1', error: '실패' }])
        : restPage([])),
    });

    await expect(fetchSessionList(deps, { profile: 'p1', limit: 200, restUnavailable: false }))
      .rejects.toThrow('세션 목록의 일부를 읽지 못했어요.');
    expect(ws).not.toHaveBeenCalled();
  });
});

describe('fetchSessionList WS 폴백', () => {
  it('REST 404이면 WS session.list로 폴백하고 restUnavailable을 true로 돌려준다', async () => {
    const { deps, ws } = makeDeps({
      rest: vi.fn(async () => { throw new HttpError(404); }),
      ws: vi.fn(async () => ({ sessions: [{ id: 'w1', title: '대화' }] })),
    });

    const result = await fetchSessionList(deps, { profile: 'p1', limit: 200, restUnavailable: false });

    expect(ws).toHaveBeenCalledWith('session.list', { profile: 'p1', limit: 200, include_hidden: false });
    expect(result.via).toBe('ws');
    expect(result.restUnavailable).toBe(true);
    expect(result.sessions.map(session => session.id)).toEqual(['w1']);
  });

  it('REST 401·503이면 폴백하지 않고 그대로 throw한다', async () => {
    for (const status of [401, 503]) {
      const { deps, ws } = makeDeps({
        rest: vi.fn(async () => { throw new HttpError(status); }),
      });

      await expect(fetchSessionList(deps, { profile: 'p1', limit: 200, restUnavailable: false }))
        .rejects.toMatchObject({ statusCode: status });
      expect(ws).not.toHaveBeenCalled();
    }
  });

  it('restUnavailable이 true이면 REST를 부르지 않는다', async () => {
    const { deps, rest, ws } = makeDeps({
      ws: vi.fn(async () => ({ sessions: [{ id: 'w1' }] })),
    });

    const result = await fetchSessionList(deps, { profile: 'p1', limit: 200, restUnavailable: true });

    expect(rest).not.toHaveBeenCalled();
    expect(ws).toHaveBeenCalledWith('session.list', { profile: 'p1', limit: 200, include_hidden: false });
    expect(result.restUnavailable).toBe(true);
    expect(result.via).toBe('ws');
  });

  it('profile이 비어 있으면 REST를 쓰지 않고 profile 없이 WS를 부른다', async () => {
    const { deps, rest, ws } = makeDeps();

    const result = await fetchSessionList(deps, { limit: 200, restUnavailable: false });

    expect(rest).not.toHaveBeenCalled();
    expect(ws).toHaveBeenCalledWith('session.list', { limit: 200, include_hidden: false });
    expect(result.via).toBe('ws');
    expect(result.restUnavailable).toBe(false);
  });

  it('WS mayHaveMore은 중복 제거 전 원시 행 수로 판단하고 serverCapped는 false다', async () => {
    const { deps } = makeDeps({
      ws: vi.fn(async () => ({ sessions: [{ id: 'x' }, { id: 'x' }, { id: 'y' }] })),
    });

    const result = await fetchSessionList(deps, { profile: 'p1', limit: 3, restUnavailable: true });

    expect(result.sessions.map(session => session.id)).toEqual(['x', 'y']);
    expect(result.mayHaveMore).toBe(true);
    expect(result.serverCapped).toBe(false);
  });
});

describe('nextLimit', () => {
  it('REST 상한 500 아래에서는 다음 단계를 준다', () => {
    expect(nextLimit(200, 'rest')).toBe(400);
  });

  it('REST 상한에 닿으면 null이다', () => {
    expect(nextLimit(500, 'rest')).toBeNull();
  });

  it('WS 상한 1000에 닿으면 null이다', () => {
    expect(nextLimit(1000, 'ws')).toBeNull();
  });

  it('상한을 넘지 않도록 min으로 끊는다', () => {
    expect(nextLimit(400, 'rest')).toBe(500);
    expect(nextLimit(900, 'ws')).toBe(1000);
  });
});
