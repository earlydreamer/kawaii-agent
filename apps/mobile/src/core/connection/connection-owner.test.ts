import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WS_CLOSE_GATEWAY_UNAVAILABLE } from '../../../../../vendor/hermes-shared/src/gateway-failure';
import { reconnectBackoffDelayMs } from '../../../../../vendor/hermes-shared/src/reconnect-backoff';
import { GatewayReauthRequiredError } from '../../../../../vendor/hermes-shared/src/websocket-url';
import { ConnectionOwner, type LinkState } from './connection-owner';

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

/** Scriptable WebSocket: the test decides when open, close and error happen. */
class FakeSocket extends EventTarget {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  /** When true, every new socket fails before it opens. */
  static autoFail = false;
  readyState = 0;
  readonly sent: Record<string, unknown>[] = [];

  constructor(readonly url: string, readonly protocols: string[]) {
    super();
    FakeSocket.instances.push(this);
    if (FakeSocket.autoFail) queueMicrotask(() => this.fail());
  }

  send(raw: string) {
    this.sent.push(JSON.parse(raw) as Record<string, unknown>);
  }

  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }

  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }

  fail() {
    this.dispatchEvent(new Event('error'));
  }

  /** The server closes an open connection. */
  serverClose(code = 1000, reason = '') {
    this.readyState = 3;
    const event = Object.assign(new Event('close'), { code, reason });
    this.dispatchEvent(event);
  }

  serverFrame(frame: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }));
  }
}

const makeSource = () => {
  let minted = 0;
  return { baseUrl: 'https://example.test', mintTicket: vi.fn(async () => `t-${++minted}`) };
};

