import * as SecureStore from 'expo-secure-store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GatewayReauthRequiredError, isGatewayReauthRequired } from '../../../../../vendor/hermes-shared/src/websocket-url';
import { AuthOwner, HttpError } from './auth-owner';

const { store, setCalls, writes, fileFetch, ids } = vi.hoisted(() => ({
  store: new Map<string, string>(),
  setCalls: [] as { key: string; value: string; options: unknown }[],
  /**
   * A test sets `failing` to make SecureStore writes reject, and `deleteFailing` to make deletes reject.
   * `hold` delays a write whose value contains `marker` until `gate` resolves.
   */
  writes: {
    failing: false,
    deleteFailing: false,
    failMarker: null as string | null,
    hold: null as null | { marker: string; gate: Promise<void>; failAfter?: boolean; onEnter?: () => void },
  },
  fileFetch: vi.fn(),
  ids: { next: 0 },
}));

vi.mock('expo/fetch', () => ({ fetch: fileFetch }));

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  getItemAsync: async (key: string) => store.get(key) ?? null,
  setItemAsync: async (key: string, value: string, options?: unknown) => {
    if (writes.failing) throw new Error('저장 실패');
    if (writes.failMarker && value.includes(writes.failMarker)) throw new Error('저장 실패');
    if (writes.hold && value.includes(writes.hold.marker)) {
      writes.hold.onEnter?.();
      await writes.hold.gate;
      if (writes.hold.failAfter) throw new Error('저장 실패');
    }
    setCalls.push({ key, value, options });
    store.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    if (writes.deleteFailing) throw new Error('삭제 실패');
    store.delete(key);
  },
}));

vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  getRandomBytesAsync: async (length: number) => new Uint8Array(length).fill(7),
  randomUUID: () => `random-${++ids.next}`,
  digestStringAsync: async () => 'chal+lenge/==',
}));

const BASE = 'https://example.test';
const KEY = 'kawaii-hermes-probe-auth';
const REDIRECT = 'http://127.0.0.1:53000/callback';
const nowSec = () => Math.floor(Date.now() / 1000);
const tokenBody = (accessToken: string, expiresIn = 3600) => ({
  access_token: accessToken, refresh_token: `r-${accessToken}`, expires_at: nowSec() + expiresIn, provider: 'github',
});
const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const authOf = (init?: RequestInit) => (init?.headers as Record<string, string> | undefined)?.Authorization;

const fetchMock = vi.fn<typeof fetch>();

/** Routes each fetch by its path under BASE; an unknown path fails the test. */
function route(table: Record<string, (init?: RequestInit) => Response | Promise<Response>>) {
  fetchMock.mockImplementation(async (input, init) => {
    const path = String(input).slice(BASE.length);
    const handler = table[path];
    if (!handler) throw new Error(`예상하지 못한 요청: ${path}`);
    return handler(init);
  });
}

const callsTo = (path: string) => fetchMock.mock.calls.filter(([input]) => String(input) === BASE + path);

/** Fake loopback: the test decides when the callback arrives; cancel rejects it like the native module. */
function fakeBrowser() {
  let resolveCallback: ((value: { code: string; state: string }) => void) | undefined;
  let rejectCallback: ((error: Error) => void) | undefined;
  const loopback = {
    start: vi.fn(async (_state: string) => REDIRECT),
    waitForCallback: vi.fn(() => new Promise<{ code: string; state: string }>((resolve, reject) => {
      resolveCallback = resolve;
      rejectCallback = reject;
    })),
    cancel: vi.fn(async () => { rejectCallback?.(new Error('로그인 loopback 취소')); }),
  };
  const browser = { loopback, open: vi.fn(async (_url: string) => undefined) };
  return { browser, loopback, finish: (value: { code: string; state: string }) => resolveCallback?.(value) };
}

/** Real timers: waits for a condition by yielding to the event loop, never by advancing fake time. */
async function until(check: () => boolean) {
  for (let i = 0; i < 1000 && !check(); i++) await new Promise(resolve => setImmediate(resolve));
}

/** A response the test releases on its own schedule. */
function gate() {
  let release!: (response: Response) => void;
  const wait = new Promise<Response>(resolve => { release = resolve; });
  return { wait, release };
}

/** A signed-in owner whose saved token expires in `expiresIn` seconds. */
async function savedAuth(expiresIn = 3600) {
  store.set(KEY, JSON.stringify({
    baseUrl: BASE,
    tokens: { accessToken: 'a-old', refreshToken: 'r-a-old', expiresAt: nowSec() + expiresIn, provider: 'github' },
  }));
  const auth = new AuthOwner(BASE, fakeBrowser().browser);
  await expect(auth.loadSaved()).resolves.toBe(true);
  return auth;
}

