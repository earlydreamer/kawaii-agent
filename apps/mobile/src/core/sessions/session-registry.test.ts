import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JsonRpcGatewayError } from '../../../../../vendor/hermes-shared/src/json-rpc-channel';
import { JsonRpcGatewayClient } from '../../../../../vendor/hermes-shared/src/json-rpc-gateway';
import { GatewayReauthRequiredError } from '../../../../../vendor/hermes-shared/src/websocket-url';
import { HttpError, type AuthOwner } from '../auth/auth-owner';
import type { Attachment } from '../attachments/attachment';
import { imageJournal } from '../attachments/image-journal';
import { saveOriginal, type SaveDestination } from '../attachments/file-preview';
import { ConnectionOwner } from '../connection/connection-owner';
import { SessionRegistry, type RegistryDeps, type RegistrySnapshot, type ScopeStorage } from './session-registry';
import { SessionState, type SessionHost } from './session-state';
import { TELEGRAM_TAIL_LIMIT } from './telegram-transcript';
import type { SessionScope } from './persisted';
import { finishDraftSend, InflightDrafts } from '../../ui/inflight-drafts';
import { activityMarks } from '../../ui/activity-model';

const store = vi.hoisted(() => new Map<string, string>());
const storageFault = vi.hoisted(() => ({ imageWrite: false, imageRead: false, imageDelete: false }));

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  getItemAsync: async (key: string) => {
    if (key.startsWith('kawaii-hermes-image-') && storageFault.imageRead) throw new Error('storage unavailable');
    return store.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string) => {
    if (key.startsWith('kawaii-hermes-image-') && storageFault.imageWrite) throw new Error('storage unavailable');
    store.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    if (key.startsWith('kawaii-hermes-image-') && storageFault.imageDelete) throw new Error('storage unavailable');
    store.delete(key);
  },
}));
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  getRandomBytesAsync: async (length: number) => new Uint8Array(length).fill(7),
  randomUUID: () => 'state-part',
  digestStringAsync: async (_algorithm: string, value: string) => Buffer.from(value, 'utf8').toString('base64'),
}));
vi.mock('expo-modules-core', () => ({ requireOptionalNativeModule: () => null }));
vi.mock('expo-web-browser', () => ({ openBrowserAsync: async () => ({ type: 'dismiss' }) }));

const BASE = 'https://example.test';

type Handler = (params: Record<string, unknown>) => unknown;

/** Gateway stand-in: answers each request with a handler result, or an error frame if the handler throws. */
class FakeSocket extends EventTarget {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  static calls: { method: string; params: Record<string, unknown> }[] = [];
  /** 클라이언트가 서버 요청에 답해 보낸 frame(method 없음). */
  static replies: Record<string, unknown>[] = [];
  static handlers: Record<string, Handler> = {};
  static holdCreate = false;
  static holdList = false;
  static heldList?: { socket: FakeSocket; id: string; params: Record<string, unknown> };
  readyState = 0;

  constructor(readonly url: string, readonly protocols: string[]) {
    super();
    FakeSocket.instances.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
    });
  }

  send(raw: string) {
    const frame = JSON.parse(raw) as { id: string; method: string; params: Record<string, unknown> };
    if (frame.method === undefined) { FakeSocket.replies.push(frame); return; }
    FakeSocket.calls.push({ method: frame.method, params: frame.params });
    if (FakeSocket.holdCreate && frame.method === 'session.create') return;
    if (FakeSocket.holdList && frame.method === 'session.list') {
      FakeSocket.heldList = { socket: this, id: frame.id, params: frame.params }; return;
    }
    queueMicrotask(() => this.reply(frame.id, frame.method, frame.params));
  }

  static releaseList() {
    const held = this.heldList;
    this.heldList = undefined;
    if (held) queueMicrotask(() => held.socket.reply(held.id, 'session.list', held.params));
  }

  private reply(id: string, method: string, params: Record<string, unknown>) {
    if (this.readyState !== 1) return;
    const handler = FakeSocket.handlers[method] ?? defaults[method] ?? (() => ({}));
    try {
      const result = handler(params);
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', id, result }) }));
    } catch (error) {
      const { code = -32000, serverMessage = 'fake failure secret-token', data } = error as { code?: number; serverMessage?: string; data?: unknown };
      this.dispatchEvent(new MessageEvent('message', {
        data: JSON.stringify({ jsonrpc: '2.0', id, error: { code, message: serverMessage, data } }),
      }));
    }
  }

  /** A server event for a runtime session. */
  emit(type: string, session_id: string, payload: Record<string, unknown> = {}) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type, session_id, payload } }) }));
  }

  /** 서버가 보내는 임의 frame(서버→클라이언트 요청 등). */
  serverFrame(frame: Record<string, unknown>) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', ...frame }) }));
  }

  close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  serverClose() { this.close(); }
}

const defaults: Record<string, Handler> = {
  'client.capabilities': () => ({ declines_not_shown: true }),
  'session.create': () => ({ session_id: 'live-new', stored_session_id: 'stored-new', messages: [], info: {}, message_count: 0 }),
  'session.resume': params => ({ session_id: `live-${params.session_id}`, stored_session_id: params.session_id, messages: [], info: {}, running: false }),
  'session.history': () => ({ count: 0, messages: [] }),
  'prompt.submit': () => ({ status: 'streaming' }),
  'session.interrupt': () => ({ status: 'interrupted' }),
};

function fakeAuth() {
  const listeners = new Set<(state: string) => void>();
  return {
    baseUrl: BASE,
    notificationOwner: 'owner-a',
    loadSaved: vi.fn(async () => true),
    login: vi.fn(async () => undefined),
    request: vi.fn(async (_path: string): Promise<unknown> => ({})),
    requestFile: vi.fn(async (_path: string, _signal?: AbortSignal): Promise<Response> => new Response('original')),
    mintTicket: vi.fn(async () => 'ticket'),
    onState: vi.fn((listener: (state: string) => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }),
    setState: (state: string) => { for (const listener of listeners) listener(state); },
    logout: vi.fn(async () => undefined),
    cancelLogin: vi.fn(),
    debugForceRefresh: vi.fn(async () => undefined),
    debugCorruptRefreshToken: vi.fn(async () => undefined),
  };
}

const callsOf = (method: string) => FakeSocket.calls.filter(call => call.method === method);
const socket = () => FakeSocket.instances.at(-1)!;
const frames = () => new Promise<void>(resolve => setTimeout(resolve, 20));

let current: SessionRegistry | undefined;

/** 메모리 안의 보관 스코프. 처음 값을 주면 그 값이 저장된 상태로 시작한다. */
function fakeScope(initial: SessionScope | null = null) {
  let value = initial;
  const saves: SessionScope[] = [];
  const scope: ScopeStorage & { value: () => SessionScope | null; saves: SessionScope[] } = {
    value: () => value,
    saves,
    load: vi.fn(async () => value),
    save: vi.fn(async (next: SessionScope) => { value = next; saves.push(next); }),
    clear: vi.fn(async () => { value = null; }),
  };
  return scope;
}

async function setup(profile = '', auth = fakeAuth(), scope = fakeScope()) {
  let snap!: RegistrySnapshot;
  const deps: RegistryDeps = {
    auth: () => auth as unknown as AuthOwner,
    link: owner => new ConnectionOwner(owner, { readyTimeoutMs: 0 }),
    now: () => 1_000,
    sleep: async () => undefined,
    scope,
  };
  const registry = new SessionRegistry(next => { snap = next; }, deps);
  current = registry;
  await registry.signIn(BASE, profile, 'saved');
  await vi.waitFor(() => expect(snap.auth.phase).toBe('준비'));
  return { registry, auth, scope, snap: () => snap, session: (id: string) => snap.sessions[id] };
}

beforeEach(() => {
  store.clear();
  storageFault.imageWrite = false;
  storageFault.imageRead = false;
  storageFault.imageDelete = false;
  FakeSocket.instances = [];
  FakeSocket.calls = [];
  FakeSocket.replies = [];
  FakeSocket.handlers = {};
  FakeSocket.holdCreate = false;
  FakeSocket.holdList = false;
  FakeSocket.heldList = undefined;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.spyOn(JsonRpcGatewayClient.prototype, 'request');
});

afterEach(async () => {
  await current?.logout();
  current = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SessionRegistry 이벤트 라우팅과 스트리밍', () => {
  it('프로필을 시험한 뒤 같은 인증으로 전환하고 이전 실행에 중단을 보내지 않는다', async () => {
    FakeSocket.handlers['session.list'] = () => ({ sessions: [] });
    const { registry, auth, snap } = await setup('old');
    await registry.open('s1');
    const oldSocket = socket();
    oldSocket.emit('message.start', 'live-s1');
    oldSocket.serverFrame({ id: 'srq-switch', method: 'approval', params: {
      session_id: 'live-s1', request_id: 'request-switch', command: 'ls', choices: ['once', 'deny'],
    } });
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    const commit = vi.fn();
    FakeSocket.holdList = true;
    const switching = registry.switchProfile('new', commit);
    await vi.waitFor(() => expect(FakeSocket.heldList).toBeDefined());
    socket().serverFrame({ id: 'srq-candidate', method: 'approval', params: {
      session_id: 'live-s1', request_id: 'candidate-request', command: 'ls', choices: ['once', 'deny'],
    } });
    await frames();
    expect(FakeSocket.replies.find(reply => reply.id === 'srq-candidate')).toBeUndefined();
    FakeSocket.holdList = false;
    FakeSocket.releaseList();
    await switching;
    expect(commit).toHaveBeenCalledOnce();
    expect(auth.loadSaved).toHaveBeenCalledOnce();
    expect(auth.mintTicket).toHaveBeenCalledTimes(2);
    expect(oldSocket.readyState).toBe(3);
    expect(snap().auth.authenticated).toBe(true);
    expect(snap().sessions.s1).toBeUndefined();
    expect(callsOf('session.interrupt')).toHaveLength(0);
    expect(FakeSocket.replies.find(reply => reply.id === 'srq-switch')).toBeUndefined();
    expect(callsOf('session.list').at(-1)?.params.profile).toBe('new');
    await registry.switchProfile('old', vi.fn());
    await vi.waitFor(() => expect(snap().sessions.s1).toBeDefined());
    expect(callsOf('session.resume').at(-1)?.params.profile).toBe('old');
  });
  it('프로필 확인이 실패하면 기존 연결과 세션을 그대로 둔다', async () => {
    FakeSocket.handlers['session.list'] = () => { throw new Error('not served'); };
    const { registry, auth, snap } = await setup('old');
    await registry.open('s1');
    const oldSocket = socket();
    const commit = vi.fn();
    await expect(registry.switchProfile('new', commit)).rejects.toThrow();
    expect(commit).not.toHaveBeenCalled();
    expect(oldSocket.readyState).toBe(1);
    expect(snap().sessions.s1).toBeDefined();
    expect(snap().auth.authenticated).toBe(true);
    expect(auth.loadSaved).toHaveBeenCalledOnce();
  });
  it('후보 연결 확인 중 앱이 백그라운드로 가면 후보를 닫고 승격하지 않는다', async () => {
    FakeSocket.handlers['session.list'] = () => ({ sessions: [] });
    const { registry, snap } = await setup('old');
    await registry.open('s1');
    const oldSocket = socket();
    FakeSocket.holdList = true;
    const commit = vi.fn();
    const switching = registry.switchProfile('new', commit);
    const rejected = expect(switching).rejects.toThrow();
    await vi.waitFor(() => expect(FakeSocket.heldList).toBeDefined());
    const candidate = socket();
    registry.setVisible(false);
    await rejected;
    expect(candidate.readyState).toBe(3);
    expect(oldSocket.readyState).toBe(1);
    expect(commit).not.toHaveBeenCalled();
    expect(snap().sessions.s1).toBeDefined();
    await expect(registry.switchProfile('new', commit)).rejects.toThrow('앱을 열고');
  });
  it('이전 연결에서 새 대화 생성이 대기 중일 때 전환되면 그 결과를 새 범위에 채택하지 않는다', async () => {
    FakeSocket.handlers['session.list'] = () => ({ sessions: [] });
    const { registry, snap } = await setup('old');
    FakeSocket.holdCreate = true;
    const creating = registry.create();
    const rejected = expect(creating).rejects.toThrow();
    await registry.switchProfile('new', vi.fn());
    await rejected;
    expect(snap().sessions['stored-new']).toBeUndefined();
    expect(callsOf('prompt.submit')).toHaveLength(0);
  });
  it('이력 갱신 실패는 재시도할 수 있고 화면 전송 가능 상태는 실제 세션 준비와 함께 바뀐다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');
    expect(session('s1')).toMatchObject({ historyState: 'ready', sendReady: true });
    FakeSocket.handlers['session.history'] = () => { throw new Error('history failed'); };
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(session('s1').historyState).toBe('failed'));
    delete FakeSocket.handlers['session.history'];
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(session('s1')).toMatchObject({ historyState: 'ready', notice: '' }));
    FakeSocket.handlers['session.history'] = () => { throw new Error('history failed'); };
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(session('s1').historyState).toBe('failed'));
    delete FakeSocket.handlers['session.history'];
    await registry.retrySession('s1');
    expect(session('s1')).toMatchObject({ historyState: 'ready', sendReady: true, notice: '' });
    registry.leave('s1');
    expect(session('s1').sendReady).toBe(false);
  });
  it('대량 delta 뒤에도 내용과 완료 상태를 보존하고 알림은 한 번만 낸다', async () => {
    const { registry, session } = await setup();
    const notice = vi.fn(); registry.onNotice(notice);
    const listChanged = vi.fn(); registry.onSessionsChanged(listChanged);
    await registry.open('s1');
    socket().emit('message.start', 'live-s1');
    for (let i = 0; i < 1000; i++) socket().emit('message.delta', 'live-s1', { text: 'x' });
    expect(session('s1').streaming).toBe('x'.repeat(1000));
    expect(session('s1').running).toBe(true);
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(session('s1').running).toBe(false));
    expect(notice).toHaveBeenCalledOnce();
    expect(notice).toHaveBeenCalledWith({ kind: 'complete', storedId: 's1' });
    await vi.waitFor(() => expect(listChanged).toHaveBeenCalledOnce());
  });
  it('이벤트는 runtime id로 해당 세션에만 반영하고 두 세션이 동시에 running일 수 있다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');
    await registry.open('s2');
    socket().emit('message.start', 'live-s1');
    socket().emit('message.delta', 'live-s1', { text: 'A' });
    socket().emit('message.start', 'live-s2');
    socket().emit('message.delta', 'live-s2', { text: 'B' });
    await vi.waitFor(() => expect(session('s2').streaming).toBe('B'));
    expect(session('s1')).toMatchObject({ running: true, streaming: 'A' });
    expect(session('s2')).toMatchObject({ running: true, streaming: 'B' });
  });

  it('같은 stamp는 한 번만, 일부 겹치면 겹치지 않는 부분만, stamp가 없으면 그대로 붙인다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');
    const stamp = (offset: number) => ({ turn_id: 't1', segment: 0, offset });
    socket().emit('message.delta', 'live-s1', { text: 'Hello', ...stamp(0) });
    socket().emit('message.delta', 'live-s1', { text: 'Hello', ...stamp(0) });
    await vi.waitFor(() => expect(session('s1').streaming).toBe('Hello'));
    socket().emit('message.delta', 'live-s1', { text: 'loWorld', ...stamp(3) });
    await vi.waitFor(() => expect(session('s1').streaming).toBe('HelloWorld'));
    socket().emit('message.delta', 'live-s1', { text: '!' });
    socket().emit('message.delta', 'live-s1', { text: '!' });
    await vi.waitFor(() => expect(session('s1').streaming).toBe('HelloWorld!!'));
  });

  it('이미 봉인한 segment의 interim은 무시하고, 새 봉인은 말풍선으로 남긴다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');
    socket().emit('message.delta', 'live-s1', { text: 'one', turn_id: 't1', segment: 0, offset: 0 });
    socket().emit('message.interim', 'live-s1', { text: 'one', turn_id: 't1', segment: 0 });
    socket().emit('message.interim', 'live-s1', { text: 'one', turn_id: 't1', segment: 0 });
    socket().emit('message.delta', 'live-s1', { text: 'two', turn_id: 't1', segment: 1, offset: 0 });
    await vi.waitFor(() => expect(session('s1').streaming).toBe('two'));
    expect(session('s1').messages.filter(m => m.text === 'one')).toHaveLength(1);
    socket().emit('message.interim', 'live-s1', { text: 'stale', turn_id: 't1', segment: 0 });
    await frames();
    expect(session('s1').messages.some(m => m.text === 'stale')).toBe(false);
    expect(session('s1').streaming).toBe('two');
  });

  it('resume 중 받은 delta는 버퍼에 두고 inflight.assistant와 겹치는 앞부분을 잘라 낸 뒤 반영한다', async () => {
    FakeSocket.handlers['session.resume'] = params => {
      socket().emit('message.delta', 'live-s1', { text: 'lo world', turn_id: 't1', segment: 0, offset: 3 });
      return { session_id: 'live-s1', stored_session_id: params.session_id, messages: [], info: {}, running: true,
        inflight: { assistant: 'Hello wor', streaming: true } };
    };
    const { registry, session } = await setup();
    await registry.open('s1');
    expect(session('s1')).toMatchObject({ running: true, streaming: 'Hello world' });
    // 커서가 잘라 낸 뒤의 끝(11)을 가리키므로 이어지는 delta는 그대로 붙는다.
    socket().emit('message.delta', 'live-s1', { text: '!', turn_id: 't1', segment: 0, offset: 11 });
    await vi.waitFor(() => expect(session('s1').streaming).toBe('Hello world!'));
  });

  it('message.complete의 status별로 lastDoneAt·failed를 구분한다', async () => {
    const { registry, session } = await setup();
    for (const [id, status] of [['s1', 'complete'], ['s2', 'error'], ['s3', 'interrupted']]) {
      await registry.open(id);
      socket().emit('message.start', `live-${id}`);
      await vi.waitFor(() => expect(session(id).running).toBe(true));
      socket().emit('message.complete', `live-${id}`, { status });
      await vi.waitFor(() => expect(session(id).running).toBe(false));
    }
    expect(session('s1').lastDoneAt).toBe(1_000);
    expect(session('s1').failed).toBe(false);
    expect(session('s2').failed).toBe(true);
    expect(session('s2').lastDoneAt).toBeUndefined();
    expect(session('s3').failed).toBe(false);
    expect(session('s3').lastDoneAt).toBeUndefined();
  });

  it('focused 세션의 완료는 이력을 다시 읽고 목록 갱신을 알리며 failed/lastDoneAt를 남기고 새 전송이 failed를 지운다', async () => {
    const { registry, session } = await setup();
    const changed = vi.fn();
    registry.onSessionsChanged(changed);
    await registry.open('s1');
    const before = callsOf('session.history').length;
    socket().emit('message.complete', 'live-s1', { status: 'error' });
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(callsOf('session.history').length).toBeGreaterThan(before);
    expect(session('s1')).toMatchObject({ failed: true, running: false });
    expect(session('s1').lastDoneAt).toBeUndefined();
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(session('s1').lastDoneAt).toBe(1_000));
    // 가장 최근 턴의 결과가 이긴다: 뒤의 complete가 실패 표시를 지운다.
    expect(session('s1').failed).toBe(false);
    socket().emit('message.complete', 'live-s1', { status: 'error' });
    await vi.waitFor(() => expect(session('s1').failed).toBe(true));
    socket().emit('message.start', 'live-s1', { turn_id: 'tn' });
    await vi.waitFor(() => expect(session('s1').failed).toBe(false));
  });

  it('실행이 끝났는데 focused가 아닌 세션은 추적을 해제하고, leave는 실행 중이 아닌 세션만 해제한다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    await registry.open('s2');
    socket().emit('message.start', 'live-s1');
    await vi.waitFor(() => expect(snap().sessions.s1.running).toBe(true));
    registry.leave('s2');
    expect(snap().sessions.s2).toBeDefined();
    expect(registry.tracked).toEqual(['s1']);
    // s1은 focused가 아니고 실행 중이라 남아 있다가, 끝나면 해제된다.
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(registry.tracked).toEqual([]));
    // 끝난 세션은 snapshot에 남아 완료 표시를 보인다.
    expect(snap().sessions.s1.lastDoneAt).toBe(1_000);

    await registry.open('s3');
    socket().emit('message.start', 'live-s3');
    await vi.waitFor(() => expect(snap().sessions.s3.running).toBe(true));
    registry.leave('s3');
    expect(snap().sessions.s3).toBeDefined();
    expect(snap().focused).toBeUndefined();
  });
});

describe('SessionRegistry 복원', () => {
  it('워치 대화는 동시 생성 한 번, 폰 선택 유지, 완료와 재연결에도 추적을 유지한다', async () => {
    const { registry, snap } = await setup();
    await registry.open('phone');
    const [first, second] = await Promise.all([registry.createWatch(), registry.createWatch()]);
    expect(first).toBe('stored-new'); expect(second).toBe(first);
    expect(callsOf('session.create')).toHaveLength(1);
    expect(snap().focused).toBe('phone');
    expect(registry.tracked).toContain(first);
    socket().emit('message.start', 'live-new', { turn_id: 'turn-1' });
    socket().emit('message.complete', 'live-new', { status: 'complete' });
    await vi.waitFor(() => expect(snap().sessions[first].running).toBe(false));
    await frames();
    expect(registry.tracked).toContain(first);
    socket().serverClose();
    await vi.waitFor(() => expect(callsOf('session.resume').some(call => call.params.session_id === first)).toBe(true));
    expect(snap().focused).toBe('phone');
    registry.releaseWatch();
  });

  it('같은 워치 세션의 폰 열기와 워치 복원이 겹쳐도 resume은 한 번이다', async () => {
    const { registry } = await setup();
    await Promise.all([registry.retainWatch('watch'), registry.open('watch')]);
    expect(callsOf('session.resume').filter(call => call.params.session_id === 'watch')).toHaveLength(1);
    expect(registry.watchReady('watch')).toBe(true);
  });

  it('워치 전송의 이미지 상태 확인 중 허가가 해제되면 제출하지 않는다', async () => {
    const { registry } = await setup();
    await registry.retainWatch('watch');
    let finish!: (value: []) => void;
    const load = vi.spyOn(imageJournal, 'load').mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    let admitted = true;
    const pending = registry.send('watch', 'hello', [], () => admitted);
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
    admitted = false;
    finish([]);
    await expect(pending).resolves.toBe('not-sent');
    expect(callsOf('prompt.submit')).toHaveLength(0);
  });

  it('워치 전송도 같은 런타임의 미확인 이미지 표식을 건너뛰지 않는다', async () => {
    const { registry } = await setup();
    await registry.retainWatch('watch');
    await imageJournal.mark({ baseUrl: BASE, profile: '' }, 'watch', { runtimeId: 'live-watch', token: 'unknown' });
    await expect(registry.send('watch', 'hello', [], () => true)).rejects.toThrow('이전 이미지 첨부 상태');
    expect(callsOf('prompt.submit')).toHaveLength(0);
  });

  it('실행 턴의 시작·중복·교체·완료에 따라 중단 식별의 표식을 관리한다', async () => {
    const { registry, session } = await setup();
    await registry.retainWatch('watch');
    socket().emit('message.start', 'live-watch', { turn_id: 'turn-1' });
    const marker = session('watch').turnMarker;
    expect(marker).toBeDefined();
    socket().emit('message.start', 'live-watch', { turn_id: 'turn-1' });
    expect(session('watch').turnMarker).toBe(marker);
    socket().emit('message.start', 'live-watch', { turn_id: 'turn-2' });
    expect(session('watch').turnMarker).not.toBe(marker);
    socket().emit('message.complete', 'live-watch');
    expect(session('watch').turnMarker).toBeUndefined();
  });

  it('워치 세션의 생각·출력·도구 단계만 그 세션에 반영한다', async () => {
    const { registry, session } = await setup();
    await registry.retainWatch('watch'); await registry.open('phone');
    socket().emit('message.start', 'live-watch');
    expect(session('watch').watchPhase).toBe('thinking');
    socket().emit('message.delta', 'live-watch', { text: '안녕' });
    expect(session('watch').watchPhase).toBe('speaking');
    socket().emit('tool.start', 'live-watch', { tool_id: 'tool', name: 'terminal' });
    expect(session('watch').watchPhase).toBe('working');
    socket().emit('tool.complete', 'live-watch', { tool_id: 'tool', result: { error: 'failed' } });
    expect(session('watch').watchPhase).toBe('tool-error');
    expect(session('phone').watchPhase).toBeUndefined();
  });

  it('끝나서 추적에서 내린 세션과 leave한 불확실 세션은 snapshot에 남고 재연결 때 resume하지 않으며 다시 open하면 resume한다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    await registry.open('s2');
    socket().emit('message.start', 'live-s1');
    await vi.waitFor(() => expect(snap().sessions.s1.running).toBe(true));
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(registry.tracked).toEqual(['s2']));
    expect(snap().sessions.s1.lastDoneAt).toBe(1_000);
    FakeSocket.handlers['prompt.submit'] = () => { socket().serverClose(); return { status: 'streaming' }; };
    await registry.send('s2', 'x').catch(() => undefined);
    expect(snap().sessions.s2.uncertain).toBe(true);
    registry.leave('s2');
    expect(registry.tracked).toEqual([]);
    expect(snap().sessions.s2.uncertain).toBe(true);
    delete FakeSocket.handlers['prompt.submit'];
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await frames();
    expect(callsOf('session.resume')).toHaveLength(2);
    await registry.open('s1');
    expect(callsOf('session.resume')).toHaveLength(3);
    expect(registry.tracked).toEqual(['s1']);
  });

  it('소켓이 다시 열리면 추적 중인 모든 세션을 resume하고 이력을 다시 읽는다', async () => {
    const { registry, snap } = await setup();
    FakeSocket.handlers['session.history'] = () => ({ count: 1, messages: [{ role: 'assistant', text: 'server truth' }] });
    await registry.open('s1');
    await registry.open('s2');
    expect(callsOf('session.resume')).toHaveLength(2);
    socket().serverClose();
    await vi.waitFor(() => expect(callsOf('session.resume')).toHaveLength(4));
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    expect(callsOf('session.resume').slice(2).map(call => call.params.session_id).sort()).toEqual(['s1', 's2']);
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'server truth' }]);
  });

  it('release 중 진행 중이던 resume 뒤에도 그 runtime id의 이벤트를 버퍼에 쌓지 않고 반영한다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');
    registry.leave('s1');
    const opening = registry.open('s1');
    registry.leave('s1'); // resume 응답 전에 떠남
    await opening;
    socket().emit('message.delta', 'live-s1', { text: 'live' });
    await vi.waitFor(() => expect(session('s1').streaming).toBe('live'));
  });

  it('추적에서 내린 세션이 새 턴 message.start를 받으면 다시 추적하고, 재연결 뒤 복원되어 complete가 실행 중을 지운다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    registry.leave('s1');
    expect(registry.tracked).toEqual([]);
    socket().emit('message.start', 'live-s1', { turn_id: 'pc-turn' });
    await vi.waitFor(() => expect(registry.tracked).toEqual(['s1']));
    await registry.interrupt('s1');
    expect(callsOf('session.interrupt')).toHaveLength(1);
    const before = callsOf('session.resume').length;
    FakeSocket.handlers['session.resume'] = params => ({ session_id: `live-${params.session_id}`, stored_session_id: params.session_id,
      messages: [], info: {}, running: true, inflight: { streaming: true, assistant: '' } });
    socket().serverClose();
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBe(before + 1));
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(snap().sessions.s1.running).toBe(false));
  });

  it('다시 열 때 source 힌트와 title을 갱신해 저장 값에도 반영한다', async () => {
    const auth = fakeAuth();
    auth.request.mockImplementation(async (path: string) => (path.startsWith('/api/sessions/c1?') ? { profile: 'p', source: 'cron', ended_at: 1 } : {}));
    const scope = fakeScope(null);
    const { registry, session } = await setup('p', auth, scope);
    await registry.open('c1');
    expect(session('c1').source).toBeUndefined();
    await registry.open('c1', { listedSource: 'cron', title: '아침 점검' });
    expect(session('c1').title).toBe('아침 점검');
    await vi.waitFor(() => expect(scope.value()?.tracked).toEqual([{ id: 'c1', source: 'cron' }]));
  });

  it('barrier가 false면 그 세션 resume은 건너뛴다', async () => {
    const { registry } = await setup();
    await registry.open('s1');
    vi.spyOn(JsonRpcGatewayClient.prototype, 'sessionReplayBarrier').mockResolvedValue(false);
    socket().serverClose();
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(1));
    await frames();
    expect(callsOf('session.resume')).toHaveLength(1);
  });

  it('session.replay_gap은 그 세션만 resume한다', async () => {
    const { registry } = await setup();
    await registry.open('s1');
    await registry.open('s2');
    socket().emit('session.replay_gap', 'live-s2', {});
    await vi.waitFor(() => expect(callsOf('session.resume')).toHaveLength(3));
    expect(callsOf('session.resume').at(-1)?.params.session_id).toBe('s2');
  });

  it.each([[4009, 3], [4007, 2]])('resume 오류 %i는 총 %i번 시도하고 새 세션 생성으로 대신하지 않는다', async (code, attempts) => {
    FakeSocket.handlers['session.resume'] = () => { throw Object.assign(new Error('x'), { code }); };
    const { registry, session } = await setup();
    await registry.open('s1');
    expect(callsOf('session.resume')).toHaveLength(attempts);
    expect(callsOf('session.create')).toHaveLength(0);
    expect(session('s1').notice).toContain('복원하지 못했어');
  });
});

describe('SessionRegistry 전송', () => {
  it('다른 곳에서 시작된 턴이나 없는 세션은 전송하지 않았다고 돌려준다', async () => {
    const { registry } = await setup();
    await registry.open('s1');
    socket().emit('message.start', 'live-s1', { turn_id: 'pc-turn' });
    await frames();
    await expect(registry.send('s1', 'draft')).resolves.toBe('not-sent');
    await expect(registry.send('missing', 'draft')).resolves.toBe('not-sent');
    expect(callsOf('prompt.submit')).toHaveLength(0);
  });

  it('cron 판정이 끝나기 전 PC 턴이 시작되면 전송하지 않았다고 돌려준다', async () => {
    const auth = fakeAuth();
    let finish!: (value: unknown) => void;
    let pending = false;
    auth.request.mockImplementation(async (path: string) => {
      if (!path.startsWith('/api/sessions/s1?')) return {};
      if (pending) return new Promise(resolve => { finish = resolve; });
      return { profile: 'p', source: 'cron', ended_at: 1 };
    });
    const { registry } = await setup('p', auth);
    await registry.open('s1', { listedSource: 'cron' });
    const drafts = new InflightDrafts();
    const scope = {};
    drafts.activate(scope);
    const token = drafts.begin(scope, 's1', 'draft')!;
    pending = true;
    const sending = finishDraftSend(drafts, 's1', token, () => registry.send('s1', 'draft'));
    await vi.waitFor(() => expect(finish).toBeDefined());
    drafts.updateText('s1', 'next draft');
    await expect(registry.send('s1', 'duplicate')).resolves.toBe('not-sent');
    socket().emit('message.start', 'live-s1', { turn_id: 'pc-turn' });
    await frames();
    finish({ profile: 'p', source: 'cron', ended_at: 1 });
    await sending;
    expect(drafts.get('s1')).toMatchObject({ text: 'draft\n\nnext draft', sending: false });
    expect(callsOf('prompt.submit')).toHaveLength(0);
  });

  it('서버 오류 응답은 running을 끄고 고정 안내를 남기며, 서버 원문은 노출하지 않고 재전송하지 않는다', async () => {
    FakeSocket.handlers['prompt.submit'] = () => { throw Object.assign(new Error('x'), { code: 4001 }); };
    const { registry, session } = await setup();
    await registry.open('s1');
    await expect(registry.send('s1', 'hi')).rejects.toThrow();
    expect(session('s1')).toMatchObject({ running: false, uncertain: false });
    expect(session('s1').notice).not.toContain('secret-token');
    expect(session('s1').notice).not.toBe('');
    expect(callsOf('prompt.submit')).toHaveLength(1);
  });

  it('4090 SESSION_OWNER_UNCONFIRMED는 거절이 아니라 불확실이다', async () => {
    FakeSocket.handlers['prompt.submit'] = () => { throw Object.assign(new Error('x'), { code: 4090, data: { reason: 'SESSION_OWNER_UNCONFIRMED' } }); };
    const { registry, session } = await setup();
    await registry.open('s1');
    await expect(registry.send('s1', 'hi')).rejects.toThrow('전송 결과 미확인');
    expect(session('s1')).toMatchObject({ running: false, uncertain: true,
      notice: '소유자가 메시지 접수를 확인하지 못했어요. 이미 큐에 들어갔을 수 있으니 대화 기록을 먼저 확인해주세요. 자동으로 재전송하지 않았어요.' });
    expect(callsOf('prompt.submit')).toHaveLength(1);
  });

  it('그 밖의 4090(동시 실행 상한)은 서버 안내문을 notice로 보인다', async () => {
    FakeSocket.handlers['prompt.submit'] = () => { throw Object.assign(new Error('x'), { code: 4090, serverMessage: '동시 실행 상한이야.' }); };
    const { registry, session } = await setup();
    await registry.open('s1');
    await expect(registry.send('s1', 'hi')).rejects.toThrow();
    expect(session('s1')).toMatchObject({ running: false, uncertain: false, notice: '동시 실행 상한이야.' });
  });

  it('status가 없는 message.complete는 완료로 본다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');
    socket().emit('message.complete', 'live-s1', {});
    await vi.waitFor(() => expect(session('s1').lastDoneAt).toBe(1_000));
    expect(session('s1').failed).toBe(false);
  });

  it('timeout·단절은 running을 끄고 uncertain으로 두며 재전송하지 않는다', async () => {
    FakeSocket.handlers['prompt.submit'] = () => { socket().serverClose(); return { status: 'streaming' }; };
    const { registry, session } = await setup();
    await registry.open('s1');
    await expect(registry.send('s1', 'hi')).rejects.toThrow('전송 결과 미확인');
    expect(session('s1')).toMatchObject({ running: false, uncertain: true });
    expect(callsOf('prompt.submit')).toHaveLength(1);
  });

  it('prompt.submit은 1,800,000ms timeout으로 해당 세션 runtime id에 보내고, 재연결 뒤에도 재전송하지 않는다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    await registry.send('s1', 'once');
    expect(JsonRpcGatewayClient.prototype.request).toHaveBeenCalledWith('prompt.submit',
      expect.objectContaining({ session_id: 'live-s1', text: 'once' }), 1_800_000);
    socket().serverClose();
    await vi.waitFor(() => expect(callsOf('session.resume')).toHaveLength(2));
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    expect(callsOf('prompt.submit')).toHaveLength(1);
  });

  it('연결이 reconnecting이면 send는 아무것도 보내지 않는다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    socket().serverClose();
    expect(snap().connection).toBe('reconnecting');
    await expect(registry.send('s1', 'while reconnecting')).rejects.toThrow('세션 준비 전');
    expect(callsOf('prompt.submit')).toHaveLength(0);
  });

  it('아직 열리지 않은 세션에 send하면 notice를 남기고 거절하며 prompt.submit을 보내지 않는다', async () => {
    const { registry, session } = await setup();
    FakeSocket.handlers['session.resume'] = () => new Promise(() => undefined);
    void registry.open('s1');
    await vi.waitFor(() => expect(callsOf('session.resume')).toHaveLength(1));
    await expect(registry.send('s1', 'too early')).rejects.toThrow('세션 준비 전');
    expect(session('s1').notice).toBe('아직 대화를 여는 중이에요. 잠시 뒤 다시 보내주세요.');
    expect(callsOf('prompt.submit')).toHaveLength(0);
  });

  it('create는 새 세션을 만들어 focused로 두고 interrupt는 session.interrupt를 보낸다', async () => {
    const { registry, snap } = await setup('prof');
    const id = await registry.create();
    expect(id).toBe('stored-new');
    expect(callsOf('session.create')[0].params).toMatchObject({ profile: 'prof', source: 'gui', close_on_disconnect: false });
    expect(callsOf('session.create')[0].params.idempotency_key).toEqual(expect.any(String));
    expect(snap().focused).toBe('stored-new');
    await registry.interrupt(id);
    expect(callsOf('session.interrupt')[0].params).toMatchObject({ session_id: 'live-new', profile: 'prof' });
  });
});

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const pngBase64 = (fill = 0) => Buffer.from([...PNG_HEAD, ...new Array(8).fill(fill)]).toString('base64');
const imageAttachment = (id: string, fill = 0): Attachment => ({
  kind: 'image', id, name: `${id}.png`, mimeType: 'image/png', size: 16, contentBase64: pngBase64(fill), previewUri: 'file:///cache/p.jpg',
});
const fileAttachment = (id: string): Attachment => ({ kind: 'file', id, name: `${id}.txt`, size: 5, dataUrl: 'data:text/plain;base64,aGVsbG8=' });
const rpcFailure = (code: number, extra: Record<string, unknown> = {}) => Object.assign(new Error('x'), { code, ...extra });

