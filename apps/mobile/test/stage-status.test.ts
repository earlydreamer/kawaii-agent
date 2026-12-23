import { describe, expect, it } from 'vitest';
import type { RegistrySnapshot, RequestView } from '../src/core/sessions/session-registry';
import type { SessionSnapshot } from '../src/core/sessions/session-state';
import { deriveStage } from '../src/ui/stage-status';

const NOW = 100_000;

const reg = (change: Partial<RegistrySnapshot> = {}): RegistrySnapshot => ({
  auth: { phase: '대기', signingIn: false, authenticated: true, notice: '' },
  connection: 'open',
  warning: false,
  generation: 1,
  fileProfileRevision: 0,
  activity: [],
  sessions: {},
  requests: [],
  ...change,
});

const sess = (storedId: string, change: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  storedId, messages: [], streaming: '', running: false, uploading: false, uncertain: false, readOnly: false, failed: false, notice: '', ...change,
});

const withSessions = (...list: SessionSnapshot[]): RegistrySnapshot =>
  reg({ sessions: Object.fromEntries(list.map(s => [s.storedId, s])) });

const request = (wireId: string, change: Partial<RequestView> = {}): RequestView => ({
  wireId, kind: 'approval', runtimeSessionId: `rt-${wireId}`, requestId: wireId, choices: ['once', 'deny'], questions: [],
  receivedAt: 1, generation: 1, seq: 1, stale: false, sending: false, ...change,
});

describe('deriveStage 연결 전 상태', () => {
  it('로그인 중이면 로그인 중을 보인다', () => {
    expect(deriveStage(reg({ auth: { phase: '대기', signingIn: true, authenticated: false, notice: '' } }), NOW))
      .toEqual({ face: 'thinking', line: '로그인 중', runningCount: 0, waitingCount: 0 });
  });

  it('다시 로그인이 필요하면 다시 로그인 필요를 보인다', () => {
    expect(deriveStage(reg({ auth: { phase: '다시 로그인 필요', signingIn: false, authenticated: true, notice: '' } }), NOW))
      .toEqual({ face: 'error', line: '다시 로그인 필요', runningCount: 0, waitingCount: 0 });
    expect(deriveStage(reg({ connection: 'reauth-required' }), NOW))
      .toEqual({ face: 'error', line: '다시 로그인 필요', runningCount: 0, waitingCount: 0 });
  });

  it('인증 전이면 연결 필요를 보인다', () => {
    expect(deriveStage(reg({ auth: { phase: '대기', signingIn: false, authenticated: false, notice: '' }, connection: 'idle' }), NOW))
      .toEqual({ face: 'sleepy', line: '연결 필요', runningCount: 0, waitingCount: 0 });
  });

  it('연결 중이면 연결 중을, 오래 끊겼으면 연결이 오래 끊겨 있어를 보인다', () => {
    expect(deriveStage(reg({ connection: 'connecting' }), NOW)).toEqual({ face: 'thinking', line: '연결 중', runningCount: 0, waitingCount: 0 });
    expect(deriveStage(reg({ connection: 'reconnecting', warning: true }), NOW))
      .toEqual({ face: 'thinking', line: '연결이 오래 끊겨 있어요', runningCount: 0, waitingCount: 0 });
  });

  it('연결이 열려 있지 않으면 연결 안 됨을 보인다', () => {
    expect(deriveStage(reg({ connection: 'idle' }), NOW)).toEqual({ face: 'sleepy', line: '연결 안 됨', runningCount: 0, waitingCount: 0 });
  });

  it('연결 전 상태에서도 runningCount를 돌려준다', () => {
    const snap = withSessions(sess('a', { running: true }), sess('b', { running: true }));
    expect(deriveStage({ ...snap, connection: 'idle' }, NOW).runningCount).toBe(2);
  });

  it('연결 전에는 대기 요청이 있어도 허용 대기를 보이지 않는다', () => {
    const snap = reg({ connection: 'idle', requests: [request('r1')] });
    expect(deriveStage(snap, NOW)).toEqual({ face: 'sleepy', line: '연결 안 됨', runningCount: 0, waitingCount: 1 });
  });

  it('로그인 전 연결 상태 조합이 고정된 표정과 문구를 낸다', () => {
    const auth = (signingIn: boolean, authenticated: boolean, phase = '대기') => ({ phase, signingIn, authenticated, notice: '' });
    const cases: [RegistrySnapshot, { face: string; line: string }][] = [
      [reg({ auth: auth(true, false), connection: 'idle' }), { face: 'thinking', line: '로그인 중' }],
      [reg({ auth: auth(true, true), connection: 'open' }), { face: 'thinking', line: '로그인 중' }],
      [reg({ auth: auth(false, true, '다시 로그인 필요') }), { face: 'error', line: '다시 로그인 필요' }],
      [reg({ connection: 'reauth-required' }), { face: 'error', line: '다시 로그인 필요' }],
      [reg({ auth: auth(false, false), connection: 'open' }), { face: 'sleepy', line: '연결 필요' }],
      [reg({ connection: 'connecting' }), { face: 'thinking', line: '연결 중' }],
      [reg({ connection: 'reconnecting' }), { face: 'thinking', line: '연결 중' }],
      [reg({ connection: 'reconnecting', warning: true }), { face: 'thinking', line: '연결이 오래 끊겨 있어요' }],
      [reg({ connection: 'idle' }), { face: 'sleepy', line: '연결 안 됨' }],
    ];
    for (const [snap, expected] of cases) {
      const { face, line } = deriveStage(snap, NOW);
      expect({ face, line }).toEqual(expected);
    }
  });
});

