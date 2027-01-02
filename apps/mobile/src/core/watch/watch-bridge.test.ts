import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RegistrySnapshot, RequestView, SessionRegistry } from '../sessions/session-registry';

const mocks = vi.hoisted(() => ({
  values: new Map<string, string>(), uuid: 0, failSettings: 0,
  service: { activateWatch: vi.fn(), deactivateWatch: vi.fn(), publishWatch: vi.fn() },
}));
vi.mock('expo-crypto', () => ({ randomUUID: () => `epoch-${++mocks.uuid}` }));
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (key: string) => mocks.values.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    if (key.startsWith('watch-') && mocks.failSettings-- > 0) throw new Error('쓰기 실패');
    mocks.values.set(key, value);
  },
  deleteItemAsync: async (key: string) => { mocks.values.delete(key); } }));
vi.mock('../notifications/secure-config', () => ({ scopeKey: async () => 'a'.repeat(64) }));
vi.mock('../notifications/native-service', () => ({ service: mocks.service }));
import { WatchBridge } from './watch-bridge';
import { parseWatchCommand, speechPayloadFits, watchState } from './projection';

const scope = { baseUrl: 'https://example.test', profile: 'default', owner: 'owner' };
const approval = (overrides: Partial<RequestView> = {}): RequestView => ({
  kind: 'approval', wireId: 'wire-1', requestId: 'request-1', runtimeSessionId: 'watch-runtime', storedId: 'watch',
  choices: ['once', 'deny'], questions: [], receivedAt: 1, generation: 1, seq: 1, stale: false, sending: false, ...overrides,
});
const snapshot = (): RegistrySnapshot => ({
  auth: { authenticated: true, phase: '준비', notice: '', signingIn: false }, connection: 'open', generation: 1, fileProfileRevision: 0, warning: false,
  focused: 'phone', activity: [], requests: [], sessions: {
    watch: { storedId: 'watch', runtimeId: 'watch-runtime', messages: [], streaming: '', running: false, uploading: false,
      uncertain: false, readOnly: false, failed: false, notice: '' },
    phone: { storedId: 'phone', runtimeId: 'phone-runtime', messages: [], streaming: '', running: true, uploading: false,
      uncertain: false, readOnly: false, failed: false, notice: '' },
  },
});

beforeEach(() => { mocks.values.clear(); mocks.uuid = 0; mocks.failSettings = 0; vi.clearAllMocks(); });