describe('SessionRegistry 첨부 전송', () => {
  const realRequest = JsonRpcGatewayClient.prototype.request;
  const ATTACH_METHODS = ['image.attach_bytes', 'file.attach', 'image.detach', 'prompt.submit'];
  const methods = () => FakeSocket.calls.filter(call => ATTACH_METHODS.includes(call.method)).map(call => call.method);

  beforeEach(() => {
    let images = 0;
    let files = 0;
    FakeSocket.handlers['image.attach_bytes'] = () => ({ attached: true, path: `/srv/staged/img-${++images}.png` });
    FakeSocket.handlers['file.attach'] = () => ({ attached: true, ref_text: `@file:ref-${++files}` });
    FakeSocket.handlers['image.detach'] = () => ({ detached: true });
  });

  it('없는 세션과 빈 입력은 전송되지 않았다고 돌려준다', async () => {
    const { registry } = await setup();
    expect(await registry.send('missing', '내용')).toBe('not-sent');
    await registry.open('s1');
    expect(await registry.send('s1', '  ')).toBe('not-sent');
    expect(callsOf('prompt.submit')).toHaveLength(0);
  });

  it('전송 전 비동기 판정에서 두 번째 호출을 막고 실제 접수 결과를 돌려준다', async () => {
    const { registry } = await setup();
    await registry.open('s1');
    const first = registry.send('s1', 'first');
    expect(await registry.send('s1', 'second')).toBe('not-sent');
    expect(await first).toBe('sent');
    expect(callsOf('prompt.submit').map(call => call.params.text)).toEqual(['first']);
  });

  it('첨부가 없으면 prompt.submit 하나만 보내고 attach·detach는 보내지 않으며 요청 인자도 지금과 같다', async () => {
    const { registry, session } = await setup('prof');
    await registry.open('s1');
    await registry.send('s1', 'hi');
    expect(methods()).toEqual(['prompt.submit']);
    expect(callsOf('prompt.submit')[0].params).toEqual({ session_id: 'live-s1', profile: 'prof', text: 'hi', surface: 'gui' });
    expect(JsonRpcGatewayClient.prototype.request).toHaveBeenCalledWith('prompt.submit',
      { session_id: 'live-s1', profile: 'prof', text: 'hi', surface: 'gui' }, 1_800_000);
    expect(session('s1')).toMatchObject({ uploading: false, running: true, uncertain: false });
  });

  it('이미지 2장과 파일 1개를 올린 뒤 ref_text를 앞에 붙인 프롬프트로 한 번만 제출한다', async () => {
    const { registry, session } = await setup('prof');
    await registry.open('s1');
    await registry.send('s1', '이거 봐줘', [fileAttachment('doc'), imageAttachment('a'), imageAttachment('b', 9)]);
    expect(methods()).toEqual(['image.attach_bytes', 'image.attach_bytes', 'file.attach', 'prompt.submit']);
    expect(callsOf('image.attach_bytes').map(call => call.params)).toEqual([
      { session_id: 'live-s1', profile: 'prof', content_base64: pngBase64(0), filename: 'attachment.png' },
      { session_id: 'live-s1', profile: 'prof', content_base64: pngBase64(9), filename: 'attachment.png' },
    ]);
    expect(callsOf('file.attach')[0].params).toEqual({ session_id: 'live-s1', profile: 'prof', name: 'doc.txt', data_url: 'data:text/plain;base64,aGVsbG8=' });
    expect(callsOf('prompt.submit')[0].params).toEqual({ session_id: 'live-s1', profile: 'prof', text: '@file:ref-1\n\n이거 봐줘', surface: 'gui' });
    for (const call of FakeSocket.calls) expect(call.params).not.toHaveProperty('path');
    expect(callsOf('image.detach')).toHaveLength(0);
    expect(session('s1')).toMatchObject({ uploading: false, running: true, uncertain: false, notice: '' });
  });

  it('uploading은 업로드하는 동안만 true이고 running도 함께 켜져 있다', async () => {
    const seen: { uploading: boolean; running: boolean }[] = [];
    const ctx = await setup();
    const sample = () => seen.push({ uploading: ctx.session('s1').uploading, running: ctx.session('s1').running });
    FakeSocket.handlers['image.attach_bytes'] = () => { sample(); return { attached: true, path: '/srv/staged/a.png' }; };
    FakeSocket.handlers['file.attach'] = () => { sample(); return { attached: true, ref_text: '@file:r' }; };
    FakeSocket.handlers['prompt.submit'] = () => { sample(); return { status: 'streaming' }; };
    await ctx.registry.open('s1');
    await ctx.registry.send('s1', 'x', [imageAttachment('a'), fileAttachment('f')]);
    expect(seen).toEqual([{ uploading: true, running: true }, { uploading: true, running: true }, { uploading: false, running: true }]);
    expect(ctx.session('s1').uploading).toBe(false);
  });

  it('텍스트 없이 첨부만 있어도 보낸다. 텍스트도 첨부도 없으면 아무것도 보내지 않는다', async () => {
    const { registry } = await setup();
    await registry.open('s1');
    await registry.send('s1', '   ', []);
    expect(methods()).toEqual([]);
    await registry.send('s1', '', [fileAttachment('f')]);
    expect(methods()).toEqual(['file.attach', 'prompt.submit']);
    expect(callsOf('prompt.submit')[0].params.text).toBe('@file:ref-1');
  });

  it('두 번째 이미지가 거절되면 첫 이미지를 image.detach하고 prompt.submit은 보내지 않는다', async () => {
    let count = 0;
    FakeSocket.handlers['image.attach_bytes'] = () => {
      if (++count === 2) throw rpcFailure(4016);
      return { attached: true, path: '/srv/staged/first.png' };
    };
    const { registry, session } = await setup('prof');
    await registry.open('s1');
    await expect(registry.send('s1', 'x', [imageAttachment('a'), imageAttachment('b'), fileAttachment('f')]))
      .rejects.toThrow('Hermes가 이미지 업로드를 거절했어요. 이미지와 서버 상태를 확인해주세요.');
    expect(methods()).toEqual(['image.attach_bytes', 'image.attach_bytes', 'image.detach']);
    expect(callsOf('image.detach')[0].params).toEqual({ session_id: 'live-s1', profile: 'prof', path: '/srv/staged/first.png' });
    expect(session('s1')).toMatchObject({ uploading: false, running: false, uncertain: false,
      notice: 'Hermes가 이미지 업로드를 거절했어요. 이미지와 서버 상태를 확인해주세요.' });
  });

  it('파일이 거절되면 올린 이미지를 해제하고 -32601은 지원하지 않는 서버 문구를 보인다', async () => {
    FakeSocket.handlers['file.attach'] = () => { throw rpcFailure(-32601); };
    const { registry, session } = await setup();
    await registry.open('s1');
    await expect(registry.send('s1', 'x', [imageAttachment('a'), fileAttachment('f')])).rejects.toThrow('이 서버는 파일 첨부를 지원하지 않아요.');
    expect(methods()).toEqual(['image.attach_bytes', 'file.attach', 'image.detach']);
    expect(session('s1')).toMatchObject({ uploading: false, running: false, uncertain: false, notice: '이 서버는 파일 첨부를 지원하지 않아요.' });
  });

  it('해제가 4001이면 성공으로 보고 거절 notice만 남긴다', async () => {
    FakeSocket.handlers['file.attach'] = () => { throw rpcFailure(5000); };
    FakeSocket.handlers['image.detach'] = () => { throw rpcFailure(4001); };
    const { registry, session } = await setup();
    await registry.open('s1');
    await expect(registry.send('s1', 'x', [imageAttachment('a'), fileAttachment('f')]))
      .rejects.toThrow('Hermes가 파일 첨부를 거절했어요. 파일과 서버 상태를 확인해주세요.');
    expect(session('s1')).toMatchObject({ running: false, uncertain: false });
  });

  it('해제를 확인하지 못하면 uncertain과 해제 실패 문구를 남긴다', async () => {
    FakeSocket.handlers['file.attach'] = () => { throw rpcFailure(5000); };
    FakeSocket.handlers['image.detach'] = () => { throw rpcFailure(5000); };
    const { registry, session } = await setup();
    await registry.open('s1');
    await expect(registry.send('s1', 'x', [imageAttachment('a'), fileAttachment('f')]))
      .rejects.toThrow('전송 실패 후 이미지 첨부 해제를 확인하지 못했어요. 다시 연결해주세요.');
    expect(session('s1')).toMatchObject({ uploading: false, running: false, uncertain: true,
      notice: '전송 실패 후 이미지 첨부 해제를 확인하지 못했어요. 다시 연결해주세요.' });
  });

  it('prompt.submit이 거절되면 스테이징한 이미지를 해제하고 기존 거절 문구를 쓴다', async () => {
    FakeSocket.handlers['prompt.submit'] = () => { throw rpcFailure(4001); };
    const { registry, session } = await setup();
    await registry.open('s1');
    await expect(registry.send('s1', 'x', [imageAttachment('a'), imageAttachment('b')])).rejects.toThrow('전송 거절');
    expect(methods()).toEqual(['image.attach_bytes', 'image.attach_bytes', 'prompt.submit', 'image.detach', 'image.detach']);
    expect(session('s1')).toMatchObject({ uploading: false, running: false, uncertain: false,
      notice: '서버가 메시지를 받지 않았어요. 입력을 확인하고 다시 시도해주세요.' });
  });

  it('prompt.submit 거절 뒤 해제가 불확실하면 uncertain과 해제 실패 문구다', async () => {
    FakeSocket.handlers['prompt.submit'] = () => { throw rpcFailure(4001); };
    FakeSocket.handlers['image.detach'] = () => { throw rpcFailure(5000); };
    const { registry, session } = await setup();
    await registry.open('s1');
    await expect(registry.send('s1', 'x', [imageAttachment('a')])).rejects.toThrow('전송 실패 후 이미지 첨부 해제를 확인하지 못했어요. 다시 연결해주세요.');
    expect(session('s1')).toMatchObject({ running: false, uncertain: true, notice: '전송 실패 후 이미지 첨부 해제를 확인하지 못했어요. 다시 연결해주세요.' });
  });

  it('prompt.submit이 불확실(4090 SESSION_OWNER_UNCONFIRMED)하면 이미지를 해제하지 않는다', async () => {
    FakeSocket.handlers['prompt.submit'] = () => { throw rpcFailure(4090, { data: { reason: 'SESSION_OWNER_UNCONFIRMED' } }); };
    const { registry, session } = await setup();
    await registry.open('s1');
    await expect(registry.send('s1', 'x', [imageAttachment('a')])).rejects.toThrow('전송 결과 미확인');
    expect(session('s1')).toMatchObject({ running: false, uncertain: true });
    expect(callsOf('image.detach')).toHaveLength(0);
  });

  it('prompt.submit이 단절로 끝나도 이미지를 해제하지 않고 재전송하지 않는다', async () => {
    FakeSocket.handlers['prompt.submit'] = () => { socket().serverClose(); return { status: 'streaming' }; };
    const { registry, session } = await setup();
    await registry.open('s1');
    await expect(registry.send('s1', 'x', [imageAttachment('a')])).rejects.toThrow('전송 결과 미확인');
    expect(session('s1')).toMatchObject({ running: false, uncertain: true });
    expect(callsOf('image.detach')).toHaveLength(0);
    expect(callsOf('prompt.submit')).toHaveLength(1);
  });

  it('업로드 도중 소켓이 닫히면 이어서 보내지 않고 연결이 바뀐 불확실로 둔다', async () => {
    FakeSocket.handlers['image.attach_bytes'] = () => { socket().serverClose(); return { attached: true, path: '/p.png' }; };
    const { registry, session } = await setup();
    await registry.open('s1');
    await expect(registry.send('s1', 'x', [imageAttachment('a'), fileAttachment('f')]))
      .rejects.toThrow('이미지 업로드 중 연결이 바뀌었어요. 서버 기록을 확인해주세요.');
    expect(session('s1')).toMatchObject({ uploading: false, running: false, uncertain: true,
      notice: '이미지 업로드 중 연결이 바뀌었어요. 서버 기록을 확인해주세요.' });
    expect(methods()).toEqual(['image.attach_bytes']);
  });

  it('숫자 code 없는 업로드 오류(timeout)는 첨부 여부 불확실 문구이고 해제 호출은 0회다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');
    // 가짜 소켓은 던진 오류를 numeric code 응답으로 바꾸므로, 클라이언트가 직접 timeout 오류를 내게 한다.
    vi.mocked(JsonRpcGatewayClient.prototype.request).mockImplementationOnce(() => Promise.reject(new Error('timeout')));
    await expect(registry.send('s1', 'x', [imageAttachment('a')]))
      .rejects.toThrow('이미지 첨부 여부가 불확실해요. 다시 연결해서 서버 상태를 확인해주세요. 자동으로 재전송하지 않았어요.');
    expect(session('s1')).toMatchObject({ uploading: false, running: false, uncertain: true,
      notice: '이미지 첨부 여부가 불확실해요. 다시 연결해서 서버 상태를 확인해주세요. 자동으로 재전송하지 않았어요.' });
    expect(callsOf('image.detach')).toHaveLength(0);
    expect(callsOf('prompt.submit')).toHaveLength(0);
  });

  it.each(['유실', '형식 오류'])('두 번째 이미지 ACK %s이면 다음 텍스트를 막고 기존 런타임을 자동으로 닫지 않는다', async failure => {
    const ctx = await setup('prof');
    await ctx.registry.open('s1');
    let uploads = 0;
    vi.mocked(JsonRpcGatewayClient.prototype.request).mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      const run = () => (realRequest as (...a: unknown[]) => Promise<unknown>).apply(this, args);
      if (args[0] === 'image.attach_bytes' && ++uploads === 2) return run().then(() => {
        if (failure === '유실') throw new Error('lost ACK');
        return { attached: true };
      });
      return run();
    } as never);
    await expect(ctx.registry.send('s1', 'first', [imageAttachment('a'), imageAttachment('b')])).rejects.toMatchObject({ kind: 'uncertain' });
    await expect(ctx.registry.send('s1', 'later')).rejects.toThrow('이전 이미지 첨부 상태');
    await ctx.registry.reconnect();
    await expect(ctx.registry.send('s1', 'later')).rejects.toThrow('이전 이미지 첨부 상태');
    expect(callsOf('prompt.submit')).toHaveLength(0);
    expect(callsOf('image.detach')).toHaveLength(0);
    expect(callsOf('session.close')).toHaveLength(0);
    FakeSocket.handlers['session.status'] = () => { throw rpcFailure(4001); };
    FakeSocket.handlers['session.resume'] = params => ({ ...resumeResult(params), session_id: 'fresh-s1' });
    await ctx.registry.reconnect();
    await expect(ctx.registry.send('s1', 'safe')).resolves.toBe('sent');
    expect(callsOf('prompt.submit').at(-1)?.params.session_id).toBe('fresh-s1');
  });

  it('파일 첨부 ACK가 사라지면 확인된 이미지 해제 성공 뒤에만 후속 제출한다', async () => {
    const ctx = await setup('prof');
    await ctx.registry.open('s1');
    vi.mocked(JsonRpcGatewayClient.prototype.request).mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      const run = () => (realRequest as (...a: unknown[]) => Promise<unknown>).apply(this, args);
      return args[0] === 'file.attach' ? run().then(() => { throw new Error('lost ACK'); }) : run();
    } as never);
    await expect(ctx.registry.send('s1', 'first', [imageAttachment('a'), fileAttachment('f')])).rejects.toMatchObject({ kind: 'uncertain' });
    FakeSocket.handlers['image.detach'] = () => { throw rpcFailure(5000); };
    await ctx.registry.reconnect();
    await expect(ctx.registry.send('s1', 'later')).rejects.toThrow('이전 이미지 첨부 상태');
    expect(callsOf('prompt.submit')).toHaveLength(0);
    FakeSocket.handlers['image.detach'] = () => ({ detached: true });
    await ctx.registry.reconnect();
    await expect(ctx.registry.send('s1', 'safe')).resolves.toBe('sent');
    expect(callsOf('image.detach').at(-1)?.params).toMatchObject({ session_id: 'live-s1', profile: 'prof', path: '/srv/staged/img-1.png' });
    expect(callsOf('session.close')).toHaveLength(0);
  });

  it('일부 경로만 해제되면 다음 복원에서 나머지만 해제한다', async () => {
    const ctx = await setup('prof');
    await ctx.registry.open('s1');
    vi.mocked(JsonRpcGatewayClient.prototype.request).mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      const run = () => (realRequest as (...a: unknown[]) => Promise<unknown>).apply(this, args);
      return args[0] === 'file.attach' ? run().then(() => { throw new Error('lost ACK'); }) : run();
    } as never);
    await expect(ctx.registry.send('s1', 'first', [imageAttachment('a'), imageAttachment('b'), fileAttachment('f')])).rejects.toMatchObject({ kind: 'uncertain' });
    FakeSocket.handlers['image.detach'] = params => {
      if (params.path === '/srv/staged/img-2.png') throw rpcFailure(5000);
      return { detached: true };
    };
    await ctx.registry.reconnect();
    await expect(ctx.registry.send('s1', 'later')).rejects.toThrow('이전 이미지 첨부 상태');
    FakeSocket.handlers['image.detach'] = () => ({ detached: true });
    await ctx.registry.reconnect();
    expect(callsOf('image.detach').map(call => call.params.path)).toEqual([
      '/srv/staged/img-1.png', '/srv/staged/img-2.png', '/srv/staged/img-2.png',
    ]);
    await expect(ctx.registry.send('s1', 'safe')).resolves.toBe('sent');
  });

  it.each(['유실', '형식 오류'])('제출 ACK %s이면 이미 시작됐을 수 있는 턴의 이미지를 해제하지 않는다', async failure => {
    const ctx = await setup();
    await ctx.registry.open('s1');
    vi.mocked(JsonRpcGatewayClient.prototype.request).mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      const run = () => (realRequest as (...a: unknown[]) => Promise<unknown>).apply(this, args);
      return args[0] === 'prompt.submit' ? run().then(() => {
        if (failure === '유실') throw new Error('lost ACK');
        return {};
      }) : run();
    } as never);
    await expect(ctx.registry.send('s1', 'first', [imageAttachment('a')])).rejects.toMatchObject({ kind: 'uncertain' });
    await ctx.registry.reconnect();
    await expect(ctx.registry.send('s1', 'later')).rejects.toThrow('이전 이미지 첨부 상태');
    expect(callsOf('prompt.submit')).toHaveLength(1);
    expect(callsOf('image.detach')).toHaveLength(0);
    expect(callsOf('session.close')).toHaveLength(0);
  });

  it.each(['steered', 'redirected'])('공식 %s 접수는 성공으로 처리하고 이후 입력을 막지 않는다', async status => {
    const ctx = await setup();
    await ctx.registry.open('s1');
    FakeSocket.handlers['prompt.submit'] = () => ({ status });
    await expect(ctx.registry.send('s1', 'first', [imageAttachment('a')])).resolves.toBe('sent');
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(ctx.session('s1').running).toBe(false));
    await expect(ctx.registry.send('s1', 'later')).resolves.toBe('sent');
    expect(callsOf('prompt.submit')).toHaveLength(2);
  });

  it('오래된 업로드 응답은 다른 프로필의 같은 runtime id를 막거나 큐를 바꾸지 않는다', async () => {
    const ctx = await setup('first');
    await ctx.registry.open('s1');
    let finish!: (value: unknown) => void;
    vi.mocked(JsonRpcGatewayClient.prototype.request).mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'image.attach_bytes') return new Promise(resolve => { finish = resolve; });
      return (realRequest as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    const old = ctx.registry.send('s1', 'first', [imageAttachment('a')]);
    await vi.waitFor(() => expect(finish).toBeDefined());
    await ctx.registry.signIn(BASE, 'second', 'login');
    await vi.waitFor(() => expect(ctx.snap().connection).toBe('open'));
    await ctx.registry.open('s1');
    finish({ attached: true, path: '/old.png' });
    await expect(old).rejects.toMatchObject({ kind: 'uncertain' });
    await expect(ctx.registry.send('s1', 'second')).resolves.toBe('sent');
    expect(callsOf('image.detach')).toHaveLength(0);
    expect(callsOf('session.close')).toHaveLength(0);
    await ctx.registry.signIn(BASE, 'first', 'login');
    await vi.waitFor(() => expect(ctx.snap().connection).toBe('open'));
    await ctx.registry.open('s1');
    await expect(ctx.registry.send('s1', 'old scope')).rejects.toThrow('이전 이미지 첨부 상태');
  });

  it('영속 표식을 저장하지 못하면 이미지 RPC 전에 미전송으로 거절한다', async () => {
    const ctx = await setup('prof');
    await ctx.registry.open('s1');
    storageFault.imageWrite = true;
    await expect(ctx.registry.send('s1', 'draft', [imageAttachment('a')])).rejects.toMatchObject({ kind: 'rejected' });
    expect(callsOf('image.attach_bytes')).toHaveLength(0);
    expect(callsOf('prompt.submit')).toHaveLength(0);
    storageFault.imageWrite = false;
    await expect(ctx.registry.send('s1', 'after')).resolves.toBe('sent');
  });

  it.each([-32000, -32603, 5000])('이미지 RPC 내부 오류 %s는 접수 전 거절로 추정하지 않는다', async code => {
    const ctx = await setup('prof');
    await ctx.registry.open('s1');
    FakeSocket.handlers['image.attach_bytes'] = () => { throw rpcFailure(code); };
    await expect(ctx.registry.send('s1', 'draft', [imageAttachment('a')])).rejects.toMatchObject({ kind: 'uncertain' });
    await expect(ctx.registry.send('s1', 'later')).rejects.toThrow('이전 이미지 첨부 상태');
    expect(callsOf('prompt.submit')).toHaveLength(0);
    expect(callsOf('session.close')).toHaveLength(0);
  });

  it.each([-32000, -32603])('제출 내부 오류 %s는 이미 접수됐을 수 있어 detach하지 않는다', async code => {
    const ctx = await setup('prof');
    await ctx.registry.open('s1');
    FakeSocket.handlers['prompt.submit'] = () => { throw rpcFailure(code); };
    await expect(ctx.registry.send('s1', 'draft', [imageAttachment('a')])).rejects.toMatchObject({ kind: 'uncertain' });
    await ctx.registry.reconnect();
    await expect(ctx.registry.send('s1', 'later')).rejects.toThrow('이전 이미지 첨부 상태');
    expect(callsOf('image.detach')).toHaveLength(0);
    expect(callsOf('session.close')).toHaveLength(0);
  });

  it('오래된 토큰은 같은 저장 세션의 새 영속 표식을 지우지 못한다', async () => {
    const scope = { baseUrl: BASE, profile: 'prof' };
    await imageJournal.mark(scope, 's1', { runtimeId: 'live-s1', token: 'new' });
    expect(await imageJournal.clear(scope, 's1', { runtimeId: 'live-s1', token: 'old' })).toBe(false);
    expect(await imageJournal.load(scope, 's1')).toEqual([{ runtimeId: 'live-s1', token: 'new' }]);
    expect(await imageJournal.load({ ...scope, profile: 'other' }, 's1')).toEqual([]);
  });

  it('표식을 읽지 못하면 기존 전송 상태가 없다고 가정하지 않고 텍스트도 보내지 않는다', async () => {
    const ctx = await setup('prof');
    await ctx.registry.open('s1');
    storageFault.imageRead = true;
    await expect(ctx.registry.send('s1', 'draft')).rejects.toThrow('이미지 전송 상태를 확인하지 못했어');
    expect(callsOf('prompt.submit')).toHaveLength(0);
    storageFault.imageRead = false;
    await expect(ctx.registry.send('s1', 'after')).resolves.toBe('sent');
  });

  it('이미지 RPC 전에 내용과 경로 없이 표식을 저장하고 새 Registry에서도 같은 runtime을 차단한다', async () => {
    const first = await setup('prof');
    await first.registry.open('s1');
    let recorded = false;
    FakeSocket.handlers['image.attach_bytes'] = () => {
      const saved = [...store.entries()].filter(([key]) => key.startsWith('kawaii-hermes-image-'));
      recorded = saved.length === 1 && saved[0][1].includes('live-s1') && !saved[0][1].includes('/srv/') && !saved[0][1].includes(pngBase64(0));
      return { attached: true, path: '/srv/staged/a.png' };
    };
    let lost = false;
    vi.mocked(JsonRpcGatewayClient.prototype.request).mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      const run = () => (realRequest as (...a: unknown[]) => Promise<unknown>).apply(this, args);
      if (args[0] === 'image.attach_bytes' && !lost) { lost = true; return run().then(() => { throw new Error('lost ACK'); }); }
      return run();
    } as never);
    await expect(first.registry.send('s1', 'draft', [imageAttachment('a')])).rejects.toMatchObject({ kind: 'uncertain' });
    expect(recorded).toBe(true);
    first.registry.suspend();

    const auth = fakeAuth();
    let snap!: RegistrySnapshot;
    const next = new SessionRegistry(value => { snap = value; }, {
      auth: () => auth as unknown as AuthOwner, link: owner => new ConnectionOwner(owner, { readyTimeoutMs: 0 }), scope: fakeScope(), sleep: async () => undefined,
    });
    current = next;
    await next.signIn(BASE, 'prof', 'login');
    await vi.waitFor(() => expect(snap.connection).toBe('open'));
    await next.open('s1');
    await expect(next.send('s1', 'later')).rejects.toThrow('이전 이미지 첨부 상태');
    expect(callsOf('prompt.submit')).toHaveLength(0);
    expect(callsOf('session.close')).toHaveLength(0);
    FakeSocket.handlers['session.status'] = () => { throw rpcFailure(4001); };
    FakeSocket.handlers['session.resume'] = params => ({ ...resumeResult(params), session_id: 'new-runtime' });
    await next.reconnect();
    await expect(next.send('s1', 'safe')).resolves.toBe('sent');
    expect([...store.keys()].filter(key => key.startsWith('kawaii-hermes-image-'))).toHaveLength(0);
  });

  it('표식 삭제 실패는 제출 성공 뒤에도 잠금을 유지하고 저장소 복구 후 다시 확인한다', async () => {
    const ctx = await setup('prof');
    await ctx.registry.open('s1');
    FakeSocket.handlers['prompt.submit'] = () => { storageFault.imageDelete = true; return { status: 'streaming' }; };
    await expect(ctx.registry.send('s1', 'first', [imageAttachment('a')])).resolves.toBe('sent');
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(ctx.session('s1').running).toBe(false));
    await expect(ctx.registry.send('s1', 'later')).rejects.toThrow('이전 이미지 첨부 상태');
    storageFault.imageDelete = false;
    FakeSocket.handlers['session.status'] = () => { throw rpcFailure(4001); };
    FakeSocket.handlers['session.resume'] = params => ({ ...resumeResult(params), session_id: 'new-runtime' });
    await ctx.registry.reconnect();
    expect([...store.keys()].filter(key => key.startsWith('kawaii-hermes-image-'))).toHaveLength(0);
  });

  it('선언과 다른 이미지는 네트워크 없이 거절한다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');
    const bad: Attachment = { ...imageAttachment('bad'), size: 99 };
    await expect(registry.send('s1', 'x', [bad])).rejects.toThrow('유효한 PNG, JPEG, WebP, GIF 이미지만 10MB까지 첨부할 수 있어요.');
    expect(methods()).toEqual([]);
    expect(session('s1')).toMatchObject({ uploading: false, running: false, uncertain: false });
  });

  it('아직 열리지 않은 세션은 첨부가 있어도 아무것도 올리지 않는다', async () => {
    const { registry, session } = await setup();
    FakeSocket.handlers['session.resume'] = () => new Promise(() => undefined);
    void registry.open('s1');
    await vi.waitFor(() => expect(callsOf('session.resume')).toHaveLength(1));
    await expect(registry.send('s1', 'x', [imageAttachment('a')])).rejects.toThrow('세션 준비 전');
    expect(methods()).toEqual([]);
    expect(session('s1').uploading).toBe(false);
  });

  /** 첫 image.attach_bytes를 release()가 불릴 때까지 붙잡아 업로드를 열어 둔다. 다른 요청은 그대로 보낸다. */
  const holdFirstUpload = () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let held = false;
    vi.mocked(JsonRpcGatewayClient.prototype.request).mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      const run = () => (realRequest as (...a: unknown[]) => Promise<unknown>).apply(this, args);
      if (args[0] === 'image.attach_bytes' && !held) { held = true; return gate.then(run); }
      return run();
    } as never);
    return release;
  };

  it.each([
    ['같은 세대 replay_gap 복원이 running을 내려도', async (ctx: Awaited<ReturnType<typeof setup>>) => {
      socket().emit('session.replay_gap', 'live-s1', {});
      await vi.waitFor(() => expect(callsOf('session.resume')).toHaveLength(2));
      await vi.waitFor(() => expect(ctx.session('s1').running).toBe(false));
    }],
    ['PC에서 시작한 턴의 message.complete가 running을 내려도', async (ctx: Awaited<ReturnType<typeof setup>>) => {
      socket().emit('message.complete', 'live-s1', { status: 'complete' });
      await vi.waitFor(() => expect(ctx.session('s1').running).toBe(false));
    }],
  ])('업로드 중 %s 두 번째 send는 아무 요청도 보내지 않고 상태를 바꾸지 않는다', async (_label, lowerRunning) => {
    const ctx = await setup();
    await ctx.registry.open('s1');
    const release = holdFirstUpload();
    const first = ctx.registry.send('s1', 'first', [imageAttachment('a', 1)]);
    await vi.waitFor(() => expect(ctx.session('s1').uploading).toBe(true));
    await lowerRunning(ctx);
    expect(ctx.session('s1')).toMatchObject({ uploading: true, running: false });
    const before = ctx.session('s1');
    const callsBefore = FakeSocket.calls.length;
    expect(await ctx.registry.send('s1', 'second', [imageAttachment('b', 2)])).toBe('not-sent');
    expect(FakeSocket.calls).toHaveLength(callsBefore);
    expect(ctx.session('s1')).toEqual(before);
    release();
    await first;
    expect(callsOf('image.attach_bytes').map(call => call.params.content_base64)).toEqual([pngBase64(1)]);
    expect(callsOf('prompt.submit')).toHaveLength(1);
    expect(callsOf('prompt.submit')[0].params.text).toBe('first');
    expect(callsOf('image.detach')).toHaveLength(0);
    expect(ctx.session('s1').uploading).toBe(false);
  });

  it('제출 ACK를 기다리는 중 완료 이벤트와 화면 이탈이 있어도 전송 점유와 추적을 유지한다', async () => {
    const ctx = await setup();
    await ctx.registry.open('s1');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(JsonRpcGatewayClient.prototype.request).mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      const run = () => (realRequest as (...a: unknown[]) => Promise<unknown>).apply(this, args);
      return args[0] === 'prompt.submit' ? gate.then(run) : run();
    } as never);
    const first = ctx.registry.send('s1', 'first', [imageAttachment('a')]);
    await vi.waitFor(() => expect(ctx.session('s1').uploading).toBe(false));
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(ctx.session('s1').running).toBe(false));
    ctx.registry.leave('s1');
    expect(ctx.registry.tracked).toContain('s1');
    expect(await ctx.registry.send('s1', 'second')).toBe('not-sent');
    release();
    expect(await first).toBe('sent');
    expect(callsOf('prompt.submit')).toHaveLength(1);
  });

  it('업로드 중에는 중단하지 않고 안내만 남긴다', async () => {
    const ctx = await setup();
    FakeSocket.handlers['image.attach_bytes'] = () => {
      void ctx.registry.interrupt('s1');
      return { attached: true, path: '/srv/staged/a.png' };
    };
    await ctx.registry.open('s1');
    await ctx.registry.send('s1', 'x', [imageAttachment('a')]);
    expect(callsOf('session.interrupt')).toHaveLength(0);
    expect(ctx.session('s1').notice).toBe('첨부 업로드가 끝난 뒤 중단해주세요.');
  });
});