describe('deriveStage 연결됨 상태', () => {
  it('실패한 세션이 있으면 실패 상태를 보인다', () => {
    const snap = withSessions(sess('a', { running: true }), sess('b', { failed: true }), sess('c', { lastDoneAt: NOW }));
    expect(deriveStage(snap, NOW)).toEqual({ face: 'error', line: '실패한 대화가 있어요', runningCount: 1, waitingCount: 0 });
  });

  it('실행 중 세션이 1개면 작업 중을 보인다', () => {
    expect(deriveStage(withSessions(sess('a', { running: true }), sess('b')), NOW))
      .toEqual({ face: 'working', line: '작업 중', runningCount: 1, waitingCount: 0 });
  });

  it('실행 중 세션이 2개 이상이면 개수를 보인다', () => {
    expect(deriveStage(withSessions(sess('a', { running: true }), sess('b', { running: true })), NOW))
      .toEqual({ face: 'working', line: '작업 중 · 2개', runningCount: 2, waitingCount: 0 });
    expect(deriveStage(withSessions(sess('a', { running: true }), sess('b', { running: true }), sess('c', { running: true })), NOW).line)
      .toBe('작업 중 · 3개');
  });

  it('실행 중이 없고 4000ms 이내 완료된 세션이 있으면 끝났어를 보인다', () => {
    expect(deriveStage(withSessions(sess('a', { lastDoneAt: NOW - 1000 })), NOW))
      .toEqual({ face: 'done', line: '완료했어요!', runningCount: 0, waitingCount: 0 });
  });

  it('완료 후 정확히 4000ms는 끝났어로 보고 4001ms는 대기로 본다', () => {
    expect(deriveStage(withSessions(sess('a', { lastDoneAt: NOW - 4000 })), NOW).face).toBe('done');
    expect(deriveStage(withSessions(sess('a', { lastDoneAt: NOW - 4001 })), NOW))
      .toEqual({ face: 'idle', line: '대기 중 · 연결됨', runningCount: 0, waitingCount: 0 });
  });

  it('아무 세션도 없거나 완료 시각이 없으면 대기 중을 보인다', () => {
    expect(deriveStage(reg(), NOW)).toEqual({ face: 'idle', line: '대기 중 · 연결됨', runningCount: 0, waitingCount: 0 });
    expect(deriveStage(withSessions(sess('a')), NOW).face).toBe('idle');
  });

  it('notice와 uncertain만 있는 세션은 무대에 영향이 없다', () => {
    const snap = withSessions(sess('a', { notice: '무언가', uncertain: true }));
    expect(deriveStage(snap, NOW)).toEqual({ face: 'idle', line: '대기 중 · 연결됨', runningCount: 0, waitingCount: 0 });
  });
});

describe('deriveStage 허용 대기 상태', () => {
  it('승인 요청이 1건이면 표정 awaiting과 명령 실행 허용 문구를 보인다', () => {
    expect(deriveStage(reg({ requests: [request('r1')] }), NOW))
      .toEqual({ face: 'awaiting', line: '명령 실행 허용이 필요해요', runningCount: 0, waitingCount: 1 });
  });

  it('질문 요청이 1건이면 질문에 답해줘를 보인다', () => {
    expect(deriveStage(reg({ requests: [request('r1', { kind: 'clarify', choices: [] })] }), NOW))
      .toEqual({ face: 'awaiting', line: '질문에 답해주세요', runningCount: 0, waitingCount: 1 });
  });

  it('요청이 2건 이상이면 개수를 보인다', () => {
    expect(deriveStage(reg({ requests: [request('r1'), request('r2', { kind: 'clarify', choices: [] })] }), NOW))
      .toEqual({ face: 'awaiting', line: '허용 대기 2건', runningCount: 0, waitingCount: 2 });
  });

  it('stale 요청은 허용 대기에 세지 않는다', () => {
    expect(deriveStage(reg({ requests: [request('r1', { stale: true })] }), NOW).face).toBe('idle');
    expect(deriveStage(reg({ requests: [request('r1', { stale: true }), request('r2')] }), NOW))
      .toEqual({ face: 'awaiting', line: '명령 실행 허용이 필요해요', runningCount: 0, waitingCount: 1 });
  });

  it('허용 대기는 실패·실행 중보다 먼저 보인다', () => {
    const snap = { ...withSessions(sess('a', { running: true }), sess('b', { failed: true })), requests: [request('r1')] };
    expect(deriveStage(snap, NOW)).toEqual({ face: 'awaiting', line: '명령 실행 허용이 필요해요', runningCount: 1, waitingCount: 1 });
  });

  it('허용 대기는 완료 표정보다 먼저 보인다', () => {
    const snap = { ...withSessions(sess('a', { lastDoneAt: NOW - 1000 })), requests: [request('r1', { kind: 'clarify', choices: [] })] };
    expect(deriveStage(snap, NOW).face).toBe('awaiting');
  });
});
