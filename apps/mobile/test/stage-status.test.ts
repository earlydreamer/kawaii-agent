import { describe, expect, it } from 'vitest';
import type { ConversationView } from '../src/core/conversation/conversation';
import type { RegistrySnapshot } from '../src/core/sessions/session-registry';
import type { SessionSnapshot } from '../src/core/sessions/session-state';
import { deriveStage } from '../src/ui/stage-status';
import { homeStatus } from '../src/ui/home-status';

const NOW = 100_000;

const reg = (change: Partial<RegistrySnapshot> = {}): RegistrySnapshot => ({
  auth: { phase: '대기', signingIn: false, authenticated: true, notice: '' },
  connection: 'open',
  warning: false,
  generation: 1,
  sessions: {},
  ...change,
});

const sess = (storedId: string, change: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  storedId, messages: [], streaming: '', running: false, uncertain: false, readOnly: false, failed: false, notice: '', ...change,
});

const withSessions = (...list: SessionSnapshot[]): RegistrySnapshot =>
  reg({ sessions: Object.fromEntries(list.map(s => [s.storedId, s])) });

// homeStatus 비교용: 같은 연결 상태를 ConversationView로 옮긴다.
const toView = (snap: RegistrySnapshot): ConversationView => ({
  phase: snap.auth.phase, connection: snap.connection, warning: snap.warning, signingIn: snap.auth.signingIn,
  authenticated: snap.auth.authenticated, session: false, messages: [], streaming: '', running: false, notice: '',
  stats: { opens: 0, resumes: 0, replayed: 0, deltas: 0, completions: 0, background: 0, unknownRequests: 0 },
});

describe('deriveStage 연결 전 상태', () => {
  it('로그인 중이면 로그인 중을 보인다', () => {
    expect(deriveStage(reg({ auth: { phase: '대기', signingIn: true, authenticated: false, notice: '' } }), NOW))
      .toEqual({ face: 'thinking', line: '로그인 중', runningCount: 0 });
  });

  it('다시 로그인이 필요하면 다시 로그인 필요를 보인다', () => {
    expect(deriveStage(reg({ auth: { phase: '다시 로그인 필요', signingIn: false, authenticated: true, notice: '' } }), NOW))
      .toEqual({ face: 'error', line: '다시 로그인 필요', runningCount: 0 });
    expect(deriveStage(reg({ connection: 'reauth-required' }), NOW))
      .toEqual({ face: 'error', line: '다시 로그인 필요', runningCount: 0 });
  });

  it('인증 전이면 연결 필요를 보인다', () => {
    expect(deriveStage(reg({ auth: { phase: '대기', signingIn: false, authenticated: false, notice: '' }, connection: 'idle' }), NOW))
      .toEqual({ face: 'sleepy', line: '연결 필요', runningCount: 0 });
  });

  it('연결 중이면 연결 중을, 오래 끊겼으면 연결이 오래 끊겨 있어를 보인다', () => {
    expect(deriveStage(reg({ connection: 'connecting' }), NOW)).toEqual({ face: 'thinking', line: '연결 중', runningCount: 0 });
    expect(deriveStage(reg({ connection: 'reconnecting', warning: true }), NOW))
      .toEqual({ face: 'thinking', line: '연결이 오래 끊겨 있어', runningCount: 0 });
  });

  it('연결이 열려 있지 않으면 연결 안 됨을 보인다', () => {
    expect(deriveStage(reg({ connection: 'idle' }), NOW)).toEqual({ face: 'sleepy', line: '연결 안 됨', runningCount: 0 });
  });

  it('연결 전 상태에서도 runningCount를 돌려준다', () => {
    const snap = withSessions(sess('a', { running: true }), sess('b', { running: true }));
    expect(deriveStage({ ...snap, connection: 'idle' }, NOW).runningCount).toBe(2);
  });

  it('기존 homeStatus와 연결 전 모든 조합이 같은 결과를 낸다', () => {
    const phases = ['대기', '다시 로그인 필요'];
    const links = ['idle', 'connecting', 'open', 'reconnecting', 'reauth-required'] as const;
    let compared = 0;
    for (const phase of phases) for (const signingIn of [true, false]) for (const authenticated of [true, false])
      for (const connection of links) for (const warning of [true, false]) {
        const snap = reg({ auth: { phase, signingIn, authenticated, notice: '' }, connection, warning });
        const connected = !signingIn && phase !== '다시 로그인 필요' && connection !== 'reauth-required' && authenticated && connection === 'open';
        if (connected) continue;
        const { face, line } = deriveStage(snap, NOW);
        expect({ face, line }).toEqual(homeStatus(toView(snap)));
        compared++;
      }
    expect(compared).toBeGreaterThan(0);
  });
});

describe('deriveStage 연결됨 상태', () => {
  it('실패한 세션이 있으면 실패 상태를 최우선으로 보인다', () => {
    const snap = withSessions(sess('a', { running: true }), sess('b', { failed: true }), sess('c', { lastDoneAt: NOW }));
    expect(deriveStage(snap, NOW)).toEqual({ face: 'error', line: '실패한 대화가 있어', runningCount: 1 });
  });

  it('실행 중 세션이 1개면 작업 중을 보인다', () => {
    expect(deriveStage(withSessions(sess('a', { running: true }), sess('b')), NOW))
      .toEqual({ face: 'working', line: '작업 중', runningCount: 1 });
  });

  it('실행 중 세션이 2개 이상이면 개수를 보인다', () => {
    expect(deriveStage(withSessions(sess('a', { running: true }), sess('b', { running: true })), NOW))
      .toEqual({ face: 'working', line: '작업 중 · 2개', runningCount: 2 });
    expect(deriveStage(withSessions(sess('a', { running: true }), sess('b', { running: true }), sess('c', { running: true })), NOW).line)
      .toBe('작업 중 · 3개');
  });

  it('실행 중이 없고 4000ms 이내 완료된 세션이 있으면 끝났어를 보인다', () => {
    expect(deriveStage(withSessions(sess('a', { lastDoneAt: NOW - 1000 })), NOW))
      .toEqual({ face: 'done', line: '끝났어!', runningCount: 0 });
  });

  it('완료 후 정확히 4000ms는 끝났어로 보고 4001ms는 대기로 본다', () => {
    expect(deriveStage(withSessions(sess('a', { lastDoneAt: NOW - 4000 })), NOW).face).toBe('done');
    expect(deriveStage(withSessions(sess('a', { lastDoneAt: NOW - 4001 })), NOW))
      .toEqual({ face: 'idle', line: '대기 중 · 연결됨', runningCount: 0 });
  });

  it('아무 세션도 없거나 완료 시각이 없으면 대기 중을 보인다', () => {
    expect(deriveStage(reg(), NOW)).toEqual({ face: 'idle', line: '대기 중 · 연결됨', runningCount: 0 });
    expect(deriveStage(withSessions(sess('a')), NOW).face).toBe('idle');
  });

  it('notice와 uncertain만 있는 세션은 무대에 영향이 없다', () => {
    const snap = withSessions(sess('a', { notice: '무언가', uncertain: true }));
    expect(deriveStage(snap, NOW)).toEqual({ face: 'idle', line: '대기 중 · 연결됨', runningCount: 0 });
  });
});