describe('SessionRegistry 이력 이미지 경계', () => {
  it('사용자 이력의 context 뒤 이미지 suffix만 읽고 context 중간의 인용은 거절한다', async () => {
    const text = '@file:/server/input.txt\n\nQA mixed\n\n--- Attached Context ---\n📄 @file:/server/input.txt (40 bytes)\n```text\n[Image attached at: /hidden.png]\n[screenshot]\n```\n\n[Image attached at: /server/qa.png]\n[screenshot]';
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'user', text }] });
    const { registry, auth } = await setup();
    await registry.open('s1');
    auth.request.mockResolvedValueOnce({ dataUrl: 'value' });
    await expect(registry.readHistoryImage('s1', '/server/qa.png')).resolves.toEqual({ dataUrl: 'value' });
    expect(auth.request).toHaveBeenLastCalledWith('/api/fs/read-data-url?path=%2Fserver%2Fqa.png&session_id=s1');
    await expect(registry.readHistoryImage('s1', '/hidden.png')).rejects.toThrow();
  });
  it('파일 context 뒤 이미지 표식에 한 줄이 더 이어진 이력도 같은 경로만 조회한다', async () => {
    const text = '@file:/server/input.txt\n\nQA mixed\n\n--- Attached Context ---\n📄 @file:/server/input.txt (40 bytes)\n```text\n[Image attached at: /hidden.png]\n[screenshot]\n```\n\n[Image attached at: /server/qa.png]\n[screenshot]\n이어지는 서버 문장';
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'user', text }] });
    const { registry, auth } = await setup();
    await registry.open('s1');
    auth.request.mockResolvedValueOnce({ dataUrl: 'value' });
    await expect(registry.readHistoryImage('s1', '/server/qa.png')).resolves.toEqual({ dataUrl: 'value' });
    await expect(registry.readHistoryImage('s1', '/hidden.png')).rejects.toThrow();
  });
  it('선택된 세션의 사용자 이미지 참조만 읽고 대화 전환 후 늦은 응답을 폐기한다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [
      { role: 'user', text: '@image:"/서버/그림 a.png"' },
      { role: 'assistant', text: '@image:/assistant.png' },
    ] });
    const { registry, auth } = await setup();
    await registry.open('s1');
    auth.request.mockResolvedValueOnce({ dataUrl: 'value' });
    await expect(registry.readHistoryImage('s1', '/서버/그림 a.png')).resolves.toEqual({ dataUrl: 'value' });
    expect(auth.request).toHaveBeenLastCalledWith('/api/fs/read-data-url?path=%2F%EC%84%9C%EB%B2%84%2F%EA%B7%B8%EB%A6%BC%20a.png&session_id=s1');
    await expect(registry.readHistoryImage('s1', '/assistant.png')).rejects.toThrow();
    await expect(registry.readHistoryImage('s1', '/임의')).rejects.toThrow();
    let release!: (value: unknown) => void;
    auth.request.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const pending = registry.readHistoryImage('s1', '/서버/그림 a.png');
    await registry.open('s2');
    release({ dataUrl: 'old' });
    await expect(pending).rejects.toThrow('대화나 연결이 바뀌었어');
  });
});

describe('SessionRegistry 파일 접근 경계', () => {
  it('현재 assistant 이력의 정규 링크만 허용하고 선택기 background 뒤에도 유지한다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [
      { role: 'assistant', text: '[보고서](/server/a.txt)\n```\n[숨김](/secret)\n```' },
      { role: 'user', text: '[사용자](/user.txt)' },
    ] });
    const { registry, auth } = await setup();
    await registry.open('s1');
    expect(() => registry.sessionFileAccess('s1', '/secret')).toThrow();
    expect(() => registry.sessionFileAccess('s1', '/user.txt')).toThrow();
    const access = registry.sessionFileAccess('s1', '/server/a.txt');
    registry.suspend();
    expect(access.current()).toBe(true);
    await access.read();
    expect(auth.request).toHaveBeenCalledWith('/api/fs/read-text?path=%2Fserver%2Fa.txt&session_id=s1');
    const signal = new AbortController().signal;
    await access.download(signal);
    expect(auth.requestFile).toHaveBeenCalledWith('/api/fs/download?path=%2Fserver%2Fa.txt&session_id=s1', signal);
    registry.leave('s1');
    expect(access.current()).toBe(false);
    await expect(access.read()).rejects.toThrow('현재 대화');
  });
  it('파일 조회에 연결 프로필과 저장 세션을 전달한다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'assistant', text: '[a](/workspace/a.txt)' }] });
    const { registry, auth } = await setup('work');
    await registry.open('s1');
    const access = registry.sessionFileAccess('s1', '/workspace/a.txt');
    const signal = new AbortController().signal;
    await access.read(); await access.download(signal);
    expect(auth.request).toHaveBeenCalledWith('/api/fs/read-text?path=%2Fworkspace%2Fa.txt&session_id=s1&profile=work');
    expect(auth.requestFile).toHaveBeenCalledWith('/api/fs/download?path=%2Fworkspace%2Fa.txt&session_id=s1&profile=work', signal);
  });
  it('시스템 선택 중 같은 프로필을 재확인하면 기존 파일 저장을 유지한다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'assistant', text: '[a](/server/a.txt)' }] });
    const { registry, auth } = await setup();
    registry.setTranscriptProfile('work');
    await registry.open('s1');
    const access = registry.sessionFileAccess('s1', '/server/a.txt');
    let choose!: (create: () => Promise<SaveDestination>) => void;
    const chosen = new Promise<() => Promise<SaveDestination>>(resolve => { choose = resolve; });
    const destination: SaveDestination = { write: vi.fn(async () => undefined), close: vi.fn(async () => undefined), discard: vi.fn(async () => undefined) };
    const signal = new AbortController().signal;
    const saving = saveOriginal({ access, choose: () => chosen, signal });
    registry.suspend();
    registry.beginTranscriptProfileRecheck();
    expect(access.current()).toBe(true);
    // 재확인 중에는 새 조회의 빈 프로필을 사용하지 않는다.
    expect(() => registry.sessionFileAccess('s1', '/server/a.txt')).toThrow();
    choose(async () => destination);
    await expect(saving).resolves.toBe('saved');
    expect(auth.requestFile).toHaveBeenCalledWith('/api/fs/download?path=%2Fserver%2Fa.txt&session_id=s1&profile=work', signal);
    expect(destination.close).toHaveBeenCalledOnce();
    registry.setTranscriptProfile('work');
    expect(access.current()).toBe(true);
  });
  it('다른 프로필이 확정되면 원래 이름으로 돌아와도 이전 파일 접근은 되살아나지 않는다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'assistant', text: '[a](/server/a.txt)' }] });
    const { registry } = await setup();
    registry.setTranscriptProfile('work');
    await registry.open('s1');
    const access = registry.sessionFileAccess('s1', '/server/a.txt');
    registry.beginTranscriptProfileRecheck();
    expect(access.current()).toBe(true);
    registry.setTranscriptProfile('other');
    expect(access.current()).toBe(false);
    registry.setTranscriptProfile('work');
    expect(access.current()).toBe(false);
    await expect(access.read()).rejects.toThrow('현재 대화');
  });
  it('재확인 중인 느린 저장을 취소하면 부분 파일을 정리한다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'assistant', text: '[a](/server/a.txt)' }] });
    const { registry, auth } = await setup();
    registry.setTranscriptProfile('work');
    await registry.open('s1');
    const access = registry.sessionFileAccess('s1', '/server/a.txt');
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; controller.enqueue(new Uint8Array([1, 2])); } });
    auth.requestFile.mockImplementation(async (_path, signal) => {
      signal?.addEventListener('abort', () => stream.error(new Error('cancelled')));
      return new Response(body);
    });
    const destination: SaveDestination = { write: vi.fn(async () => undefined), close: vi.fn(async () => undefined), discard: vi.fn(async () => undefined) };
    const abort = new AbortController();
    const saving = saveOriginal({ access, choose: async () => async () => destination, signal: abort.signal });
    const rejected = expect(saving).rejects.toThrow();
    await vi.waitFor(() => expect(destination.write).toHaveBeenCalledOnce());
    registry.beginTranscriptProfileRecheck();
    expect(access.current()).toBe(true);
    abort.abort();
    await rejected;
    expect(destination.discard).toHaveBeenCalledOnce();
    expect(destination.close).not.toHaveBeenCalled();
  });
  it('현재 이력에서 참조가 사라지거나 로그인이 만료되면 파일 접근을 막는다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'assistant', text: '[a](/server/a.txt)' }] });
    const { registry, auth } = await setup();
    registry.setTranscriptProfile('work');
    await registry.open('s1');
    const access = registry.sessionFileAccess('s1', '/server/a.txt');
    FakeSocket.handlers['session.history'] = () => ({ messages: [] });
    await registry.retrySession('s1');
    expect(access.current()).toBe(false);
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'assistant', text: '[a](/server/a.txt)' }] });
    await registry.retrySession('s1');
    const again = registry.sessionFileAccess('s1', '/server/a.txt');
    auth.setState('reauth-required');
    expect(again.current()).toBe(false);
  });
  it('처음부터 이름을 확인할 수 없는 서버는 같은 세션의 빈 프로필 파일 접근을 유지한다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'assistant', text: '[a](/server/a.txt)' }] });
    const { registry, auth } = await setup();
    await registry.open('s1');
    const access = registry.sessionFileAccess('s1', '/server/a.txt');
    registry.beginTranscriptProfileRecheck();
    expect(access.current()).toBe(true);
    const signal = new AbortController().signal;
    const response = await access.download(signal);
    expect(auth.requestFile).toHaveBeenLastCalledWith('/api/fs/download?path=%2Fserver%2Fa.txt&session_id=s1', signal);
    await response.body?.cancel();
    registry.setTranscriptProfile('');
    expect(access.current()).toBe(true);
    registry.beginTranscriptProfileRecheck();
    expect(access.current()).toBe(true);
    registry.setTranscriptProfile('work');
    expect(access.current()).toBe(false);
  });
  it('프로필 조회 실패·빈 결과는 이전 접근을 폐기하고 새 빈 프로필 조회를 허용한다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'assistant', text: '[a](/server/a.txt)' }] });
    const { registry, auth } = await setup();
    registry.setTranscriptProfile('work');
    await registry.open('s1');
    const previous = registry.sessionFileAccess('s1', '/server/a.txt');
    registry.beginTranscriptProfileRecheck();
    expect(previous.current()).toBe(true);
    registry.setTranscriptProfile('');
    expect(previous.current()).toBe(false);
    const fallback = registry.sessionFileAccess('s1', '/server/a.txt');
    expect(fallback.current()).toBe(true);
    await fallback.read();
    expect(auth.request).toHaveBeenLastCalledWith('/api/fs/read-text?path=%2Fserver%2Fa.txt&session_id=s1');
    registry.beginTranscriptProfileRecheck();
    expect(fallback.current()).toBe(true);
    registry.setTranscriptProfile('');
    expect(fallback.current()).toBe(true);
    expect(registry.sessionFileAccess('s1', '/server/a.txt').current()).toBe(true);
  });
  it('옛 경로로의 대체는 공식 경로 부재와 같은 시작 프로필이 확인된 일반 파일에만 허용한다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'assistant', text: '[a](/server/a.txt) [b](/workspace/b.txt)' }] });
    const { registry, auth } = await setup('work');
    await registry.open('s1');
    auth.request.mockImplementation(async path => path === '/openapi.json'
      ? { openapi: '3.1.0', paths: { '/api/files/download': { get: {} } } }
      : path === '/api/profiles/active' ? { current: 'work' } : {});
    auth.requestFile.mockRejectedValueOnce(new HttpError(404)).mockResolvedValueOnce(new Response('legacy'));
    const signal = new AbortController().signal;
    await registry.sessionFileAccess('s1', '/server/a.txt').download(signal);
    expect(auth.requestFile).toHaveBeenLastCalledWith('/api/files/download?path=%2Fserver%2Fa.txt', signal);
    auth.requestFile.mockRejectedValueOnce(new HttpError(404));
    await expect(registry.sessionFileAccess('s1', '/workspace/b.txt').download(signal)).rejects.toThrow('404');
    auth.request.mockResolvedValueOnce({ openapi: '3.1.0', paths: { '/api/fs/download': { get: {} }, '/api/files/download': { get: {} } } });
    auth.requestFile.mockRejectedValueOnce(new HttpError(404));
    await expect(registry.sessionFileAccess('s1', '/server/a.txt').download(signal)).rejects.toThrow('404');
  });
  it('조회 중 세션이 바뀌면 늦은 파일 미리보기를 버린다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'assistant', text: '[a](/a.txt)' }] });
    const { registry, auth } = await setup();
    await registry.open('s1');
    const access = registry.sessionFileAccess('s1', '/a.txt');
    let release!: (value: unknown) => void;
    auth.request.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const pending = access.read();
    await registry.open('s2');
    release({ text: '이전 세션' });
    await expect(pending).rejects.toThrow('현재 대화');
  });

  it('명시 프로필과 저장 세션 id를 원본과 미리보기·이미지 경로에 보낸다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [
      { role: 'assistant', text: '[a](/workspace/a.txt)' }, { role: 'user', text: '@image:/srv/a.png' },
    ] });
    const { registry, auth } = await setup('work');
    await registry.open('s1');
    const access = registry.sessionFileAccess('s1', '/workspace/a.txt');
    await access.read();
    expect(auth.request).toHaveBeenCalledWith('/api/fs/read-text?path=%2Fworkspace%2Fa.txt&session_id=s1&profile=work');
    const signal = new AbortController().signal;
    await access.download(signal);
    expect(auth.requestFile).toHaveBeenCalledWith('/api/fs/download?path=%2Fworkspace%2Fa.txt&session_id=s1&profile=work', signal);
    await registry.readHistoryImage('s1', '/srv/a.png');
    expect(auth.request).toHaveBeenCalledWith('/api/fs/read-data-url?path=%2Fsrv%2Fa.png&session_id=s1&profile=work');
  });

  it('자동 프로필이 같은 값으로 재확인되면 유지하고 다른 값 또는 빈 결과로 확정되면 이전 접근은 부활하지 않는다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'assistant', text: '[a](/a.txt)' }] });
    const { registry } = await setup();
    await registry.open('s1');
    const unnamed = registry.sessionFileAccess('s1', '/a.txt');
    registry.setFileProfile('');
    expect(unnamed.current()).toBe(true);
    registry.setFileProfile('work');
    expect(unnamed.current()).toBe(false);
    const known = registry.sessionFileAccess('s1', '/a.txt');
    registry.suspend();
    expect(known.current()).toBe(true);
    registry.setFileProfile('work');
    expect(known.current()).toBe(true);
    registry.setFileProfile('other');
    expect(known.current()).toBe(false);
    registry.setFileProfile('work');
    expect(known.current()).toBe(false);
    const again = registry.sessionFileAccess('s1', '/a.txt');
    registry.setFileProfile('');
    expect(again.current()).toBe(false);
  });

  it('구형 경로는 OpenAPI가 공식 download 부재와 구형 경로를 확인하고 같은 활성 프로필일 때만 사용한다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'assistant', text: '[a](/srv/a.txt)' }] });
    const { registry, auth } = await setup('work');
    await registry.open('s1');
    const access = registry.sessionFileAccess('s1', '/srv/a.txt');
    auth.requestFile.mockRejectedValueOnce(new HttpError(404));
    auth.request.mockImplementation(async path => path === '/openapi.json'
      ? { openapi: '3.0.0', paths: { '/api/files/download': { get: {} } } }
      : path === '/api/profiles/active' ? { current: 'work' } : {});
    await access.download(new AbortController().signal);
    expect(auth.requestFile.mock.calls.map(([path]) => path)).toEqual([
      '/api/fs/download?path=%2Fsrv%2Fa.txt&session_id=s1&profile=work', '/api/files/download?path=%2Fsrv%2Fa.txt',
    ]);
    auth.requestFile.mockClear();
    auth.requestFile.mockRejectedValueOnce(new HttpError(404));
    auth.request.mockImplementation(async path => path === '/openapi.json'
      ? { openapi: '3.0.0', paths: { '/api/fs/download': { get: {} }, '/api/files/download': { get: {} } } } : {});
    await expect(access.download(new AbortController().signal)).rejects.toBeInstanceOf(HttpError);
    expect(auth.requestFile).toHaveBeenCalledTimes(1);
  });

  it('workspace 파일의 404 또는 권한 오류를 구형 경로로 다시 요청하지 않는다', async () => {
    FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'assistant', text: '[a](/workspace/a.txt)' }] });
    const { registry, auth } = await setup('work');
    await registry.open('s1');
    const access = registry.sessionFileAccess('s1', '/workspace/a.txt');
    for (const code of [404, 403]) {
      auth.requestFile.mockClear();
      auth.requestFile.mockRejectedValueOnce(new HttpError(code));
      await expect(access.download(new AbortController().signal)).rejects.toBeInstanceOf(HttpError);
      expect(auth.requestFile).toHaveBeenCalledTimes(1);
    }
    expect(auth.request).not.toHaveBeenCalledWith('/openapi.json');
  });
});

describe('SessionRegistry cron', () => {
  const cronId = 'cron_job_20260101_000000';

  it.each(['401', '403', '형식', '프로필'])('기존 허용 뒤 판정 불가(%s)는 이전 런타임의 재추적과 중단을 막고 다시 확인하면 복구한다', async failure => {
    const auth = fakeAuth();
    let mode = 'ok';
    auth.request.mockImplementation(async (path: string) => {
      if (!path.startsWith(`/api/sessions/${cronId}?`)) return {};
      if (mode === '401' || mode === '403') throw new HttpError(Number(mode));
      if (mode === '형식') return [];
      if (mode === '프로필') return { profile: 'other', source: 'cron', ended_at: 1 };
      return { profile: 'p', source: 'cron', ended_at: 1 };
    });
    const { registry, session } = await setup('p', auth);
    await registry.open(cronId);
    expect(session(cronId).runtimeId).toBe(`live-${cronId}`);
    mode = failure;
    await registry.open(cronId);
    expect(session(cronId).runtimeId).toBeUndefined();
    expect(registry.tracked).not.toContain(cronId);
    socket().emit('message.start', `live-${cronId}`, { turn_id: 'pc-turn' });
    await frames();
    expect(registry.tracked).not.toContain(cronId);
    expect(session(cronId).running).toBe(false);
    await registry.interrupt(cronId);
    expect(callsOf('session.interrupt')).toHaveLength(0);
    socket().serverClose();
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(1));
    await frames();
    expect(callsOf('session.resume')).toHaveLength(1);
    mode = 'ok';
    await registry.open(cronId);
    expect(session(cronId).runtimeId).toBe(`live-${cronId}`);
    socket().emit('message.start', `live-${cronId}`, { turn_id: 'new-turn' });
    await registry.interrupt(cronId);
    expect(callsOf('session.interrupt')).toHaveLength(1);
  });

  it('늦게 끝난 오래된 판정은 새로 허용한 런타임을 없애지 않는다', async () => {
    const auth = fakeAuth();
    let rejectOld!: (error: Error) => void;
    let mode = 'ok';
    auth.request.mockImplementation(async (path: string) => {
      if (!path.startsWith(`/api/sessions/${cronId}?`)) return {};
      if (mode === 'pending') return new Promise((_resolve, reject) => { rejectOld = reject; });
      return { profile: 'p', source: 'cron', ended_at: 1 };
    });
    const { registry, session } = await setup('p', auth);
    await registry.open(cronId);
    mode = 'pending';
    const old = registry.open(cronId);
    await vi.waitFor(() => expect(rejectOld).toBeDefined());
    mode = 'ok';
    await registry.open(cronId);
    rejectOld(new HttpError(403));
    await old;
    expect(session(cronId).runtimeId).toBe(`live-${cronId}`);
    expect(registry.tracked).toContain(cronId);
    await registry.interrupt(cronId);
    expect(callsOf('session.interrupt')).toHaveLength(1);
  });

  it('전송 직전 권한 판정 실패도 이전 런타임 제어를 막는다', async () => {
    const auth = fakeAuth();
    let allowed = true;
    auth.request.mockImplementation(async (path: string) => {
      if (!path.startsWith(`/api/sessions/${cronId}?`)) return {};
      if (!allowed) throw new HttpError(403);
      return { profile: 'p', source: 'cron', ended_at: 1 };
    });
    const { registry, session } = await setup('p', auth);
    await registry.open(cronId);
    allowed = false;
    await expect(registry.send(cronId, 'draft')).rejects.toMatchObject({ kind: 'rejected' });
    expect(session(cronId).runtimeId).toBeUndefined();
    socket().emit('message.start', `live-${cronId}`, { turn_id: 'pc-turn' });
    await registry.interrupt(cronId);
    expect(callsOf('prompt.submit')).toHaveLength(0);
    expect(callsOf('session.interrupt')).toHaveLength(0);
    expect(registry.tracked).not.toContain(cronId);
  });

  it('이전 연결의 늦은 판정 실패는 새 연결에서 복원한 상태를 바꾸지 않는다', async () => {
    const auth = fakeAuth();
    let rejectOld!: (error: Error) => void;
    let pending = false;
    auth.request.mockImplementation(async (path: string) => {
      if (!path.startsWith(`/api/sessions/${cronId}?`)) return {};
      if (pending) return new Promise((_resolve, reject) => { rejectOld = reject; });
      return { profile: 'p', source: 'cron', ended_at: 1 };
    });
    const { registry, session } = await setup('p', auth);
    await registry.open(cronId);
    pending = true;
    const old = registry.open(cronId);
    await vi.waitFor(() => expect(rejectOld).toBeDefined());
    socket().serverClose();
    await vi.waitFor(() => expect(callsOf('session.resume')).toHaveLength(2));
    rejectOld(new HttpError(403));
    await old;
    expect(session(cronId).runtimeId).toBe(`live-${cronId}`);
    expect(registry.tracked).toContain(cronId);
  });

  it('프로필 입력이 비어 있어도 확인된 현재 프로필로 cron을 판정하고 도구 이력을 보존한다', async () => {
    const auth = fakeAuth();
    auth.request.mockImplementation(async (path: string) => {
      if (path === `/api/sessions/${cronId}?profile=server-profile`) return { profile: 'server-profile', source: 'cron' };
      if (path.startsWith(`/api/sessions/${cronId}/messages?`)) return {
        session_id: cronId, profile: 'server-profile', pagination: { order: 'latest' }, messages: [
          { id: 1, role: 'user', content: '질문' },
          { id: 2, role: 'assistant', tool_calls: [{ id: 'call', function: { name: 'terminal', arguments: 'secret' } }] },
          { id: 3, role: 'tool', tool_call_id: 'call', tool_name: 'terminal', content: '{"is_error":true,"error":"secret"}' },
        ],
      };
      return {};
    });
    const { registry, session } = await setup('', auth);
    registry.setTranscriptProfile('server-profile');
    await registry.open(cronId);
    expect(auth.request).toHaveBeenCalledWith(`/api/sessions/${cronId}?profile=server-profile`);
    expect(auth.request).toHaveBeenCalledWith(`/api/sessions/${cronId}/messages?profile=server-profile&limit=60&order=latest`);
    expect(session(cronId)).toMatchObject({ readOnly: true, notice: '' });
    expect(session(cronId).messages[1]).toMatchObject({ tool_calls: [{ id: 'call', function: { name: 'terminal' } }] });
    expect(session(cronId).messages[2]).toMatchObject({ tool_call_id: 'call', is_error: true });
    expect(JSON.stringify(session(cronId).messages)).not.toContain('secret');
    expect(callsOf('session.resume')).toHaveLength(0);
  });

  it('확인된 프로필로 쓰기 가능 판정 뒤에도 WS 요청은 입력한 프로필 범위를 유지한다', async () => {
    const auth = fakeAuth();
    auth.request.mockImplementation(async (path: string) => path === `/api/sessions/${cronId}?profile=server-profile`
      ? { profile: 'server-profile', source: 'cron', ended_at: 1 } : {});
    const { registry } = await setup('', auth);
    registry.setTranscriptProfile('server-profile');
    await registry.open(cronId);
    await registry.send(cronId, 'hello');
    expect(auth.request).toHaveBeenCalledWith(`/api/sessions/${cronId}?profile=server-profile`);
    expect(callsOf('session.resume')[0].params).not.toHaveProperty('profile');
    expect(callsOf('prompt.submit')[0].params).not.toHaveProperty('profile');
  });

  it('자동 확인 프로필이 바뀌면 이전 프로필의 쓰기 허용 판정을 재사용하지 않는다', async () => {
    const auth = fakeAuth();
    auth.request.mockImplementation(async (path: string) => {
      if (path === `/api/sessions/${cronId}?profile=first`) return { profile: 'first', source: 'cron', ended_at: 1 };
      if (path === `/api/sessions/${cronId}?profile=second`) throw new Error('offline');
      return {};
    });
    const { registry } = await setup('', auth);
    registry.setTranscriptProfile('first');
    await registry.open(cronId);
    registry.setTranscriptProfile('second');
    await expect(registry.send(cronId, 'hello')).rejects.toThrow();
    expect(callsOf('prompt.submit')).toHaveLength(0);
  });

  it('읽기 전용 이력 조회 중 프로필이 바뀐 뒤 이전 오류가 새 화면에 반영되지 않는다', async () => {
    const auth = fakeAuth();
    let rejectHistory!: (error: Error) => void;
    auth.request.mockImplementation(async (path: string) => {
      if (path === `/api/sessions/${cronId}?profile=first`) return { profile: 'first', source: 'cron' };
      if (path.startsWith(`/api/sessions/${cronId}/messages?`)) return new Promise((_, reject) => { rejectHistory = reject; });
      return {};
    });
    const { registry, session } = await setup('', auth);
    registry.setTranscriptProfile('first');
    const opening = registry.open(cronId);
    await vi.waitFor(() => expect(rejectHistory).toBeDefined());
    registry.setTranscriptProfile('second');
    rejectHistory(new Error('이전 조회 오류'));
    await opening;
    expect(session(cronId).notice).not.toBe('예약 실행 이력을 읽지 못했어.');
  });

  it('전송 전 판정 중 프로필이 바뀌면 이전 오류를 표시하거나 전송하지 않는다', async () => {
    const auth = fakeAuth();
    let readCount = 0;
    let rejectDetail!: (error: Error) => void;
    auth.request.mockImplementation(async (path: string) => {
      if (path === `/api/sessions/${cronId}?profile=first`) {
        if (++readCount === 1) return { profile: 'first', source: 'cron', ended_at: 1 };
        return new Promise((_, reject) => { rejectDetail = reject; });
      }
      return {};
    });
    const { registry, session } = await setup('', auth);
    registry.setTranscriptProfile('first');
    await registry.open(cronId);
    const sending = registry.send(cronId, 'hello');
    await vi.waitFor(() => expect(rejectDetail).toBeDefined());
    registry.setTranscriptProfile('second');
    rejectDetail(new Error('이전 판정 오류'));
    await expect(sending).resolves.toBe('not-sent');
    expect(session(cronId).notice).toBe('');
    expect(callsOf('prompt.submit')).toHaveLength(0);
  });

  it('읽기 전용 cron은 resume 없이 REST 이력을 읽어 readOnly로 보이고 send를 거절한다', async () => {
    const auth = fakeAuth();
    auth.request.mockImplementation(async (path: string) => {
      if (path.includes('/messages?')) return { session_id: cronId, messages: [
        { id: 2, role: 'assistant', content: 'done', timestamp: 1700000100 }, { id: 1, role: 'user', content: 'go', timestamp: 1700000000 }] };
      if (path === `/api/sessions/${cronId}?profile=p`) throw new Error('boom'); // 처음 보는 읽기 실패는 fail closed
      return {};
    });
    const { registry, session } = await setup('p', auth);
    await registry.open(cronId);
    expect(callsOf('session.resume')).toHaveLength(0);
    expect(auth.request).toHaveBeenCalledWith(`/api/sessions/${cronId}/messages?profile=p&limit=60&order=latest`);
    expect(session(cronId).readOnly).toBe(true);
    expect(session(cronId).messages).toEqual([
      expect.objectContaining({ role: 'user', text: 'go', row_id: 1, timestamp: 1700000000 }),
      expect.objectContaining({ role: 'assistant', text: 'done', row_id: 2, timestamp: 1700000100 }),
    ]);
    await expect(registry.send(cronId, 'hi')).rejects.toThrow('읽기 전용 세션');
    expect(session(cronId).notice).toBe('자동 실행 결과는 읽기만 할 수 있어요.');
    expect(callsOf('prompt.submit')).toHaveLength(0);
    expect(registry.tracked).toEqual([]);
  });

  it('쓰기 가능한 cron은 resume하고 전송 직전에 다시 판정한다', async () => {
    const auth = fakeAuth();
    auth.request.mockImplementation(async (path: string) => (path.startsWith(`/api/sessions/${cronId}?`)
      ? { profile: 'p', source: 'cron', ended_at: 1 } : {}));
    const { registry, session } = await setup('p', auth);
    await registry.open(cronId);
    expect(session(cronId).readOnly).toBe(false);
    expect(callsOf('session.resume')).toHaveLength(1);
    await registry.send(cronId, 'hi');
    expect(callsOf('prompt.submit')).toHaveLength(1);
    expect(auth.request.mock.calls.filter(([path]) => path.startsWith(`/api/sessions/${cronId}?`))).toHaveLength(2);
  });

  it('일반 조회 실패는 같은 연결의 이전 허용 판정을 유지한다', async () => {
    const auth = fakeAuth();
    let failed = false;
    auth.request.mockImplementation(async (path: string) => {
      if (!path.startsWith(`/api/sessions/${cronId}?`)) return {};
      if (failed) throw new HttpError(500);
      return { profile: 'p', source: 'cron', ended_at: 1 };
    });
    const { registry, session } = await setup('p', auth);
    await registry.open(cronId);
    failed = true;
    await registry.open(cronId);
    expect(session(cronId).runtimeId).toBe(`live-${cronId}`);
    expect(registry.tracked).toContain(cronId);
    await expect(registry.send(cronId, '유효한 판정')).resolves.toBe('sent');
    await registry.interrupt(cronId);
    expect(callsOf('prompt.submit')).toHaveLength(1);
    expect(callsOf('session.interrupt')).toHaveLength(1);
  });

  it('CronAuthorityFailure는 notice로 보이고 열지 않는다', async () => {
    const auth = fakeAuth();
    auth.request.mockImplementation(async (path: string) => {
      if (path.startsWith(`/api/sessions/${cronId}?`)) throw new HttpError(401);
      return {};
    });
    const { registry, session } = await setup('p', auth);
    await registry.open(cronId);
    expect(session(cronId).notice).toContain('권한');
    expect(callsOf('session.resume')).toHaveLength(0);
    expect(auth.request.mock.calls.some(([path]) => path.includes('/messages?'))).toBe(false);
  });

  it('cron_output id는 열지 않고 안내만 보인다', async () => {
    const { registry, session } = await setup('p');
    await registry.open('cron_output:job:1');
    expect(session('cron_output:job:1').notice).toBe('이 항목은 대화 세션이 아닌 예약 실행 출력이에요. 실행 이력의 미리보기에서 확인해주세요.');
    expect(callsOf('session.resume')).toHaveLength(0);
    expect(registry.tracked).toEqual([]);
  });

  it('목록 행 source가 cron이면 이름이 일반이어도 판정한다', async () => {
    const auth = fakeAuth();
    auth.request.mockImplementation(async (path: string) => { if (path.startsWith('/api/sessions/plain?')) throw new Error('x'); return { messages: [] }; });
    const { registry, session } = await setup('p', auth);
    await registry.open('plain', { listedSource: 'cron' });
    expect(session('plain').readOnly).toBe(true);
    expect(callsOf('session.resume')).toHaveLength(0);
  });
});

describe('SessionRegistry 보관 스코프', () => {
  const cronWritable = (path: string) => (path.startsWith('/api/sessions/s1?')
    ? { profile: 'p', source: 'cron', ended_at: 1 } : {});

  it('저장된 서버가 다르면 이전 추적과 focused를 열지 않고 새 스코프로 덮어쓴다', async () => {
    const scope = fakeScope({ baseUrl: 'https://other.test', profile: 'p', focused: 's1', tracked: [{ id: 's1' }] });
    const { registry, snap } = await setup('p', fakeAuth(), scope);
    expect(callsOf('session.resume')).toHaveLength(0);
    expect(registry.tracked).toEqual([]);
    expect(snap().focused).toBeUndefined();
    expect(scope.value()).toEqual({ baseUrl: BASE, profile: 'p', tracked: [] });
  });

  it('저장된 프로필이 다르면 이전 추적을 열지 않는다', async () => {
    const scope = fakeScope({ baseUrl: BASE, profile: 'other', tracked: [{ id: 's1' }] });
    const { registry } = await setup('p', fakeAuth(), scope);
    expect(callsOf('session.resume')).toHaveLength(0);
    expect(registry.tracked).toEqual([]);
    expect(scope.value()).toEqual({ baseUrl: BASE, profile: 'p', tracked: [] });
  });

  it('같은 스코프면 저장된 추적 세션을 storedSource 힌트와 함께 열고 focused를 되살린다', async () => {
    const auth = fakeAuth();
    auth.request.mockImplementation(async (path: string) => cronWritable(path));
    const scope = fakeScope({ baseUrl: BASE, profile: 'p', focused: 's2', tracked: [{ id: 's1', source: 'cron' }, { id: 's2' }] });
    const { registry, snap } = await setup('p', auth, scope);
    expect(auth.request).toHaveBeenCalledWith('/api/sessions/s1?profile=p');
    await vi.waitFor(() => expect(callsOf('session.resume')).toHaveLength(2));
    // 복원한 세션이 끝나 있고 화면도 보지 않으면 추적에서 내린다. focused는 되살리지 않는다.
    await vi.waitFor(() => expect(registry.tracked).toEqual([]));
    expect(snap().focused).toBeUndefined();
    expect(Object.keys(snap().sessions).sort()).toEqual(['s1', 's2']);
  });

  it('복원하지 못한 세션은 그 세션 notice가 되고 signIn은 실패하지 않는다', async () => {
    const auth = fakeAuth();
    auth.request.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/sessions/s1?')) throw new HttpError(401);
      return {};
    });
    const scope = fakeScope({ baseUrl: BASE, profile: 'p', tracked: [{ id: 's1', source: 'cron' }] });
    const { session } = await setup('p', auth, scope);
    expect(session('s1').notice).toContain('권한');
    expect(callsOf('session.resume')).toHaveLength(0);
  });

  it('추적이 바뀔 때마다 저장하고, 실행이 끝나 해제된 세션은 저장하지 않는다', async () => {
    const scope = fakeScope();
    const { registry } = await setup('p', fakeAuth(), scope);
    await registry.open('s1');
    await registry.open('s2');
    await vi.waitFor(() => expect(scope.value()?.tracked).toEqual([{ id: 's1' }, { id: 's2' }]));
    expect(scope.value()).toMatchObject({ baseUrl: BASE, profile: 'p', focused: 's2' });
    socket().emit('message.start', 'live-s1');
    registry.leave('s2');
    await vi.waitFor(() => expect(scope.value()?.tracked).toEqual([{ id: 's1' }]));
    expect(scope.value()?.focused).toBeUndefined();
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(scope.value()?.tracked).toEqual([]));
  });

  it('로그아웃하면 저장된 스코프를 지운다', async () => {
    const scope = fakeScope();
    const { registry } = await setup('p', fakeAuth(), scope);
    await registry.open('s1');
    await vi.waitFor(() => expect(scope.value()?.tracked).toEqual([{ id: 's1' }]));
    await registry.logout();
    expect(scope.clear).toHaveBeenCalledTimes(1);
    expect(scope.value()).toBeNull();
  });
});

