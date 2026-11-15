import { describe, expect, it } from 'vitest';
import type { ConversationView } from '../src/core/conversation/conversation';
import { homeStatus } from '../src/ui/home-status';

// conversation.ts는 expo-secure-store와 react-native를 런타임에 읽으므로 vitest(node)에서 가져오지 않는다.
// initialView와 같은 값의 기본 객체를 로컬에 둔다.
const base: ConversationView = {
  phase: '대기', connection: 'idle', warning: false, signingIn: false, authenticated: false, session: false,
  messages: [], streaming: '', running: false, notice: '',
  stats: { opens: 0, resumes: 0, replayed: 0, deltas: 0, completions: 0, background: 0, unknownRequests: 0 },
};

const view = (change: Partial<ConversationView>): ConversationView => ({ ...base, ...change });

describe('homeStatus', () => {
  it('인증 전이면 연결 필요를 보인다', () => {
    expect(homeStatus(view({ authenticated: false, signingIn: false }))).toEqual({ face: 'sleepy', line: '연결 필요' });
  });

  it('로그인 중이면 로그인 중을 보인다', () => {
    expect(homeStatus(view({ signingIn: true }))).toEqual({ face: 'thinking', line: '로그인 중' });
  });

  it('다시 로그인이 필요하면 error 표정을 보인다', () => {
    expect(homeStatus(view({ phase: '다시 로그인 필요', authenticated: true }))).toEqual({ face: 'error', line: '다시 로그인 필요' });
    expect(homeStatus(view({ connection: 'reauth-required', authenticated: true }))).toEqual({ face: 'error', line: '다시 로그인 필요' });
  });

  it('연결 중이거나 다시 연결 중이면 연결 중을 보인다', () => {
    expect(homeStatus(view({ authenticated: true, connection: 'connecting' }))).toEqual({ face: 'thinking', line: '연결 중' });
    expect(homeStatus(view({ authenticated: true, connection: 'reconnecting' }))).toEqual({ face: 'thinking', line: '연결 중' });
  });

  it('연결이 열려 있고 실행 중이면 작업 중을 보인다', () => {
    expect(homeStatus(view({ authenticated: true, connection: 'open', running: true }))).toEqual({ face: 'working', line: '작업 중' });
  });

  it('인증됐지만 연결이 idle이면 연결 안 됨을 보인다', () => {
    expect(homeStatus(view({ authenticated: true, connection: 'idle', running: false }))).toEqual({ face: 'sleepy', line: '연결 안 됨' });
    expect(homeStatus(view({ authenticated: true, connection: 'idle', running: true }))).toEqual({ face: 'sleepy', line: '연결 안 됨' });
  });

  it('연결이 열려 있고 실행 중이 아니면 대기 중을 보인다', () => {
    expect(homeStatus(view({ authenticated: true, connection: 'open', running: false }))).toEqual({ face: 'idle', line: '대기 중 · 연결됨' });
  });

  it('연결 중이고 warning이면 오래 끊김 문구를 보인다', () => {
    expect(homeStatus(view({ authenticated: true, connection: 'connecting', warning: true }))).toEqual({ face: 'thinking', line: '연결이 오래 끊겨 있어' });
    expect(homeStatus(view({ authenticated: true, connection: 'reconnecting', warning: true }))).toEqual({ face: 'thinking', line: '연결이 오래 끊겨 있어' });
  });

  it('우선순위는 로그인 중 > 다시 로그인 > 미인증 > 연결 중 > 실행 중 > 대기 순이다', () => {
    expect(homeStatus(view({ signingIn: true, phase: '다시 로그인 필요', authenticated: false }))).toEqual({ face: 'thinking', line: '로그인 중' });
    expect(homeStatus(view({ phase: '다시 로그인 필요', authenticated: false }))).toEqual({ face: 'error', line: '다시 로그인 필요' });
    expect(homeStatus(view({ authenticated: false, connection: 'connecting', running: true }))).toEqual({ face: 'sleepy', line: '연결 필요' });
    expect(homeStatus(view({ authenticated: true, connection: 'connecting', running: true }))).toEqual({ face: 'thinking', line: '연결 중' });
  });
});
