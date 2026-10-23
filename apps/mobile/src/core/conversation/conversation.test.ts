import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JsonRpcGatewayClient } from '../../../../../vendor/hermes-shared/src/json-rpc-gateway';
import type { AuthOwner } from '../auth/auth-owner';
import { ConnectionOwner } from '../connection/connection-owner';
import { Conversation, type ConversationDeps, type ConversationView, initialView } from './conversation';

const store = vi.hoisted(() => new Map<string, string>());
const failure = vi.hoisted(() => ({ deleteKey: '' }));

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  getItemAsync: async (key: string) => store.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { store.set(key, value); },
  deleteItemAsync: async (key: string) => {
    // One-shot injected failure: cleared before throwing so later cleanup can delete normally.
    if (failure.deleteKey === key) { failure.deleteKey = ''; throw new Error('keychain busy'); }
    store.delete(key);
  },
}));
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  getRandomBytesAsync: async (length: number) => new Uint8Array(length).fill(7),
  randomUUID: () => 'state-part',
  digestStringAsync: async () => 'chal+lenge/==',
}));
vi.mock('expo-modules-core', () => ({ requireOptionalNativeModule: () => null }));
vi.mock('expo-web-browser', () => ({ openBrowserAsync: async () => ({ type: 'dismiss' }) }));

const BASE = 'https://example.test';
const SELECTION = 'kawaii-hermes-probe-session';

type Handler = (params: Record<string, unknown>) => unknown;

/** Gateway stand-in: answers each request with a handler result, or an error frame if the handler throws. */
class FakeSocket extends EventTarget {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  static calls: { method: string; params: Record<string, unknown> }[] = [];
  static handlers: Record<string, Handler> = {};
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
    FakeSocket.calls.push({ method: frame.method, params: frame.params });
    queueMicrotask(() => this.reply(frame.id, frame.method, frame.params));
  }

  private reply(id: string, method: string, params: Record<string, unknown>) {
    if (this.readyState !== 1) return;
    const handler = FakeSocket.handlers[method] ?? defaults[method] ?? (() => ({}));
    try {
      const result = handler(params);
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', id, result }) }));
    } catch {
      this.dispatchEvent(new MessageEvent('message', {
        data: JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'fake failure' } }),
      }));
    }
  }

  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }

  /** The server drops the connection. */
  serverClose() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}

const defaults: Record<string, Handler> = {
  'client.capabilities': () => ({ declines_not_shown: true }),
  'session.create': () => ({ session_id: 'live-1', stored_session_id: 'stored-1', messages: [], info: {}, message_count: 0 }),
  'session.resume': () => ({ session_id: 'live-2', stored_session_id: 'stored-1', messages: [], info: {}, running: false }),
  'session.history': () => ({ count: 0, messages: [] }),
  'prompt.submit': () => ({ status: 'streaming' }),
};

/** Fake official-auth surface: the connection owner mints tickets from it; setState drives its state listeners. */
function fakeAuth() {
  const listeners = new Set<(state: string) => void>();
  return {
    baseUrl: BASE,
    loadSaved: vi.fn(async () => true),
    login: vi.fn(async () => undefined),
    request: vi.fn(async () => ({})),
    mintTicket: vi.fn(async () => 'ticket'),
    onState: vi.fn((listener: (state: string) => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }),
    setState: (state: string) => { for (const listener of listeners) listener(state); },
    logout: vi.fn(async () => undefined),
    cancelLogin: vi.fn(),
  };
}

/** A promise the test resolves on its own schedule. */
function release() {
  let open!: () => void;
  const wait = new Promise<undefined>(resolve => { open = () => resolve(undefined); });
  return { wait, open };
}

const callsOf = (method: string) => FakeSocket.calls.filter(call => call.method === method);

let current: Conversation | undefined;

/** A conversation over the real connection owner (fake socket) and a fake auth. */
function makeConversation(auth = fakeAuth()) {
  let view: ConversationView = initialView;
  const deps: ConversationDeps = {
    auth: () => auth as unknown as AuthOwner,
    link: owner => new ConnectionOwner(owner),
  };
  const conversation = new Conversation(next => { view = next; }, deps);
  current = conversation;
  return { conversation, auth, view: () => view };
}

beforeEach(() => {
  store.clear();
  failure.deleteKey = '';
  FakeSocket.instances = [];
  FakeSocket.calls = [];
  FakeSocket.handlers = {};
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.spyOn(JsonRpcGatewayClient.prototype, 'request');
});