describe('SessionRegistry 로그인·로그아웃 (Conversation 시나리오)', () => {
  it('foreground는 이미 open이면 ticket을 다시 발급하지 않는다', async () => {
    const { registry, auth, snap } = await setup();
    expect(snap().connection).toBe('open');
    expect(auth.mintTicket).toHaveBeenCalledTimes(1);
    await registry.foreground();
    expect(auth.mintTicket).toHaveBeenCalledTimes(1);
  });

  it('signIn 중 suspend하면 link를 시작하지 않고 foreground가 연결한다', async () => {
    const auth = fakeAuth();
    auth.loadSaved.mockResolvedValueOnce(false);
    let open!: () => void;
    auth.login.mockImplementationOnce(() => new Promise<undefined>(resolve => { open = () => resolve(undefined); }));
    let snap!: RegistrySnapshot;
    const registry = new SessionRegistry(next => { snap = next; }, { auth: () => auth as unknown as AuthOwner, link: o => new ConnectionOwner(o) });
    current = registry;
    const signing = registry.signIn(BASE, '', 'login');
    await vi.waitFor(() => expect(auth.login).toHaveBeenCalledTimes(1));
    auth.setState('signing-in');
    expect(snap.auth.signingIn).toBe(true);
    registry.suspend();
    expect(snap.auth.phase).toBe('공식 브라우저 로그인');
    open();
    await signing;
    expect(FakeSocket.instances).toHaveLength(0);
    await registry.foreground();
    await vi.waitFor(() => expect(snap.connection).toBe('open'));
  });

  it('첫 dial이 실패해도 signIn은 resolve되고 재연결 상태를 보인다', async () => {
    const auth = fakeAuth();
    auth.mintTicket.mockRejectedValueOnce(new Error('ticket 실패'));
    let snap!: RegistrySnapshot;
    const registry = new SessionRegistry(next => { snap = next; }, { auth: () => auth as unknown as AuthOwner, link: o => new ConnectionOwner(o) });
    current = registry;
    await expect(registry.signIn(BASE, '', 'login')).resolves.toBeUndefined();
    expect(snap.auth.authenticated).toBe(true);
    expect(snap.connection).toBe('reconnecting');
  });

  it('로그아웃은 세션을 비우고 성공 안내를 남기며, 자격 삭제 실패는 reject하고 재시도 안내를 남긴다', async () => {
    const { registry, auth, snap } = await setup();
    await registry.open('s1');
    auth.logout.mockRejectedValueOnce(new Error('keychain busy'));
    await expect(registry.logout()).rejects.toThrow('keychain busy');
    expect(snap().auth.authenticated).toBe(false);
    expect(snap().auth.notice.startsWith('저장된 로그인을 지우지 못했어')).toBe(true);
    expect(snap().sessions).toEqual({});
    await registry.logout();
    expect(snap().auth.notice).toContain('지웠어');
  });

  it('reauth-required는 다시 로그인 필요로 바꾸고, debugAuth는 검증 안내를 남긴다', async () => {
    const { registry, auth, snap } = await setup();
    await registry.debugAuth('refresh');
    expect(auth.debugForceRefresh).toHaveBeenCalled();
    expect(snap().auth.notice).toContain('강제 refresh');
    await registry.debugAuth('corrupt');
    expect(snap().auth.notice).toContain('무효');
    auth.setState('reauth-required');
    expect(snap().auth).toMatchObject({ phase: '다시 로그인 필요', authenticated: false });
  });

  it('연결 세대가 바뀌면 generation이 오른다', async () => {
    const { snap } = await setup();
    const before = snap().generation;
    socket().serverClose();
    await vi.waitFor(() => expect(snap().generation).toBeGreaterThan(before));
  });
});

describe('SessionRegistry 로그인 방식 (저장된 로그인 우선, 브라우저는 마지막 수단)', () => {
  it('저장 로그인 읽기가 실패한 이전 AuthOwner의 메모리 세대는 현재 credential로 노출하지 않는다', async () => {
    const auth = fakeAuth();
    const ctx = await setup('', auth);
    expect(ctx.registry.credentialOwner).toBe('owner-a');
    auth.loadSaved.mockResolvedValue(false);
    await expect(ctx.registry.signIn(BASE, '', 'saved')).rejects.toThrow('저장된 로그인');
    expect(ctx.registry.credentialOwner).toBeNull();
    expect(ctx.registry.notificationOwner).toBeNull();
  });
  const registryFor = (auth: ReturnType<typeof fakeAuth>) => {
    let snap!: RegistrySnapshot;
    const registry = new SessionRegistry(next => { snap = next; }, { auth: () => auth as unknown as AuthOwner, link: o => new ConnectionOwner(o), sleep: async () => undefined });
    current = registry;
    return { registry, snap: () => snap };
  };
  const reauth = () => new GatewayReauthRequiredError('로그인이 만료됐어. 다시 로그인해줘.');

  it('login: 저장된 로그인이 없으면 브라우저 로그인을 한 번 실행하고 연결한다', async () => {
    const auth = fakeAuth();
    auth.loadSaved.mockResolvedValue(false);
    const { registry, snap } = registryFor(auth);
    await registry.signIn(BASE, '', 'login');
    expect(auth.loadSaved).toHaveBeenCalledTimes(1);
    expect(auth.login).toHaveBeenCalledTimes(1);
    expect(auth.request).toHaveBeenCalledWith('/api/auth/me');
    expect(snap().auth.authenticated).toBe(true);
  });

  it('login: 저장된 로그인이 통하면 브라우저 로그인을 부르지 않는다', async () => {
    const auth = fakeAuth();
    const { registry, snap } = registryFor(auth);
    await registry.signIn(BASE, '', 'login');
    expect(auth.login).not.toHaveBeenCalled();
    expect(snap().auth.authenticated).toBe(true);
  });

  it('login: 저장된 토큰이 reauth로 거절되면 안내를 남기고 브라우저 로그인을 한 번 실행한다', async () => {
    const auth = fakeAuth();
    auth.request.mockImplementationOnce(async () => { auth.setState('reauth-required'); throw reauth(); });
    const { registry, snap } = registryFor(auth);
    await registry.signIn(BASE, '', 'login');
    expect(auth.login).toHaveBeenCalledTimes(1);
    // 저장된 확인 1번 + 브라우저 로그인 뒤 확인 1번
    expect(auth.request.mock.calls.filter(([path]) => path === '/api/auth/me')).toHaveLength(2);
    expect(snap().auth.authenticated).toBe(true);
  });

  it('login: 저장된 토큰 거절 뒤 브라우저 로그인 중에는 만료 안내를 보인다', async () => {
    const auth = fakeAuth();
    auth.request.mockImplementationOnce(async () => { throw reauth(); });
    let release!: () => void;
    auth.login.mockImplementationOnce(() => new Promise<undefined>(resolve => { release = () => resolve(undefined); }));
    const { registry, snap } = registryFor(auth);
    const signing = registry.signIn(BASE, '', 'login');
    await vi.waitFor(() => expect(auth.login).toHaveBeenCalledTimes(1));
    expect(snap().auth).toMatchObject({ phase: '공식 브라우저 로그인', notice: '저장된 로그인이 만료돼서 다시 로그인할게요.' });
    release();
    await signing;
  });

  it('login: 저장된 경로의 네트워크 오류·HTTP 오류는 그대로 던지고 브라우저를 열지 않는다', async () => {
    for (const failure of [new TypeError('Network request failed'), new DOMException('aborted', 'AbortError'), new HttpError(503), new HttpError(403)]) {
      const auth = fakeAuth();
      auth.request.mockRejectedValueOnce(failure);
      const { registry, snap } = registryFor(auth);
      await expect(registry.signIn(BASE, '', 'login')).rejects.toBe(failure);
      expect(auth.login).not.toHaveBeenCalled();
      expect(snap().auth.authenticated).toBe(false);
    }
  });

  it('login: 저장된 로그인을 읽다 실패해도(저장소 오류) 브라우저를 열지 않는다', async () => {
    const auth = fakeAuth();
    auth.loadSaved.mockRejectedValueOnce(new Error('keychain busy'));
    const { registry } = registryFor(auth);
    await expect(registry.signIn(BASE, '', 'login')).rejects.toThrow('keychain busy');
    expect(auth.login).not.toHaveBeenCalled();
  });

  it('saved(자동 연결): 저장된 로그인이 없으면 브라우저 없이 멈추고 이유를 던진다', async () => {
    const auth = fakeAuth();
    auth.loadSaved.mockResolvedValue(false);
    const { registry, snap } = registryFor(auth);
    await expect(registry.signIn(BASE, '', 'saved')).rejects.toThrow('저장된 로그인이 없어');
    expect(auth.login).not.toHaveBeenCalled();
    expect(snap().auth.authenticated).toBe(false);
  });

  it('saved(자동 연결): 저장된 토큰이 거절되면 브라우저 없이 멈추고 설정 화면에 만료 안내를 남긴다', async () => {
    const auth = fakeAuth();
    auth.request.mockImplementationOnce(async () => { auth.setState('reauth-required'); throw reauth(); });
    const { registry, snap } = registryFor(auth);
    await expect(registry.signIn(BASE, '', 'saved')).rejects.toBeInstanceOf(GatewayReauthRequiredError);
    expect(auth.login).not.toHaveBeenCalled();
    expect(snap().auth).toMatchObject({ phase: '다시 로그인 필요', authenticated: false, notice: '로그인이 만료됐어요. 다시 로그인해주세요.' });
  });

  it('saved(자동 연결): 저장된 로그인이 통하면 연결한다', async () => {
    const auth = fakeAuth();
    const { registry, snap } = registryFor(auth);
    await registry.signIn(BASE, '', 'saved');
    expect(auth.login).not.toHaveBeenCalled();
    expect(snap().auth.authenticated).toBe(true);
  });
});

const approvalParams = (session: string, requestId: string, extra: Record<string, unknown> = {}) =>
  ({ session_id: session, request_id: requestId, command: 'ls', description: 'list', choices: ['once', 'session', 'always', 'deny'], ...extra });
const clarifyParams = (session: string) => ({ session_id: session, questions: [{ qid: 'q1', question: '어느 쪽?', choices: ['a', 'b'] }] });
const sendRequest = (id: string, method: string, params: Record<string, unknown>) => socket().serverFrame({ id, method, params });
const replyFor = (id: string) => FakeSocket.replies.find(frame => frame.id === id);
const resumeResult = (params: Record<string, unknown>, open?: unknown[]) => ({
  session_id: `live-${params.session_id}`, stored_session_id: params.session_id, messages: [], info: {}, running: false,
  ...(open ? { open_requests: open } : {}),
});

describe('SessionRegistry 허용·질문 요청', () => {
  it('추적 중인 세션의 새 허용·질문만 알리고 중복과 다른 세션 요청은 알리지 않는다', async () => {
    const { registry, snap } = await setup();
    const notice = vi.fn(); registry.onNotice(notice);
    await registry.open('s1');
    sendRequest('unknown', 'approval', approvalParams('live-unknown', 'r0'));
    sendRequest('approval', 'approval', approvalParams('live-s1', 'r1'));
    sendRequest('approval', 'approval', approvalParams('live-s1', 'r1'));
    sendRequest('clarify', 'clarify', clarifyParams('live-s1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(3));
    expect(notice.mock.calls.map(([value]) => value)).toEqual([
      { kind: 'request', storedId: 's1', wireId: 'approval' },
      { kind: 'request', storedId: 's1', wireId: 'clarify' },
    ]);
  });

  it('추적 중인 턴의 완료·오류만 한 번씩 알리고 중단과 진행 중이 아닌 완료는 알리지 않는다', async () => {
    const { registry, session } = await setup();
    const notice = vi.fn(); registry.onNotice(notice);
    await registry.open('s1');
    for (const status of ['complete', 'error', 'interrupted']) {
      socket().emit('message.start', 'live-s1');
      await vi.waitFor(() => expect(session('s1').running).toBe(true));
      socket().emit('message.complete', 'live-s1', { status });
      await vi.waitFor(() => expect(session('s1').running).toBe(false));
    }
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    socket().emit('message.complete', 'live-unknown', { status: 'error' });
    await frames();
    expect(notice.mock.calls.map(([value]) => value)).toEqual([
      { kind: 'complete', storedId: 's1' }, { kind: 'error', storedId: 's1' },
    ]);
  });

  it('인증 만료 뒤 소켓 닫기가 지연돼도 새 요청을 받거나 응답하지 않는다', async () => {
    const { registry, auth, snap, session } = await setup();
    const notice = vi.fn(); registry.onNotice(notice);
    await registry.open('s1');
    socket().emit('message.start', 'live-s1');
    await vi.waitFor(() => expect(session('s1').running).toBe(true));
    sendRequest('before', 'approval', approvalParams('live-s1', 'before'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    notice.mockClear();
    vi.spyOn(ConnectionOwner.prototype, 'stop').mockImplementationOnce(() => undefined);
    auth.setState('reauth-required');
    expect(snap().connection).toBe('open');
    expect(snap().auth.authenticated).toBe(false);
    sendRequest('new-approval', 'approval', approvalParams('live-s1', 'after'));
    sendRequest('new-clarify', 'clarify', clarifyParams('live-s1'));
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await frames();
    expect(snap().requests.map(item => [item.wireId, item.stale])).toEqual([['before', true]]);
    expect(notice).not.toHaveBeenCalled();
    await expect(registry.respondApproval('before', 'once')).rejects.toThrow('연결이 바뀌어');
    await expect(registry.ws('session.list', {})).rejects.toThrow('연결이 열려 있지 않아');
    expect(FakeSocket.replies).toHaveLength(0);
  });

  it('인증 만료 뒤 이전 요청을 stale로 두고 새 승인·질문과 지연 재전달을 받거나 답하지 않는다', async () => {
    const handlerSpy = vi.spyOn(ConnectionOwner.prototype, 'setRequestHandler');
    const { registry, auth, snap } = await setup();
    await registry.open('s1');
    sendRequest('old-approval', 'approval', approvalParams('live-s1', 'req-1'));
    sendRequest('old-clarify', 'clarify', clarifyParams('live-s1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(2));
    const oldSocket = socket();
    const oldHandler = handlerSpy.mock.calls[0][0]!;
    auth.setState('reauth-required');
    expect(snap().auth.authenticated).toBe(false);
    expect(oldSocket.readyState).toBe(3);
    expect(snap().requests.map(item => [item.wireId, item.stale])).toEqual([['old-approval', true], ['old-clarify', true]]);

    for (const [id, method, params] of [
      ['old-approval', 'approval', approvalParams('live-s1', 'req-1')],
      ['new-approval', 'approval', approvalParams('live-s1', 'req-2')],
      ['old-clarify', 'clarify', clarifyParams('live-s1')],
      ['new-clarify', 'clarify', clarifyParams('live-s1')],
    ] as const) {
      const respond = vi.fn(), fail = vi.fn();
      expect(oldHandler({ id, method, params, respond, fail })).toBe(true);
      expect(respond).not.toHaveBeenCalled();
      expect(fail).not.toHaveBeenCalled();
    }
    expect(snap().requests.map(item => [item.wireId, item.stale])).toEqual([['old-approval', true], ['old-clarify', true]]);
    await expect(registry.respondApproval('old-approval', 'once')).rejects.toThrow('연결이 바뀌어');
    await expect(registry.respondClarify('old-clarify', { q1: 'a' })).rejects.toThrow('연결이 바뀌어');
    expect(FakeSocket.replies).toHaveLength(0);
    const before = FakeSocket.instances.length;
    await registry.foreground();
    await registry.reconnect();
    expect(FakeSocket.instances).toHaveLength(before);

    await registry.signIn(BASE, '', 'login');
    await vi.waitFor(() => expect(snap().connection).toBe('open'));
    const oldRespond = vi.fn(), oldFail = vi.fn();
    expect(oldHandler({ id: 'fresh-approval', method: 'approval', params: approvalParams('live-s1', 'req-3'), respond: oldRespond, fail: oldFail })).toBe(true);
    expect(oldRespond).not.toHaveBeenCalled();
    expect(oldFail).not.toHaveBeenCalled();
    expect(snap().requests).toHaveLength(0);
    sendRequest('fresh-approval', 'approval', approvalParams('live-s1', 'req-3'));
    sendRequest('fresh-clarify', 'clarify', clarifyParams('live-s1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(2));
    oldSocket.emit('request.cancel', 'live-s1', { id: 'fresh-approval', method: 'approval' });
    expect(snap().requests).toHaveLength(2);
    await registry.respondApproval('fresh-approval', 'once');
    await registry.respondClarify('fresh-clarify', { q1: 'a' });
    expect(replyFor('fresh-approval')).toMatchObject({ result: { choice: 'once', all: false } });
    expect(replyFor('fresh-clarify')).toMatchObject({ result: { answers: { q1: 'a' } } });
  });

  it('approval 요청은 목록에 들어가고 세션 이름과 표시 id를 함께 보인다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1', { title: '내 세션' });
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    expect(snap().requests[0]).toMatchObject({ wireId: 'srq-1', kind: 'approval', requestId: 'req-1', storedId: 's1', title: '내 세션', stale: false });
  });

  it('찾지 못한 세션의 요청도 목록에 넣고 storedId는 비운다', async () => {
    const { snap } = await setup();
    sendRequest('srq-1', 'clarify', clarifyParams('live-unknown'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    expect(snap().requests[0].storedId).toBeUndefined();
    expect(snap().requests[0].requestId).toBe('srq-1');
  });

  it('형태가 틀린 approval은 -32602로 답하고 목록에 넣지 않는다', async () => {
    const { snap } = await setup();
    sendRequest('srq-bad', 'approval', { session_id: 'live-s1', request_id: 'x', choices: [] });
    await vi.waitFor(() => expect(replyFor('srq-bad')).toMatchObject({ error: { code: -32602, message: 'Unsupported or invalid server request' } }));
    expect(snap().requests).toEqual([]);
  });

  it('대상을 밝히지 않은 폴더·사이트 approval은 카드 없이 -32602로 답한다', async () => {
    const { snap } = await setup();
    sendRequest('srq-nopath', 'approval', approvalParams('live-s1', 'r-np', { command: '', kind: 'access' }));
    sendRequest('srq-nohost', 'approval', approvalParams('live-s1', 'r-nh', { command: '', kind: 'network', host: ' ' }));
    await vi.waitFor(() => expect(replyFor('srq-nopath')).toMatchObject({ error: { code: -32602 } }));
    await vi.waitFor(() => expect(replyFor('srq-nohost')).toMatchObject({ error: { code: -32602 } }));
    expect(snap().requests).toEqual([]);
  });

  it('폴더 approval은 대상과 함께 목록에 넣는다', async () => {
    const { snap } = await setup();
    sendRequest('srq-folder', 'approval', approvalParams('live-s1', 'r-f', { command: '', kind: 'access', path: '/srv/data', access: 'read_write' }));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    expect(snap().requests[0].target).toEqual({ kind: 'access', path: '/srv/data', access: 'read_write' });
    expect(replyFor('srq-folder')).toBeUndefined();
  });

  it('sudo는 처리기가 false를 돌려 -32601로 두고 목록에 넣지 않는다', async () => {
    const { snap } = await setup();
    sendRequest('srq-sudo', 'sudo', { session_id: 'live-s1' });
    await vi.waitFor(() => expect(replyFor('srq-sudo')).toMatchObject({ error: { code: -32601 } }));
    expect(snap().requests).toEqual([]);
  });

  it('window-owned 요청은 NOT_SHOWN decline(4404)으로 답한다', async () => {
    await setup();
    socket().serverFrame({ method: 'event', params: { type: 'gateway.ready', payload: {} } });
    await vi.waitFor(() => expect(callsOf('client.capabilities')).toHaveLength(1));
    await frames();
    sendRequest('srq-prev', 'preview.read', { session_id: 'live-s1' });
    await vi.waitFor(() => expect(replyFor('srq-prev')).toMatchObject({ error: { code: 4404 } }));
  });

  it('PC가 먼저 답해 서버가 request.cancel을 보내면 그 요청만 내리고 같은 세대의 뒤늦은 복사본은 무시한다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    sendRequest('srq-2', 'clarify', clarifyParams('live-s1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(2));
    socket().emit('request.cancel', 'live-s1', { id: 'srq-1', method: 'approval', reason: 'answered' });
    await vi.waitFor(() => expect(snap().requests.map(entry => entry.wireId)).toEqual(['srq-2']));
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    await frames();
    expect(snap().requests.map(entry => entry.wireId)).toEqual(['srq-2']);
  });

  it('approval.cancelled는 같은 세션의 request_ids에 든 approval만 내린다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    sendRequest('srq-2', 'approval', approvalParams('live-s1', 'req-2'));
    sendRequest('srq-3', 'clarify', clarifyParams('live-s1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(3));
    socket().emit('approval.cancelled', 'live-s1', { stored_session_id: 's1', reason: 'timeout', cancelled_count: 1, request_ids: ['req-1', 7] });
    await vi.waitFor(() => expect(snap().requests.map(entry => entry.wireId)).toEqual(['srq-2', 'srq-3']));
  });

  it('전역 approval.cancelled(빈 바깥 session_id)도 payload.session_id로 같은 세션 approval만 내린다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    sendRequest('srq-2', 'approval', approvalParams('live-s1', 'req-2'));
    sendRequest('srq-3', 'clarify', clarifyParams('live-s1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(3));
    socket().emit('approval.cancelled', '', { session_id: 'live-s1', stored_session_id: 's1', reason: 'timeout', cancelled_count: 1, request_ids: ['req-1'] });
    await vi.waitFor(() => expect(snap().requests.map(entry => entry.wireId)).toEqual(['srq-2', 'srq-3']));
    // Ignore global event targeting another session.
    socket().emit('approval.cancelled', '', { session_id: 'live-other', stored_session_id: 'other', reason: 'timeout', cancelled_count: 1, request_ids: ['req-2'] });
    await frames();
    expect(snap().requests.map(entry => entry.wireId)).toEqual(['srq-2', 'srq-3']);
  });

  it('폰 응답은 approval {choice, all:false} frame을 보내고 목록에서 내리며 같은 세대의 같은 wire id는 무시한다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    await registry.respondApproval('srq-1', 'once');
    await vi.waitFor(() => expect(replyFor('srq-1')).toEqual({ jsonrpc: '2.0', id: 'srq-1', result: { choice: 'once', all: false } }));
    expect(snap().requests).toEqual([]);
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    await frames();
    expect(snap().requests).toEqual([]);
    await expect(registry.respondApproval('srq-1', 'deny')).rejects.toThrow('이미 처리된 요청이에요.');
  });

  it('clarify 응답은 {answers:{qid: 답}}이고 빈 답은 보내지 않고 거절한다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('srq-2', 'clarify', clarifyParams('live-s1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    await expect(registry.respondClarify('srq-2', { q1: ' ' })).rejects.toThrow('각 질문의 답을 입력해주세요.');
    expect(replyFor('srq-2')).toBeUndefined();
    await registry.respondClarify('srq-2', { q1: 'a' });
    await vi.waitFor(() => expect(replyFor('srq-2')).toEqual({ jsonrpc: '2.0', id: 'srq-2', result: { answers: { q1: 'a' } } }));
    expect(snap().requests).toEqual([]);
  });

  it('응답한 뒤 연결이 바뀌어 같은 id가 open_requests로 다시 오면 다시 보인다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    await registry.respondApproval('srq-1', 'once');
    expect(snap().requests).toEqual([]);
    const before = callsOf('session.resume').length;
    FakeSocket.handlers['session.resume'] = params =>
      resumeResult(params, [{ id: 'srq-1', method: 'approval', params: approvalParams('live-s1', 'req-1') }]);
    socket().serverClose();
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBe(before + 1));
    await vi.waitFor(() => expect(snap().requests.map(entry => entry.wireId)).toEqual(['srq-1']));
    expect(snap().requests[0].stale).toBe(false);
  });

  it('같은 연결 세대에서 응답 후 resume의 open_requests가 다시 열어주면 카드를 복구한다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('srq-reopen', 'approval', approvalParams('live-s1', 'req-reopen'));
    await vi.waitFor(() => expect(snap().requests.map(entry => entry.wireId)).toEqual(['srq-reopen']));
    await registry.respondApproval('srq-reopen', 'once');
    expect(snap().requests).toEqual([]);

    const generationBefore = snap().generation;
    FakeSocket.handlers['session.resume'] = params =>
      resumeResult(params, [{ id: 'srq-reopen', method: 'approval', params: approvalParams('live-s1', 'req-reopen') }]);
    registry.leave('s1');
    await registry.open('s1');
    expect(snap().generation).toBe(generationBefore);
    await vi.waitFor(() => expect(snap().requests.map(entry => entry.wireId)).toEqual(['srq-reopen']));
  });

  it('재연결: 이전 요청 R1은 stale로 남았다가 open_requests에 있으면 살아남고 R2가 더해진다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    const before = callsOf('session.resume').length;
    FakeSocket.handlers['session.resume'] = params => resumeResult(params, [
      { id: 'srq-1', method: 'approval', params: approvalParams('live-s1', 'req-1') },
      { id: 'srq-2', method: 'approval', params: approvalParams('live-s1', 'req-2') },
    ]);
    socket().serverClose();
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBe(before + 1));
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    expect(snap().requests.map(entry => [entry.wireId, entry.stale])).toEqual([['srq-1', false], ['srq-2', false]]);
  });

  it('재연결: open_requests가 빈 배열이면 이전 요청은 내려간다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    const before = callsOf('session.resume').length;
    FakeSocket.handlers['session.resume'] = params => resumeResult(params, []);
    socket().serverClose();
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBe(before + 1));
    await vi.waitFor(() => expect(snap().requests).toEqual([]));
  });

  it('재연결: open_requests가 없으면 대조하지 않아 stale 요청이 그대로 남는다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    const before = callsOf('session.resume').length;
    socket().serverClose();
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBe(before + 1));
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    expect(snap().requests.map(entry => [entry.wireId, entry.stale])).toEqual([['srq-1', true]]);
  });

  it('재연결: resume 중 도착한 live 요청은 open_requests에 없어도 내리지 않는다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    const before = callsOf('session.resume').length;
    FakeSocket.handlers['session.resume'] = params => {
      // 응답이 만들어지는 시점 = resume 대기 중에 live 요청이 들어온다.
      queueMicrotask(() => sendRequest('srq-live', 'approval', approvalParams(`live-${params.session_id}`, 'req-live')));
      return resumeResult(params, []);
    };
    socket().serverClose();
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBe(before + 1));
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    expect(snap().requests.map(entry => entry.wireId)).toEqual(['srq-live']);
  });

  it('요청이 걸린 세션은 leave 뒤에도 추적하고, 요청이 사라진 뒤 leave하면 풀린다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    registry.leave('s1');
    expect(registry.tracked).toEqual(['s1']);
    await registry.respondApproval('srq-1', 'deny');
    registry.leave('s1');
    expect(registry.tracked).toEqual([]);
  });

  it('요청이 있으면 복원 뒤에도 추적에서 내리지 않는다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    registry.leave('s1');
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    await vi.waitFor(() => expect(registry.tracked).toEqual(['s1']));
    const before = callsOf('session.resume').length;
    FakeSocket.handlers['session.resume'] = params =>
      resumeResult(params, [{ id: 'srq-1', method: 'approval', params: approvalParams('live-s1', 'req-1') }]);
    socket().serverClose();
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBe(before + 1));
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    expect(registry.tracked).toEqual(['s1']);
  });

  it('추적에서 내려간 세션에 요청이 오면 다시 추적한다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    registry.leave('s1');
    expect(registry.tracked).toEqual([]);
    sendRequest('srq-1', 'clarify', clarifyParams('live-s1'));
    await vi.waitFor(() => expect(registry.tracked).toEqual(['s1']));
    expect(snap().requests).toHaveLength(1);
  });

  it('추적하지 않는 세션의 stale 요청은 restoreAll이 끝날 때 내린다', async () => {
    const { snap } = await setup();
    sendRequest('srq-x', 'approval', approvalParams('live-nobody', 'req-x'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    socket().serverClose();
    await vi.waitFor(() => expect(snap().requests).toEqual([]));
  });

  it('세션 상태가 없어 dropStale로 내린 요청도 그 세션을 열어 resume이 다시 전달하면 보인다', async () => {
    const { registry, snap } = await setup();
    sendRequest('srq-x', 'approval', approvalParams('live-s9', 'req-x'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    socket().serverClose();
    await vi.waitFor(() => expect(snap().requests).toEqual([]));
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    FakeSocket.handlers['session.resume'] = params =>
      resumeResult(params, [{ id: 'srq-x', method: 'approval', params: approvalParams('live-s9', 'req-x') }]);
    await registry.open('s9');
    await vi.waitFor(() => expect(snap().requests.map(entry => [entry.wireId, entry.storedId, entry.stale])).toEqual([['srq-x', 's9', false]]));
  });

  it('로그아웃하면 요청 목록을 비운다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    await registry.logout();
    expect(snap().requests).toEqual([]);
  });

  it('소켓이 열려 있지 않을 때 응답은 보내지 않고 거절하며 요청은 남는다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    registry.suspend();
    await expect(registry.respondApproval('srq-1', 'once')).rejects.toThrow('연결이 바뀌어 답을 보내지 못했어요.');
    expect(replyFor('srq-1')).toBeUndefined();
    expect(snap().requests).toHaveLength(1);
  });
});

describe('SessionRegistry 최근 활동', () => {
  it('도구 시작·완료는 tool_id별로 한 번만 기록하고 재생은 무시하며 인자·결과 원문은 담지 않는다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    socket().emit('tool.start', 'live-s1', { tool_id: 't1', name: 'shell', context: 'c'.repeat(200), args: { secret: 'dummy' } });
    socket().emit('tool.complete', 'live-s1', { tool_id: 't1', name: 'shell', duration_s: 1.5, result: { error: true, output: 'result-secret' } });
    await vi.waitFor(() => expect(snap().activity).toHaveLength(2));
    // 재접속 재생: 같은 tool_id는 다시 넣지 않고, tool_id가 없는 도구 이벤트는 기록하지 않는다.
    socket().emit('tool.start', 'live-s1', { tool_id: 't1', name: 'shell', context: 'again' });
    socket().emit('tool.complete', 'live-s1', { tool_id: 't1', name: 'shell', duration_s: 1.5, result: {} });
    socket().emit('tool.start', 'live-s1', { name: 'no-id' });
    await frames();
    const activity = snap().activity;
    expect(activity.map(entry => entry.kind)).toEqual(['tool.complete', 'tool.start']);
    expect(activity[0]).toMatchObject({ tool: 'shell', durationS: 1.5, failed: true, runtimeSessionId: 'live-s1' });
    expect(activity[1].detail).toHaveLength(120);
    expect(JSON.stringify(activity)).not.toContain('dummy');
    expect(JSON.stringify(activity)).not.toContain('result-secret');
  });

  it('tool.complete는 is_error boolean을 최우선으로 삼고 없을 때만 JSON 문자열 result.error로 판정한다', async () => {
    const { registry, snap, session } = await setup();
    await registry.open('s1');
    socket().emit('message.start', 'live-s1', { turn_id: 'turn-err' });

    socket().emit('tool.complete', 'live-s1', { tool_id: 't-is-error', name: 'terminal', is_error: true, result: '{}' });
    await vi.waitFor(() => expect(snap().activity.find(entry => entry.key === 'live-s1:t-is-error:complete')).toMatchObject({ failed: true }));
    expect(session('s1').watchPhase).toBe('tool-error');

    socket().emit('tool.complete', 'live-s1', { tool_id: 't-is-false', name: 'terminal', is_error: false, result: { error: 'ignored' } });
    await vi.waitFor(() => expect(snap().activity.find(entry => entry.key === 'live-s1:t-is-false:complete')).toMatchObject({ failed: false }));
    expect(session('s1').watchPhase).toBe('working');

    socket().emit('tool.complete', 'live-s1', { tool_id: 't-legacy-json', name: 'terminal', result: '{"error":"BLOCKED"}' });
    await vi.waitFor(() => expect(snap().activity.find(entry => entry.key === 'live-s1:t-legacy-json:complete')).toMatchObject({ failed: true }));
    expect(session('s1').watchPhase).toBe('tool-error');

    socket().emit('tool.complete', 'live-s1', { tool_id: 't-bad-json', name: 'terminal', result: '{invalid' });
    await vi.waitFor(() => expect(snap().activity.find(entry => entry.key === 'live-s1:t-bad-json:complete')).toMatchObject({ failed: false }));
    expect(session('s1').watchPhase).toBe('working');

    socket().emit('tool.complete', 'live-s1', { tool_id: 't-is-error-empty', name: 'terminal', is_error: true, result: '' });
    await vi.waitFor(() => expect(snap().activity.find(entry => entry.key === 'live-s1:t-is-error-empty:complete')).toMatchObject({ failed: true }));
    expect(session('s1').watchPhase).toBe('tool-error');
  });

  it('턴 결과는 turn_id로 기록하고 중복은 무시하며, 서버 error 이벤트는 실패 항목으로 남긴다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    socket().emit('message.complete', 'live-s1', { status: 'error', turn_id: 'tn-1' });
    await vi.waitFor(() => expect(snap().activity).toHaveLength(1));
    socket().emit('message.complete', 'live-s1', { status: 'complete', turn_id: 'tn-1' });
    socket().emit('message.complete', 'live-s1', {});
    socket().emit('error', 'live-s1', { message: 'boom' });
    await vi.waitFor(() => expect(snap().activity).toHaveLength(3));
    expect(snap().activity).toMatchObject([
      { kind: 'error', failed: true, detail: 'boom', runtimeSessionId: 'live-s1' },
      { kind: 'turn', status: 'complete', failed: false },
      { kind: 'turn', status: 'error', failed: true },
    ]);
  });

  it('응답한 요청은 request.answered로, PC가 먼저 답해 취소된 요청은 request.ended로 남긴다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('srq-1', 'approval', approvalParams('live-s1', 'req-1'));
    sendRequest('srq-2', 'clarify', clarifyParams('live-s1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(2));
    await registry.respondApproval('srq-1', 'once');
    socket().emit('request.cancel', 'live-s1', { id: 'srq-2', method: 'clarify', reason: 'answered' });
    await vi.waitFor(() => expect(snap().activity).toHaveLength(2));
    expect(snap().activity).toMatchObject([
      { kind: 'request.ended', runtimeSessionId: 'live-s1', detail: '어느 쪽?' },
      { kind: 'request.answered', runtimeSessionId: 'live-s1', detail: 'ls' },
    ]);
  });

  it('로그아웃하면 최근 활동을 비운다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    socket().emit('tool.start', 'live-s1', { tool_id: 't1', name: 'shell' });
    await vi.waitFor(() => expect(snap().activity).toHaveLength(1));
    await registry.logout();
    expect(snap().activity).toEqual([]);
  });
});