describe('워치 계약과 범위', () => {
  it('버전·고유 seq와 부작용 epoch가 없는 명령을 거절한다', () => {
    expect(parseWatchCommand('{"type":"send","text":"hi","seq":"1"}')).toBeUndefined();
    expect(parseWatchCommand('{"contractVersion":1,"type":"send","text":"hi","seq":"1"}')).toBeUndefined();
    expect(parseWatchCommand('{"contractVersion":1,"type":"requestState","seq":"1"}')).toMatchObject({ type: 'requestState' });
    expect(parseWatchCommand('{"contractVersion":1,"type":"interrupt","seq":"1","bridgeEpoch":"epoch"}')).toBeUndefined();
  });
  it('JSON의 UTF-8 크기로 워치 설정을 제한한다', () => {
    expect(speechPayloadFits('힌트', ['고유어'])).toBe(true);
    expect(speechPayloadFits('', Array(300).fill('한'.repeat(200)))).toBe(false);
  });
  it('다른 세션은 무대와 승인에 섞지 않고 현재 워치의 가장 오래된 승인만 보여 준다', async () => {
    const value = snapshot();
    value.requests = [approval({ wireId: 'phone-wire', requestId: 'phone-request', storedId: 'phone', runtimeSessionId: 'phone-runtime' }),
      approval({ stale: true }),
      approval({ wireId: 'batch-wire', requestId: 'batch-request', seq: 1, approvalKind: 'schedule', jobs: [{ index: 1, name: '아침 요약', summary: '매일' }] }),
      approval({ wireId: 'wire-2', requestId: 'request-2', seq: 2 }), approval({ wireId: 'wire-3', requestId: 'request-3', seq: 3 })];
    const result = watchState(value, 'watch', true, 'epoch');
    expect(result).toMatchObject({ face: 'AWAITING', approval: { requestId: 'request-2', choices: ['once', 'deny'] } });
    expect(JSON.stringify(result)).not.toContain('phone-request');
    expect(JSON.stringify(result)).not.toContain('batch-request');

    const batchOnly = snapshot();
    batchOnly.requests = [approval({ wireId: 'batch-only', requestId: 'batch-only-req', approvalKind: 'schedule', jobs: [{ index: 1, name: '아침 요약', summary: '매일' }] })];
    const batchResult = watchState(batchOnly, 'watch', true, 'epoch');
    expect(batchResult).toMatchObject({ face: 'AWAITING', status: '휴대폰에서 예약 확인' });
    expect(batchResult).not.toHaveProperty('approval');

    const singleSchedule = snapshot();
    singleSchedule.requests = [approval({ wireId: 'sched-single', requestId: 'sched-single-req', approvalKind: 'schedule', command: '<cronjob_manage> (schedule "아침")', description: '매일 아침 요약', choices: ['once', 'session', 'always', 'deny'] })];
    const singleResult = watchState(singleSchedule, 'watch', true, 'epoch');
    expect(singleResult.approval).toEqual({ requestId: 'sched-single-req', text: '매일 아침 요약', choices: ['once', 'deny'] });

    let bridgeSnap = singleSchedule;
    const bridgeRegistry = { notificationOwner: 'owner', createWatch: vi.fn(async () => 'watch'), retainWatch: vi.fn(async () => undefined),
      releaseWatch: vi.fn(), watchReady: () => true, respondApproval: vi.fn(async () => undefined),
      send: vi.fn(async () => 'sent'), interrupt: vi.fn(), reconnect: vi.fn() };
    const bridge = new WatchBridge(bridgeRegistry as unknown as SessionRegistry, () => bridgeSnap, () => true, vi.fn());
    await bridge.setScope(scope); await bridge.start(scope);
    await bridge.command(JSON.stringify({ contractVersion: 1, type: 'approve', seq: 's-always', bridgeEpoch: 'epoch-1', requestId: 'sched-single-req', choice: 'always' }));
    await bridge.command(JSON.stringify({ contractVersion: 1, type: 'approve', seq: 's-session', bridgeEpoch: 'epoch-1', requestId: 'sched-single-req', choice: 'session' }));
    expect(bridgeRegistry.respondApproval).not.toHaveBeenCalled();
    await bridge.command(JSON.stringify({ contractVersion: 1, type: 'approve', seq: 's-once', bridgeEpoch: 'epoch-1', requestId: 'sched-single-req', choice: 'once' }));
    expect(bridgeRegistry.respondApproval).toHaveBeenCalledWith('sched-single', 'once');
    bridge.stop(true);

    const spendSnap = snapshot();
    spendSnap.requests = [approval({ wireId: 'spend-wire', requestId: 'spend-req', approvalKind: 'spend', command: 'paid_video_placeholder', description: '5초 영상 생성 · 예상 $0.40', choices: ['once', 'session', 'always', 'deny'] })];
    const spendResult = watchState(spendSnap, 'watch', true, 'epoch');
    expect(spendResult.approval).toEqual({ requestId: 'spend-req', text: '5초 영상 생성 · 예상 $0.40', choices: ['once', 'deny'] });

    const spendFallbackSnap = snapshot();
    spendFallbackSnap.requests = [approval({ wireId: 'spend-fb-wire', requestId: 'spend-fallback-req', approvalKind: 'spend', command: 'paid_video_placeholder', description: undefined, choices: ['once', 'session', 'always', 'deny'] })];
    const spendFallbackResult = watchState(spendFallbackSnap, 'watch', true, 'epoch');
    expect(spendFallbackResult.approval).toEqual({ requestId: 'spend-fallback-req', text: '유료 작업 시작 확인', command: 'paid_video_placeholder', choices: ['once', 'deny'] });

    bridgeSnap = spendSnap;
    bridgeRegistry.respondApproval.mockClear();
    await bridge.setScope(scope); await bridge.start(scope);
    await bridge.command(JSON.stringify({ contractVersion: 1, type: 'approve', seq: 'sp-always', bridgeEpoch: 'epoch-2', requestId: 'spend-req', choice: 'always' }));
    await bridge.command(JSON.stringify({ contractVersion: 1, type: 'approve', seq: 'sp-session', bridgeEpoch: 'epoch-2', requestId: 'spend-req', choice: 'session' }));
    expect(bridgeRegistry.respondApproval).not.toHaveBeenCalled();
    await bridge.command(JSON.stringify({ contractVersion: 1, type: 'approve', seq: 'sp-once', bridgeEpoch: 'epoch-2', requestId: 'spend-req', choice: 'once' }));
    expect(bridgeRegistry.respondApproval).toHaveBeenCalledWith('spend-wire', 'once');
    bridge.stop(true);
  });
  it('대화의 출력 단계에 맞는 표정과 말풍선을 보여 준다', () => {
    const value = snapshot();
    value.sessions.watch = { ...value.sessions.watch, running: true, watchPhase: 'speaking', streaming: '워치 응답' };
    expect(watchState(value, 'watch', true, 'epoch')).toMatchObject({ face: 'SPEAKING', bubble: '워치 응답' });
    value.sessions.watch = { ...value.sessions.watch, watchPhase: 'tool-error', streaming: '' };
    expect(watchState(value, 'watch', true, 'epoch')).toMatchObject({ face: 'TOOL_ERROR' });
  });
  it('표시한 ID·연결 세대·선택지가 모두 같은 승인만 실제 wireId로 응답한다', async () => {
    let snap = snapshot(); snap.requests = [approval()];
    let enabled = true;
    const registry = { notificationOwner: 'owner', createWatch: vi.fn(async () => 'watch'), retainWatch: vi.fn(async () => undefined),
      releaseWatch: vi.fn(), watchReady: () => true, respondApproval: vi.fn(async () => undefined),
      send: vi.fn(async () => 'sent'), interrupt: vi.fn(), reconnect: vi.fn() };
    const bridge = new WatchBridge(registry as unknown as SessionRegistry, () => snap, () => enabled, vi.fn());
    await bridge.setScope(scope); await bridge.start(scope);
    const send = (patch: object) => bridge.command(JSON.stringify({ contractVersion: 1, type: 'approve', seq: 'seq', bridgeEpoch: 'epoch-1', ...patch }));
    await send({ requestId: 'other', choice: 'once' });
    await send({ requestId: 'request-1', choice: 'always' });
    expect(registry.respondApproval).not.toHaveBeenCalled();
    await send({ requestId: 'request-1', choice: 'once' });
    expect(registry.respondApproval).toHaveBeenCalledWith('wire-1', 'once');
    registry.respondApproval.mockClear();
    snap = { ...snap, requests: [] };
    await send({ requestId: 'request-1', choice: 'deny' });
    expect(registry.respondApproval).not.toHaveBeenCalled();
    enabled = false; bridge.stop(true);
  });
  it('초기 응답과 이후 변경에 같은 replyTo를 남기고 연결 세대가 바뀌면 비운다', async () => {
    let snap = snapshot();
    const registry = { notificationOwner: 'owner', createWatch: vi.fn(async () => 'watch'), releaseWatch: vi.fn(),
      watchReady: () => true, reconnect: vi.fn() };
    const bridge = new WatchBridge(registry as unknown as SessionRegistry, () => snap, () => true, vi.fn());
    await bridge.setScope(scope); await bridge.start(scope);
    await bridge.command(JSON.stringify({ contractVersion: 1, type: 'requestState', seq: 'fresh-1' }));
    snap = { ...snap, sessions: { ...snap.sessions, watch: { ...snap.sessions.watch, running: true } } };
    bridge.onSnapshot(snap);
    let states = mocks.service.publishWatch.mock.calls.filter(([path]) => path === '/hermes/state');
    expect(states.at(-1)?.[1]).toMatchObject({ fresh: true, replyTo: 'fresh-1' });
    expect(mocks.service.publishWatch.mock.calls.filter(([path]) => path === '/hermes/stt-config').length).toBe(2);
    snap = { ...snap, generation: 2 }; bridge.onSnapshot(snap);
    states = mocks.service.publishWatch.mock.calls.filter(([path]) => path === '/hermes/state');
    expect(states.at(-1)?.[1]).not.toHaveProperty('replyTo');
    expect(states.at(-1)?.[1]).toMatchObject({ bridgeEpoch: 'epoch-3', fresh: false });
  });
  it('지연된 중단은 이전 턴의 ID를 거절하고 현재 턴 ID만 받는다', async () => {
    let snap = snapshot();
    const registry = { notificationOwner: 'owner', createWatch: vi.fn(async () => 'watch'), releaseWatch: vi.fn(),
      watchReady: () => true, interrupt: vi.fn(async () => undefined) };
    const bridge = new WatchBridge(registry as unknown as SessionRegistry, () => snap, () => true, vi.fn());
    await bridge.setScope(scope); await bridge.start(scope);
    snap = { ...snap, sessions: { ...snap.sessions, watch: { ...snap.sessions.watch, running: true, turnMarker: 1 } } };
    bridge.onSnapshot(snap);
    const oldId = mocks.service.publishWatch.mock.calls.filter(([path]) => path === '/hermes/state').at(-1)?.[1].interruptId;
    snap = { ...snap, sessions: { ...snap.sessions, watch: { ...snap.sessions.watch, running: true, turnMarker: 2 } } };
    bridge.onSnapshot(snap);
    const newId = mocks.service.publishWatch.mock.calls.filter(([path]) => path === '/hermes/state').at(-1)?.[1].interruptId;
    expect(newId).not.toBe(oldId);
    await bridge.command(JSON.stringify({ contractVersion: 1, type: 'interrupt', seq: 'a', bridgeEpoch: 'epoch-1', interruptId: oldId }));
    expect(registry.interrupt).not.toHaveBeenCalled();
    await bridge.command(JSON.stringify({ contractVersion: 1, type: 'interrupt', seq: 'b', bridgeEpoch: 'epoch-1', interruptId: newId }));
    expect(registry.interrupt).toHaveBeenCalledWith('watch');
  });
  it('음성 설정 전송 실패와 폰 저장은 별도로 표시한다', async () => {
    const snap = snapshot();
    const registry = { notificationOwner: 'owner', createWatch: vi.fn(async () => 'watch'), releaseWatch: vi.fn(), watchReady: () => true };
    const bridge = new WatchBridge(registry as unknown as SessionRegistry, () => snap, () => true, vi.fn());
    await bridge.setScope(scope); await bridge.start(scope);
    await bridge.saveSpeech(scope, '힌트', ['사전']);
    const call = mocks.service.publishWatch.mock.calls.filter(([path]) => path === '/hermes/stt-config').at(-1)!;
    bridge.publication({ path: '/hermes/stt-config', epoch: 'epoch-1', id: call[2], success: false });
    expect(bridge.delivery).toBe('failed');
    expect(bridge.settings).toMatchObject({ hints: '힌트', dictionary: ['사전'] });
    expect(mocks.values.get(`watch-${'a'.repeat(64)}`)).toContain('힌트');
  });
  it('저장한 ID는 새 세션을 만들지 않고 원래 ID로 재개한다', async () => {
    mocks.values.set(`watch-${'a'.repeat(64)}`, JSON.stringify({ sessionId: 'watch', hints: '', dictionary: [] }));
    const snap = snapshot();
    const registry = { notificationOwner: 'owner', createWatch: vi.fn(async () => 'new'), retainWatch: vi.fn(async () => undefined),
      releaseWatch: vi.fn(), watchReady: () => true };
    const bridge = new WatchBridge(registry as unknown as SessionRegistry, () => snap, () => true, vi.fn());
    await bridge.setScope(scope); await bridge.start(scope);
    expect(registry.retainWatch).toHaveBeenCalledWith('watch');
    expect(registry.createWatch).not.toHaveBeenCalled();
  });
  it('새 세션 ID 저장에 실패해도 같은 실행의 재시도는 그 ID를 재개한다', async () => {
    const snap = snapshot();
    const registry = { notificationOwner: 'owner', createWatch: vi.fn(async () => 'watch'), retainWatch: vi.fn(async () => undefined),
      releaseWatch: vi.fn(), watchReady: () => true };
    const bridge = new WatchBridge(registry as unknown as SessionRegistry, () => snap, () => true, vi.fn());
    await bridge.setScope(scope);
    mocks.failSettings = 1;
    await expect(bridge.start(scope)).rejects.toThrow('쓰기 실패');
    await bridge.start(scope);
    expect(registry.createWatch).toHaveBeenCalledOnce();
    expect(registry.retainWatch).toHaveBeenCalledWith('watch');
  });
  it('깨진 워치 설정을 빈 설정으로 취급해 새 세션을 만들지 않는다', async () => {
    mocks.values.set(`watch-${'a'.repeat(64)}`, '{');
    const registry = { notificationOwner: 'owner', createWatch: vi.fn(), releaseWatch: vi.fn() };
    const bridge = new WatchBridge(registry as unknown as SessionRegistry, snapshot, () => true, vi.fn());
    await expect(bridge.setScope(scope)).rejects.toThrow('워치 설정');
    await expect(bridge.start(scope)).rejects.toThrow('연결');
    expect(registry.createWatch).not.toHaveBeenCalled();
    mocks.values.set(`watch-${'a'.repeat(64)}`, JSON.stringify({ hints: '복구', dictionary: [] }));
    await bridge.setScope(scope);
    expect(bridge.hasScope(scope)).toBe(true);
    expect(bridge.settings.hints).toBe('복구');
  });
  it('전송 허가 검사 대기 중 워치를 끄면 늦게 prompt를 보내지 않는다', async () => {
    const snap = snapshot();
    let unblock!: () => void;
    const wait = new Promise<void>(resolve => { unblock = resolve; });
    const sent = vi.fn();
    const registry = { notificationOwner: 'owner', createWatch: vi.fn(async () => 'watch'), releaseWatch: vi.fn(), watchReady: () => true,
      send: vi.fn(async (_id: string, _text: string, _attachments: unknown[], admitted: () => boolean) => { await wait; if (admitted()) sent(); }) };
    const bridge = new WatchBridge(registry as unknown as SessionRegistry, () => snap, () => true, vi.fn());
    await bridge.setScope(scope); await bridge.start(scope);
    const pending = bridge.command(JSON.stringify({ contractVersion: 1, type: 'send', seq: 's', bridgeEpoch: 'epoch-1', text: 'hello' }));
    bridge.stop(true); unblock(); await pending;
    expect(sent).not.toHaveBeenCalled();
  });
});