beforeEach(() => {
  store.clear();
  writes.failing = false;
  writes.deleteFailing = false;
  writes.failMarker = null;
  writes.hold = null;
  setCalls.length = 0;
  fetchMock.mockReset();
  fileFetch.mockReset();
  ids.next = 0;
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('AuthOwner', () => {
  it('알림 로그인 세대는 기존 자격에 안전하게 추가되고 refresh·재시작에서 유지되며 새 로그인에는 바뀐다', async () => {
    const old = await savedAuth();
    const owner = old.notificationOwner;
    expect(owner).toBeTruthy();
    route({ '/auth/native/refresh': () => json(200, tokenBody('a-new')) });
    await old.debugForceRefresh();
    expect(old.notificationOwner).toBe(owner);
    const { browser, finish } = fakeBrowser();
    const next = new AuthOwner(BASE, browser);
    await expect(next.loadSaved()).resolves.toBe(true);
    expect(next.notificationOwner).toBe(owner);
    route({ '/api/status': () => json(200, { auth_flows: ['native_pkce'] }), '/auth/native/token': () => json(200, tokenBody('a-other')) });
    const login = next.login();
    await vi.waitFor(() => expect(browser.open).toHaveBeenCalledOnce());
    const state = new URL(String(browser.open.mock.calls[0][0])).searchParams.get('state') ?? '';
    finish({ code: 'code', state }); await login;
    expect(next.notificationOwner).toBeTruthy();
    expect(next.notificationOwner).not.toBe(owner);
    expect(JSON.parse(store.get(KEY) ?? '').notificationOwner).toBe(next.notificationOwner);
    await next.logout();
    expect(next.notificationOwner).toBeNull();
  });
  it('원본 스트림도 401에서 한 번 갱신하고 redirect와 쿠키는 막는다', async () => {
    const auth = await savedAuth();
    route({ '/auth/native/refresh': () => json(200, tokenBody('a-new')) });
    fileFetch.mockResolvedValueOnce(new Response('', { status: 401 })).mockResolvedValueOnce(new Response(new Uint8Array([0, 255])));
    const response = await auth.requestFile('/api/files/download?path=%2Freport');
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([0, 255]);
    expect(fileFetch).toHaveBeenCalledTimes(2);
    expect(fileFetch.mock.calls[0][1]).toMatchObject({ redirect: 'error', credentials: 'omit', headers: { Authorization: 'Bearer a-old' } });
    expect(fileFetch.mock.calls[1][1].headers.Authorization).toBe('Bearer a-new');
    expect(callsTo('/auth/native/refresh')).toHaveLength(1);
  });
  it('loadSaved는 이 서버의 저장 자격을 읽고 device-only 옵션으로 다시 쓰며, 다른 서버 자격은 무시한다', async () => {
    store.set(KEY, JSON.stringify({ baseUrl: BASE, tokens: { accessToken: 'a-saved', refreshToken: 'r', expiresAt: nowSec() + 3600, provider: 'github' } }));
    const auth = new AuthOwner(BASE, fakeBrowser().browser);

    await expect(auth.loadSaved()).resolves.toBe(true);
    expect(auth.current).toBe('ready');
    expect(setCalls.at(-1)).toMatchObject({ key: KEY, options: { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY } });

    setCalls.length = 0;
    const other = new AuthOwner('https://other.test', fakeBrowser().browser);
    await expect(other.loadSaved()).resolves.toBe(false);
    expect(other.current).toBe('signed-out');
    expect(setCalls).toHaveLength(0);
  });

  describe('저장된 로그인이 깨졌을 때', () => {
    it.each([
      ['깨진 JSON', '{"baseUrl":'],
      ['JSON null', 'null'],
      ['access token 없음', JSON.stringify({ baseUrl: BASE, tokens: { refreshToken: 'r', expiresAt: 1, provider: 'github' } })],
      ['빈 access token', JSON.stringify({ baseUrl: BASE, tokens: { accessToken: '', refreshToken: 'r' } })],
      ['tokens 누락', JSON.stringify({ baseUrl: BASE })],
    ])('%s이면 저장된 로그인이 없는 것으로 보고 false를 돌려준다', async (_name, raw) => {
      store.set(KEY, raw);
      const auth = new AuthOwner(BASE, fakeBrowser().browser);

      await expect(auth.loadSaved()).resolves.toBe(false);
      expect(auth.current).toBe('signed-out');
      expect(setCalls).toHaveLength(0);
    });

    it('깨진 항목은 브라우저 로그인이 덮어써서 복구된다', async () => {
      store.set(KEY, '{"baseUrl":');
      const { browser, finish } = fakeBrowser();
      route({
        '/api/status': () => json(200, { auth_flows: ['native_pkce'] }),
        '/auth/native/token': () => json(200, tokenBody('a-recovered')),
      });
      const auth = new AuthOwner(BASE, browser);

      await expect(auth.loadSaved()).resolves.toBe(false);
      const login = auth.login();
      await vi.waitFor(() => expect(browser.open).toHaveBeenCalledTimes(1));
      finish({ code: 'code-1', state: new URL(String(browser.open.mock.calls[0][0])).searchParams.get('state') ?? '' });
      await login;
      expect(auth.current).toBe('ready');
      expect(JSON.parse(store.get(KEY) ?? '').tokens.accessToken).toBe('a-recovered');
      const next = new AuthOwner(BASE, fakeBrowser().browser);
      await expect(next.loadSaved()).resolves.toBe(true);
    });

    it('저장소 읽기 실패는 없는 것으로 보지 않고 그대로 던진다', async () => {
      const spy = vi.spyOn(SecureStore, 'getItemAsync').mockRejectedValueOnce(new Error('keychain busy'));
      const auth = new AuthOwner(BASE, fakeBrowser().browser);

      await expect(auth.loadSaved()).rejects.toThrow('keychain busy');
      expect(auth.current).toBe('signed-out');
      spy.mockRestore();
    });

    it('정상 항목을 다시 쓰다 저장소 쓰기가 실패하면 그대로 던진다', async () => {
      store.set(KEY, JSON.stringify({ baseUrl: BASE, tokens: { accessToken: 'a-saved', refreshToken: 'r', expiresAt: nowSec() + 3600, provider: 'github' } }));
      writes.failing = true;
      const auth = new AuthOwner(BASE, fakeBrowser().browser);

      await expect(auth.loadSaved()).rejects.toThrow('저장 실패');
      expect(auth.current).toBe('signed-out');
    });
  });

  it('만료 임박 token은 요청 전에 한 번 refresh하고 새 token으로 원래 요청을 보내며 저장소를 갱신한다', async () => {
    const auth = await savedAuth(30);
    route({
      '/auth/native/refresh': () => json(200, tokenBody('a-new')),
      '/api/x': init => (authOf(init) === 'Bearer a-new' ? json(200, { ok: true }) : json(401)),
    });

    await expect(auth.request('/api/x')).resolves.toEqual({ ok: true });
    expect(callsTo('/auth/native/refresh')).toHaveLength(1);
    expect(store.get(KEY)).toContain('a-new');
  });

  it('refresh가 401이면 저장 자격을 지우고 reauth-required 상태와 재로그인 오류를 남긴다', async () => {
    const auth = await savedAuth(30);
    route({ '/auth/native/refresh': () => json(401) });

    const error = await auth.request('/api/x').catch((reason: unknown) => reason);
    expect(isGatewayReauthRequired(error)).toBe(true);
    expect(error).toBeInstanceOf(GatewayReauthRequiredError);
    await until(() => !store.has(KEY));
    expect(store.has(KEY)).toBe(false);
    expect(auth.current).toBe('reauth-required');
  });

  it('refresh가 503이면 오류를 그대로 던지고 자격과 ready 상태를 유지한다', async () => {
    const auth = await savedAuth(30);
    route({ '/auth/native/refresh': () => json(503) });

    const error = await auth.request('/api/x').catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(503);
    expect(store.has(KEY)).toBe(true);
    expect(auth.current).toBe('ready');
  });

  it('debugForceRefresh는 만료 전 token이어도 refresh를 한 번 호출하고 새 token을 저장한다', async () => {
    const auth = await savedAuth(3600);
    route({ '/auth/native/refresh': () => json(200, tokenBody('a-new')) });

    await auth.debugForceRefresh();
    expect(callsTo('/auth/native/refresh')).toHaveLength(1);
    expect(store.get(KEY)).toContain('a-new');
  });

  it('debugCorruptRefreshToken 뒤 request는 refresh 401로 reauth-required가 되고 무효 refresh token을 보낸다', async () => {
    const auth = await savedAuth();
    await auth.debugCorruptRefreshToken();
    route({ '/auth/native/refresh': () => json(401) });

    const error = await auth.request('/api/x').catch((reason: unknown) => reason);
    expect(isGatewayReauthRequired(error)).toBe(true);
    expect(auth.current).toBe('reauth-required');
    const body = callsTo('/auth/native/refresh')[0]?.[1]?.body;
    expect(JSON.parse(String(body))).toMatchObject({ refresh_token: 'invalid-refresh-token' });
  });

  it('debugCorruptRefreshToken 쓰기가 끝나기 전에 시작한 request는 교체가 끝날 때까지 refresh를 미루고, 완료 뒤 새 token으로 회전해 reauth-required가 된다', async () => {
    const auth = await savedAuth(30);
    let releaseWrite!: () => void;
    writes.hold = { marker: 'invalid-refresh-token', gate: new Promise<void>(resolve => { releaseWrite = resolve; }) };
    route({ '/auth/native/refresh': () => json(401) });

    const corrupt = auth.debugCorruptRefreshToken();
    const outcome = auth.request('/api/x').catch((reason: unknown) => reason);
    await Promise.resolve();
    await Promise.resolve();
    expect(callsTo('/auth/native/refresh')).toHaveLength(0);
    releaseWrite();
    await corrupt;

    const error = await outcome;
    expect(isGatewayReauthRequired(error)).toBe(true);
    expect(auth.current).toBe('reauth-required');
    const body = callsTo('/auth/native/refresh')[0]?.[1]?.body;
    expect(JSON.parse(String(body))).toMatchObject({ refresh_token: 'invalid-refresh-token' });
    await until(() => !store.has(KEY));
    expect(store.has(KEY)).toBe(false);
  });

  it('명시적 자격 교체 쓰기가 지연 뒤 실패해도 그 사이 대기한 request는 미저장 무효 token이 아닌 이전 자격을 유지하고 저장소도 일치한다', async () => {
    const auth = await savedAuth(30);
    let releaseWrite!: () => void;
    writes.hold = {
      marker: 'invalid-refresh-token',
      gate: new Promise<void>(resolve => { releaseWrite = resolve; }),
      failAfter: true,
    };
    route({
      '/auth/native/refresh': () => json(401),
      '/api/x': () => json(200, { ok: true }),
    });

    const corruptOutcome = auth.debugCorruptRefreshToken().catch((reason: unknown) => reason);
    const requestOutcome = auth.request('/api/x').catch((reason: unknown) => reason);
    await Promise.resolve();
    await Promise.resolve();
    expect(callsTo('/auth/native/refresh')).toHaveLength(0);

    releaseWrite();
    const corruptError = await corruptOutcome;
    expect(corruptError).toBeInstanceOf(Error);
    expect((corruptError as Error).message).toBe('저장 실패');

    // Wait for the queued request to drain, then confirm it used the prior refresh token instead of the unsaved invalid one.
    const reqResult = await requestOutcome;
    const refreshBody = JSON.parse(String(callsTo('/auth/native/refresh')[0]?.[1]?.body ?? '{}'));
    expect(refreshBody.refresh_token).toBe('r-a-old');
    expect(isGatewayReauthRequired(reqResult)).toBe(true);
  });

  it('지연된 자격 교체 쓰기 실패와 교체 전 비행 중이던 refresh 401이 겹쳐도 메모리와 저장소가 모두 이전 자격으로 일치한다', async () => {
    const auth = await savedAuth(30);
    const inflightRefresh = gate();
    route({
      '/auth/native/refresh': () => inflightRefresh.wait,
      '/api/x': () => json(200, { ok: true }),
      '/api/y': init => (authOf(init) === 'Bearer a-old' ? json(200, { kept: true }) : json(401)),
    });

    // Start a refresh before replacement begins.
    const firstRequest = auth.request('/api/x').catch((reason: unknown) => reason);
    await until(() => callsTo('/auth/native/refresh').length === 1);

    // Start an explicit replacement whose SecureStore write hangs and will eventually reject.
    let releaseWrite!: () => void;
    writes.hold = {
      marker: 'invalid-refresh-token',
      gate: new Promise<void>(resolve => { releaseWrite = resolve; }),
      failAfter: true,
    };
    const corruptOutcome = auth.debugCorruptRefreshToken().catch((reason: unknown) => reason);

    // While replacement write is pending, the superseded refresh gets 401; it must not clear storage or memory.
    inflightRefresh.release(json(401));
    await expect(firstRequest).resolves.toBeInstanceOf(Error);
    expect(store.get(KEY)).toContain('a-old');
    expect(auth.current).toBe('ready');

    // Now the replacement write fails too; both memory and SecureStore stay on the previous credentials.
    releaseWrite();
    const corruptError = await corruptOutcome;
    expect((corruptError as Error).message).toBe('저장 실패');
    expect(auth.current).toBe('ready');
    expect(store.get(KEY)).toContain('a-old');
    expect(store.get(KEY)).not.toContain('invalid-refresh-token');

    // Even if subsequent tokens remain valid on server (still unexpired or refreshed), memory sends a-old.
    const { browser } = fakeBrowser();
    const reloaded = new AuthOwner(BASE, browser);
    await expect(reloaded.loadSaved()).resolves.toBe(true);
    expect(JSON.parse(store.get(KEY) ?? '').tokens.accessToken).toBe('a-old');
  });

  it('교체 지연 중 이전 refresh가 401을 받고 교체 쓰기도 실패하면 만료 전 이전 자격으로 요청이 정상 통과한다', async () => {
    const auth = await savedAuth(3600);
    const inflightRefresh = gate();
    route({
      '/auth/native/refresh': () => inflightRefresh.wait,
      '/api/y': init => (authOf(init) === 'Bearer a-old' ? json(200, { kept: true }) : json(401)),
    });

    const forced = auth.debugForceRefresh().catch((reason: unknown) => reason);
    await until(() => callsTo('/auth/native/refresh').length === 1);

    let releaseWrite!: () => void;
    writes.hold = {
      marker: 'invalid-refresh-token',
      gate: new Promise<void>(resolve => { releaseWrite = resolve; }),
      failAfter: true,
    };
    const corruptOutcome = auth.debugCorruptRefreshToken().catch((reason: unknown) => reason);

    inflightRefresh.release(json(401));
    await forced;

    releaseWrite();
    await corruptOutcome;

    await expect(auth.request('/api/y')).resolves.toEqual({ kept: true });
    expect(callsTo('/api/y').map(([, init]) => authOf(init))).toEqual(['Bearer a-old']);
    expect(store.get(KEY)).toContain('a-old');
  });

  it('지연된 자격 교체 도중 logout이 끝나면 늦게 끝난 교체가 메모리나 저장소를 되살리지 않는다', async () => {
    const auth = await savedAuth();
    let releaseWrite!: () => void;
    writes.hold = { marker: 'invalid-refresh-token', gate: new Promise<void>(resolve => { releaseWrite = resolve; }) };

    const corruptOutcome = auth.debugCorruptRefreshToken().catch((reason: unknown) => reason);
    const logoutPromise = auth.logout();
    releaseWrite();

    const error = await corruptOutcome;
    expect(error).toBeInstanceOf(Error);
    await logoutPromise;
    expect(auth.current).toBe('signed-out');
    expect(store.has(KEY)).toBe(false);
  });

  it('선행 자격 교체 저장이 이미 시작되어 완료된 뒤 후속 교체 저장이 실패해도 메모리와 저장소가 마지막 저장 자격으로 일치한다', async () => {
    store.set(KEY, JSON.stringify({
      baseUrl: BASE,
      tokens: { accessToken: 'a-old', refreshToken: 'r-a-old', expiresAt: nowSec() + 3600, provider: 'github' },
    }));
    const { browser, finish } = fakeBrowser();
    const auth = new AuthOwner(BASE, browser);
    await expect(auth.loadSaved()).resolves.toBe(true);

    route({
      '/api/status': () => json(200, { auth_flows: ['native_pkce'] }),
      '/auth/native/token': () => json(200, tokenBody('a-first')),
      '/api/after': init => (authOf(init) === 'Bearer a-first' ? json(200, { ok: true }) : json(401)),
    });

    let releaseFirst!: () => void;
    let enteredFirst = false;
    writes.hold = {
      marker: 'a-first',
      gate: new Promise<void>(resolve => { releaseFirst = resolve; }),
      onEnter: () => { enteredFirst = true; },
    };

    const loginPromise = auth.login();
    await vi.waitFor(() => expect(browser.open).toHaveBeenCalledTimes(1));
    const state = new URL(String(browser.open.mock.calls[0][0])).searchParams.get('state') ?? '';
    finish({ code: 'code-1', state });
    await until(() => enteredFirst);

    // Start a second replacement whose own write will fail while the first SecureStore write is already running.
    writes.failMarker = 'invalid-refresh-token';
    const second = auth.debugCorruptRefreshToken().catch((error: unknown) => error);

    releaseFirst();
    await expect(loginPromise).resolves.toBeUndefined();
    const secondError = await second;
    expect(secondError).toBeInstanceOf(Error);
    expect((secondError as Error).message).toBe('저장 실패');

    expect(auth.current).toBe('ready');
    const saved = JSON.parse(store.get(KEY) ?? '{}');
    expect(saved.tokens.accessToken).toBe('a-first');
    expect(saved.notificationOwner).toBe(auth.notificationOwner);
    await expect(auth.request('/api/after')).resolves.toEqual({ ok: true });

    const reloaded = new AuthOwner(BASE, fakeBrowser().browser);
    await expect(reloaded.loadSaved()).resolves.toBe(true);
    expect(reloaded.notificationOwner).toBe(auth.notificationOwner);
  });

  it('진행 중이던 refresh 저장이 이미 시작되어 완료된 뒤 후속 교체 저장이 실패해도 메모리와 저장소가 회전된 자격으로 일치한다', async () => {
    const auth = await savedAuth(30);
    let releaseRefresh!: () => void;
    let enteredRefresh = false;
    writes.hold = {
      marker: 'a-rotated',
      gate: new Promise<void>(resolve => { releaseRefresh = resolve; }),
      onEnter: () => { enteredRefresh = true; },
    };
    route({
      '/auth/native/refresh': () => json(200, tokenBody('a-rotated')),
      '/api/during': init => (authOf(init) === 'Bearer a-rotated' ? json(200, { during: true }) : json(401)),
      '/api/after': init => (authOf(init) === 'Bearer a-rotated' ? json(200, { after: true }) : json(401)),
    });

    const inflightReq = auth.request('/api/during').catch((error: unknown) => error);
    await until(() => enteredRefresh);

    // Trigger an explicit replacement whose write fails after the refresh write has already entered SecureStore.
    writes.failMarker = 'invalid-refresh-token';
    const corrupt = auth.debugCorruptRefreshToken().catch((error: unknown) => error);

    releaseRefresh();
    const corruptError = await corrupt;
    expect(corruptError).toBeInstanceOf(Error);
    expect((corruptError as Error).message).toBe('저장 실패');
    expect(await inflightReq).toBeInstanceOf(Error);

    expect(auth.current).toBe('ready');
    expect(JSON.parse(store.get(KEY) ?? '{}').tokens.accessToken).toBe('a-rotated');
    await expect(auth.request('/api/after')).resolves.toEqual({ after: true });
    expect(callsTo('/auth/native/refresh')).toHaveLength(1);

    const reloaded = new AuthOwner(BASE, fakeBrowser().browser);
    await expect(reloaded.loadSaved()).resolves.toBe(true);
    expect(JSON.parse(store.get(KEY) ?? '{}').tokens.accessToken).toBe('a-rotated');
  });

  it('API가 401을 주면 강제 refresh를 한 번 하고 같은 요청을 새 token으로 재시도한다', async () => {
    const auth = await savedAuth();
    route({
      '/api/x': init => (authOf(init) === 'Bearer a-new' ? json(200, { ok: true }) : json(401)),
      '/auth/native/refresh': () => json(200, tokenBody('a-new')),
    });

    await expect(auth.request('/api/x')).resolves.toEqual({ ok: true });
    expect(callsTo('/auth/native/refresh')).toHaveLength(1);
    expect(callsTo('/api/x').map(([, init]) => authOf(init))).toEqual(['Bearer a-old', 'Bearer a-new']);
  });

  it('동시에 두 요청이 401을 받아도 refresh는 한 번만 호출된다', async () => {
    const auth = await savedAuth();
    route({
      '/api/a': init => (authOf(init) === 'Bearer a-new' ? json(200, { id: 'a' }) : json(401)),
      '/api/b': init => (authOf(init) === 'Bearer a-new' ? json(200, { id: 'b' }) : json(401)),
      '/auth/native/refresh': () => json(200, tokenBody('a-new')),
    });

    await expect(Promise.all([auth.request('/api/a'), auth.request('/api/b')])).resolves.toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(callsTo('/auth/native/refresh')).toHaveLength(1);
  });

  it('API가 403을 주면 refresh 없이 HttpError를 그대로 던지고 ready 상태에 머문다', async () => {
    const auth = await savedAuth();
    route({ '/api/x': () => json(403), '/auth/native/refresh': () => json(200, tokenBody('a-new')) });

    const error = await auth.request('/api/x').catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(403);
    expect(callsTo('/auth/native/refresh')).toHaveLength(0);
    expect(auth.current).toBe('ready');
  });

  it('mintTicket이 403을 받으면 reauth-required 상태가 되고 재로그인 오류를 던진다', async () => {
    const auth = await savedAuth();
    route({ '/api/auth/ws-ticket': () => json(403) });

    const error = await auth.mintTicket().catch((reason: unknown) => reason);
    expect(isGatewayReauthRequired(error)).toBe(true);
    expect(auth.current).toBe('reauth-required');
  });

  it('Y04-a: refresh 뒤 SecureStore 저장이 실패하면 request가 실패하고 메모리 token은 옛 값을 유지한다', async () => {
    const auth = await savedAuth();
    route({
      '/api/x': init => (authOf(init) === 'Bearer a-old' ? json(401) : json(200, { ok: true })),
      '/api/y': () => json(200, { ok: true }),
      '/auth/native/refresh': () => json(200, tokenBody('a-new')),
    });
    writes.failing = true;

    await expect(auth.request('/api/x')).rejects.toThrow('저장 실패');
    writes.failing = false;
    await expect(auth.request('/api/y')).resolves.toEqual({ ok: true });
    expect(callsTo('/api/y').map(([, init]) => authOf(init))).toEqual(['Bearer a-old']);
    expect(store.get(KEY)).toContain('a-old');
  });

  it('명시적 자격 교체 저장이 실패하면 메모리 자격을 원래 값으로 되돌리고 무효 token을 보내지 않는다', async () => {
    const auth = await savedAuth();
    writes.failing = true;

    await expect(auth.debugCorruptRefreshToken()).rejects.toThrow('저장 실패');
    writes.failing = false;
    route({
      '/api/x': init => (authOf(init) === 'Bearer a-old' ? json(200, { ok: true }) : json(401)),
      '/auth/native/refresh': () => json(200, tokenBody('a-new')),
    });

    await expect(auth.request('/api/x')).resolves.toEqual({ ok: true });
    expect(callsTo('/auth/native/refresh')).toHaveLength(0);
    expect(callsTo('/api/x').map(([, init]) => authOf(init))).toEqual(['Bearer a-old']);
    expect(store.get(KEY)).toContain('a-old');
    expect(store.get(KEY)).not.toContain('invalid-refresh-token');
  });

  it('Y04-b: refresh 응답을 기다리는 사이 logout이 끝나면 늦게 온 token을 저장하지 않는다', async () => {
    const auth = await savedAuth(30);
    const late = gate();
    route({ '/auth/native/refresh': () => late.wait });

    const pending = auth.request('/api/x').catch((reason: unknown) => reason);
    await until(() => callsTo('/auth/native/refresh').length === 1);
    await auth.logout();
    late.release(json(200, tokenBody('a-late')));

    expect(await pending).toBeInstanceOf(Error);
    expect(store.has(KEY)).toBe(false);
    expect(auth.current).toBe('signed-out');
  });

  it('Y06: refresh 응답에 refresh_token이 없어도 refresh가 성공하고 새 access token을 저장한다', async () => {
    const auth = await savedAuth(30);
    route({
      '/auth/native/refresh': () => json(200, { access_token: 'a-new', expires_at: nowSec() + 3600, provider: 'github' }),
      '/api/x': init => (authOf(init) === 'Bearer a-new' ? json(200, { ok: true }) : json(401)),
    });

    await expect(auth.request('/api/x')).resolves.toEqual({ ok: true });
    expect(store.get(KEY)).toContain('a-new');
  });

  it('Y06: 로그인 응답에 refresh_token이 없어도 login이 ready가 된다', async () => {
    const { browser, finish } = fakeBrowser();
    route({
      '/api/status': () => json(200, { auth_flows: ['native_pkce'] }),
      '/auth/native/token': () => json(200, { access_token: 'a-login', expires_at: nowSec() + 3600, provider: 'github' }),
    });
    const auth = new AuthOwner(BASE, browser);

    const login = auth.login();
    await vi.waitFor(() => expect(browser.open).toHaveBeenCalledTimes(1));
    const state = new URL(String(browser.open.mock.calls[0][0])).searchParams.get('state') ?? '';
    finish({ code: 'code-1', state });
    await login;
    expect(auth.current).toBe('ready');
    expect(store.get(KEY)).toContain('a-login');
  });

  it('Y08: /api/status 응답 전에 cancelLogin하면 login이 취소로 끝나고 loopback과 브라우저를 열지 않는다', async () => {
    const { browser, loopback } = fakeBrowser();
    const status = gate();
    route({ '/api/status': () => status.wait });
    const auth = new AuthOwner(BASE, browser);

    const outcome = auth.login().catch((reason: unknown) => reason);
    await until(() => callsTo('/api/status').length === 1);
    auth.cancelLogin();
    status.release(json(200, { auth_flows: ['native_pkce'] }));

    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('로그인을 취소했어요.');
    expect(loopback.start).not.toHaveBeenCalled();
    expect(browser.open).not.toHaveBeenCalled();
    expect(auth.current).toBe('signed-out');
  });

  it('mintTicket은 ws-ticket 응답의 ticket을 돌려주고, ticket이 없으면 오류를 던진다', async () => {
    const auth = await savedAuth();
    route({ '/api/auth/ws-ticket': () => json(200, { ticket: 't-1' }) });

    await expect(auth.mintTicket()).resolves.toBe('t-1');
    expect(callsTo('/api/auth/ws-ticket')[0][1]?.method).toBe('POST');

    route({ '/api/auth/ws-ticket': () => json(200, {}) });
    await expect(auth.mintTicket()).rejects.toThrow('서버가 WebSocket ticket을 반환하지 않았어요.');
  });

  it('login은 native_pkce 확인, loopback 시작, 브라우저 열기, callback 교환 뒤 ready가 되고 loopback을 정리한다', async () => {
    const { browser, loopback, finish } = fakeBrowser();
    route({
      '/api/status': () => json(200, { auth_flows: ['native_pkce'] }),
      '/auth/native/token': () => json(200, tokenBody('a-login')),
    });
    const auth = new AuthOwner(BASE, browser);

    const login = auth.login();
    await vi.waitFor(() => expect(browser.open).toHaveBeenCalledTimes(1));
    const authorize = new URL(String(browser.open.mock.calls[0][0]));
    const state = authorize.searchParams.get('state') ?? '';
    expect(`${authorize.origin}${authorize.pathname}`).toBe(`${BASE}/auth/native/authorize`);
    expect(authorize.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(authorize.searchParams.get('code_challenge')).toBe('chal-lenge_');
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(loopback.start).toHaveBeenCalledWith(state);

    finish({ code: 'code-1', state });
    await login;
    expect(auth.current).toBe('ready');
    expect(loopback.cancel).toHaveBeenCalled();
    expect(JSON.parse(String(callsTo('/auth/native/token')[0][1]?.body))).toMatchObject({ code: 'code-1' });
    expect(store.get(KEY)).toContain('a-login');
  });

  it('cancelLogin은 loopback을 취소해 대기 중인 callback과 login을 실패시키고 signed-out으로 되돌린다', async () => {
    const { browser, loopback } = fakeBrowser();
    route({ '/api/status': () => json(200, { auth_flows: ['native_pkce'] }) });
    const auth = new AuthOwner(BASE, browser);

    const outcome = auth.login().catch((reason: unknown) => reason);
    await vi.waitFor(() => expect(browser.open).toHaveBeenCalledTimes(1));
    auth.cancelLogin();

    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('로그인을 취소했어요.');
    expect(loopback.cancel).toHaveBeenCalled();
    expect(auth.current).toBe('signed-out');
  });

  it('로그인 기한 5분이 지나면 loopback을 취소하고 기한 초과 문구로 실패하며 signed-out으로 돌아간다', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { browser, loopback } = fakeBrowser();
    route({ '/api/status': () => json(200, { auth_flows: ['native_pkce'] }) });
    const auth = new AuthOwner(BASE, browser);

    const outcome = auth.login().catch((reason: unknown) => reason);
    await until(() => browser.open.mock.calls.length > 0);
    vi.advanceTimersByTime(5 * 60_000 - 1);
    expect(loopback.cancel).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(loopback.cancel).toHaveBeenCalled();
    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('로그인 시간(5분)이 지나 취소했어요. 다시 로그인해주세요.');
    expect(auth.current).toBe('signed-out');
  });

  it('명시적 logout에서 SecureStore 삭제가 실패하면 logout이 reject되고, 메모리 자격은 지워진 채 signed-out으로 남는다', async () => {
    const auth = await savedAuth();
    writes.deleteFailing = true;

    await expect(auth.logout()).rejects.toThrow('삭제 실패');
    expect(auth.current).toBe('signed-out');

    const error = await auth.request('/api/x').catch((reason: unknown) => reason);
    expect(isGatewayReauthRequired(error)).toBe(true);
  });
});