afterEach(async () => {
  await current?.logout();
  current = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Conversation', () => {
  it('저장 선택은 stored id로 resume하고 history는 돌려받은 runtime id로 읽으며, 재연결 뒤에도 prompt.submit을 재전송하지 않는다', async () => {
    store.set(SELECTION, JSON.stringify({ baseUrl: BASE, profile: '', storedId: 'stored-1' }));
    const { conversation, view } = makeConversation();

    await conversation.signIn(BASE, '', true);
    await vi.waitFor(() => expect(view().phase).toBe('준비'));
    expect(callsOf('session.resume')[0]?.params.session_id).toBe('stored-1');

    await conversation.send('synthetic request');
    expect(callsOf('session.history').at(-1)?.params.session_id).toBe('live-2');
    expect(callsOf('prompt.submit')).toHaveLength(1);

    FakeSocket.instances.at(-1)?.serverClose();
    await vi.waitFor(() => expect(callsOf('session.resume')).toHaveLength(2));
    await vi.waitFor(() => expect(view().phase).toBe('준비'));
    expect(callsOf('prompt.submit')).toHaveLength(1);
  });

  it.each([
    ['다른 서버 주소', { baseUrl: 'https://other.test', profile: '' }, ''],
    ['다른 profile', { baseUrl: BASE, profile: 'other' }, 'selected'],
  ])('%s로 저장된 선택은 resume하지 않는다', async (_label, saved, profile) => {
    store.set(SELECTION, JSON.stringify({ ...saved, storedId: 'private-other' }));
    const { conversation, view } = makeConversation();

    await conversation.signIn(BASE, profile, true);
    await vi.waitFor(() => expect(view().phase).toBe('준비'));
    expect(callsOf('session.resume')).toHaveLength(0);
  });

  it('prompt.submit은 1,800,000ms ACK timeout으로 보낸다', async () => {
    store.set(SELECTION, JSON.stringify({ baseUrl: BASE, profile: '', storedId: 'stored-1' }));
    const { conversation, view } = makeConversation();

    await conversation.signIn(BASE, '', true);
    await vi.waitFor(() => expect(view().phase).toBe('준비'));
    await conversation.send('timeout check');

    expect(JsonRpcGatewayClient.prototype.request).toHaveBeenCalledWith(
      'prompt.submit',
      expect.objectContaining({ session_id: 'live-2', text: 'timeout check' }),
      1_800_000,
    );
  });

  it('prompt.submit ACK가 실패하면 running을 끄고 확인 안내를 남기며 재전송하지 않는다', async () => {
    store.set(SELECTION, JSON.stringify({ baseUrl: BASE, profile: '', storedId: 'stored-1' }));
    FakeSocket.handlers['prompt.submit'] = () => { throw new Error('lost ack'); };
    const { conversation, view } = makeConversation();

    await conversation.signIn(BASE, '', true);
    await vi.waitFor(() => expect(view().phase).toBe('준비'));
    await expect(conversation.send('lost ack')).rejects.toThrow('전송 결과 미확인');

    expect(view().running).toBe(false);
    expect(view().notice).toContain('전송 결과를 확인하지 못했어');
    expect(callsOf('prompt.submit')).toHaveLength(1);
  });

  it('연결이 reconnecting이면 send는 아무것도 보내지 않는다', async () => {
    store.set(SELECTION, JSON.stringify({ baseUrl: BASE, profile: '', storedId: 'stored-1' }));
    const { conversation, view } = makeConversation();

    await conversation.signIn(BASE, '', true);
    await vi.waitFor(() => expect(view().phase).toBe('준비'));
    // Closing synchronously keeps the link in 'reconnecting' until the redial timer can run.
    FakeSocket.instances.at(-1)?.serverClose();
    expect(view().connection).toBe('reconnecting');

    await conversation.send('while reconnecting');
    expect(callsOf('prompt.submit')).toHaveLength(0);
    expect(view().running).toBe(false);
  });

  it('foreground는 이미 open이면 ticket을 다시 발급하지 않는다', async () => {
    store.set(SELECTION, JSON.stringify({ baseUrl: BASE, profile: '', storedId: 'stored-1' }));
    const { conversation, auth, view } = makeConversation();

    await conversation.signIn(BASE, '', true);
    await vi.waitFor(() => expect(view().phase).toBe('준비'));
    expect(view().connection).toBe('open');
    expect(auth.mintTicket).toHaveBeenCalledTimes(1);

    await conversation.foreground();
    expect(auth.mintTicket).toHaveBeenCalledTimes(1);
  });

  it('Y03-a: auth가 signing-in이면 signingIn이 true이고, 그때 suspend해도 phase와 background 통계는 바뀌지 않는다', async () => {
    const { conversation, auth, view } = makeConversation();
    const login = release();
    auth.login.mockImplementationOnce(() => login.wait);

    const signing = conversation.signIn(BASE, '', false);
    await vi.waitFor(() => expect(auth.login).toHaveBeenCalledTimes(1));
    auth.setState('signing-in');
    expect(view().signingIn).toBe(true);

    conversation.suspend();
    expect(view().phase).toBe('공식 브라우저 로그인');
    expect(view().stats.background).toBe(0);

    login.open();
    await signing;
  });

  it('Y03-b: signIn 중 suspend하면 로그인이 끝나도 link를 시작하지 않고, foreground가 연결한다', async () => {
    const { conversation, auth, view } = makeConversation();
    const login = release();
    auth.login.mockImplementationOnce(() => login.wait);

    const signing = conversation.signIn(BASE, '', false);
    await vi.waitFor(() => expect(auth.login).toHaveBeenCalledTimes(1));
    conversation.suspend();
    login.open();
    await signing;
    expect(auth.mintTicket).not.toHaveBeenCalled();
    expect(FakeSocket.instances).toHaveLength(0);

    await conversation.foreground();
    await vi.waitFor(() => expect(view().connection).toBe('open'));
    expect(auth.mintTicket).toHaveBeenCalledTimes(1);
  });

  it('Y10: 첫 dial이 실패해도 signIn은 resolve되고 link는 재연결 상태를 보여준다', async () => {
    const auth = fakeAuth();
    auth.mintTicket.mockRejectedValueOnce(new Error('ticket 실패'));
    const { conversation, view } = makeConversation(auth);

    await expect(conversation.signIn(BASE, '', false)).resolves.toBeUndefined();
    expect(auth.mintTicket).toHaveBeenCalledTimes(1);
    expect(view().authenticated).toBe(true);
    expect(view().connection).toBe('reconnecting');
  });

  it('Y11: 복원 실패 상태에서도 createSession이 새 세션을 만들고 phase가 준비가 된다', async () => {
    store.set(SELECTION, JSON.stringify({ baseUrl: BASE, profile: '', storedId: 'stored-1' }));
    FakeSocket.handlers['session.resume'] = () => { throw new Error('session gone'); };
    const { conversation, view } = makeConversation();

    await conversation.signIn(BASE, '', true);
    await vi.waitFor(() => expect(view().phase).toBe('복원 실패'));
    await conversation.createSession();

    expect(callsOf('session.create')).toHaveLength(1);
    expect(view().phase).toBe('준비');
    expect(view().session).toBe(true);
  });

  it('Y12: prompt 전송은 됐지만 이력 조회가 실패하면 "전송은 됐지만" 안내를 남기고 send는 resolve된다', async () => {
    store.set(SELECTION, JSON.stringify({ baseUrl: BASE, profile: '', storedId: 'stored-1' }));
    let historyReads = 0;
    FakeSocket.handlers['session.history'] = () => {
      historyReads++;
      // The first read is the restore; only the read after the submit fails.
      if (historyReads > 1) throw new Error('history down');
      return { count: 0, messages: [] };
    };
    const { conversation, view } = makeConversation();

    await conversation.signIn(BASE, '', true);
    await vi.waitFor(() => expect(view().phase).toBe('준비'));
    await expect(conversation.send('visible turn')).resolves.toBeUndefined();

    expect(view().notice.startsWith('전송은 됐지만')).toBe(true);
    expect(view().notice).not.toContain('전송 결과를 확인하지 못했어');
    expect(callsOf('prompt.submit')).toHaveLength(1);
  });

  it('로그아웃 중 auth 자격 삭제가 실패하면 reject하고, 로그아웃 성공 안내 대신 재시도 안내와 signed-out view를 남긴다', async () => {
    store.set(SELECTION, JSON.stringify({ baseUrl: BASE, profile: '', storedId: 'stored-1' }));
    const { conversation, auth, view } = makeConversation();

    await conversation.signIn(BASE, '', true);
    await vi.waitFor(() => expect(view().phase).toBe('준비'));
    expect(view().authenticated).toBe(true);

    auth.logout.mockRejectedValueOnce(new Error('keychain busy'));
    await expect(conversation.logout()).rejects.toThrow('keychain busy');

    expect(view().authenticated).toBe(false);
    expect(view().notice.startsWith('저장된 로그인을 지우지 못했어')).toBe(true);
    expect(view().notice).not.toContain('지웠어. 서버 자격');
  });

  it('로그아웃 중 선택 대화 키 삭제가 실패하면 auth 로그아웃은 끝나도 reject하고, 성공 안내 대신 재시도 안내와 signed-out view를 남긴다', async () => {
    store.set(SELECTION, JSON.stringify({ baseUrl: BASE, profile: '', storedId: 'stored-1' }));
    const { conversation, auth, view } = makeConversation();

    await conversation.signIn(BASE, '', true);
    await vi.waitFor(() => expect(view().phase).toBe('준비'));
    expect(view().authenticated).toBe(true);

    failure.deleteKey = SELECTION;
    await expect(conversation.logout()).rejects.toThrow('keychain busy');

    expect(auth.logout).toHaveBeenCalledTimes(1);
    expect(view().authenticated).toBe(false);
    expect(view().notice.startsWith('저장된 로그인을 지우지 못했어')).toBe(true);
    expect(view().notice).not.toContain('지웠어. 서버 자격');
  });
});