describe('Telegram 외부 저장 이력 동기화', () => {
  const realGatewayRequest = JsonRpcGatewayClient.prototype.request;
  const page = (messages: unknown[], sessionId = 'telegram-1', profile = 'p', offset = 0) => ({
    session_id: sessionId, profile, messages,
    pagination: { order: 'latest', limit: TELEGRAM_TAIL_LIMIT, offset, returned: messages.length },
  });

  it('이력 갱신 실패를 표시하고 이전 행을 보존하며 다시 확인이 성공하면 경고를 지운다', async () => {
    let fail = false;
    const auth = fakeAuth();
    auth.request.mockImplementation(async path => {
      if (!path.includes('/messages?')) return {};
      if (fail) throw new Error('offline');
      return page([{ id: 1, role: 'user', content: '기존 질문' }]);
    });
    const { registry, session } = await setup('p', auth);
    await registry.open('telegram-1', { listedSource: 'telegram' });
    await vi.waitFor(() => expect(session('telegram-1').messages.some(row => row.text === '기존 질문')).toBe(true));
    fail = true;
    registry.retryTelegramTail('telegram-1');
    await vi.waitFor(() => expect(session('telegram-1').telegramTailStale).toBe(true));
    expect(session('telegram-1').messages.some(row => row.text === '기존 질문')).toBe(true);
    fail = false;
    registry.retryTelegramTail('telegram-1');
    await vi.waitFor(() => expect(session('telegram-1').telegramTailStale).toBe(false));
  });

  it('글로벌 변경 이벤트가 목록과 선택된 Telegram 이력을 갱신하며 활동 이벤트를 만들지 않는다', async () => {
    let rows: unknown[] = [{ id: 1, role: 'user', content: '외부 질문' }];
    const auth = fakeAuth();
    auth.request.mockImplementation(async path => path.includes('/messages?') ? page(rows) : {});
    const { registry, session, snap } = await setup('p', auth);
    await registry.open('telegram-1', { listedSource: 'telegram' });
    await vi.waitFor(() => expect(session('telegram-1').messages.some(row => row.text === '외부 질문')).toBe(true));
    socket().emit('gateway.ready', '', { change_events: true });
    await frames();
    const list = vi.fn(); registry.onSessionsChanged(list);
    rows = [
      { id: 1, role: 'user', content: '외부 질문' },
      { id: 2, role: 'assistant', content: '살펴볼게', tool_calls: [{ id: 't', function: { name: 'terminal', arguments: 'private-arg' } }] },
      { id: 3, role: 'tool', tool_call_id: 't', tool_name: 'terminal', content: 'private-result' },
      { id: 4, role: 'assistant', content: '외부 응답' },
    ];
    socket().emit('sessions.changed', '', {});
    await vi.waitFor(() => expect(session('telegram-1').messages.some(row => row.text === '외부 응답')).toBe(true));
    expect(list).toHaveBeenCalledOnce();
    expect(snap().activity).toEqual([]);
    expect(JSON.stringify(session('telegram-1').messages)).not.toContain('private-');
    expect(auth.request).toHaveBeenCalledWith(`/api/sessions/telegram-1/messages?profile=p&limit=${TELEGRAM_TAIL_LIMIT}&order=latest&include_compacted=true`);
    const count = auth.request.mock.calls.length;
    socket().serverFrame({ method: 'event', params: { type: 'sessions.changed', profile: 'other', payload: {} } });
    await frames();
    expect(auth.request.mock.calls.length).toBe(count);
    expect(list).toHaveBeenCalledOnce();
    rows = [{ id: 1, role: 'user', content: '되감긴 질문' }];
    socket().emit('sessions.changed', '', {});
    await vi.waitFor(() => expect(session('telegram-1').messages.some(row => row.text === '외부 응답')).toBe(false));
    expect(session('telegram-1').messages.some(row => row.text === '되감긴 질문')).toBe(true);
  });

  it('중복 변경을 합치고 읽는 동안 새 로컬 스트림이 오면 늦은 REST로 덮지 않는다', async () => {
    const auth = fakeAuth();
    const first = [{ id: 1, role: 'user', content: '이전 질문' }];
    auth.request.mockImplementation(async path => path.includes('/messages?') ? page(first) : {});
    const { registry, session } = await setup('p', auth);
    await registry.open('telegram-1', { listedSource: 'telegram' });
    await vi.waitFor(() => expect(session('telegram-1').messages.some(row => row.text === '이전 질문')).toBe(true));
    await frames();
    let release!: (value: unknown) => void;
    let reads = 0;
    auth.request.mockImplementation(async path => {
      if (!path.includes('/messages?')) return {};
      reads++;
      if (reads === 1) return new Promise(resolve => { release = resolve; });
      return page([...first, { id: 3, role: 'assistant', content: '최신 외부 결과' }]);
    });
    socket().emit('sessions.changed', '', {});
    await vi.waitFor(() => expect(reads).toBe(1));
    for (let i = 0; i < 4; i++) socket().emit('sessions.changed', '', {});
    await frames();
    expect(reads).toBe(1);
    socket().emit('message.start', 'live-telegram-1', { turn_id: 'new-turn' });
    socket().emit('message.delta', 'live-telegram-1', { text: '실시간 답' });
    release(page([...first, { id: 2, role: 'assistant', content: '늦은 오래된 결과' }]));
    await frames();
    expect(session('telegram-1').streaming).toBe('실시간 답');
    expect(session('telegram-1').messages.some(row => row.text === '늦은 오래된 결과')).toBe(false);
    socket().emit('message.interim', 'live-telegram-1', { text: '실시간 답' });
    socket().emit('message.complete', 'live-telegram-1', { status: 'complete' });
    await vi.waitFor(() => expect(session('telegram-1').messages.some(row => row.text === '최신 외부 결과')).toBe(true));
    expect(session('telegram-1').messages.some(row => row.text === '실시간 답')).toBe(true);
    expect(reads).toBe(2);
  });

  it('선택을 떠나거나 숨긴 동안의 늦은 응답을 버리고 화면 복귀에서 다시 읽는다', async () => {
    const auth = fakeAuth();
    const initial = [{ id: 1, role: 'user', content: '원래 이력' }];
    auth.request.mockImplementation(async path => path.includes('/messages?') ? page(initial) : {});
    const { registry, session } = await setup('p', auth);
    await registry.open('telegram-1', { listedSource: 'telegram' });
    await vi.waitFor(() => expect(session('telegram-1').messages.length).toBeGreaterThan(0));
    await frames();
    let release!: (value: unknown) => void;
    let reads = 0;
    auth.request.mockImplementation(async path => {
      if (!path.includes('/messages?')) return {};
      reads++;
      if (reads === 1) return new Promise(resolve => { release = resolve; });
      return page([...initial, { id: 3, role: 'assistant', content: '복귀 후 결과' }]);
    });
    socket().emit('sessions.changed', '', {});
    await vi.waitFor(() => expect(reads).toBe(1));
    registry.setVisible(false);
    release(page([...initial, { id: 2, role: 'assistant', content: '숨긴 동안의 이전 응답' }]));
    await frames();
    expect(session('telegram-1').messages.some(row => row.text === '숨긴 동안의 이전 응답')).toBe(false);
    registry.setVisible(true);
    await vi.waitFor(() => expect(session('telegram-1').messages.some(row => row.text === '복귀 후 결과')).toBe(true));
    expect(reads).toBe(2);
  });

  it('다른 대화로 이동한 뒤 도착한 이전 Telegram 응답은 반영하지 않는다', async () => {
    const auth = fakeAuth();
    const initial = [{ id: 1, role: 'user', content: '기존' }];
    auth.request.mockImplementation(async path => path.includes('/messages?') ? page(initial) : {});
    const { registry, session } = await setup('p', auth);
    await registry.open('telegram-1', { listedSource: 'telegram' });
    await vi.waitFor(() => expect(session('telegram-1').messages.length).toBeGreaterThan(0));
    await frames();
    let release!: (value: unknown) => void;
    auth.request.mockImplementation(async path => path.includes('/messages?') ? new Promise(resolve => { release = resolve; }) : {});
    socket().emit('sessions.changed', '', {});
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await registry.open('other', { listedSource: 'gui' });
    release(page([...initial, { id: 2, role: 'assistant', content: '이전 선택의 응답' }]));
    await frames();
    expect(session('telegram-1').messages.some(row => row.text === '이전 선택의 응답')).toBe(false);
    expect(session('other').messages).toEqual([]);
  });

  it('변경 이벤트 미지원 서버는 목록 10초·대화 5초, 지원 서버는 대화 30초를 사용한다', async () => {
    const auth = fakeAuth();
    auth.request.mockImplementation(async path => path.includes('/messages?') ? page([{ id: 1, role: 'user', content: '기록' }]) : {});
    const interval = vi.spyOn(globalThis, 'setInterval');
    const { registry } = await setup('p', auth);
    await registry.open('telegram-1', { listedSource: 'telegram' });
    expect(interval.mock.calls.some(([, delay]) => delay === 10_000)).toBe(true);
    expect(interval.mock.calls.some(([, delay]) => delay === 5_000)).toBe(true);
    socket().emit('gateway.ready', '', { change_events: true });
    expect(interval.mock.calls.some(([, delay]) => delay === 30_000)).toBe(true);
    await frames();
    registry.setVisible(false);
    const before = auth.request.mock.calls.length;
    const callback = interval.mock.calls.find(([, delay]) => delay === 30_000)?.[0];
    if (typeof callback === 'function') callback();
    await frames();
    expect(auth.request.mock.calls.length).toBe(before);
  });

  it('resume이 대기 중이라 runtime id가 없어도 읽고, 전송 허용은 넓히지 않는다', async () => {
    let finish!: (value: unknown) => void;
    const resume = new Promise<unknown>(resolve => { finish = resolve; });
    const request = vi.fn((method: string) => method === 'session.resume' ? resume : Promise.resolve({ messages: [] }));
    const client = { request, sessionReplayBarrier: vi.fn(async () => true) } as unknown as JsonRpcGatewayClient;
    const host: SessionHost = {
      client: () => client, scope: () => ({ profile: 'p' }), generation: () => 1,
      rest: async () => page([{ id: 1, role: 'user', content: 'Telegram에서 보낸 말' }]),
      cron: { requireWritable: async () => undefined } as unknown as SessionHost['cron'],
      now: Date.now, sleep: async () => undefined, changed: () => undefined, activity: () => undefined,
      ended: () => undefined, focused: () => 'telegram-1', authenticated: () => true, visible: () => true,
      viewVersion: () => 1, transcriptProfile: () => 'p',
      requests: { mark: () => 0, reconcile: () => undefined, has: () => false },
      pendingImages: () => new Map(),
      imageScope: () => ({ baseUrl: 'https://hermes.local', profile: 'p' }),
      imageJournal: { load: async () => [], mark: async () => undefined, clear: async () => true },
    };
    const state = new SessionState('telegram-1', host, { listedSource: 'telegram' });
    const opening = state.open({ listedSource: 'telegram' });
    await vi.waitFor(() => expect(state.opening).toBe(true));
    state.requestTelegramTail();
    await vi.waitFor(() => expect(state.snapshot.messages[0]?.text).toBe('Telegram에서 보낸 말'));
    expect(state.runtimeId).toBeUndefined();
    expect(state.available).toBe(false);
    await expect(state.send('보내기')).rejects.toThrow('세션 준비 전');
    expect(request.mock.calls.some(([method]) => method === 'prompt.submit')).toBe(false);
    finish({ session_id: 'live-telegram-1', messages: [], info: {}, running: false });
    await opening;
    expect(state.snapshot.messages[0]?.text).toBe('Telegram에서 보낸 말');
  });

  it('실행 중 세션 진입 시 실시간 delta 경합으로 실패하지 않고 resume 스냅샷과 스트리밍을 유지한다', async () => {
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: `live-${params.session_id}`,
      stored_session_id: params.session_id,
      messages: [{ role: 'user', text: '질문' }],
      info: {},
      running: true,
      inflight: { streaming: true, assistant: '진행 중' },
    });
    FakeSocket.handlers['session.history'] = () => {
      throw new Error('history should not run during active streaming');
    };
    const { registry, session } = await setup();
    await registry.open('s1');
    socket().emit('message.delta', 'live-s1', { text: ' 계속' });
    await vi.waitFor(() => expect(session('s1').streaming).toBe('진행 중 계속'));
    expect(session('s1')).toMatchObject({ historyState: 'ready', sendReady: true, running: true });
    expect(callsOf('session.history')).toHaveLength(0);
  });

  it('유휴 세션 재개 직후 sendReady를 먼저 열고 동일 이력 응답에서는 messages 참조를 유지한다', async () => {
    const sharedMessages = [{ role: 'user', text: '긴 대화' }, { role: 'assistant', text: '응답' }];
    let releaseHistory!: (value: unknown) => void;
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: `live-${params.session_id}`,
      stored_session_id: params.session_id,
      messages: sharedMessages,
      info: {},
      running: false,
    });
    vi.mocked(JsonRpcGatewayClient.prototype.request).mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'session.history') return new Promise(resolve => { releaseHistory = resolve; });
      return (realGatewayRequest as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    const { registry, session } = await setup();
    const opening = registry.open('s1');
    await vi.waitFor(() => expect(session('s1')).toMatchObject({ sendReady: true, historyState: 'ready' }));
    const beforeRef = session('s1').messages;
    expect(beforeRef).toEqual(sharedMessages);
    releaseHistory({ count: sharedMessages.length, messages: sharedMessages.map(row => ({ ...row })) });
    await opening;
    expect(session('s1').messages).toBe(beforeRef);
    expect(session('s1')).toMatchObject({ sendReady: true, historyState: 'ready' });
  });

  it('Telegram 미독 행이 500행을 넘으면 갭을 메우도록 추가 페이지를 읽고 이후 변경은 첫 페이지만 조회한다', async () => {
    const makeRow = (id: number) => ({ id, role: id % 2 === 1 ? 'user' : 'assistant', content: `m-${id}` });
    let total = 600;
    const auth = fakeAuth();
    auth.request.mockImplementation(async path => {
      if (!path.includes('/messages?')) return {};
      const match = /offset=(\d+)/.exec(path);
      const offset = match ? Number(match[1]) : 0;
      const end = Math.max(0, total - offset);
      const start = Math.max(1, end - TELEGRAM_TAIL_LIMIT + 1);
      const rows = [];
      for (let id = start; id <= end; id++) rows.push(makeRow(id));
      return page(rows, 'telegram-1', 'p', offset);
    });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: `live-${params.session_id}`,
      stored_session_id: params.session_id,
      messages: [
        { role: 'user', row_id: 1, text: 'm-1' },
        { role: 'assistant', row_id: 2, text: 'm-2' },
      ],
      info: {},
      running: false,
    });
    const { registry, session } = await setup('p', auth);
    await registry.open('telegram-1', { listedSource: 'telegram' });
    await vi.waitFor(() => expect(session('telegram-1').messages).toHaveLength(600));
    expect(session('telegram-1').messages.map(row => row.row_id)).toEqual(Array.from({ length: 600 }, (_, i) => i + 1));
    const offsetCallsBefore = auth.request.mock.calls.filter(([path]) => typeof path === 'string' && path.includes(`offset=${TELEGRAM_TAIL_LIMIT}`)).length;
    expect(offsetCallsBefore).toBe(1);
    total = 601;
    socket().emit('sessions.changed', '', {});
    await vi.waitFor(() => expect(session('telegram-1').messages).toHaveLength(601));
    const offsetCallsAfter = auth.request.mock.calls.filter(([path]) => typeof path === 'string' && path.includes(`offset=${TELEGRAM_TAIL_LIMIT}`)).length;
    expect(offsetCallsAfter).toBe(offsetCallsBefore);
  });

  it('비연속 row_id를 가진 600행 Telegram 대화에서 초기 백필 뒤 무변경 폴링·증분 추가·재진입 시 추가 페이지를 요청하지 않는다', async () => {
    const makeRow = (id: number) => ({ id, role: (id / 2) % 2 === 1 ? 'user' : 'assistant', content: `m-${id}` });
    let allIds = Array.from({ length: 600 }, (_, i) => (i + 1) * 2);
    const auth = fakeAuth();
    auth.request.mockImplementation(async path => {
      if (!path.includes('/messages?')) return {};
      const match = /offset=(\d+)/.exec(path);
      const offset = match ? Number(match[1]) : 0;
      const sliceEnd = Math.max(0, allIds.length - offset);
      const sliceStart = Math.max(0, sliceEnd - TELEGRAM_TAIL_LIMIT);
      return page(allIds.slice(sliceStart, sliceEnd).map(makeRow), 'telegram-1', 'p', offset);
    });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: `live-${params.session_id}`,
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
    });
    const { registry, session } = await setup('p', auth);
    await registry.open('telegram-1', { listedSource: 'telegram' });
    await vi.waitFor(() => expect(session('telegram-1').messages).toHaveLength(600));
    expect(session('telegram-1').messages.map(row => row.row_id)).toEqual(allIds);
    const offsetCalls = () => auth.request.mock.calls.filter(([path]) => typeof path === 'string' && path.includes(`offset=${TELEGRAM_TAIL_LIMIT}`)).length;
    expect(offsetCalls()).toBe(1);

    const firstPageCallsBefore = auth.request.mock.calls.filter(([path]) => typeof path === 'string' && path.includes('/messages?') && !path.includes('offset=')).length;
    socket().emit('sessions.changed', '', {});
    await vi.waitFor(() => {
      const count = auth.request.mock.calls.filter(([path]) => typeof path === 'string' && path.includes('/messages?') && !path.includes('offset=')).length;
      expect(count).toBeGreaterThan(firstPageCallsBefore);
    });
    await frames();
    expect(offsetCalls()).toBe(1);

    allIds = [...allIds, 1202];
    socket().emit('sessions.changed', '', {});
    await vi.waitFor(() => expect(session('telegram-1').messages).toHaveLength(601));
    expect(offsetCalls()).toBe(1);

    registry.leave('telegram-1');
    await frames();
    const firstPageCallsBeforeReopen = auth.request.mock.calls.filter(([path]) => typeof path === 'string' && path.includes('/messages?') && !path.includes('offset=')).length;
    await registry.open('telegram-1', { listedSource: 'telegram' });
    await vi.waitFor(() => {
      const count = auth.request.mock.calls.filter(([path]) => typeof path === 'string' && path.includes('/messages?') && !path.includes('offset=')).length;
      expect(count).toBeGreaterThan(firstPageCallsBeforeReopen);
    });
    await frames();
    expect(offsetCalls()).toBe(1);
  });
});

describe('v1.0.6 서버 요청 거절 및 미저장 턴 경고', () => {
  const realGatewayRequest = JsonRpcGatewayClient.prototype.request;

  it('device.exec·device.authorize 요청은 4404(DEVICE_NOT_THIS)로 거절하고 요청 목록에 넣지 않는다', async () => {
    const { snap } = await setup();

    sendRequest('srq-dev-exec', 'device.exec', { session_id: 'live-s1', command: 'pwd' });
    sendRequest('srq-dev-auth', 'device.authorize', { session_id: 'live-s1' });

    await vi.waitFor(() => {
      expect(replyFor('srq-dev-exec')).toMatchObject({ error: { code: 4404 } });
      expect(replyFor('srq-dev-auth')).toMatchObject({ error: { code: 4404 } });
    });
    expect(snap().requests).toEqual([]);
  });

  it('plugin.request 요청은 -32601로 거절하고 요청 목록에 넣지 않는다', async () => {
    const { snap } = await setup();

    sendRequest('srq-plugin-1', 'plugin.request', { session_id: 'live-s1', plugin: 'demo' });

    await vi.waitFor(() => expect(replyFor('srq-plugin-1')).toMatchObject({ error: { code: -32601 } }));
    expect(snap().requests).toEqual([]);
  });

  it('unsaved 완료는 이력 재조회 없이 스트리밍 답변·경고를 유지하고 명시 복원 시 서버 이력으로 동기화한다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');
    const historyCallsBeforeTurn = callsOf('session.history').length;

    socket().emit('message.start', 'live-s1');
    socket().emit('message.delta', 'live-s1', { text: '미저장 스트리밍 답변' });
    socket().emit('message.complete', 'live-s1', {
      status: 'complete',
      text: '미저장 스트리밍 답변',
      unsaved: 'disk',
      warning: 'Disk full',
    });
    await frames();

    expect(callsOf('session.history')).toHaveLength(historyCallsBeforeTurn);
    expect(session('s1').streaming).toBe('');
    expect(session('s1').messages.at(-1)).toMatchObject({ role: 'assistant', text: '미저장 스트리밍 답변' });
    expect(session('s1').notice).toBe('Disk full');
    expect(session('s1').noticeTone).toBe('warn');

    await registry.open('s1');
    expect(session('s1').messages.at(-1)).toMatchObject({ role: 'assistant', text: '미저장 스트리밍 답변' });
    expect(session('s1').notice).toBe('Disk full');
    expect(session('s1').noticeTone).toBe('warn');

    FakeSocket.handlers['session.history'] = () => ({ count: 1, messages: [{ role: 'assistant', text: '복원된 서버 답변' }] });
    await registry.retrySession('s1');
    await frames();

    expect(session('s1').messages).toEqual([{ role: 'assistant', text: '복원된 서버 답변' }]);
    expect(session('s1').notice).toBe('');
    expect(session('s1').noticeTone).toBeUndefined();
  });

  it('message.delta 없이 payload.text만 온 unsaved 완료와 warning 누락 시 기본 안내를 보존한다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');
    const historyCallsBeforeTurn = callsOf('session.history').length;

    socket().emit('message.start', 'live-s1');
    socket().emit('message.complete', 'live-s1', {
      status: 'complete',
      text: '미저장 단문 답변',
      unsaved: 'disk',
    });
    await frames();

    expect(callsOf('session.history')).toHaveLength(historyCallsBeforeTurn);
    expect(session('s1').messages.at(-1)).toMatchObject({ role: 'assistant', text: '미저장 단문 답변' });
    expect(session('s1').notice).toBe('이번 답변이 서버 대화 기록에 저장되지 않았어요. 다시 연결하거나 대화를 다시 열면 남지 않을 수 있어요.');
    expect(session('s1').noticeTone).toBe('warn');
  });

  it('warning만 있는 완료는 이력 재조회 뒤에도 경고를 유지하고 다음 message.start에서 지운다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');
    const historyCallsBeforeTurn = callsOf('session.history').length;
    FakeSocket.handlers['session.history'] = () => ({ count: 1, messages: [{ role: 'assistant', text: '저장된 답변' }] });

    socket().emit('message.start', 'live-s1');
    socket().emit('message.complete', 'live-s1', { status: 'complete', warning: '주의가 필요해' });
    await vi.waitFor(() => expect(callsOf('session.history').length).toBeGreaterThan(historyCallsBeforeTurn));

    expect(session('s1').messages).toEqual([{ role: 'assistant', text: '저장된 답변' }]);
    expect(session('s1').notice).toBe('주의가 필요해');
    expect(session('s1').noticeTone).toBe('warn');

    socket().emit('message.start', 'live-s1');
    expect(session('s1').notice).toBe('');
    expect(session('s1').noticeTone).toBeUndefined();
  });

  it('prompt.submit 응답보다 unsaved 완료가 먼저 도착해도 send 후속 이력 조회가 답변을 덮어쓰지 않는다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');
    const historyCallsBeforeSend = callsOf('session.history').length;
    FakeSocket.handlers['session.history'] = () => ({ count: 1, messages: [{ role: 'assistant', text: '오래된 서버 이력' }] });
    FakeSocket.handlers['prompt.submit'] = () => {
      socket().emit('message.start', 'live-s1');
      socket().emit('message.complete', 'live-s1', {
        status: 'complete',
        text: '조기 미저장 답변',
        unsaved: 'disk',
        warning: 'Disk full',
      });
      return { status: 'streaming' };
    };

    const result = await registry.send('s1', '질문');
    await frames();

    expect(result).toBe('sent');
    expect(callsOf('session.history')).toHaveLength(historyCallsBeforeSend);
    expect(session('s1').messages.at(-1)).toMatchObject({ role: 'assistant', text: '조기 미저장 답변' });
    expect(session('s1').notice).toBe('Disk full');
    expect(session('s1').noticeTone).toBe('warn');
  });

  it('session.resume 중 버퍼된 unsaved 완료도 restore 후속 이력 조회에 의해 덮어쓰이지 않는다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');
    const historyCallsBeforeRestore = callsOf('session.history').length;
    FakeSocket.handlers['session.history'] = () => ({ count: 1, messages: [{ role: 'assistant', text: 'stale server history' }] });
    FakeSocket.handlers['session.resume'] = () => {
      socket().emit('message.start', 'live-s1');
      socket().emit('message.complete', 'live-s1', {
        status: 'complete',
        text: '복원 중 미저장 답변',
        unsaved: 'disk',
        warning: 'Disk full',
      });
      return { session_id: 'live-s1', stored_session_id: 's1', messages: [{ role: 'user', text: '이전 질문' }], info: {}, running: false };
    };

    await registry.retrySession('s1');
    await frames();

    expect(callsOf('session.history')).toHaveLength(historyCallsBeforeRestore);
    expect(session('s1').historyState).toBe('ready');
    expect(session('s1').messages.at(-1)).toMatchObject({ role: 'assistant', text: '복원 중 미저장 답변' });
    expect(session('s1').notice).toBe('Disk full');
    expect(session('s1').noticeTone).toBe('warn');
  });

  it('send 후 진행 중인 session.history 조회 도중 unsaved 완료가 도착해도 응답으로 덮어쓰지 않고 재시도하지 않는다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');

    let historyCallsDuringSend = 0;
    let releaseHistory!: (value: unknown) => void;
    vi.mocked(JsonRpcGatewayClient.prototype.request).mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'session.history') {
        historyCallsDuringSend++;
        return new Promise(resolve => { releaseHistory = resolve; });
      }
      return (realGatewayRequest as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);

    const sent = registry.send('s1', '질문');
    await vi.waitFor(() => expect(releaseHistory).toBeTypeOf('function'));

    socket().emit('message.start', 'live-s1');
    socket().emit('message.delta', 'live-s1', { text: '진행 중 미저장 답변' });
    socket().emit('message.complete', 'live-s1', {
      status: 'complete',
      text: '진행 중 미저장 답변',
      unsaved: 'disk',
      warning: 'Disk full',
    });

    expect(session('s1').messages.at(-1)).toMatchObject({ role: 'assistant', text: '진행 중 미저장 답변' });
    expect(session('s1').notice).toBe('Disk full');

    releaseHistory({ count: 1, messages: [{ role: 'assistant', text: 'stale server history' }] });
    expect(await sent).toBe('sent');
    await frames();

    expect(historyCallsDuringSend).toBe(1);
    expect(session('s1').messages.at(-1)).toMatchObject({ role: 'assistant', text: '진행 중 미저장 답변' });
    expect(session('s1').notice).toBe('Disk full');
    expect(session('s1').noticeTone).toBe('warn');
    expect(session('s1').historyState).toBe('ready');
  });

  it('send 후 진행 중인 session.history 조회가 unsaved 완료 뒤 reject돼도 미저장 경고를 덮어쓰지 않는다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');

    let rejectHistory!: (error: Error) => void;
    vi.mocked(JsonRpcGatewayClient.prototype.request).mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'session.history') {
        return new Promise((_resolve, reject) => { rejectHistory = reject; });
      }
      return (realGatewayRequest as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);

    const sent = registry.send('s1', '질문');
    await vi.waitFor(() => expect(rejectHistory).toBeTypeOf('function'));

    socket().emit('message.start', 'live-s1');
    socket().emit('message.delta', 'live-s1', { text: '실패 직전 미저장 답변' });
    socket().emit('message.complete', 'live-s1', {
      status: 'complete',
      text: '실패 직전 미저장 답변',
      unsaved: 'disk',
      warning: 'Disk full',
    });

    rejectHistory(new Error('history failed'));
    expect(await sent).toBe('sent');
    await frames();

    expect(session('s1').messages.at(-1)).toMatchObject({ role: 'assistant', text: '실패 직전 미저장 답변' });
    expect(session('s1').notice).toBe('Disk full');
    expect(session('s1').noticeTone).toBe('warn');
    expect(session('s1').historyState).toBe('ready');
  });

  it('미저장 턴 이후 후속 정상 저장 턴이 완료되면 서버 이력으로 동기화되고 경고가 정리된다', async () => {
    const { registry, session } = await setup();
    await registry.open('s1');

    socket().emit('message.start', 'live-s1');
    socket().emit('message.delta', 'live-s1', { text: '임시 미저장 답변' });
    socket().emit('message.complete', 'live-s1', {
      status: 'complete',
      text: '임시 미저장 답변',
      unsaved: 'disk',
      warning: 'Disk full',
    });
    await frames();
    expect(session('s1').notice).toBe('Disk full');

    const historyCallsAfterUnsaved = callsOf('session.history').length;
    FakeSocket.handlers['session.history'] = () => ({
      count: 2,
      messages: [
        { role: 'user', text: '후속 질문' },
        { role: 'assistant', text: '후속 저장 답변' },
      ],
    });

    socket().emit('message.start', 'live-s1');
    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(callsOf('session.history').length).toBeGreaterThan(historyCallsAfterUnsaved));

    expect(session('s1').messages).toEqual([
      { role: 'user', text: '후속 질문' },
      { role: 'assistant', text: '후속 저장 답변' },
    ]);
    expect(session('s1').notice).toBe('');
    expect(session('s1').noticeTone).toBeUndefined();
  });
});

