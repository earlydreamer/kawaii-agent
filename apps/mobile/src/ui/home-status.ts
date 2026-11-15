import type { ConversationView } from '../core/conversation/conversation';
import type { Face } from './character';

// 홈 무대의 표정과 한 줄 상태를 대화 뷰에서 계산한다. 우선순위는 로그인 중 > 다시 로그인 > 미인증 > 연결 중 > 연결 안 됨 > 작업 중 > 대기다.
export function homeStatus(view: ConversationView): { face: Face; line: string } {
  if (view.signingIn) return { face: 'thinking', line: '로그인 중' };
  if (view.phase === '다시 로그인 필요' || view.connection === 'reauth-required') return { face: 'error', line: '다시 로그인 필요' };
  if (!view.authenticated) return { face: 'sleepy', line: '연결 필요' };
  if (view.connection === 'connecting' || view.connection === 'reconnecting') {
    return { face: 'thinking', line: view.warning ? '연결이 오래 끊겨 있어' : '연결 중' };
  }
  if (view.connection !== 'open') return { face: 'sleepy', line: '연결 안 됨' };
  if (view.running) return { face: 'working', line: '작업 중' };
  return { face: 'idle', line: '대기 중 · 연결됨' };
}