/** Lets pending microtasks (ticket mint, socket creation) run under fake timers. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  FakeSocket.instances = [];
  FakeSocket.autoFail = false;
  vi.stubGlobal('WebSocket', FakeSocket);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ConnectionOwner', () => {
  it('start는 ticket을 한 번 발급하고 subprotocol로 실어 query 없는 wss 주소에 연결한다', async () => {
    const source = makeSource();
    const owner = new ConnectionOwner(source);

    const started = owner.start();
    await settle();

    expect(FakeSocket.instances).toHaveLength(1);
    const [socket] = FakeSocket.instances;
    expect(socket.url).toBe('wss://example.test/api/ws');
    expect(socket.protocols).toContain('hermes-gateway-ticket.t-1');
    socket.open();
    await started;
    expect(source.mintTicket).toHaveBeenCalledTimes(1);
    expect(owner.state).toBe('open');
    owner.stop();
  });

  it('열린 뒤 서버가 끊으면 reconnecting을 알리고 공식 backoff 지연 뒤 새 ticket으로 다시 연결한다', async () => {
    const source = makeSource();
    const owner = new ConnectionOwner(source);
    const links: LinkState[] = [];
    owner.onState(link => links.push(link));

    const started = owner.start();
    await settle();
    FakeSocket.instances[0].open();
    await started;

    FakeSocket.instances[0].serverClose();
    expect(owner.state).toBe('reconnecting');
    expect(links.at(-1)).toBe('reconnecting');

    const delay = reconnectBackoffDelayMs(0);
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(FakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await settle();

    expect(FakeSocket.instances).toHaveLength(2);
    expect(FakeSocket.instances[1].protocols).toContain('hermes-gateway-ticket.t-2');
    FakeSocket.instances[1].open();
    await settle();
    expect(owner.state).toBe('open');
    owner.stop();
  });

  it('stop 뒤의 close에는 재연결하지 않는다', async () => {
    const owner = new ConnectionOwner(makeSource());

    const started = owner.start();
    await settle();
    FakeSocket.instances[0].open();
    await started;

    owner.stop();
    expect(owner.state).toBe('idle');
    FakeSocket.instances[0].serverClose();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(FakeSocket.instances).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('연결 실패 한 번에 재시도 예약은 하나만 남는다', async () => {
    const owner = new ConnectionOwner(makeSource());

    const first = owner.start().catch((reason: unknown) => reason);
    await settle();
    FakeSocket.instances[0].fail();
    await settle();

    expect(await first).toBeInstanceOf(Error);
    expect(owner.state).toBe('reconnecting');
    expect(vi.getTimerCount()).toBe(1);
    owner.stop();
  });

  it('mintTicket이 GatewayReauthRequiredError를 던지면 재연결을 멈추고 reauth-required를 알린다', async () => {
    const source = {
      baseUrl: 'https://example.test',
      mintTicket: vi.fn(async (): Promise<string> => { throw new GatewayReauthRequiredError('로그인이 만료됐어.'); }),
    };
    const owner = new ConnectionOwner(source);
    const links: LinkState[] = [];
    owner.onState(link => links.push(link));

    const first = owner.start().catch((reason: unknown) => reason);
    await settle();

    expect(await first).toBeInstanceOf(GatewayReauthRequiredError);
    expect(owner.state).toBe('reauth-required');
    expect(links.at(-1)).toBe('reauth-required');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(source.mintTicket).toHaveBeenCalledTimes(1);
    expect(FakeSocket.instances).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('5초 넘게 열려 있던 연결이 끊기면 실패 시도 횟수를 0부터 다시 센다', async () => {
    const owner = new ConnectionOwner(makeSource());

    const first = owner.start().catch((reason: unknown) => reason);
    await settle();
    FakeSocket.instances[0].fail();
    await settle();
    await vi.advanceTimersByTimeAsync(reconnectBackoffDelayMs(0));
    await settle();
    FakeSocket.instances[1].fail();
    await settle();
    await vi.advanceTimersByTimeAsync(reconnectBackoffDelayMs(1));
    await settle();
    expect(FakeSocket.instances).toHaveLength(3);

    FakeSocket.instances[2].open();
    await settle();
    await vi.advanceTimersByTimeAsync(5_000);
    FakeSocket.instances[2].serverClose();

    // Without the reset the next delay would be the attempt-2 ceiling, not attempt 0.
    await vi.advanceTimersByTimeAsync(reconnectBackoffDelayMs(0) - 1);
    expect(FakeSocket.instances).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(FakeSocket.instances).toHaveLength(4);
    expect(await first).toBeInstanceOf(Error);
    owner.stop();
  });

  it('실패가 5분 넘게 이어지면 reconnecting 알림의 warning이 true가 된다', async () => {
    FakeSocket.autoFail = true;
    const owner = new ConnectionOwner(makeSource());
    const started = Date.now();
    const warnings: { warning: boolean; at: number }[] = [];
    owner.onState((link, warning) => {
      if (link === 'reconnecting') warnings.push({ warning, at: Date.now() - started });
    });

    const first = owner.start().catch((reason: unknown) => reason);
    while (!warnings.some(entry => entry.warning) && Date.now() - started < 400_000) {
      await vi.advanceTimersByTimeAsync(1_000);
    }

    const firstWarning = warnings.find(entry => entry.warning);
    expect(firstWarning).toBeDefined();
    expect(firstWarning!.at).toBeGreaterThanOrEqual(300_000);
    expect(warnings.filter(entry => !entry.warning).every(entry => entry.at < 300_000)).toBe(true);
    expect(await first).toBeInstanceOf(Error);
    owner.stop();
  });

  /** Opens a link whose server advertised declines_not_shown, so window-owned requests can get the NOT_SHOWN decline. */
  async function openDecliningLink() {
    const owner = new ConnectionOwner(makeSource());

    const started = owner.start();
    await settle();
    const socket = FakeSocket.instances[0];
    socket.open();
    await started;

    socket.serverFrame({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: {} } });
    await settle();
    const capabilities = socket.sent.find(frame => frame.method === 'client.capabilities');
    expect(capabilities).toBeDefined();
    socket.serverFrame({ jsonrpc: '2.0', id: capabilities?.id, result: { declines_not_shown: true } });
    await settle();
    return { owner, socket };
  }

  it('window-owned server request(preview.read)는 NOT_SHOWN decline으로 4404 frame을 받고 unhandledRequests가 1 늘어난다', async () => {
    const { owner, socket } = await openDecliningLink();

    socket.serverFrame({ jsonrpc: '2.0', id: 'srv-preview-1', method: 'preview.read', params: { session_id: 's1' } });

    expect(owner.unhandledRequests).toBe(1);
    expect(socket.sent.at(-1)).toMatchObject({ id: 'srv-preview-1', error: { code: 4404 } });
    owner.stop();
  });

  it('window-owned server request(preview.tab)도 NOT_SHOWN decline으로 4404 frame을 받고 unhandledRequests가 1 늘어난다', async () => {
    const { owner, socket } = await openDecliningLink();

    socket.serverFrame({ jsonrpc: '2.0', id: 'srv-preview-tab-1', method: 'preview.tab', params: { session_id: 's1' } });

    expect(owner.unhandledRequests).toBe(1);
    expect(socket.sent.at(-1)).toMatchObject({ id: 'srv-preview-tab-1', error: { code: 4404 } });
    owner.stop();
  });

  it('공유 server request(approval.request)는 decline하지 않고 공식 -32601 frame으로 넘기며 unhandledRequests가 1 늘어난다', async () => {
    const { owner, socket } = await openDecliningLink();

    socket.serverFrame({ jsonrpc: '2.0', id: 'srv-approval-1', method: 'approval.request', params: { session_id: 's1' } });

    expect(owner.unhandledRequests).toBe(1);
    expect(socket.sent.at(-1)).toMatchObject({ id: 'srv-approval-1', error: { code: -32601 } });
    owner.stop();
  });

  it('요청 처리기가 true를 돌려주면 -32601을 보내지 않고 unhandledRequests도 늘지 않는다', async () => {
    const { owner, socket } = await openDecliningLink();
    const seen: string[] = [];
    owner.setRequestHandler(request => { seen.push(request.method); return true; });

    socket.serverFrame({ jsonrpc: '2.0', id: 'srv-approval-2', method: 'approval', params: { session_id: 's1' } });

    expect(seen).toEqual(['approval']);
    expect(owner.unhandledRequests).toBe(0);
    expect(socket.sent.find(frame => frame.id === 'srv-approval-2')).toBeUndefined();
    owner.stop();
  });

  it('요청 처리기가 false를 돌려주면 공식 -32601로 두고 unhandledRequests가 늘며, window-owned는 처리기를 거치지 않는다', async () => {
    const { owner, socket } = await openDecliningLink();
    const seen: string[] = [];
    owner.setRequestHandler(request => { seen.push(request.method); return false; });

    socket.serverFrame({ jsonrpc: '2.0', id: 'srv-sudo-1', method: 'sudo', params: { session_id: 's1' } });
    socket.serverFrame({ jsonrpc: '2.0', id: 'srv-preview-2', method: 'preview.read', params: { session_id: 's1' } });

    expect(seen).toEqual(['sudo']);
    expect(owner.unhandledRequests).toBe(2);
    expect(socket.sent.find(frame => frame.id === 'srv-sudo-1')).toMatchObject({ error: { code: -32601 } });
    expect(socket.sent.find(frame => frame.id === 'srv-preview-2')).toMatchObject({ error: { code: 4404 } });
    owner.stop();
  });

  it('Y05-a:5초 안에 반복해서 끊기면 실패 기준 시각이 초기화되지 않아 5분 뒤 reconnecting warning이 true가 된다', async () => {
    const owner = new ConnectionOwner(makeSource());
    const warnings: { warning: boolean; at: number }[] = [];
    const started = Date.now();
    owner.onState((link, warning) => {
      if (link === 'reconnecting') warnings.push({ warning, at: Date.now() - started });
    });

    void owner.start().catch((reason: unknown) => reason);
    await settle();
    // Each link opens and drops well before the 5 s stable-open mark, so the failure clock must keep running.
    while (!warnings.some(entry => entry.warning) && Date.now() - started < 400_000) {
      const socket = FakeSocket.instances.at(-1)!;
      socket.open();
      await vi.advanceTimersByTimeAsync(1_000);
      socket.serverClose();
      const count = FakeSocket.instances.length;
      while (FakeSocket.instances.length === count && Date.now() - started < 400_000) {
        await vi.advanceTimersByTimeAsync(1_000);
      }
      if (FakeSocket.instances.length === count) break;
      await settle();
    }

    expect(warnings.at(-1)?.warning).toBe(true);
    expect(warnings.at(-1)!.at).toBeGreaterThanOrEqual(300_000);
    expect(warnings.slice(0, -1).every(entry => !entry.warning)).toBe(true);
    owner.stop();
  });

  it('Y05-b: 실패가 이어지는 중 start를 다시 부르면 warning이 false로 돌아가고 재연결 지연도 처음 단계부터 센다', async () => {
    FakeSocket.autoFail = true;
    const owner = new ConnectionOwner(makeSource());
    const seen: { link: LinkState; warning: boolean }[] = [];
    owner.onState((link, warning) => { seen.push({ link, warning }); });

    void owner.start().catch((reason: unknown) => reason);
    const started = Date.now();
    while (!seen.some(entry => entry.warning) && Date.now() - started < 400_000) {
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(seen.some(entry => entry.warning)).toBe(true);

    const before = FakeSocket.instances.length;
    void owner.start().catch((reason: unknown) => reason);
    await settle();
    expect(seen.at(-1)?.warning).toBe(false);
    // The restarted ladder dials at once, then waits the first-step delay before the next dial.
    expect(FakeSocket.instances).toHaveLength(before + 1);
    await vi.advanceTimersByTimeAsync(reconnectBackoffDelayMs(0) - 1);
    expect(FakeSocket.instances).toHaveLength(before + 1);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(FakeSocket.instances).toHaveLength(before + 2);
    owner.stop();
  });

  it('device.* 요청은 requestHandler 호출 전에 공식 4404(DEVICE_NOT_THIS)로 거절한다', async () => {
    const { owner, socket } = await openDecliningLink();
    const handler = vi.fn(() => true);
    owner.setRequestHandler(handler);

    socket.serverFrame({ jsonrpc: '2.0', id: 'srv-device-1', method: 'device.exec', params: { session_id: 's1' } });

    expect(handler).not.toHaveBeenCalled();
    expect(socket.sent.find(frame => frame.id === 'srv-device-1')).toMatchObject({ error: { code: 4404 } });
    owner.stop();
  });

  it('plugin.request 요청은 미지원 기본값(-32601)으로 거절하고 unhandledRequests가 늘어난다', async () => {
    const { owner, socket } = await openDecliningLink();
    const seen: string[] = [];
    owner.setRequestHandler(request => { seen.push(request.method); return false; });

    socket.serverFrame({ jsonrpc: '2.0', id: 'srv-plugin-1', method: 'plugin.request', params: { session_id: 's1' } });

    expect(seen).toEqual(['plugin.request']);
    expect(owner.unhandledRequests).toBe(1);
    expect(socket.sent.find(frame => frame.id === 'srv-plugin-1')).toMatchObject({ error: { code: -32601 } });
    owner.stop();
  });

  it('gateway.ready가 resumed_handshake를 광고하면 client.hello를 보내고 구버전 서버는 client.capabilities를 유지한다', async () => {
    const legacy = await openDecliningLink();
    expect(legacy.socket.sent.some(frame => frame.method === 'client.hello')).toBe(false);
    legacy.owner.stop();

    const owner = new ConnectionOwner(makeSource());
    const started = owner.start();
    await settle();
    const socket = FakeSocket.instances.at(-1)!;
    socket.open();
    await started;

    socket.serverFrame({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { heartbeat: false, resumed_handshake: true } } });
    await settle();
    const hello = socket.sent.find(frame => frame.method === 'client.hello');
    expect(hello).toBeDefined();
    socket.serverFrame({ jsonrpc: '2.0', id: hello?.id, result: { declines_not_shown: true, per_session_replay: [] } });
    await settle();
    expect(socket.sent.some(frame => frame.method === 'client.capabilities')).toBe(false);
    owner.stop();
  });

  it('setWorkingSessionCount가 1이면 stall probe 1차 실패를 유예하고 0이면 즉시 연결을 닫는다', async () => {
    const runProbeScenario = async (working: number) => {
      const owner = new ConnectionOwner(makeSource());
      owner.setWorkingSessionCount(() => working);
      const started = owner.start();
      await settle();
      const socket = FakeSocket.instances.at(-1)!;
      socket.open();
      await started;

      socket.serverFrame({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { heartbeat: true } } });
      await settle();
      const cap = socket.sent.find(frame => frame.method === 'client.capabilities');
      socket.serverFrame({ jsonrpc: '2.0', id: cap?.id, result: { declines_not_shown: true } });
      await settle();

      const stallProbes = () => socket.sent.filter(frame => frame.method === 'gateway.ping' && !String(frame.id).startsWith('heartbeat-')).length;
      const pending = owner.client.request('prompt.submit', { session_id: 's1', text: 'wait' }).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(15_000);
      await vi.advanceTimersByTimeAsync(15_000);
      const probesAtFirstAttempt = stallProbes();
      expect(probesAtFirstAttempt).toBe(1);

      await vi.advanceTimersByTimeAsync(5_000);
      const stateAfterFirstFailure = owner.state;
      const readyAfterFirstFailure = socket.readyState;

      let stateAfterSecondFailure = stateAfterFirstFailure;
      let probesAtSecondAttempt = probesAtFirstAttempt;
      if (working > 0) {
        await vi.advanceTimersByTimeAsync(3_000);
        probesAtSecondAttempt = stallProbes();
        await vi.advanceTimersByTimeAsync(5_000);
        stateAfterSecondFailure = owner.state;
      }

      owner.stop();
      await pending;
      return { stateAfterFirstFailure, readyAfterFirstFailure, probesAtSecondAttempt, stateAfterSecondFailure };
    };

    const busy = await runProbeScenario(1);
    expect(busy.stateAfterFirstFailure).toBe('open');
    expect(busy.readyAfterFirstFailure).toBe(1);
    expect(busy.probesAtSecondAttempt).toBe(2);
    expect(busy.stateAfterSecondFailure).toBe('reconnecting');

    const idle = await runProbeScenario(0);
    expect(idle.stateAfterFirstFailure).toBe('reconnecting');
    expect(idle.readyAfterFirstFailure).toBe(3);
  });

  it('gateway.ready(session_authority:true) 전까지 waitForReady가 대기하고 수신 후 canonical과 runtime.describe를 시작한다', async () => {
    const owner = new ConnectionOwner(makeSource());
    const started = owner.start();
    await settle();
    const socket = FakeSocket.instances[0];
    socket.open();
    await started;

    let readyDone = false;
    const waiting = owner.waitForReady().then(() => { readyDone = true; });
    await settle();
    expect(readyDone).toBe(false);
    expect(owner.wireMode).toBe('legacy');

    socket.serverFrame({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { session_authority: true, change_events: true } } });
    await waiting;
    await settle();

    expect(owner.wireMode).toBe('canonical');
    expect(owner.changeEvents).toBe(true);
    const describe = socket.sent.find(frame => frame.method === 'runtime.describe');
    expect(describe).toBeDefined();
    socket.serverFrame({ jsonrpc: '2.0', id: describe?.id, result: { ok: true } });
    await settle();
    await expect(owner.ensureExplicitAttachments()).resolves.toBeUndefined();
    owner.stop();
  });

  it('ensureExplicitAttachments는 초기 협상 실패 시 1회 재시도하고 재실패 시 오류를 던진다', async () => {
    const owner = new ConnectionOwner(makeSource());
    const started = owner.start();
    await settle();
    const socket = FakeSocket.instances[0];
    socket.open();
    await started;

    socket.serverFrame({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { session_authority: true } } });
    await settle();
    const first = socket.sent.find(frame => frame.method === 'runtime.describe');
    expect(first).toBeDefined();
    socket.serverFrame({ jsonrpc: '2.0', id: first?.id, error: { code: -32000, message: 'boom' } });
    await settle();

    const retrying = owner.ensureExplicitAttachments();
    await settle();
    const second = socket.sent.filter(frame => frame.method === 'runtime.describe')[1];
    expect(second).toBeDefined();
    socket.serverFrame({ jsonrpc: '2.0', id: second?.id, error: { code: -32000, message: 'boom-again' } });
    await expect(retrying).rejects.toThrow('첨부 파일 전송을 위한 Gateway 협상에 실패했어요.');
    owner.stop();
  });

  it('gateway.ready 미수신 시 readyTimeoutMs(기본 15초) 경과 후 legacy로 풀지 않고 소켓을 닫아 reconnecting으로 전환한다', async () => {
    const owner = new ConnectionOwner(makeSource());
    const started = owner.start();
    await settle();
    const socket = FakeSocket.instances[0];
    socket.open();
    await started;

    let done = false;
    const waiting = owner.waitForReady().then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(done).toBe(false);
    expect(owner.state).toBe('open');
    expect(socket.readyState).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(done).toBe(true);
    expect(socket.readyState).toBe(3);
    expect(owner.state).toBe('reconnecting');
    owner.stop();
  });

  it('8초 지연된 gateway.ready(SessionRelay cold start)도 타임아웃 없이 canonical로 확정하고 중복 ready는 무시한다', async () => {
    const owner = new ConnectionOwner(makeSource());
    const started = owner.start();
    await settle();
    const socket = FakeSocket.instances[0];
    socket.open();
    await started;

    const waiting = owner.waitForReady();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(owner.state).toBe('open');

    socket.serverFrame({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { session_authority: true } } });
    await waiting;
    expect(owner.wireMode).toBe('canonical');

    socket.serverFrame({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { session_authority: false } } });
    await settle();
    expect(owner.wireMode).toBe('canonical');
    owner.stop();
  });

  it('stop 직후 start하면 이전 mintTicket의 늦은 완료와 실패가 새 세대를 덮어쓰지 않는다', async () => {
    let rejectFirst!: (error: unknown) => void;
    let resolveSecond!: (ticket: string) => void;
    let calls = 0;
    const source = {
      baseUrl: 'https://example.test',
      mintTicket: vi.fn(() => (++calls === 1
        ? new Promise<string>((_resolve, reject) => { rejectFirst = reject; })
        : new Promise<string>(resolve => { resolveSecond = resolve; }))),
    };
    const owner = new ConnectionOwner(source);
    const first = owner.start().catch((reason: unknown) => reason);
    owner.stop();
    const second = owner.start();

    rejectFirst(new GatewayReauthRequiredError('stale auth'));
    await settle();
    expect(owner.state).toBe('connecting');

    resolveSecond('fresh-ticket');
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);
    expect(FakeSocket.instances[0].protocols).toContain('hermes-gateway-ticket.fresh-ticket');
    FakeSocket.instances[0].open();
    expect(await first).toBeInstanceOf(GatewayReauthRequiredError);
    await second;
    expect(owner.state).toBe('open');
    owner.stop();
  });

  it('close 4513을 받으면 재연결 중 gatewayStarting이 true가 되고 ready 수신 후 해제된다', async () => {
    const owner = new ConnectionOwner(makeSource());
    const started = owner.start();
    await settle();
    FakeSocket.instances[0].open();
    await started;

    FakeSocket.instances[0].serverClose(WS_CLOSE_GATEWAY_UNAVAILABLE, 'starting');
    expect(owner.state).toBe('reconnecting');
    expect(owner.gatewayStarting).toBe(true);

    await vi.advanceTimersByTimeAsync(reconnectBackoffDelayMs(0));
    await settle();
    FakeSocket.instances[1].open();
    await settle();
    expect(owner.gatewayStarting).toBe(false);
    owner.stop();
  });
});