describe('SessionRegistry canonical authority wire (v1.0.6)', () => {
  const canonicalPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]).toString('base64');
  const emitReady = (target: FakeSocket, payload: Record<string, unknown> = { session_authority: true, change_events: true }) => {
    target.serverFrame({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload } });
  };
  const emitCanonical = (target: FakeSocket, frame: Record<string, unknown>) => {
    target.serverFrame({ jsonrpc: '2.0', method: 'event', params: frame });
  };

  async function setupCanonical(profile = '') {
    const auth = fakeAuth();
    const scope = fakeScope();
    let snap!: RegistrySnapshot;
    const deps: RegistryDeps = {
      auth: () => auth as unknown as AuthOwner,
      link: owner => new ConnectionOwner(owner),
      now: () => 1_000,
      sleep: async () => undefined,
      scope,
    };
    const registry = new SessionRegistry(next => { snap = next; }, deps);
    current = registry;
    await registry.signIn(BASE, profile, 'saved');
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    await frames();
    return { registry, auth, scope, snap: () => snap, session: (id: string) => snap.sessions[id] };
  }

  it('gateway.ready 전에는 resume/create를 보류하고 canonical 수신 뒤 닫힌 키 집합으로 전송한다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.list'] = () => ({ sessions: [] });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: `live-${params.session_id}`,
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      revision: 1,
      execution_generation: 2,
      subscription_id: 'sub-1',
    });
    FakeSocket.handlers['session.create'] = () => ({
      session_id: 'live-created',
      stored_session_id: 'stored-created',
      messages: [],
      info: {},
      revision: 1,
      execution_generation: 1,
      subscription_id: 'sub-new',
    });

    const { registry, snap } = await setupCanonical('work');
    const listing = registry.ws('session.list', { limit: 1 });
    const opening = registry.open('s1');
    const creating = registry.create();
    await frames();
    expect(callsOf('session.list')).toHaveLength(0);
    expect(callsOf('session.resume')).toHaveLength(0);
    expect(callsOf('session.create')).toHaveLength(0);

    emitReady(socket());
    await listing;
    await opening;
    await creating;
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));

    expect(callsOf('session.list')).toHaveLength(1);
    expect(callsOf('session.resume')[0].params).toEqual({ session_id: 's1', source: 'gui', profile: 'work' });
    const createParams = callsOf('session.create')[0].params;
    expect(createParams.source).toBe('gui');
    expect(createParams.profile).toBe('work');
    expect(typeof createParams.request_id).toBe('string');
    expect(createParams).not.toHaveProperty('close_on_disconnect');
    expect(createParams).not.toHaveProperty('idempotency_key');
  });

  it('canonical 이미지·파일·평문 전송과 실패 시 image.detach 미호출 및 started 접수를 지킨다', async () => {
    const order: string[] = [];
    FakeSocket.handlers['runtime.describe'] = () => { order.push('runtime.describe'); return { ok: true }; };
    FakeSocket.handlers['image.attach_bytes'] = () => { order.push('image.attach_bytes'); return { attached: true, path: '/srv/img.png', mime: 'image/png' }; };
    FakeSocket.handlers['file.attach'] = () => { order.push('file.attach'); return { attached: true, ref_text: '@file:r1' }; };
    FakeSocket.handlers['session.resume'] = () => ({
      session_id: 'live-s1', stored_session_id: 's1', messages: [], info: {}, running: false,
      revision: 1, execution_generation: 2, subscription_id: 'sub-1',
    });
    FakeSocket.handlers['prompt.submit'] = () => { order.push('prompt.submit'); return { status: 'started', execution_generation: 3, revision: 2 }; };

    const { registry, snap } = await setupCanonical('work');
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    const img: Attachment = { kind: 'image', id: 'i1', name: 'i1.png', mimeType: 'image/png', size: 16, contentBase64: canonicalPng, previewUri: 'file:///p.png' };
    const doc: Attachment = { kind: 'file', id: 'f1', name: 'doc.txt', size: 5, dataUrl: 'data:text/plain;base64,aGVsbG8=' };
    expect(await registry.send('s1', '이미지 첨부', [img, doc])).toBe('sent');
    expect(order).toContain('runtime.describe');
    expect(order.indexOf('runtime.describe')).toBeLessThan(order.indexOf('image.attach_bytes'));
    expect(callsOf('file.attach')[0].params.profile).toBe('work');
    const firstSubmit = callsOf('prompt.submit')[0].params;
    expect(typeof firstSubmit.submission_id).toBe('string');
    expect(firstSubmit).not.toHaveProperty('surface');
    expect(firstSubmit.attachments).toEqual([{ path: '/srv/img.png', mime: 'image/png' }]);

    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(snap().sessions.s1.running).toBe(false));

    expect(await registry.send('s1', '평문 전송')).toBe('sent');
    const plainSubmit = callsOf('prompt.submit')[1].params;
    expect(typeof plainSubmit.submission_id).toBe('string');
    expect(plainSubmit).not.toHaveProperty('surface');
    expect(plainSubmit).not.toHaveProperty('attachments');

    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(snap().sessions.s1.running).toBe(false));

    FakeSocket.handlers['prompt.submit'] = () => { throw { code: 4001, serverMessage: 'conflict', data: { reason: 'revision_conflict', revision: 9, execution_generation: 4 } }; };
    await expect(registry.send('s1', '거절될 이미지', [img])).rejects.toThrow();
    expect(callsOf('image.detach')).toHaveLength(0);
  });

  it('스냅샷 커서로 프롬프트를 복원하고 approval.respond/clarify.respond 및 4001 만료를 처리한다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = () => ({
      session_id: 'live-s1',
      stored_session_id: 's1',
      messages: [],
      info: {},
      running: true,
      revision: 3,
      execution_generation: 5,
      replay_epoch: 'ep-1',
      last_sequence: 10,
      prompts: [
        { kind: 'approval', prompt_id: 'ap-1', execution_generation: 5, command: 'rm -rf tmp', choices: ['once', 'deny'] },
        { kind: 'clarify', prompt_id: 'cl-1', execution_generation: 5, question: '계속?', choices: ['yes', 'no'] },
      ],
    });
    FakeSocket.handlers['approval.respond'] = () => ({ ok: true });
    FakeSocket.handlers['clarify.respond'] = () => {
      throw { code: 4001, serverMessage: 'stale', data: { reason: 'approval_not_pending' } };
    };

    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');
    expect(snap().requests.map(r => r.promptId)).toEqual(['ap-1', 'cl-1']);

    emitCanonical(socket(), { type: 'approval.settled', session_id: 'live-s1', seq: 9, replay_epoch: 'ep-1', execution_generation: 5, payload: { prompt_id: 'ap-1' } });
    await frames();
    expect(snap().requests.map(r => r.promptId)).toEqual(['ap-1', 'cl-1']);

    const apWire = snap().requests[0].wireId;
    const clWire = snap().requests[1].wireId;
    await registry.respondApproval(apWire, 'once');
    expect(callsOf('approval.respond')[0].params).toEqual({
      session_id: 'live-s1',
      execution_generation: 5,
      prompt_id: 'ap-1',
      choice: 'once',
    });
    expect(snap().requests.map(r => r.promptId)).toEqual(['cl-1']);

    await expect(registry.respondClarify(clWire, { 'cl-1': 'yes' }))
      .rejects.toThrow('이 요청은 이미 만료됐어요. 다시 연결해 상태를 확인해주세요.');
    expect(snap().requests).toHaveLength(0);
  });

  it('배치 예약 승인 카드는 include를 검증해 전달하고 deny에서는 include를 생략한다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = () => ({
      session_id: 'live-s1',
      stored_session_id: 's1',
      messages: [],
      info: {},
      running: true,
      revision: 2,
      execution_generation: 6,
      replay_epoch: 'ep-2',
      last_sequence: 1,
      prompts: [
        {
          kind: 'approval',
          approval_kind: 'schedule',
          prompt_id: 'sched-1',
          execution_generation: 6,
          command: '',
          jobs: [
            { index: 1, name: '아침 요약', summary: '매일 09:00' },
            { index: 2, name: '주간 정리', summary: '월요일 10:00' },
          ],
          choices: ['once', 'deny'],
        },
        {
          kind: 'approval',
          approval_kind: 'schedule',
          prompt_id: 'sched-2',
          execution_generation: 6,
          command: '',
          jobs: [
            { index: 1, name: '저녁 요약', summary: '매일 21:00' },
          ],
          choices: ['once', 'deny'],
        },
      ],
    });
    FakeSocket.handlers['approval.respond'] = () => ({ status: 'resolved' });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');
    const wire = snap().requests.find(item => item.promptId === 'sched-1')!.wireId;
    const wire2 = snap().requests.find(item => item.promptId === 'sched-2')!.wireId;
    await expect(registry.respondApproval(wire, 'once')).rejects.toThrow('하나 이상 선택');
    expect(callsOf('approval.respond')).toHaveLength(0);
    await registry.respondApproval(wire, 'once', [2]);
    expect(callsOf('approval.respond')[0].params).toEqual({
      session_id: 'live-s1',
      execution_generation: 6,
      prompt_id: 'sched-1',
      choice: 'once',
      include: [2],
    });
    await registry.respondApproval(wire2, 'deny', [1]);
    expect(callsOf('approval.respond')[1].params).toEqual({
      session_id: 'live-s1',
      execution_generation: 6,
      prompt_id: 'sched-2',
      choice: 'deny',
    });
    expect(callsOf('approval.respond')[1].params).not.toHaveProperty('include');
  });

  it('message.delta null 가드·interrupt execution_generation·leave session.detach·replay_gap 지연·4513 안내를 지킨다', async () => {
    let releaseSubmit!: (value: unknown) => void;
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = () => ({
      session_id: 'live-s1',
      stored_session_id: 's1',
      messages: [],
      info: {},
      running: false,
      revision: 1,
      execution_generation: 7,
      subscription_id: 'sub-7',
    });
    vi.mocked(JsonRpcGatewayClient.prototype.request).mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'prompt.submit') return new Promise(resolve => { releaseSubmit = resolve; }) as never;
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);

    const { registry, auth, snap, session } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    socket().emit('message.start', 'live-s1');
    socket().emit('message.delta', 'live-s1', { text: '안녕' });
    socket().emit('message.delta', 'live-s1', { text: null });
    await frames();
    expect(session('s1').streaming).toBe('안녕');

    await registry.interrupt('s1');
    expect(callsOf('session.interrupt')[0].params).toEqual({ session_id: 'live-s1', execution_generation: 7 });

    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await frames();
    const resumesBeforeSend = callsOf('session.resume').length;
    const sending = registry.send('s1', '전송 중');
    await vi.waitFor(() => expect(releaseSubmit).toBeTypeOf('function'));

    emitCanonical(socket(), { type: 'session.replay_gap', session_id: 'live-s1', payload: {} });
    await frames();
    expect(callsOf('session.resume')).toHaveLength(resumesBeforeSend);

    releaseSubmit({ status: 'started', execution_generation: 8, revision: 2 });
    expect(await sending).toBe('sent');
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBeGreaterThan(resumesBeforeSend));

    registry.leave('s1');
    await frames();
    expect(callsOf('session.detach')[0].params).toEqual({ session_id: 'live-s1', subscription_id: 'sub-7' });

    auth.mintTicket.mockImplementationOnce(() => new Promise(() => undefined));
    socket().dispatchEvent(Object.assign(new Event('close'), { code: 4513, reason: 'starting' }));
    expect(snap().auth.notice).toContain('Hermes 게이트웨이를 시작하는 중이에요.');
    await frames();
    expect(snap().auth.notice).toContain('Hermes 게이트웨이를 시작하는 중이에요.');
  });

  it('gateway.ready 타임아웃 시 레거시 session.resume/session.create를 보내지 않고 reconnecting으로 전환한다', async () => {
    const auth = fakeAuth();
    const scope = fakeScope();
    let snap!: RegistrySnapshot;
    const registry = new SessionRegistry(next => { snap = next; }, {
      auth: () => auth as unknown as AuthOwner,
      link: owner => new ConnectionOwner(owner, { readyTimeoutMs: 200 }),
      now: () => 1_000,
      sleep: async () => undefined,
      scope,
    });
    current = registry;
    await registry.signIn(BASE, 'work', 'saved');
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));

    const opening = registry.open('s1');
    const creating = registry.create().catch((error: unknown) => error);
    await vi.waitFor(() => expect(snap.connection).toBe('reconnecting'), { timeout: 2_000 });
    await opening;
    expect(await creating).toBeInstanceOf(Error);
    expect(callsOf('session.resume')).toHaveLength(0);
    expect(callsOf('session.create')).toHaveLength(0);
  });

  it('같은 wireId가 replay로 재등록되면 이전 seq나 다른 소유자로 보낸 응답을 거절한다', async () => {
    const handlerSpy = vi.spyOn(ConnectionOwner.prototype, 'setRequestHandler');
    const { registry, snap } = await setup();
    await registry.open('s1');
    sendRequest('w-reopen', 'clarify', clarifyParams('live-s1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    const seq1 = snap().requests[0].seq;
    await expect(registry.respondClarify('w-reopen', { q1: 'other' }, { seq: seq1, owner: 's2' })).rejects.toThrow('이미 처리된 요청이에요.');
    await registry.respondClarify('w-reopen', { q1: 'first' }, { seq: seq1, owner: 's1' });
    expect(FakeSocket.replies).toHaveLength(1);
    const handler = handlerSpy.mock.calls.at(-1)?.[0]!;
    const respond = vi.fn(), fail = vi.fn();
    expect(handler({ id: 'w-reopen', method: 'clarify', params: clarifyParams('live-s1'), replayed: true, respond, fail })).toBe(true);
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    const seq2 = snap().requests[0].seq;
    expect(seq2).not.toBe(seq1);
    await expect(registry.respondClarify('w-reopen', { q1: 'stale-answer' }, { seq: seq1, owner: 's1' })).rejects.toThrow('이미 처리된 요청이에요.');
    expect(respond).not.toHaveBeenCalled();
    expect(snap().requests[0].seq).toBe(seq2);
    await registry.respondClarify('w-reopen', { q1: 'fresh-answer' }, { seq: seq2, owner: 's1' });
    expect(respond).toHaveBeenCalledTimes(1);
  });

  it('재연결 중 턴 종료를 놓쳐 유휴 복원된 과거 도구는 다음 턴에서도 다시 실행 중으로 표시되지 않는다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    socket().emit('tool.start', 'live-s1', { tool_id: 'old-tool', name: 'shell' });
    await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:old-tool:start')).toBe(true));

    // 단절 후 새 소켓에서 running=false 스냅샷 복원을 재현한다.
    const socketsBefore = FakeSocket.instances.length;
    socket().dispatchEvent(Object.assign(new Event('close'), { code: 1006, reason: 'drop' }));
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(socketsBefore));
    await vi.waitFor(() => expect(snap().connection).toBe('open'));
    await registry.open('s1');
    await vi.waitFor(() => expect(snap().sessions.s1?.running).toBe(false));
    await vi.waitFor(() => expect(snap().sessions.s1?.sendReady).toBe(true));

    socket().emit('message.start', 'live-s1', { turn_id: 'next-turn' });
    socket().emit('tool.start', 'live-s1', { tool_id: 'new-tool', name: 'read_file' });
    await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:new-tool:start')).toBe(true));

    const runningMap = new Map(
      Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : []),
    );
    const result = activityMarks(snap().activity, runningMap);
    expect(result.get('live-s1:old-tool:start')).toBe('neutral');
    expect(result.get('live-s1:new-tool:start')).toBe('running');
  });

  it('실행 중 복원과 같은 턴 재생 시 유효한 진행 중 도구가 neutral로 바뀌지 않는다', async () => {
    const { registry, snap } = await setup();
    await registry.open('s1');
    socket().emit('message.start', 'live-s1', { turn_id: 'turn-live' });
    socket().emit('tool.start', 'live-s1', { tool_id: 't-live', name: 'shell' });
    await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:t-live:start')).toBe(true));

    // 반례 A: running=true 스냅샷 복원 뒤 같은 turn_id의 message.start·tool.start 재생.
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: true,
      inflight: { assistant: '', streaming: true, turn_id: 'turn-live' },
    });
    const socketsBeforeA = FakeSocket.instances.length;
    socket().dispatchEvent(Object.assign(new Event('close'), { code: 1006, reason: 'drop' }));
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(socketsBeforeA));
    await vi.waitFor(() => expect(snap().connection).toBe('open'));
    await registry.open('s1');
    await vi.waitFor(() => expect(snap().sessions.s1?.running).toBe(true));
    socket().emit('message.start', 'live-s1', { turn_id: 'turn-live' });
    socket().emit('tool.start', 'live-s1', { tool_id: 't-live', name: 'shell' });
    await frames();

    const mapA = new Map(
      Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : []),
    );
    expect(activityMarks(snap().activity, mapA).get('live-s1:t-live:start')).toBe('running');
  });

  it('canonical 유휴 복원 뒤 새 실행 세대를 시작하고 같은 세대를 running=true로 복원해도 유효한 도구가 유지된다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');
    await vi.waitFor(() => expect(snap().sessions.s1?.running).toBe(false));

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 2, payload: { turn_id: 'turn-gen2', execution_generation: 2 } });
    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 2, payload: { tool_id: 't-gen2', name: 'read_file', execution_generation: 2 } });
    await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:t-gen2:start')).toBe(true));

    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: { running: true },
      running: true,
      execution_generation: 2,
      inflight: { assistant: '', streaming: true, turn_id: 'turn-gen2' },
    });
    const socketsBefore = FakeSocket.instances.length;
    socket().dispatchEvent(Object.assign(new Event('close'), { code: 1006, reason: 'drop' }));
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(socketsBefore));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().connection).toBe('open'));
    await registry.open('s1');
    await vi.waitFor(() => expect(snap().sessions.s1?.running).toBe(true));

    const mapB = new Map(
      Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : []),
    );
    expect(activityMarks(snap().activity, mapB).get('live-s1:t-gen2:start')).toBe('running');
  });

  it('runtime 임시 소유자가 실제 storedId로 매핑된 뒤에는 이전 runtime 소유자 응답을 거절한다', async () => {
    const { registry, snap } = await setup();
    sendRequest('w-owner', 'clarify', clarifyParams('live-s1'));
    await vi.waitFor(() => expect(snap().requests).toHaveLength(1));
    const seq = snap().requests[0].seq;
    expect(snap().requests[0].storedId).toBeUndefined();

    await registry.open('s1');
    await vi.waitFor(() => expect(snap().requests[0].storedId).toBe('s1'));
    await expect(registry.respondClarify('w-owner', { q1: 'old' }, { seq, owner: 'runtime:live-s1' }))
      .rejects.toThrow('이미 처리된 요청이에요.');
    expect(FakeSocket.replies).toHaveLength(0);
    await registry.respondClarify('w-owner', { q1: 'new' }, { seq, owner: 's1' });
    expect(FakeSocket.replies).toHaveLength(1);
  });

  it('N1: 이전 실행 세대의 tool.start 재전달과 미관측 과거 도구가 현재 running으로 오승격되지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: { running: true },
      running: true,
      execution_generation: 2,
      inflight: { assistant: '', streaming: true, turn_id: 'turn-A' },
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');
    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 2, payload: { tool_id: 'old', name: 'shell', execution_generation: 2 } });
    await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:old:start')).toBe(true));
    const oldBefore = snap().activity.find(item => item.key === 'live-s1:old:start')!;

    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: { running: true },
      running: true,
      execution_generation: 3,
      inflight: { assistant: '', streaming: true, turn_id: 'turn-B' },
    });
    const socketsBefore = FakeSocket.instances.length;
    socket().dispatchEvent(Object.assign(new Event('close'), { code: 1006, reason: 'drop' }));
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(socketsBefore));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().connection).toBe('open'));
    await registry.open('s1');
    await vi.waitFor(() => expect(snap().sessions.s1?.running).toBe(true));

    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 3, payload: { tool_id: 'new', name: 'read_file', execution_generation: 3 } });
    await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:new:start')).toBe(true));
    const orderBefore = snap().activity.map(item => item.key);

    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 2, payload: { tool_id: 'old', name: 'shell', execution_generation: 2 } });
    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 2, payload: { tool_id: 'old-unseen', name: 'grep', execution_generation: 2 } });
    await frames();

    const runningMap = new Map(
      Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : []),
    );
    const marks = activityMarks(snap().activity, runningMap);
    expect(marks.get('live-s1:old:start')).toBe('neutral');
    expect(marks.get('live-s1:new:start')).toBe('running');
    expect(snap().activity.some(item => item.key === 'live-s1:old-unseen:start')).toBe(false);
    expect(snap().activity.map(item => item.key)).toEqual(orderBefore);
    expect(snap().activity.find(item => item.key === 'live-s1:old:start')?.at).toBe(oldBefore.at);
    expect(snap().activity.find(item => item.key === 'live-s1:old:start')?.turn).toBe(oldBefore.turn);
  });

  it('N2: 새 세대 delta 선행 후 replay_gap(turn_id 없는 복원)과 turn_id 명시 재복원에서도 경계와 현재 도구가 유지된다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: { running: true },
      running: true,
      execution_generation: 2,
      inflight: { assistant: '', streaming: true, turn_id: 'A' },
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');
    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 2, payload: { tool_id: 'old', name: 'shell', execution_generation: 2 } });
    await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:old:start')).toBe(true));

    const currentMarks = () => activityMarks(
      snap().activity,
      new Map(Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : [])),
    );
    expect(currentMarks().get('live-s1:old:start')).toBe('running');

    // 종료와 message.start 없이 세대 3 delta 선행 수신 -> 즉시 과거 도구가 neutral로 내려간다.
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 3, payload: { text: '새 세대', execution_generation: 3 } });
    await frames();
    expect(currentMarks().get('live-s1:old:start')).toBe('neutral');

    // replay_gap으로 turn_id 없는 세대 3 running=true 스냅샷 복원.
    const resumesBefore = callsOf('session.resume').length;
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: { running: true },
      running: true,
      execution_generation: 3,
      inflight: { assistant: '새 세대', streaming: true },
    });
    emitCanonical(socket(), { type: 'session.replay_gap', session_id: 'live-s1', payload: {} });
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBeGreaterThan(resumesBefore));
    await frames();

    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 3, payload: { tool_id: 'new', name: 'read_file', execution_generation: 3 } });
    await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:new:start')).toBe(true));
    expect(currentMarks().get('live-s1:old:start')).toBe('neutral');
    expect(currentMarks().get('live-s1:new:start')).toBe('running');

    // 같은 세대 3의 turn_id 'B'가 처음 확인되는 재복원 및 동일 message.start 재생.
    const resumesBeforeB = callsOf('session.resume').length;
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: { running: true },
      running: true,
      execution_generation: 3,
      inflight: { assistant: '새 세대', streaming: true, turn_id: 'B' },
    });
    emitCanonical(socket(), { type: 'session.replay_gap', session_id: 'live-s1', payload: {} });
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBeGreaterThan(resumesBeforeB));
    await frames();
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 3, payload: { turn_id: 'B', execution_generation: 3 } });
    await frames();
    expect(currentMarks().get('live-s1:old:start')).toBe('neutral');
    expect(currentMarks().get('live-s1:new:start')).toBe('running');
  });

  it('N3: turn_id 없는 동일 message.start 재생은 activityTurn을 유지하고 새 seq 시작만 턴을 전진시킨다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep-4',
      last_sequence: 3,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep-4', seq: 4, payload: { execution_generation: 4 } });
    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep-4', seq: 5, payload: { tool_id: 't1', name: 'shell', execution_generation: 4 } });
    await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:t1:start')).toBe(true));
    const turnAfterStart = snap().sessions.s1.activityTurn;

    const currentMarks = () => activityMarks(
      snap().activity,
      new Map(Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : [])),
    );
    expect(currentMarks().get('live-s1:t1:start')).toBe('running');

    // 동일 seq=4 replayed=true 재전달 -> 멱등 유지.
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep-4', seq: 4, replayed: true, payload: { execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.activityTurn).toBe(turnAfterStart);
    expect(currentMarks().get('live-s1:t1:start')).toBe('running');

    // 새로운 seq=8 message.start -> 새 턴으로 전진해 이전 도구는 neutral.
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep-4', seq: 8, payload: { execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.activityTurn).toBe((turnAfterStart ?? 0) + 1);
    expect(currentMarks().get('live-s1:t1:start')).toBe('neutral');
  });

  it('R3-01: 완료된 턴·이전 턴·스냅샷 이전의 message.start 재전달이 running을 되살리거나 현재 도구를 neutral로 내리지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 3,
    });
    FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4, revision: 2 });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    // (1-A) 완료 후 동일 message.start(replayed=true/false)와 turn_id 없는 과거 seq=2 재생.
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
    await vi.waitFor(() => expect(snap().sessions.s1.running).toBe(false));

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, replayed: true, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, replayed: false, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 2, payload: { execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.running).toBe(false);
    expect(await registry.send('s1', '다음 질문')).toBe('sent');
    expect(callsOf('prompt.submit')).toHaveLength(1);

    // (1-B) 새 seq=8 시작 + seq=9 도구 실행 중 과거 seq=4 시작 재전달.
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { execution_generation: 4 } });
    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { tool_id: 't-new', name: 'read_file', execution_generation: 4 } });
    await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:t-new:start')).toBe(true));
    const currentMarks = () => activityMarks(
      snap().activity,
      new Map(Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : [])),
    );
    expect(currentMarks().get('live-s1:t-new:start')).toBe('running');
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { execution_generation: 4 } });
    await frames();
    expect(currentMarks().get('live-s1:t-new:start')).toBe('running');

    // (1-D) 실행 중 B 스냅샷(last_sequence=10) 복원 후 과거 A(seq=4) 재생.
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: { running: true },
      running: true,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 10,
      inflight: { assistant: '', streaming: true, turn_id: 'B' },
    });
    const resumesBefore = callsOf('session.resume').length;
    emitCanonical(socket(), { type: 'session.replay_gap', session_id: 'live-s1', payload: {} });
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBeGreaterThan(resumesBefore));
    await frames();
    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { tool_id: 't-b', name: 'grep', execution_generation: 4 } });
    await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:t-b:start')).toBe(true));
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    await frames();
    expect(currentMarks().get('live-s1:t-b:start')).toBe('running');
  });

  it('R3-02: prompt.submit 거절 뒤에도 스냅샷 커서 이전 approval/clarify 프롬프트 재전달을 차단한다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 3,
      prompts: [],
    });
    FakeSocket.handlers['prompt.submit'] = () => ({ status: 'terminal', execution_generation: 4 });
    const { registry, snap } = await setupCanonical();
    const notices: string[] = [];
    registry.onNotice(notice => notices.push(notice.kind));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    await expect(registry.send('s1', '거절될 요청')).rejects.toThrow('전송 종료');
    emitCanonical(socket(), {
      type: 'approval.request',
      session_id: 'live-s1',
      execution_generation: 4,
      replay_epoch: 'ep',
      seq: 2,
      payload: { prompt_id: 'ap-old', execution_generation: 4, command: 'ls', choices: ['once', 'deny'] },
    });
    emitCanonical(socket(), {
      type: 'clarify.request',
      session_id: 'live-s1',
      execution_generation: 4,
      replay_epoch: 'ep',
      seq: 3,
      payload: { prompt_id: 'cl-old', execution_generation: 4, question: '오래된 질문', choices: ['a', 'b'] },
    });
    await frames();
    expect(snap().requests).toHaveLength(0);
    expect(notices).not.toContain('request');
  });

  it.each(['terminal', 'weird'] as const)('R3-03: 늦게 도착한 이전 세대의 %s receipt가 현재 세대의 running과 도구를 내리지 않는다', async lateStatus => {
    let releaseSubmit!: (value: unknown) => void;
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 2,
    });
    const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
    if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'prompt.submit') return new Promise(resolve => { releaseSubmit = resolve; }) as never;
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    try {
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      const sending = registry.send('s1', '이전 세대 전송');
      await vi.waitFor(() => expect(releaseSubmit).toBeTypeOf('function'));

      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 3, replay_epoch: 'ep', seq: 1, payload: { turn_id: 'gen3', execution_generation: 3 } });
      emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 3, replay_epoch: 'ep', seq: 2, payload: { tool_id: 't-gen3', name: 'shell', execution_generation: 3 } });
      await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:t-gen3:start')).toBe(true));

      releaseSubmit({ status: lateStatus, execution_generation: 2 });
      await expect(sending).rejects.toThrow();

      const runningMap = new Map(
        Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : []),
      );
      expect(snap().sessions.s1.running).toBe(true);
      expect(snap().sessions.s1.uncertain).toBe(false);
      expect(activityMarks(snap().activity, runningMap).get('live-s1:t-gen3:start')).toBe('running');
    } finally {
      spy.mockRestore();
    }
  });

  it('R3-04: 이전 세대의 message.complete 재전달은 현재 실행의 종료 알림을 발행하지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: { running: true },
      running: true,
      execution_generation: 5,
      replay_epoch: 'ep',
      last_sequence: 1,
      inflight: { assistant: '', streaming: true, turn_id: 'B' },
    });
    const { registry, snap } = await setupCanonical();
    const notices: string[] = [];
    registry.onNotice(notice => notices.push(notice.kind));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');
    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 2, payload: { tool_id: 't-b', name: 'shell', execution_generation: 5 } });
    await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:t-b:start')).toBe(true));

    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
    await frames();
    expect(notices).toEqual([]);
    expect(snap().sessions.s1.running).toBe(true);

    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 3, payload: { turn_id: 'B', status: 'complete', execution_generation: 5 } });
    await frames();
    expect(notices).toEqual(['complete']);
    expect(snap().sessions.s1.running).toBe(false);
  });

  it('R4-01: 실제 서버 실행 없이 전송이 실패하면 running이 내려가 다음 전송을 허용한다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
    });
    // 반례 A: 실행 이벤트 없이 gen=3 terminal 응답.
    let submitCount = 0;
    FakeSocket.handlers['prompt.submit'] = () => (++submitCount === 1
      ? { status: 'terminal', execution_generation: 3 }
      : { status: 'started', execution_generation: 4 });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');
    await expect(registry.send('s1', 'first')).rejects.toThrow('전송 종료');
    expect(snap().sessions.s1.running).toBe(false);
    expect(await registry.send('s1', 'second')).toBe('sent');
    expect(submitCount).toBe(2);

    socket().emit('message.complete', 'live-s1', { status: 'complete' });
    await vi.waitFor(() => expect(snap().sessions.s1.running).toBe(false));

    // 반례 B: session.info(gen=5, running=false) 선행 후 4001 invalid_params 거절.
    let releaseSubmit!: () => void;
    const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
    if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'prompt.submit' && submitCount === 2) {
        submitCount++;
        return new Promise((_resolve, reject) => {
          releaseSubmit = () => reject(new JsonRpcGatewayError('invalid', { code: 4001, data: { reason: 'invalid_params', execution_generation: 5 } }));
        }) as never;
      }
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    try {
      FakeSocket.handlers['prompt.submit'] = () => { submitCount++; return { status: 'started', execution_generation: 5 }; };
      const sending = registry.send('s1', 'third');
      await vi.waitFor(() => expect(releaseSubmit).toBeTypeOf('function'));
      emitCanonical(socket(), { type: 'session.info', session_id: 'live-s1', execution_generation: 5, payload: { running: false, execution_generation: 5 } });
      await frames();
      releaseSubmit();
      await expect(sending).rejects.toThrow('전송 거절');
      expect(snap().sessions.s1.running).toBe(false);
      expect(await registry.send('s1', 'fourth')).toBe('sent');
      expect(submitCount).toBe(4);
    } finally {
      spy.mockRestore();
    }
  });

  it('R4-02: 정상 전송의 message.start가 receipt보다 먼저 도착해도 실행 중 사용자 메시지 이력을 갱신한다', async () => {
    let submittedId = '';
    let releaseSubmit!: (value: unknown) => void;
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
    });
    FakeSocket.handlers['session.history'] = () => ({
      messages: submittedId ? [{ role: 'user', text: 'hi' }] : [],
    });
    const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
    if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'prompt.submit') {
        submittedId = String((args[1] as { submission_id?: unknown }).submission_id ?? '');
        return new Promise(resolve => { releaseSubmit = resolve; }) as never;
      }
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    try {
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');
      const historyBefore = callsOf('session.history').length;

      const sending = registry.send('s1', 'hi');
      await vi.waitFor(() => expect(submittedId).not.toBe(''));
      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 5, payload: { turn_id: 't5', user_submission_id: submittedId, user_text: 'hi', execution_generation: 5 } });
      emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 5, payload: { tool_id: 'tool-5', name: 'shell', execution_generation: 5 } });
      await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:tool-5:start')).toBe(true));

      releaseSubmit({ status: 'started', execution_generation: 5 });
      expect(await sending).toBe('sent');
      expect(callsOf('session.history').length).toBeGreaterThan(historyBefore);
      expect(snap().sessions.s1.messages).toEqual([{ role: 'user', text: 'hi' }]);
      expect(snap().sessions.s1.running).toBe(true);
      const runningMap = new Map(
        Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : []),
      );
      expect(activityMarks(snap().activity, runningMap).get('live-s1:tool-5:start')).toBe('running');
    } finally {
      spy.mockRestore();
    }
  });

  it('R4-03: 동일 세대의 과거 message.complete 재전달은 현재 턴을 종료하거나 중복 알림을 내지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 3,
    });
    const { registry, snap } = await setupCanonical();
    const notices: string[] = [];
    registry.onNotice(notice => notices.push(notice.kind));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
    await vi.waitFor(() => expect(notices).toHaveLength(1));

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { tool_id: 't-b', name: 'shell', execution_generation: 4 } });
    await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:t-b:start')).toBe(true));

    for (const replayed of [true, false]) {
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, replayed, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, replayed, payload: { status: 'complete', execution_generation: 4 } });
    }
    await frames();
    expect(snap().sessions.s1.running).toBe(true);
    expect(notices).toEqual(['complete']);
    const runningMap = new Map(
      Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : []),
    );
    expect(activityMarks(snap().activity, runningMap).get('live-s1:t-b:start')).toBe('running');
  });

  it('R4-04: 업로드 실패나 다른 제출 ID가 먼저 시작된 제출 거절은 같은 세대의 서버 실행을 종료하지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    let releaseAttach!: () => void;
    let releaseSubmit!: () => void;
    const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
    if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'file.attach') {
        return new Promise((_resolve, reject) => {
          releaseAttach = () => reject(new JsonRpcGatewayError('rejected', { code: 4001, data: { reason: 'session_busy' } }));
        }) as never;
      }
      if (args[0] === 'prompt.submit') {
        return new Promise((_resolve, reject) => {
          releaseSubmit = () => reject(new JsonRpcGatewayError('rejected', { code: 4001, data: { reason: 'session_busy' } }));
        }) as never;
      }
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    try {
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      const doc: Attachment = { kind: 'file', id: 'f1', name: 'doc.txt', size: 5, dataUrl: 'data:text/plain;base64,aGVsbG8=' };
      const uploadSend = registry.send('s1', 'with file', [doc]);
      await vi.waitFor(() => expect(releaseAttach).toBeTypeOf('function'));
      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'B', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { tool_id: 't-b', name: 'shell', execution_generation: 4 } });
      await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:t-b:start')).toBe(true));
      releaseAttach();
      await expect(uploadSend).rejects.toThrow();
      expect(callsOf('prompt.submit')).toHaveLength(0);
      expect(snap().sessions.s1.running).toBe(true);
      const mapAfterUpload = new Map(
        Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : []),
      );
      expect(activityMarks(snap().activity, mapAfterUpload).get('live-s1:t-b:start')).toBe('running');

      // 같은 세대에서 다른 user_submission_id 시작 뒤 prompt.submit 4001 거절.
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'B', status: 'complete', execution_generation: 4 } });
      await vi.waitFor(() => expect(snap().sessions.s1.running).toBe(false));
      const submitSend = registry.send('s1', 'local');
      await vi.waitFor(() => expect(releaseSubmit).toBeTypeOf('function'));
      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'C', user_submission_id: 'other-sub', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { tool_id: 't-c', name: 'read_file', execution_generation: 4 } });
      await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:t-c:start')).toBe(true));
      releaseSubmit();
      await expect(submitSend).rejects.toThrow();
      expect(snap().sessions.s1.running).toBe(true);
      const mapAfterSubmit = new Map(
        Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : []),
      );
      expect(activityMarks(snap().activity, mapAfterSubmit).get('live-s1:t-c:start')).toBe('running');
    } finally {
      spy.mockRestore();
    }
  });

  it('R4-05: 자동 추적 해제 후 완료된 턴의 시작 재생은 재추적하지 않고 실제 새 턴만 재추적한다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    registry.leave('s1');
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
    await vi.waitFor(() => expect(registry.tracked).not.toContain('s1'));
    expect(snap().sessions.s1.running).toBe(false);

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, replayed: true, payload: { turn_id: 'A', execution_generation: 4 } });
    await frames();
    expect(registry.tracked).not.toContain('s1');
    expect(snap().sessions.s1.running).toBe(false);

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
    await frames();
    expect(registry.tracked).toContain('s1');
    expect(snap().sessions.s1.running).toBe(true);
  });

  it('R5-01: 완료된 턴의 delta·interim·complete 재전달은 실행 상태와 말풍선을 되살리지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 3,
    });
    FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
    const { registry, snap } = await setupCanonical();
    const notices: string[] = [];
    registry.onNotice(notice => notices.push(notice.kind));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'A-text', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'B-text', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', status: 'complete', execution_generation: 4 } });
    await vi.waitFor(() => expect(notices).toHaveLength(2));
    const messagesBefore = snap().sessions.s1.messages.length;

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, replayed: true, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, replayed: true, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'A-text', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, replayed: true, payload: { turn_id: 'A', segment: 0, already_streamed: false, text: 'A-interim', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, replayed: true, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
    await frames();

    expect(snap().sessions.s1.running).toBe(false);
    expect(snap().sessions.s1.streaming).toBe('');
    expect(snap().sessions.s1.messages).toHaveLength(messagesBefore);
    expect(notices).toEqual(['complete', 'complete']);
    expect(await registry.send('s1', 'next')).toBe('sent');
  });

  it.each([
    { kind: 'file.attach', serverGen: 4 },
    { kind: 'prompt.submit', serverGen: 4 },
    { kind: 'file.attach', serverGen: 5 },
    { kind: 'prompt.submit', serverGen: 5 },
  ] as const)('R5-02: 재진입 후 이전 $kind 실패가 실행 중인 세대 $serverGen 서버 턴을 종료하지 않는다', async ({ kind, serverGen }) => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
    });
    let releasePending!: () => void;
    const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
    if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === kind) {
        return new Promise((_resolve, reject) => {
          releasePending = () => reject(new JsonRpcGatewayError('rejected', { code: 4001, data: { reason: 'session_busy' } }));
        }) as never;
      }
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    try {
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      const doc: Attachment = { kind: 'file', id: 'f1', name: 'doc.txt', size: 5, dataUrl: 'data:text/plain;base64,aGVsbG8=' };
      const pending = kind === 'file.attach' ? registry.send('s1', 'with file', [doc]) : registry.send('s1', 'plain');
      await vi.waitFor(() => expect(releasePending).toBeTypeOf('function'));

      registry.leave('s1');
      await registry.open('s1');
      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: serverGen, payload: { turn_id: 'B', execution_generation: serverGen } });
      emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: serverGen, payload: { tool_id: 't-b', name: 'shell', execution_generation: serverGen } });
      await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:t-b:start')).toBe(true));

      releasePending();
      await expect(pending).rejects.toThrow();

      expect(snap().sessions.s1.running).toBe(true);
      const runningMap = new Map(
        Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : []),
      );
      expect(activityMarks(snap().activity, runningMap).get('live-s1:t-b:start')).toBe('running');
      expect(await registry.send('s1', 'blocked')).toBe('not-sent');
    } finally {
      spy.mockRestore();
    }
  });

  it('R5-03: 상위 세대 started receipt 뒤 delta 선행으로 도착한 새 턴이 정상 완료된다', async () => {
    let releaseSubmit!: (value: unknown) => void;
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
    if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    let firstSubmit = true;
    const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'prompt.submit' && firstSubmit) {
        firstSubmit = false;
        return new Promise(resolve => { releaseSubmit = resolve; }) as never;
      }
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    try {
      FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 5 });
      const { registry, snap } = await setupCanonical();
      const notices: string[] = [];
      registry.onNotice(notice => notices.push(notice.kind));
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      const sending = registry.send('s1', 'local');
      await vi.waitFor(() => expect(releaseSubmit).toBeTypeOf('function'));
      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'B', user_submission_id: 'other-sub', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { tool_id: 't-b', name: 'shell', execution_generation: 4 } });
      await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:t-b:start')).toBe(true));

      releaseSubmit({ status: 'started', execution_generation: 5 });
      expect(await sending).toBe('sent');

      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'C', segment: 0, offset: 0, text: 'hello', execution_generation: 5 } });
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'C', status: 'complete', execution_generation: 5 } });
      await frames();

      expect(snap().sessions.s1.running).toBe(false);
      expect(notices).toEqual(['complete']);
      const runningMap = new Map(
        Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : []),
      );
      expect(activityMarks(snap().activity, runningMap).get('live-s1:t-b:start')).toBe('neutral');
      expect(await registry.send('s1', 'after')).toBe('sent');
    } finally {
      spy.mockRestore();
    }
  });

  it('R5-04: 상위 세대의 message.complete는 상태 종료와 종료 알림을 함께 처리한다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    const notices: string[] = [];
    registry.onNotice(notice => notices.push(notice.kind));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 7, payload: { turn_id: 'B', status: 'complete', execution_generation: 5 } });
    await frames();

    expect(snap().sessions.s1.running).toBe(false);
    expect(notices).toEqual(['complete']);
  });

  it('R5-05: 첨부 업로드 중에도 과거 도구가 실행 중으로 다시 표시되지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 7,
    });
    let releaseAttach!: () => void;
    const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
    if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'file.attach') {
        return new Promise((_resolve, reject) => {
          releaseAttach = () => reject(new JsonRpcGatewayError('rejected', { code: 4001, data: { reason: 'session_busy' } }));
        }) as never;
      }
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    try {
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, replayed: true, payload: { tool_id: 't-old-seq', name: 'shell', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, payload: { tool_id: 't-old-noseq', name: 'grep', execution_generation: 4 } });
      await vi.waitFor(() => expect(snap().activity.some(item => item.key === 'live-s1:t-old-noseq:start')).toBe(true));
      expect(snap().activity.some(item => item.key === 'live-s1:t-old-seq:start')).toBe(false);

      const currentMarks = () => activityMarks(
        snap().activity,
        new Map(Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : [])),
      );
      expect(currentMarks().get('live-s1:t-old-noseq:start')).toBe('neutral');

      const doc: Attachment = { kind: 'file', id: 'f1', name: 'doc.txt', size: 5, dataUrl: 'data:text/plain;base64,aGVsbG8=' };
      const sending = registry.send('s1', 'upload', [doc]);
      await vi.waitFor(() => expect(releaseAttach).toBeTypeOf('function'));
      expect(currentMarks().get('live-s1:t-old-noseq:start')).toBe('neutral');

      releaseAttach();
      await expect(sending).rejects.toThrow();
      expect(currentMarks().get('live-s1:t-old-noseq:start')).toBe('neutral');
    } finally {
      spy.mockRestore();
    }
  });

  it('R6-01: 실행 중 복원 뒤 과거 턴의 delta·interim 재전달이 현재 턴을 탈취하지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
    // 재현 1: running=true 스냅샷(last_sequence=7, turn_id=B, assistant='liveB') 복원 후 과거 A delta/interim.
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: { running: true },
      running: true,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 7,
      inflight: { assistant: 'liveB', streaming: true, turn_id: 'B' },
    });
    const { registry, snap } = await setupCanonical();
    const notices: string[] = [];
    registry.onNotice(notice => notices.push(notice.kind));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, replayed: true, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'oldA', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, replayed: true, payload: { turn_id: 'A', segment: 0, already_streamed: false, text: 'oldA', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.streaming).toBe('liveB');
    expect(snap().sessions.s1.messages).toEqual([]);

    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', status: 'complete', execution_generation: 4 } });
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    expect(snap().sessions.s1.running).toBe(false);
    expect(await registry.send('s1', 'after-1')).toBe('sent');

    // 재현 2: B delta(9) -> B start(8, replayed) -> A delta(5, replayed) -> B complete(10).
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { status: 'complete', execution_generation: 4 } });
    await vi.waitFor(() => expect(snap().sessions.s1.running).toBe(false));
    notices.length = 0;

    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 15, payload: { turn_id: 'B2', segment: 0, offset: 0, text: 'b2', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 14, replayed: true, payload: { turn_id: 'B2', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 12, replayed: true, payload: { turn_id: 'A2', segment: 0, offset: 0, text: 'a2', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 16, payload: { turn_id: 'B2', status: 'complete', execution_generation: 4 } });
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    expect(snap().sessions.s1.running).toBe(false);
    expect(snap().sessions.s1.streaming).toBe('b2');
    expect(await registry.send('s1', 'after-2')).toBe('sent');
  });

  it.each([
    { receiptGen: 4, secondMode: 'busy' as const },
    { receiptGen: 5, secondMode: 'terminal' as const },
  ])('R6-02: 완료 뒤 늦게 도착한 started(gen=$receiptGen) 응답이 다음 전송 거절 후 세션을 잠그지 않는다', async ({ receiptGen, secondMode }) => {
    let submittedId = '';
    let submitCalls = 0;
    let releaseFirst!: (value: unknown) => void;
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
    if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'prompt.submit') {
        submitCalls++;
        if (submitCalls === 1) {
          submittedId = String((args[1] as { submission_id?: unknown }).submission_id ?? '');
          return new Promise(resolve => { releaseFirst = resolve; }) as never;
        }
        if (submitCalls === 2) {
          return secondMode === 'busy'
            ? Promise.reject(new JsonRpcGatewayError('busy', { code: 4001, data: { reason: 'session_busy' } })) as never
            : Promise.resolve({ status: 'terminal', execution_generation: receiptGen }) as never;
        }
        return Promise.resolve({ status: 'started', execution_generation: receiptGen }) as never;
      }
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    try {
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      const first = registry.send('s1', 'first');
      await vi.waitFor(() => expect(submittedId).not.toBe(''));
      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: receiptGen, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', user_submission_id: submittedId, execution_generation: receiptGen } });
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: receiptGen, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: receiptGen } });
      await vi.waitFor(() => expect(snap().sessions.s1.running).toBe(false));

      releaseFirst({ status: 'started', execution_generation: receiptGen });
      expect(await first).toBe('sent');
      expect(snap().sessions.s1.running).toBe(false);

      await expect(registry.send('s1', 'second')).rejects.toThrow();
      expect(snap().sessions.s1.running).toBe(false);
      expect(await registry.send('s1', 'third')).toBe('sent');
      expect(submitCalls).toBe(3);
    } finally {
      spy.mockRestore();
    }
  });

  it('R6-03: delta 선행으로 턴이 바뀔 때 turnMarker를 즉시 갱신하고 뒤늦은 message.start에서도 유지한다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    await vi.waitFor(() => expect(snap().sessions.s1.turnMarker).toBeDefined());
    const markerA = snap().sessions.s1.turnMarker;

    // WatchBridge는 session.turnMarker 변경으로 새 interruptId를 발급하므로 B delta 선행 시점에 갱신돼야 한다.
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
    await frames();
    const markerB = snap().sessions.s1.turnMarker;
    expect(markerB).toBeDefined();
    expect(markerB).not.toBe(markerA);

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.turnMarker).toBe(markerB);
  });

  it('R6-04: 상위 세대 receipt 전환 시 이전 턴 스트리밍 텍스트가 새 턴 미저장 응답에 섞이지 않는다', async () => {
    let releaseSubmit!: (value: unknown) => void;
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
    if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'prompt.submit') return new Promise(resolve => { releaseSubmit = resolve; }) as never;
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    try {
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      const sending = registry.send('s1', 'local');
      await vi.waitFor(() => expect(releaseSubmit).toBeTypeOf('function'));
      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'B', user_submission_id: 'other-sub', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'B-old', execution_generation: 4 } });
      await vi.waitFor(() => expect(snap().sessions.s1.streaming).toBe('B-old'));

      releaseSubmit({ status: 'started', execution_generation: 5 });
      expect(await sending).toBe('sent');
      expect(snap().sessions.s1.streaming).toBe('');

      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'C', segment: 0, offset: 0, text: 'C-new', execution_generation: 5 } });
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'C', status: 'complete', unsaved: 'disk full', text: 'C-new', execution_generation: 5 } });
      await frames();
      expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'C-new' }]);
    } finally {
      spy.mockRestore();
    }
  });

  it('R6-05: 새 턴 첫 delta·interim 선행 처리 뒤 동일 조각 재전달이 중복 표시되지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, replayed: true, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'B', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.streaming).toBe('B');

    emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 12, payload: { turn_id: 'C', segment: 0, already_streamed: false, text: 'C', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 12, replayed: true, payload: { turn_id: 'C', segment: 0, already_streamed: false, text: 'C', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'C' }]);
  });

  it('R7-01: 턴 ID 없는 도구 이벤트 순번은 새 턴의 재정렬 조각이나 완료를 영구 차단하지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    const notices: string[] = [];
    registry.onNotice(notice => notices.push(notice.kind));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { tool_id: 't-untagged', name: 'shell', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, replayed: true, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.streaming).toBe('B!');

    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 12, payload: { turn_id: 'B', status: 'complete', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.running).toBe(false);
    expect(notices).toEqual(['complete']);
    expect(await registry.send('s1', 'next')).toBe('sent');
  });

  it.each([
    { receiptGen: 5 },
    { receiptGen: 4 },
  ])('R7-02: 다른 제출의 완료가 먼저 도착해도 started(gen=$receiptGen) 접수는 실행 상태를 유지하고 완료를 처리한다', async ({ receiptGen }) => {
    let submitCalls = 0;
    let releaseSubmit!: (value: unknown) => void;
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
    if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'prompt.submit') {
        submitCalls++;
        return new Promise(resolve => { releaseSubmit = resolve; }) as never;
      }
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    try {
      const { registry, snap } = await setupCanonical();
      const notices: string[] = [];
      registry.onNotice(notice => notices.push(notice.kind));
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      const sending = registry.send('s1', 'local');
      await vi.waitFor(() => expect(releaseSubmit).toBeTypeOf('function'));

      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', user_submission_id: 'other', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
      await vi.waitFor(() => expect(notices).toEqual(['complete']));

      releaseSubmit({ status: 'started', execution_generation: receiptGen });
      expect(await sending).toBe('sent');
      expect(snap().sessions.s1.running).toBe(true);
      expect(await registry.send('s1', 'dup')).toBe('not-sent');
      expect(submitCalls).toBe(1);

      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: receiptGen, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', status: 'complete', execution_generation: receiptGen } });
      await frames();
      expect(snap().sessions.s1.running).toBe(false);
      expect(notices).toEqual(['complete', 'complete']);
    } finally {
      spy.mockRestore();
    }
  });

  it('R7-03: 턴 ID 없는 지연 message.start가 선행 스트리밍 텍스트를 삭제하지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'only', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.streaming).toBe('only');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.streaming).toBe('only');

    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { status: 'complete', unsaved: true, execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'only' }]);
  });

  it.each(['approval.request', 'approval.settled', 'clarify.request', 'clarify.settled'] as const)(
    'R7-04: %s 이벤트가 먼저 세대를 전진시켜도 이전 세대 텍스트가 새 미저장 응답에 섞이지 않는다',
    async eventType => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'B', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'B-old', execution_generation: 4 } });
      await frames();
      expect(snap().sessions.s1.streaming).toBe('B-old');

      const promptPayload = eventType === 'approval.request'
        ? { prompt_id: 'p1', kind: 'approval', command: 'ls', choices: ['once', 'deny'], execution_generation: 5 }
        : eventType === 'clarify.request'
          ? { prompt_id: 'p1', kind: 'clarify', question: 'choose?', choices: ['a', 'b'], execution_generation: 5 }
          : { prompt_id: 'p1', execution_generation: 5 };
      emitCanonical(socket(), { type: eventType, session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 6, payload: promptPayload });
      await frames();
      expect(snap().sessions.s1.streaming).toBe('');

      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'C', segment: 0, offset: 0, text: 'C-new', execution_generation: 5 } });
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'C', status: 'complete', unsaved: true, text: 'C-new', execution_generation: 5 } });
      await frames();
      expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'C-new' }]);
    },
  );

  it('R7-05: 상위 세대 tool.start가 먼저 도착하면 turnMarker를 즉시 회전하고 중단은 새 세대 fence를 사용한다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.interrupt'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    await frames();
    const markerA = snap().sessions.s1.turnMarker;
    expect(markerA).toBeDefined();

    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
    await frames();
    const markerB = snap().sessions.s1.turnMarker;
    expect(markerB).toBeDefined();
    expect(markerB).not.toBe(markerA);

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.turnMarker).toBe(markerB);

    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 11, payload: { tool_id: 't5', name: 'shell', execution_generation: 5 } });
    await frames();
    const markerGen5 = snap().sessions.s1.turnMarker;
    expect(markerGen5).toBeDefined();
    expect(markerGen5).not.toBe(markerB);
    expect(snap().sessions.s1.streaming).toBe('');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 12, payload: { turn_id: 'C', execution_generation: 5 } });
    await frames();
    expect(snap().sessions.s1.turnMarker).toBe(markerGen5);

    await registry.interrupt('s1');
    const interruptCall = FakeSocket.calls.filter(call => call.method === 'session.interrupt').at(-1);
    expect(interruptCall?.params.execution_generation).toBe(5);
  });

  it('R7-06: delta 선행 뒤 과거 턴의 message.start 재전달은 현재 턴과 스트리밍 텍스트를 보존한다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    const notices: string[] = [];
    registry.onNotice(notice => notices.push(notice.kind));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, replayed: true, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.streaming).toBe('B!');

    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.running).toBe(false);
    expect(notices).toEqual(['complete']);
    expect(await registry.send('s1', 'next')).toBe('sent');
  });

  it.each(['repro-a', 'repro-b', 'interim-c'] as const)(
    'R8-01(%s): 무ID 선행 본문 뒤에 A·B 지연 시작이 도착해도 유효한 B의 본문과 완료를 차단하지 않는다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });

      const { registry, snap } = await setupCanonical();
      const notices: string[] = [];
      registry.onNotice(notice => notices.push(notice.kind));
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      if (variant === 'repro-a') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 0, text: '!', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.streaming).toBe('b!');

        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', unsaved: 'disk', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
        expect(snap().sessions.s1.running).toBe(false);
        expect(notices).toEqual(['complete']);
        expect(await registry.send('s1', 'next')).toBe('sent');
      } else if (variant === 'repro-b') {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, replayed: true, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 0, text: '!', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.streaming).toBe('b!');

        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', unsaved: 'disk', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
        expect(snap().sessions.s1.running).toBe(false);
        expect(notices).toEqual(['complete']);
      } else {
        emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', already_streamed: false, execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, replayed: true, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 0, text: '!', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', unsaved: 'disk', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b' }, { role: 'assistant', text: '!' }]);
        expect(snap().sessions.s1.running).toBe(false);
        expect(notices).toEqual(['complete']);
      }
    },
  );

  it.each([true, false])('R8-02: 실행 중 스냅샷(turn_id=%s) 뒤 무ID 선행 본문과 지연 새 시작에서 이전 응답·중단 표식을 분리한다', async withTurnId => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: { running: true },
      running: true,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 6,
      inflight: { assistant: 'old', streaming: true, ...(withTurnId ? { turn_id: 'A' } : {}) },
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    const markerOld = snap().sessions.s1.turnMarker;
    expect(markerOld).toBeDefined();
    expect(snap().sessions.s1.streaming).toBe('old');

    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.turnMarker).toBeDefined();
    expect(snap().sessions.s1.turnMarker).not.toBe(markerOld);
    expect(snap().sessions.s1.streaming).toBe('b');

    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { text: '!', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { status: 'complete', text: 'b!', unsaved: 'not saved', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
  });

  it('R8-03: 명시적 ID의 선행 본문 뒤에 도착한 과거 무ID 완료는 현재 실행을 종료하지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    const notices: string[] = [];
    registry.onNotice(notice => notices.push(notice.kind));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, replayed: true, payload: { status: 'complete', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.running).toBe(true);
    expect(snap().sessions.s1.streaming).toBe('b');
    expect(notices).toEqual([]);
    expect(await registry.send('s1', 'blocked')).toBe('not-sent');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.streaming).toBe('b!');

    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { status: 'complete', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.running).toBe(false);
    expect(notices).toEqual(['complete']);
    expect(await registry.send('s1', 'next')).toBe('sent');
  });

  it.each([
    { mode: 'other' as const, expectRunning: true, expectNext: 'not-sent' as const },
    { mode: 'self' as const, expectRunning: false, expectNext: 'sent' as const },
    { mode: 'none' as const, expectRunning: false, expectNext: 'sent' as const },
  ])('R8-04: persisted_turn.submission_id($mode)를 기준으로 동일 세대 started 접수 유지 여부를 결정한다', async ({ mode, expectRunning, expectNext }) => {
    let submittedId = '';
    let releaseSubmit!: (value: unknown) => void;
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
    if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    let firstSubmit = true;
    const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'prompt.submit' && firstSubmit) {
        firstSubmit = false;
        submittedId = String((args[1] as { submission_id?: unknown }).submission_id ?? '');
        return new Promise(resolve => { releaseSubmit = resolve; }) as never;
      }
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    try {
      const { registry, snap } = await setupCanonical();
      const notices: string[] = [];
      registry.onNotice(notice => notices.push(notice.kind));
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      const sending = registry.send('s1', 'local');
      await vi.waitFor(() => expect(submittedId).not.toBe(''));
      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
      emitCanonical(socket(), {
        type: 'message.complete',
        session_id: 'live-s1',
        execution_generation: 4,
        replay_epoch: 'ep',
        seq: 6,
        payload: {
          status: 'complete',
          execution_generation: 4,
          ...(mode === 'none' ? {} : { persisted_turn: { complete: true, row_ids: [1, 2], submission_id: mode === 'other' ? 'other' : submittedId } }),
        },
      });
      await vi.waitFor(() => expect(notices).toEqual(['complete']));

      releaseSubmit({ status: 'started', execution_generation: 4 });
      expect(await sending).toBe('sent');
      expect(snap().sessions.s1.running).toBe(expectRunning);
      expect(await registry.send('s1', 'duplicate')).toBe(expectNext);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['complete-first', 'receipt-first'] as const)('R8-05: 타 제출 완료와 로컬 started(%s) 순서와 무관하게 중복 전송을 막는다', async order => {
    let submittedId = '';
    let submitCalls = 0;
    let releaseSubmit!: (value: unknown) => void;
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
    if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'prompt.submit') {
        submitCalls++;
        if (submitCalls === 1) {
          submittedId = String((args[1] as { submission_id?: unknown }).submission_id ?? '');
          return new Promise(resolve => { releaseSubmit = resolve; }) as never;
        }
      }
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    try {
      const { registry, snap } = await setupCanonical();
      const notices: string[] = [];
      registry.onNotice(notice => notices.push(notice.kind));
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      const sending = registry.send('s1', 'local');
      await vi.waitFor(() => expect(submittedId).not.toBe(''));
      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', user_submission_id: 'other', execution_generation: 4 } });
      await frames();

      const emitOtherComplete = () => emitCanonical(socket(), {
        type: 'message.complete',
        session_id: 'live-s1',
        execution_generation: 4,
        replay_epoch: 'ep',
        seq: 6,
        payload: { status: 'complete', execution_generation: 4, persisted_turn: { complete: true, row_ids: [1, 2], submission_id: 'other' } },
      });
      if (order === 'complete-first') {
        emitOtherComplete();
        await vi.waitFor(() => expect(notices).toEqual(['complete']));
        releaseSubmit({ status: 'started', execution_generation: 4 });
        expect(await sending).toBe('sent');
      } else {
        releaseSubmit({ status: 'started', execution_generation: 4 });
        expect(await sending).toBe('sent');
        emitOtherComplete();
        await vi.waitFor(() => expect(notices).toEqual(['complete']));
      }

      expect(snap().sessions.s1.running).toBe(true);
      expect(await registry.send('s1', 'dup')).toBe('not-sent');
      expect(submitCalls).toBe(1);

      emitCanonical(socket(), {
        type: 'message.complete',
        session_id: 'live-s1',
        execution_generation: 4,
        replay_epoch: 'ep',
        seq: 10,
        payload: { status: 'complete', execution_generation: 4, persisted_turn: { complete: true, row_ids: [3, 4], submission_id: submittedId } },
      });
      await frames();
      expect(snap().sessions.s1.running).toBe(false);
      expect(notices).toEqual(['complete', 'complete']);
      expect(await registry.send('s1', 'after')).toBe('sent');
      expect(submitCalls).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('R8-06: 재정렬로 먼저 도착한 새 턴의 도구는 지연 시작 후 현재 턴으로 재귀속된다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { tool_id: 't-a', name: 'read_file', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { tool_id: 't-b', name: 'shell', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, replayed: true, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
    await frames();

    const marks = () => activityMarks(
      snap().activity,
      new Map(Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : [])),
    );
    expect(marks().get('live-s1:t-a:start')).toBe('neutral');
    expect(marks().get('live-s1:t-b:start')).toBe('running');

    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, replayed: true, payload: { tool_id: 't-b', name: 'shell', execution_generation: 4 } });
    await frames();
    expect(marks().get('live-s1:t-a:start')).toBe('neutral');
    expect(marks().get('live-s1:t-b:start')).toBe('running');
  });

  it.each(['complete-before-receipt', 'receipt-before-complete'] as const)(
    'R9-01(%s): 지연된 로컬 완료가 과거 완료로 차단돼도 원장에서 해제해 후속 전송을 잠그지 않는다',
    async order => {
      let submittedId = '';
      let releaseSubmit!: (value: unknown) => void;
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
      if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
      const freshOrig = JsonRpcGatewayClient.prototype.request;
      let firstSubmit = true;
      const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
        if (args[0] === 'prompt.submit' && firstSubmit) {
          firstSubmit = false;
          submittedId = String((args[1] as { submission_id?: unknown }).submission_id ?? '');
          return new Promise(resolve => { releaseSubmit = resolve; }) as never;
        }
        return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
      } as never);
      try {
        const { registry, snap } = await setupCanonical();
        emitReady(socket());
        await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
        await registry.open('s1');

        const sending = registry.send('s1', 'local');
        await vi.waitFor(() => expect(submittedId).not.toBe(''));
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'L', user_submission_id: submittedId, execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'L', segment: 0, offset: 0, text: 'first', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', user_submission_id: 'other', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'second', execution_generation: 4 } });
        await frames();

        const emitDelayedLocalComplete = () => emitCanonical(socket(), {
          type: 'message.complete',
          session_id: 'live-s1',
          execution_generation: 4,
          replay_epoch: 'ep',
          seq: 6,
          payload: { status: 'complete', execution_generation: 4, persisted_turn: { complete: true, row_ids: [1, 2], submission_id: submittedId } },
        });
        if (order === 'complete-before-receipt') {
          emitDelayedLocalComplete();
          await frames();
          releaseSubmit({ status: 'started', execution_generation: 4 });
        } else {
          releaseSubmit({ status: 'started', execution_generation: 4 });
          await frames();
          emitDelayedLocalComplete();
        }
        expect(await sending).toBe('sent');
        emitCanonical(socket(), {
          type: 'message.complete',
          session_id: 'live-s1',
          execution_generation: 4,
          replay_epoch: 'ep',
          seq: 10,
          payload: { status: 'complete', execution_generation: 4, persisted_turn: { complete: true, row_ids: [3, 4], submission_id: 'other' } },
        });
        await frames();
        expect(snap().sessions.s1.running).toBe(false);
        expect(await registry.send('s1', 'next')).toBe('sent');
      } finally {
        spy.mockRestore();
      }
    },
  );

  it.each(['with-delta', 'complete-only'] as const)(
    'R9-02(%s): 타 제출 저장 완료 뒤 보호 중인 로컬 미저장 응답에 이전 텍스트가 섞이지 않는다',
    async mode => {
      let submittedId = '';
      let releaseSubmit!: (value: unknown) => void;
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['session.history'] = () => ({ messages: [{ role: 'assistant', text: 'old' }] });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
      if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
      const freshOrig = JsonRpcGatewayClient.prototype.request;
      const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
        if (args[0] === 'prompt.submit') {
          submittedId = String((args[1] as { submission_id?: unknown }).submission_id ?? '');
          return new Promise(resolve => { releaseSubmit = resolve; }) as never;
        }
        return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
      } as never);
      try {
        const { registry, snap } = await setupCanonical();
        emitReady(socket());
        await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
        await registry.open('s1');

        const sending = registry.send('s1', 'local');
        await vi.waitFor(() => expect(submittedId).not.toBe(''));
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', user_submission_id: 'other', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'old', execution_generation: 4 } });
        await frames();
        releaseSubmit({ status: 'started', execution_generation: 4 });
        expect(await sending).toBe('sent');

        emitCanonical(socket(), {
          type: 'message.complete',
          session_id: 'live-s1',
          execution_generation: 4,
          replay_epoch: 'ep',
          seq: 6,
          payload: { status: 'complete', execution_generation: 4, persisted_turn: { complete: true, row_ids: [1, 2], submission_id: 'other' } },
        });
        await vi.waitFor(() => expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'old' }]));
        expect(snap().sessions.s1.streaming).toBe('');

        if (mode === 'with-delta') {
          emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'L', segment: 0, offset: 0, text: 'new', execution_generation: 4 } });
        }
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'L', status: 'complete', text: 'new', unsaved: 'disk', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.messages.at(-1)).toEqual({ role: 'assistant', text: 'new' });
      } finally {
        spy.mockRestore();
      }
    },
  );

  it('R9-03: execution_generation이 null인 started 접수도 상위 세대 완료 시 잠금을 해제한다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: null });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    expect(await registry.send('s1', 'local')).toBe('sent');
    emitCanonical(socket(), {
      type: 'message.complete',
      session_id: 'live-s1',
      execution_generation: 5,
      replay_epoch: 'ep',
      seq: 2,
      payload: { status: 'complete', execution_generation: 5, persisted_turn: { complete: true, row_ids: [1, 2], submission_id: 'other' } },
    });
    await frames();
    expect(snap().sessions.s1.running).toBe(false);
    expect(await registry.send('s1', 'next')).toBe('sent');
  });

  it.each([
    { startKind: 'tagged-start' as const, offset: 0 },
    { startKind: 'untagged-start' as const, offset: 0 },
    { startKind: 'tagged-start' as const, offset: 1 },
    { startKind: 'untagged-start' as const, offset: 1 },
  ])('R9-04($startKind, offset=$offset): 무ID 실행 중 스냅샷 뒤 명시적 B delta와 지연 시작에서 이전 응답과 중단 표식을 분리한다', async ({ startKind, offset }) => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: { running: true },
      running: true,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 6,
      inflight: { assistant: 'old', streaming: true },
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    const markerOld = snap().sessions.s1.turnMarker;
    expect(markerOld).toBeDefined();
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset, text: 'b', execution_generation: 4 } });
    emitCanonical(socket(), {
      type: 'message.start',
      session_id: 'live-s1',
      execution_generation: 4,
      replay_epoch: 'ep',
      seq: 8,
      replayed: true,
      payload: startKind === 'tagged-start' ? { turn_id: 'B', execution_generation: 4 } : { execution_generation: 4 },
    });
    await frames();
    expect(snap().sessions.s1.streaming).toBe('b');
    expect(snap().sessions.s1.turnMarker).toBeDefined();
    expect(snap().sessions.s1.turnMarker).not.toBe(markerOld);
  });

  it('R9-05: 명시적 B delta가 지연 시작보다 먼저 와도 선행 무ID 조각을 보존한다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'old', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
  });

  it('R9-06: 지연된 이전 턴 interim이 더 큰 seq의 새 턴 선행 조각을 삭제하지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'old', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', segment: 0, text: 'old', already_streamed: true, execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'old' }, { role: 'assistant', text: 'b!' }]);
  });

  it.each(['dup-replayed', 'out-of-order', 'minimal-dup'] as const)(
    'R9-07(%s): 무ID 조각의 동일 seq 재전송과 역순 도착에서도 최종 본문이 중복·역전되지 않는다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      if (variant === 'minimal-dup') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, replayed: true, payload: { text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { status: 'complete', text: 'b', unsaved: 'disk', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b' }]);
      } else {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'old', execution_generation: 4 } });
        if (variant === 'dup-replayed') {
          emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
          emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, replayed: true, payload: { text: 'b', execution_generation: 4 } });
          emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
          emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
        } else {
          emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { text: '!', execution_generation: 4 } });
          emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
          emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
        }
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
      }
    },
  );

  it('세대가 다른 도구는 동일한 turn_id를 가져도 새 세대 턴으로 재귀속되지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 3, payload: { tool_id: 'old', name: 'shell', turn_id: 'T', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'T', execution_generation: 5 } });
    await frames();

    const marks = activityMarks(
      snap().activity,
      new Map(Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : [])),
    );
    expect(marks.get('live-s1:old:start')).toBe('neutral');
  });

  it.each([true, false])('R10-01(withAComplete=%s): 실행 중 무ID 지연 시작이 이전 턴을 교체해 새 턴 본문과 완료를 유지한다', async withAComplete => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    const notices: string[] = [];
    registry.onNotice(notice => notices.push(notice.kind));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', user_submission_id: 'sub-A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
    if (withAComplete) {
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', user_submission_id: 'sub-A', status: 'complete', execution_generation: 4 } });
    }
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { user_submission_id: 'sub-B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { text: '!', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.streaming).toBe('b!');

    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 12, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages.at(-1)).toEqual({ role: 'assistant', text: 'b!' });
    expect(snap().sessions.s1.running).toBe(false);
    expect(notices).toEqual(withAComplete ? ['complete', 'complete'] : ['complete']);
    expect(await registry.send('s1', 'next')).toBe('sent');
  });

  it.each([false, true])('R10-02(withAComplete=%s): 먼저 도착한 미래 턴 완료가 해당 턴의 시작과 본문을 차단하지 않는다', async withAComplete => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    const notices: string[] = [];
    registry.onNotice(notice => notices.push(notice.kind));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
    if (withAComplete) {
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
    }
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b!', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, replayed: true, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages.at(-1)).toEqual({ role: 'assistant', text: 'b!' });
    expect(snap().sessions.s1.running).toBe(false);
    expect(notices).toEqual(withAComplete ? ['complete', 'complete'] : ['complete']);
    expect(await registry.send('s1', 'next')).toBe('sent');
  });

  it.each(['after-receipt', 'before-receipt'] as const)('R10-03(%s): 명시적으로 다른 turn_id 완료는 직전 로컬 제출의 완료로 오인하지 않는다', async order => {
    let submittedId = '';
    let releaseSubmit!: (value: unknown) => void;
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
    if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'prompt.submit') {
        submittedId = String((args[1] as { submission_id?: unknown }).submission_id ?? '');
        return new Promise(resolve => { releaseSubmit = resolve; }) as never;
      }
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    try {
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      const sending = registry.send('s1', 'local');
      await vi.waitFor(() => expect(submittedId).not.toBe(''));
      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'L', user_submission_id: submittedId, execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'L', segment: 0, offset: 0, text: 'local', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', user_submission_id: 'other', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
      await frames();

      const emitX = () => emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, payload: { turn_id: 'X', status: 'complete', execution_generation: 4 } });
      if (order === 'after-receipt') {
        releaseSubmit({ status: 'started', execution_generation: 4 });
        expect(await sending).toBe('sent');
        emitX();
      } else {
        emitX();
        await frames();
        releaseSubmit({ status: 'started', execution_generation: 4 });
        expect(await sending).toBe('sent');
      }
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', status: 'complete', persisted_turn: { complete: true, row_ids: [1, 2], submission_id: 'other' }, execution_generation: 4 } });
      await frames();
      expect(snap().sessions.s1.running).toBe(true);
      expect(await registry.send('s1', 'dup')).toBe('not-sent');
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['complete-before-receipt', 'receipt-before-complete', 'empty-start-replay'] as const)(
    'R10-04(%s): 지연된 로컬 시작의 제출 ID가 조기 반환 및 빈 재전송에도 보존돼 완료 원장과 연결된다',
    async mode => {
      let submittedId = '';
      let releaseSubmit!: (value: unknown) => void;
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
      if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
      const freshOrig = JsonRpcGatewayClient.prototype.request;
      let firstSubmit = true;
      const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
        if (args[0] === 'prompt.submit' && firstSubmit) {
          firstSubmit = false;
          submittedId = String((args[1] as { submission_id?: unknown }).submission_id ?? '');
          return new Promise(resolve => { releaseSubmit = resolve; }) as never;
        }
        return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
      } as never);
      try {
        const { registry, snap } = await setupCanonical();
        emitReady(socket());
        await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
        await registry.open('s1');

        const sending = registry.send('s1', 'local');
        await vi.waitFor(() => expect(submittedId).not.toBe(''));
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', user_submission_id: 'other', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, replayed: true, payload: { turn_id: 'L', user_submission_id: submittedId, execution_generation: 4 } });
        if (mode === 'empty-start-replay') {
          emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, replayed: true, payload: { turn_id: 'L', execution_generation: 4 } });
        }
        const emitLocalComplete = () => emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'L', status: 'complete', execution_generation: 4 } });
        if (mode === 'complete-before-receipt') {
          emitLocalComplete();
          await frames();
          releaseSubmit({ status: 'started', execution_generation: 4 });
        } else {
          releaseSubmit({ status: 'started', execution_generation: 4 });
          await frames();
          emitLocalComplete();
        }
        expect(await sending).toBe('sent');
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', status: 'complete', persisted_turn: { complete: true, row_ids: [1, 2], submission_id: 'other' }, execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(false);
        expect(await registry.send('s1', 'next')).toBe('sent');
      } finally {
        spy.mockRestore();
      }
    },
  );

  it.each(['turn-marker', 'stale-a-delta'] as const)(
    'R10-05(%s): ID 있는 스냅샷 뒤 무ID 새 시작이 이전 streamTurnId를 비워 이중 회전과 A 혼입을 막는다',
    async mode => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: { running: true },
        running: true,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 6,
        inflight: { assistant: 'old', streaming: true, turn_id: 'A' },
      });
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      const marker1 = snap().sessions.s1.turnMarker;
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { user_submission_id: 'sub-B', execution_generation: 4 } });
      await frames();
      const marker2 = snap().sessions.s1.turnMarker;
      expect(marker2).toBeDefined();
      expect(marker2).not.toBe(marker1);

      if (mode === 'turn-marker') {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.turnMarker).toBe(marker2);
        expect(snap().sessions.s1.streaming).toBe('b!');
      } else {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'x', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.streaming).toBe('b');
      }
    },
  );

  it('R10-06: replay_gap 재복원으로 교체된 뒤 도착한 동일 seq 재전송 조각을 다시 수용한다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, payload: { text: 'b', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.streaming).toBe('ab');

    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: { running: true },
      running: true,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 6,
      inflight: { assistant: 'a', streaming: true, turn_id: 'A' },
    });
    const resumesBefore = callsOf('session.resume').length;
    emitCanonical(socket(), { type: 'session.replay_gap', session_id: 'live-s1', payload: {} });
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBeGreaterThan(resumesBefore));
    await frames();
    expect(snap().sessions.s1.streaming).toBe('a');

    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, replayed: true, payload: { text: 'b', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { text: 'c', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { status: 'complete', text: 'abc', unsaved: 'disk', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'abc' }]);
  });

  it.each(['future-after-b', 'snapshot-mid-untagged', 'untagged-start-drops-older'] as const)(
    'R10-07(%s): 턴 전진에서 미래·중간 무ID 조각은 보존하고 이전 seq 조각만 정리한다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: variant === 'snapshot-mid-untagged' ? { running: true } : {},
        running: variant === 'snapshot-mid-untagged',
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: variant === 'snapshot-mid-untagged' ? 6 : 1,
        ...(variant === 'snapshot-mid-untagged' ? { inflight: { assistant: 'old', streaming: true } } : {}),
      });
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      if (variant === 'future-after-b') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { text: '!', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, replayed: true, payload: { text: '!', execution_generation: 4 } });
      } else if (variant === 'snapshot-mid-untagged') {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 0, text: '!', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
      } else {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { text: 'x', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { text: '!', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { execution_generation: 4 } });
      }
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 12, payload: { status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
      await frames();
      expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
    },
  );

  it('R10-08: replay_gap 복원 버퍼 내부의 동일 seq 중복 조각을 한 번만 반영한다', async () => {
    let releaseResume!: (value: unknown) => void;
    let resumeCount = 0;
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const mocked = JsonRpcGatewayClient.prototype.request as { mockRestore?: () => void };
    if (typeof mocked.mockRestore === 'function') mocked.mockRestore();
    const freshOrig = JsonRpcGatewayClient.prototype.request;
    const spy = vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(function (this: JsonRpcGatewayClient, ...args: unknown[]) {
      if (args[0] === 'session.resume') {
        resumeCount++;
        if (resumeCount === 2) {
          return new Promise(resolve => { releaseResume = resolve; }) as never;
        }
      }
      return (freshOrig as (...a: unknown[]) => Promise<unknown>).apply(this, args);
    } as never);
    try {
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
      await frames();

      emitCanonical(socket(), { type: 'session.replay_gap', session_id: 'live-s1', payload: {} });
      await vi.waitFor(() => expect(releaseResume).toBeTypeOf('function'));
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, payload: { text: 'b', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, replayed: true, payload: { text: 'b', execution_generation: 4 } });
      releaseResume({
        session_id: 'live-s1',
        stored_session_id: 's1',
        messages: [],
        info: { running: true },
        running: true,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 6,
        inflight: { assistant: 'a', streaming: true, turn_id: 'A' },
      });
      await frames();
      expect(snap().sessions.s1.streaming).toBe('ab');
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { status: 'complete', text: 'ab', unsaved: 'disk', execution_generation: 4 } });
      await frames();
      expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'ab' }]);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['delayed-seg0', 'delayed-no-segment', 'delayed-untagged-delta-after-interim'] as const)(
    'R10-09(%s): 지연 interim이 다음 segment 본문을 보존하고 이전 무ID 조각 중복을 차단한다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
      if (variant === 'delayed-untagged-delta-after-interim') {
        emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', segment: 0, text: 'a', already_streamed: false, execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { text: 'a', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, payload: { turn_id: 'A', segment: 1, offset: 0, text: 'b', execution_generation: 4 } });
      } else {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, payload: { turn_id: 'A', segment: 1, offset: 0, text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), {
          type: 'message.interim',
          session_id: 'live-s1',
          execution_generation: 4,
          replay_epoch: 'ep',
          seq: 6,
          payload: variant === 'delayed-seg0'
            ? { turn_id: 'A', segment: 0, text: 'a', already_streamed: false, execution_generation: 4 }
            : { turn_id: 'A', text: 'a', already_streamed: false, execution_generation: 4 },
        });
      }
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'A', segment: 1, offset: 1, text: '!', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'A', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
      await frames();
      expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'a' }, { role: 'assistant', text: 'b!' }]);
    },
  );

  it('R10-10: 실행 세대가 올라가면 동일한 turn_id를 새 턴으로 정상 수락하고 종료한다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    const notices: string[] = [];
    registry.onNotice(notice => notices.push(notice.kind));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 5 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'new', execution_generation: 5 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 5, replay_epoch: 'ep', seq: 12, payload: { turn_id: 'A', status: 'complete', text: 'new', unsaved: 'disk', execution_generation: 5 } });
    await frames();
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'new' }]);
    expect(snap().sessions.s1.running).toBe(false);
    expect(notices).toEqual(['complete']);
  });

  it('R10-11: turn_id와 segment가 있는 역순 delta도 정렬돼 앞 조각이 유실되지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 12, payload: { turn_id: 'A', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
  });

  it.each(['no-seq-middle', 'other-epoch-middle'] as const)(
    'R10-12(%s): 다른 epoch나 seq 없는 조각이 섞여도 동일 좌표 그룹 내부의 역순 정렬이 유지된다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'c', execution_generation: 4 } });
      if (variant === 'no-seq-middle') {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, payload: { text: 'x', execution_generation: 4 } });
      } else {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep2', seq: 9, payload: { text: 'x', execution_generation: 4 } });
      }
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { text: 'b', execution_generation: 4 } });
      await frames();
      expect(snap().sessions.s1.streaming).toBe('bxc');
    },
  );

  async function setupCanonicalWithClient() {
    const auth = fakeAuth();
    const scope = fakeScope();
    let snap!: RegistrySnapshot;
    let link!: ConnectionOwner;
    const deps: RegistryDeps = {
      auth: () => auth as unknown as AuthOwner,
      link: owner => {
        link = new ConnectionOwner(owner);
        return link;
      },
      now: () => 1_000,
      sleep: async () => undefined,
      scope,
    };
    const registry = new SessionRegistry(next => { snap = next; }, deps);
    current = registry;
    await registry.signIn(BASE, '', 'saved');
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    await frames();
    const client = link.client as unknown as {
      armReplayHold(): number | null;
      applyReplayWindow(sid: string, window: Record<string, unknown>, generation: number): void;
      finishSessionReplay(sid: string, replayGeneration: number, retireCursor: boolean): void;
    };
    return { registry, snap: () => snap, client };
  }

  it.each([true, false])('R11-01(withSegment=%s): snapshot_required 재복원 뒤 커서 이후 interim 재수신을 차단하지 않는다', async withSegment => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap, client } = await setupCanonicalWithClient();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
    emitCanonical(socket(), {
      type: 'message.interim',
      session_id: 'live-s1',
      execution_generation: 4,
      replay_epoch: 'ep',
      seq: 7,
      payload: withSegment
        ? { turn_id: 'A', segment: 0, text: 'ab', already_streamed: false, execution_generation: 4 }
        : { turn_id: 'A', text: 'ab', already_streamed: false, execution_generation: 4 },
    });
    await frames();

    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: { running: true },
      running: true,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 5,
      inflight: { assistant: 'a', streaming: true, turn_id: 'A' },
    });
    const resumesBefore = callsOf('session.resume').length;
    const replayGen = client.armReplayHold()!;
    client.applyReplayWindow('live-s1', { snapshot_required: true, replay_epoch: 'ep', latest_seq: 5 }, replayGen);
    client.finishSessionReplay('live-s1', replayGen, false);
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBeGreaterThan(resumesBefore));
    await frames();
    expect(snap().sessions.s1.streaming).toBe('a');

    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', segment: 0, offset: 1, text: 'b', execution_generation: 4 } });
    emitCanonical(socket(), {
      type: 'message.interim',
      session_id: 'live-s1',
      execution_generation: 4,
      replay_epoch: 'ep',
      seq: 7,
      payload: withSegment
        ? { turn_id: 'A', segment: 0, text: 'ab', already_streamed: false, execution_generation: 4 }
        : { turn_id: 'A', text: 'ab', already_streamed: false, execution_generation: 4 },
    });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'A', segment: 1, offset: 0, text: 'c!', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'A', status: 'complete', text: 'c!', unsaved: 'disk', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'ab' }, { role: 'assistant', text: 'c!' }]);
  });

  it('R11-02: epoch 변경 재복원 뒤 이전 epoch의 봉인 seq가 새 번호 체계 delta를 차단하지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap, client } = await setupCanonicalWithClient();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, payload: { turn_id: 'A', segment: 0, text: 'ab', already_streamed: false, execution_generation: 4 } });
    await frames();

    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [{ role: 'assistant', text: 'ab' }],
      info: { running: true },
      running: true,
      execution_generation: 4,
      replay_epoch: 'new',
      last_sequence: 1,
      inflight: { assistant: '', streaming: true, turn_id: 'A' },
    });
    const resumesBefore = callsOf('session.resume').length;
    const replayGen = client.armReplayHold()!;
    client.applyReplayWindow('live-s1', { snapshot_required: true, replay_epoch: 'new', latest_seq: 1 }, replayGen);
    client.finishSessionReplay('live-s1', replayGen, false);
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBeGreaterThan(resumesBefore));
    await frames();

    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'new', seq: 2, payload: { turn_id: 'A', segment: 1, offset: 0, text: 'c', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'new', seq: 8, payload: { turn_id: 'A', segment: 1, offset: 1, text: '!', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'new', seq: 9, payload: { turn_id: 'A', status: 'complete', text: 'c!', unsaved: 'disk', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'ab' }, { role: 'assistant', text: 'c!' }]);
  });

  it('R11-03: 미래 무ID 조각이 이전 턴의 미저장 응답에 포함되지 않고 다음 턴에만 반영된다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', text: 'a', unsaved: 'disk', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 12, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'a' }, { role: 'assistant', text: 'b!' }]);
  });

  it('R11-04: 주차한 미래 조각이 명시적 B delta 선행 뒤 지연 B 시작에서도 복구된다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, replayed: true, payload: { turn_id: 'B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 12, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
  });

  it.each([false, true])('R11-05(withAComplete=%s): 미래 완료 선행 후 Gateway 재생이 중복 제거해도 턴이 도착하면 자동 종료된다', async withAComplete => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap, client } = await setupCanonicalWithClient();
    const notices: string[] = [];
    registry.onNotice(notice => notices.push(notice.kind));
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
    if (withAComplete) {
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
    }
    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b!', execution_generation: 4 } });

    const replayGen = client.armReplayHold()!;
    client.applyReplayWindow('live-s1', {
      replay_epoch: 'ep',
      events: [
        { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } },
        { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b!', execution_generation: 4 } },
        { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } },
      ],
    }, replayGen);
    client.finishSessionReplay('live-s1', replayGen, false);
    await frames();

    expect(snap().sessions.s1.messages.at(-1)).toEqual({ role: 'assistant', text: 'b!' });
    expect(snap().sessions.s1.running).toBe(false);
    expect(notices).toEqual(withAComplete ? ['complete', 'complete'] : ['complete']);
    expect(await registry.send('s1', 'next')).toBe('sent');
  });

  it.each([false, true])('R11-06(withUntaggedStart=%s): 지연된 A 완료로 경계가 확정되면 이전 무ID 조각이 B 본문에서 제거된다', async withUntaggedStart => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { text: 'x', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, payload: { turn_id: 'A', status: 'complete', text: 'ax', execution_generation: 4 } });
    if (withUntaggedStart) {
      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { execution_generation: 4 } });
    }
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', status: 'complete', text: 'b', unsaved: 'disk', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b' }]);
  });

  it.each(['without-seg0-interim', 'with-delayed-seg0-interim'] as const)(
    'R11-07(%s): 복수 segment interim이 역순 도착해도 본문 혼입과 순서 역전을 막는다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, payload: { turn_id: 'A', segment: 1, offset: 0, text: 'b', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'A', segment: 1, text: 'b', already_streamed: false, execution_generation: 4 } });
      if (variant === 'with-delayed-seg0-interim') {
        emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', segment: 0, text: 'a', already_streamed: false, execution_generation: 4 } });
      }
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'A', segment: 2, offset: 0, text: 'c', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'A', status: 'complete', text: 'c', unsaved: 'disk', execution_generation: 4 } });
      await frames();
      expect(snap().sessions.s1.messages).toEqual(
        variant === 'with-delayed-seg0-interim'
          ? [{ role: 'assistant', text: 'a' }, { role: 'assistant', text: 'b' }, { role: 'assistant', text: 'c' }]
          : [{ role: 'assistant', text: 'b' }, { role: 'assistant', text: 'c' }],
      );
    },
  );

  it.each([
    { first: { seq: 6, offset: 1, text: 'b' }, second: { seq: 5, offset: 0, text: 'abc' }, expected: 'abc' },
    { first: { seq: 5, offset: 1, text: 'b' }, second: { seq: 6, offset: 0, text: 'abc' }, expected: 'abc' },
    { first: { seq: 5, offset: 0, text: 'ab' }, second: { seq: 6, offset: 1, text: 'bc' }, expected: 'abc' },
    { first: { seq: 5, text: 'a' }, second: { seq: 6, offset: 0, text: 'ab' }, expected: 'ab' },
  ])('R11-08: 겹치는 offset 분할 및 offset 생략 조각도 순서대로 병합된다 ($expected)', async ({ first, second, expected }) => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonical();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), {
      type: 'message.delta',
      session_id: 'live-s1',
      execution_generation: 4,
      replay_epoch: 'ep',
      seq: first.seq,
      payload: { turn_id: 'A', segment: 0, ...(first.offset !== undefined ? { offset: first.offset } : {}), text: first.text, execution_generation: 4 },
    });
    emitCanonical(socket(), {
      type: 'message.delta',
      session_id: 'live-s1',
      execution_generation: 4,
      replay_epoch: 'ep',
      seq: second.seq,
      payload: { turn_id: 'A', segment: 0, offset: second.offset, text: second.text, execution_generation: 4 },
    });
    await frames();
    expect(snap().sessions.s1.streaming).toBe(expected);
  });

  it.each(['no-seg-then-seg0', 'seg0-then-anonymous'] as const)(
    'R11-09(%s): 동일 seq의 interim이 다른 식별자 형식으로 재수신돼도 한 번만 추가된다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
      if (variant === 'no-seg-then-seg0') {
        emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', text: 'a', already_streamed: false, execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', segment: 0, text: 'a', already_streamed: false, execution_generation: 4 } });
      } else {
        emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', segment: 0, text: 'a', already_streamed: false, execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { text: 'a', already_streamed: false, execution_generation: 4 } });
      }
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, payload: { turn_id: 'A', segment: 1, offset: 0, text: 'b!', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'A', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
      await frames();
      expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'a' }, { role: 'assistant', text: 'b!' }]);
    },
  );

  it.each(['past-a-high-seq', 'future-untagged-seq', 'active-a-low-seq'] as const)(
    'R11-10(%s): 비정상 시퀀스의 과거·미래 완료가 현재 턴과 새 턴 원장을 오염시키지 않는다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      if (variant === 'past-a-high-seq') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 12, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
      } else if (variant === 'future-untagged-seq') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 15, payload: { text: 'x', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b!', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, replayed: true, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
      } else {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'A', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(true);
        expect(snap().sessions.s1.streaming).toBe('a!');
      }
    },
  );

  it.each(['rewind', 'rewind2'] as const)(
    'R12-01(%s): 동일 epoch 후퇴 복원 뒤 이전 maxSeq가 남아 후속 완료를 거부하지 않는다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const { registry, snap, client } = await setupCanonicalWithClient();
      const notices: string[] = [];
      registry.onNotice(notice => notices.push(notice.kind));
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
      if (variant === 'rewind') {
        emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'A', segment: 0, text: 'a', already_streamed: false, execution_generation: 4 } });
      } else {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'A', segment: 0, offset: 1, text: 'b', execution_generation: 4 } });
      }
      await frames();

      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: { running: true },
        running: true,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 5,
        inflight: { assistant: 'a', streaming: true, turn_id: 'A' },
      });
      const resumesBefore = callsOf('session.resume').length;
      const replayGen = client.armReplayHold()!;
      client.applyReplayWindow('live-s1', { snapshot_required: true, replay_epoch: 'ep', latest_seq: 5 }, replayGen);
      client.finishSessionReplay('live-s1', replayGen, false);
      await vi.waitFor(() => expect(callsOf('session.resume').length).toBeGreaterThan(resumesBefore));
      await frames();

      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
      await frames();
      expect(snap().sessions.s1.running).toBe(false);
      expect(notices).toEqual(['complete']);
      expect(await registry.send('s1', 'next')).toBe('sent');
    },
  );

  it.each(['gapHeld', 'gapHeld2', 'gapHeldA', 'gapHeld3', 'holdGap'] as const)(
    'R12-02(%s): 복원 대기 중 라이브 완료와 미래 완료 큐가 과거 스냅샷에 의해 유실·되살림되지 않는다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const { registry, snap, client } = await setupCanonicalWithClient();
      const notices: string[] = [];
      registry.onNotice(notice => notices.push(notice.kind));
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      if (variant === 'holdGap') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
        await frames();

        FakeSocket.handlers['session.resume'] = params => ({
          session_id: 'live-s1',
          stored_session_id: params.session_id,
          messages: [],
          info: { running: true },
          running: true,
          execution_generation: 4,
          replay_epoch: 'ep',
          last_sequence: 5,
          inflight: { assistant: '', streaming: true, turn_id: 'B' },
        });
        const resumesBefore = callsOf('session.resume').length;
        const replayGen = client.armReplayHold()!;
        client.applyReplayWindow('live-s1', { snapshot_required: true, replay_epoch: 'ep', latest_seq: 5 }, replayGen);
        client.finishSessionReplay('live-s1', replayGen, false);
        await vi.waitFor(() => expect(callsOf('session.resume').length).toBeGreaterThan(resumesBefore));
        await frames();

        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
        await frames();

        expect(snap().sessions.s1.running).toBe(false);
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
        expect(notices).toEqual(['complete']);
        return;
      }

      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
      await frames();

      let releaseBarrier!: (ok: boolean) => void;
      const barrierSpy = vi.spyOn(
        JsonRpcGatewayClient.prototype as unknown as { sessionReplayBarrier(sid: string): Promise<boolean> },
        'sessionReplayBarrier',
      ).mockImplementationOnce(() => new Promise<boolean>(resolve => { releaseBarrier = resolve; }));
      try {
        FakeSocket.handlers['session.resume'] = params => ({
          session_id: 'live-s1',
          stored_session_id: params.session_id,
          messages: [],
          info: { running: variant !== 'gapHeld3' },
          running: variant !== 'gapHeld3',
          execution_generation: 4,
          replay_epoch: 'ep',
          last_sequence: 5,
          ...(variant === 'gapHeld3' ? {} : { inflight: { assistant: 'a', streaming: true, turn_id: 'A' } }),
        });
        const resumesBefore = callsOf('session.resume').length;
        const replayGen = client.armReplayHold()!;
        client.applyReplayWindow('live-s1', { snapshot_required: true, replay_epoch: 'ep', latest_seq: 5 }, replayGen);
        client.finishSessionReplay('live-s1', replayGen, false);
        await vi.waitFor(() => expect(barrierSpy).toHaveBeenCalledTimes(1));

        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, payload: { turn_id: 'A', segment: 0, offset: 1, text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), {
          type: 'message.complete',
          session_id: 'live-s1',
          execution_generation: 4,
          replay_epoch: 'ep',
          seq: 8,
          payload: variant === 'gapHeld2' || variant === 'gapHeldA'
            ? { turn_id: 'A', status: 'complete', execution_generation: 4 }
            : { turn_id: 'A', status: 'complete', text: 'ab', unsaved: 'disk', execution_generation: 4 },
        });
        await frames();
        expect(snap().sessions.s1.running).toBe(false);

        releaseBarrier(true);
        await vi.waitFor(() => expect(callsOf('session.resume').length).toBeGreaterThan(resumesBefore));
        await frames();

        if (variant === 'gapHeldA') {
          emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, replayed: true, payload: { turn_id: 'A', execution_generation: 4 } });
          emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, replayed: true, payload: { turn_id: 'A', segment: 0, offset: 1, text: 'b', execution_generation: 4 } });
          await frames();
        }
        expect(snap().sessions.s1.running).toBe(false);
        expect(snap().sessions.s1.streaming).toBe('');
        if (variant === 'gapHeld' || variant === 'gapHeld3') {
          expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'ab' }]);
          expect(snap().sessions.s1.noticeTone).toBe('warn');
        }
        expect(await registry.send('s1', 'next')).toBe('sent');
      } finally {
        barrierSpy.mockRestore();
      }
    },
  );

  it('R12-03(gapInterim): epoch 전환 복원 시 이전 epoch 봉인 기록을 지워 새 epoch seg=0 조각을 차단하지 않는다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap, client } = await setupCanonicalWithClient();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 7, payload: { turn_id: 'A', segment: 0, text: 'ab', already_streamed: false, execution_generation: 4 } });
    await frames();

    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [{ role: 'assistant', text: 'ab' }],
      info: { running: true },
      running: true,
      execution_generation: 4,
      replay_epoch: 'new',
      last_sequence: 1,
      inflight: { assistant: '', streaming: true, turn_id: 'A' },
    });
    const resumesBefore = callsOf('session.resume').length;
    const replayGen = client.armReplayHold()!;
    client.applyReplayWindow('live-s1', { snapshot_required: true, replay_epoch: 'new', latest_seq: 1 }, replayGen);
    client.finishSessionReplay('live-s1', replayGen, false);
    await vi.waitFor(() => expect(callsOf('session.resume').length).toBeGreaterThan(resumesBefore));
    await frames();

    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'new', seq: 2, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'c', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'new', seq: 3, payload: { turn_id: 'A', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
    emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'new', seq: 4, payload: { turn_id: 'A', status: 'complete', text: 'c!', unsaved: 'disk', execution_generation: 4 } });
    await frames();
    expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'ab' }, { role: 'assistant', text: 'c!' }]);
  });

  it.each(['partial', 'seal', 'sealeq', 'interimFollow', 'noBody', 'anon', 'mixed', 'mixedNoA', 'epoch', 'epoch2', 'dupIdle'] as const)(
    'R12-04(%s): 선행 미래 완료 큐가 조기 소진·타 epoch 오매칭·본문 덮어쓰기 없이 정확히 드레인된다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const { registry, snap, client } = await setupCanonicalWithClient();
      const notices: string[] = [];
      registry.onNotice(notice => notices.push(notice.kind));
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      if (variant === 'partial') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(false);
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
        expect(notices).toEqual(['complete', 'complete']);
      } else if (variant === 'seal') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', text: 'a', unsaved: 'disk', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, text: 'a', already_streamed: false, execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(false);
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'a' }]);
      } else if (variant === 'sealeq') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', text: 'ab', unsaved: 'disk', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, text: 'a', already_streamed: false, execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 1, offset: 0, text: 'b', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(false);
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'a' }, { role: 'assistant', text: 'b' }]);
      } else if (variant === 'interimFollow') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.interim', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, text: 'b', already_streamed: false, execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 1, offset: 0, text: '!', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(false);
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b' }, { role: 'assistant', text: '!' }]);
      } else if (variant === 'noBody') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', tool_id: 't1', name: 'read', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'tool.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', tool_id: 't1', name: 'read', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(false);
        expect(notices).toEqual(['complete', 'complete']);
      } else if (variant === 'anon') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { text: '!', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(false);
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
      } else if (variant === 'mixed') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { text: '!', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(false);
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
      } else if (variant === 'mixedNoA') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { text: '!', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(false);
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
      } else if (variant === 'epoch') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep2', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep2', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(true);
        expect(snap().sessions.s1.streaming).toBe('b');
      } else if (variant === 'epoch2') {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', execution_generation: 4 } });
        await frames();
        FakeSocket.handlers['session.resume'] = params => ({
          session_id: 'live-s1',
          stored_session_id: params.session_id,
          messages: [],
          info: {},
          running: false,
          execution_generation: 4,
          replay_epoch: 'ep2',
          last_sequence: 1,
        });
        const resumesBefore = callsOf('session.resume').length;
        const replayGen = client.armReplayHold()!;
        client.applyReplayWindow('live-s1', { snapshot_required: true, replay_epoch: 'ep2', latest_seq: 1 }, replayGen);
        client.finishSessionReplay('live-s1', replayGen, false);
        await vi.waitFor(() => expect(callsOf('session.resume').length).toBeGreaterThan(resumesBefore));
        await frames();
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep2', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep2', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(true);
        expect(snap().sessions.s1.streaming).toBe('b');
      } else {
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', text: 'b', unsaved: 'disk', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 12, payload: { turn_id: 'C', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 13, payload: { turn_id: 'C', segment: 0, offset: 0, text: 'c', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 14, payload: { turn_id: 'C', status: 'complete', text: 'c', unsaved: 'disk', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(false);
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b' }, { role: 'assistant', text: 'c' }]);
        expect(notices).toEqual(['complete', 'complete', 'complete']);
      }
    },
  );

  it.each(['parkDup2', 'duplicate', 'dupNoB', 'dupNamed', 'dupWithPark', 'delayedWithPark'] as const)(
    'R12-05(%s): 주차된 미래 조각의 중복·태그 재수신이 본문을 중복 결합하지 않는다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { text: 'b', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', status: 'complete', execution_generation: 4 } });

      if (variant === 'parkDup2' || variant === 'duplicate') {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, replayed: variant === 'duplicate', payload: { text: 'b', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(false);
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
      } else if (variant === 'dupNoB') {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
      } else if (variant === 'dupNamed' || variant === 'dupWithPark') {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
        if (variant === 'dupWithPark') {
          emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, replayed: true, payload: { text: 'b', execution_generation: 4 } });
        }
        emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'B', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
      } else {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 10, payload: { turn_id: 'B', segment: 0, offset: 1, text: '!', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 9, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'b', execution_generation: 4 } });
      }
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 12, payload: { turn_id: 'B', status: 'complete', text: 'b!', unsaved: 'disk', execution_generation: 4 } });
      await frames();
      expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'b!' }]);
    },
  );

  it.each(['offNo', 'offFirst', 'offSeqLess', 'offAll', 'order2', 'deltaWithoutSeq'] as const)(
    'R12-06(%s): offset 생략은 공식 기본값 0을 따르고 seq 없는 offset 조각도 순서대로 정렬된다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const { registry, snap } = await setupCanonical();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
      if (variant === 'offNo') {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, text: 'a', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', segment: 0, text: 'a', execution_generation: 4 } });
      } else if (variant === 'offFirst') {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, text: 'a', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', segment: 0, text: 'ab', execution_generation: 4 } });
      } else if (variant === 'offSeqLess') {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, payload: { turn_id: 'A', segment: 0, text: 'a', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, payload: { turn_id: 'A', segment: 0, text: 'ab', execution_generation: 4 } });
      } else if (variant === 'offAll') {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', segment: 0, text: 'ab', execution_generation: 4 } });
      } else if (variant === 'order2') {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { turn_id: 'A', segment: 0, offset: 1, text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', segment: 0, text: 'ab', execution_generation: 4 } });
      } else {
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, payload: { turn_id: 'A', segment: 0, offset: 1, text: 'b', execution_generation: 4 } });
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
      }
      await frames();
      expect(snap().sessions.s1.streaming).toBe(variant === 'offNo' ? 'a' : 'ab');
    },
  );

  it.each(['named-snapshot', 'untagged-snapshot', 'new-epoch-snapshot'] as const)(
    'PR85-Codex-P2(%s): 완료된 턴이 후퇴 스냅샷이나 새 epoch에서 실행 중으로 복원되면 재전달 delta·complete가 정상 처리된다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['prompt.submit'] = () => ({ status: 'started', execution_generation: 4 });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const { registry, snap, client } = await setupCanonicalWithClient();
      const notices: string[] = [];
      registry.onNotice(notice => notices.push(notice.kind));
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'a', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 8, payload: { turn_id: 'A', status: 'complete', text: 'a', unsaved: 'disk', execution_generation: 4 } });
      await frames();
      expect(snap().sessions.s1.running).toBe(false);
      expect(notices).toEqual(['complete']);

      const nextEpoch = variant === 'new-epoch-snapshot' ? 'ep2' : 'ep';
      const nextSeq = variant === 'new-epoch-snapshot' ? 1 : 6;
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: { running: true },
        running: true,
        execution_generation: 4,
        replay_epoch: nextEpoch,
        last_sequence: nextSeq,
        inflight: variant === 'untagged-snapshot'
          ? { assistant: 'a', streaming: true }
          : { assistant: 'a', streaming: true, turn_id: 'A' },
      });
      const resumesBefore = callsOf('session.resume').length;
      const replayGen = client.armReplayHold()!;
      client.applyReplayWindow('live-s1', { snapshot_required: true, replay_epoch: nextEpoch, latest_seq: nextSeq }, replayGen);
      client.finishSessionReplay('live-s1', replayGen, false);
      await vi.waitFor(() => expect(callsOf('session.resume').length).toBeGreaterThan(resumesBefore));
      await frames();
      expect(snap().sessions.s1.running).toBe(true);

      const deltaSeq = variant === 'new-epoch-snapshot' ? 2 : 7;
      const completeSeq = variant === 'new-epoch-snapshot' ? 3 : 8;
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: nextEpoch, seq: deltaSeq, payload: { turn_id: 'A', segment: 0, offset: 1, text: 'b', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: nextEpoch, seq: completeSeq, payload: { turn_id: 'A', status: 'complete', text: 'ab', unsaved: 'disk', execution_generation: 4 } });
      await frames();

      expect(snap().sessions.s1.running).toBe(false);
      expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'ab' }]);
      expect(notices).toEqual(['complete', 'complete']);
      expect(await registry.send('s1', 'next')).toBe('sent');
    },
  );

  it.each([
    'b-continuation-after-active-a',
    'a-continuation-after-active-a',
    'b-complete-immediately-after-active-a',
    'b-continuation-without-cursor',
  ] as const)(
    'PR85-Codex-R1-P2(%s): turn_id 없는 실행 중 복원 스냅샷이 이전 턴 식별자를 남겨 연속 본문이나 완료를 유실하지 않는다',
    async variant => {
      FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: {},
        running: false,
        execution_generation: 4,
        replay_epoch: 'ep',
        last_sequence: 1,
      });
      const { registry, snap, client } = await setupCanonicalWithClient();
      emitReady(socket());
      await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
      await registry.open('s1');

      emitCanonical(socket(), { type: 'message.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 4, payload: { turn_id: 'A', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'tool.start', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 5, payload: { tool_id: 'tA', name: 'shell', turn_id: 'A', execution_generation: 4 } });
      emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 6, payload: { turn_id: 'A', segment: 0, offset: 0, text: 'old', execution_generation: 4 } });
      await frames();

      const markerBefore = snap().sessions.s1.turnMarker;
      const withCursor = variant !== 'b-continuation-without-cursor';
      FakeSocket.handlers['session.resume'] = params => ({
        session_id: 'live-s1',
        stored_session_id: params.session_id,
        messages: [],
        info: { running: true },
        running: true,
        execution_generation: 4,
        ...(withCursor ? { replay_epoch: 'ep', last_sequence: 10 } : {}),
        inflight: { assistant: 'Hello', streaming: true },
      });
      const resumesBefore = callsOf('session.resume').length;
      const replayGen = client.armReplayHold()!;
      client.applyReplayWindow('live-s1', { snapshot_required: true, replay_epoch: 'ep', latest_seq: 10 }, replayGen);
      client.finishSessionReplay('live-s1', replayGen, false);
      await vi.waitFor(() => expect(callsOf('session.resume').length).toBeGreaterThan(resumesBefore));
      await frames();
      expect(snap().sessions.s1.streaming).toBe('Hello');

      const currentMarks = () => activityMarks(
        snap().activity,
        new Map(Object.values(snap().sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : [])),
      );

      if (variant === 'b-complete-immediately-after-active-a') {
        emitCanonical(socket(), { type: 'message.complete', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 11, payload: { turn_id: 'B', status: 'complete', text: 'Hello', unsaved: 'disk', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.running).toBe(false);
        expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'Hello' }]);
        return;
      }

      const nextTurnId = variant === 'a-continuation-after-active-a' ? 'A' : 'B';
      emitCanonical(socket(), {
        type: 'message.delta',
        session_id: 'live-s1',
        execution_generation: 4,
        ...(withCursor ? { replay_epoch: 'ep', seq: 11 } : {}),
        payload: { turn_id: nextTurnId, segment: 0, offset: 5, text: ' world', execution_generation: 4 },
      });
      await frames();
      expect(snap().sessions.s1.streaming).toBe('Hello world');

      if (variant === 'b-continuation-after-active-a') {
        expect(currentMarks().get('live-s1:tA:start')).toBe('neutral');
        expect(snap().sessions.s1.turnMarker).toBeDefined();
        expect(snap().sessions.s1.turnMarker).not.toBe(markerBefore);
        emitCanonical(socket(), { type: 'message.delta', session_id: 'live-s1', execution_generation: 4, replay_epoch: 'ep', seq: 12, payload: { turn_id: 'B', segment: 0, offset: 0, text: 'Hello world', execution_generation: 4 } });
        await frames();
        expect(snap().sessions.s1.streaming).toBe('Hello world');
      } else if (variant === 'a-continuation-after-active-a') {
        expect(currentMarks().get('live-s1:tA:start')).toBe('running');
      }

      emitCanonical(socket(), {
        type: 'message.complete',
        session_id: 'live-s1',
        execution_generation: 4,
        ...(withCursor ? { replay_epoch: 'ep', seq: variant === 'b-continuation-after-active-a' ? 13 : 12 } : {}),
        payload: { turn_id: nextTurnId, status: 'complete', text: 'Hello world', unsaved: 'disk', execution_generation: 4 },
      });
      await frames();
      expect(snap().sessions.s1.running).toBe(false);
      expect(snap().sessions.s1.messages).toEqual([{ role: 'assistant', text: 'Hello world' }]);
    },
  );

  it('손상된 jobs가 담긴 승인 요청은 canonical과 server-request 모두 허용을 차단하고 거부만 보낸다', async () => {
    FakeSocket.handlers['runtime.describe'] = () => ({ ok: true });
    FakeSocket.handlers['prompt.respond'] = () => ({ resolved: true });
    FakeSocket.handlers['session.resume'] = params => ({
      session_id: 'live-s1',
      stored_session_id: params.session_id,
      messages: [],
      info: {},
      running: false,
      execution_generation: 4,
      replay_epoch: 'ep',
      last_sequence: 1,
    });
    const { registry, snap } = await setupCanonicalWithClient();
    emitReady(socket());
    await vi.waitFor(() => expect(snap().auth.phase).toBe('준비'));
    await registry.open('s1');

    const malformedJobs = [{ index: 0, name: 'broken' }];
    emitCanonical(socket(), {
      type: 'approval.request',
      session_id: 'live-s1',
      execution_generation: 4,
      replay_epoch: 'ep',
      seq: 2,
      payload: {
        prompt_id: 'ap-bad',
        execution_generation: 4,
        approval_kind: 'schedule',
        command: '',
        jobs: malformedJobs,
        choices: ['once', 'deny'],
      },
    });
    await frames();
    await expect(registry.respondApproval('canonical:approval:ap-bad', 'once')).rejects.toThrow('거부만 할 수 있어요');
    await registry.respondApproval('canonical:approval:ap-bad', 'deny');
    expect(callsOf('approval.respond').at(-1)?.params).toMatchObject({
      prompt_id: 'ap-bad',
      choice: 'deny',
    });

    socket().serverFrame({
      id: 'sr-bad',
      method: 'approval',
      params: {
        session_id: 'live-s1',
        request_id: 'sr-bad',
        kind: 'schedule',
        command: '',
        jobs: malformedJobs,
        choices: ['once', 'deny'],
      },
    });
    await frames();
    await expect(registry.respondApproval('sr-bad', 'once')).rejects.toThrow('거부만 할 수 있어요');
    await registry.respondApproval('sr-bad', 'deny');
    expect(FakeSocket.replies.find(msg => msg.id === 'sr-bad')?.result).toEqual({
      choice: 'deny',
      all: false,
    });
  });
});
