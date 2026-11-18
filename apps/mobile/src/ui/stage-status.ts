import type { RegistrySnapshot } from '../core/sessions/session-registry';
import type { Face } from './character';

// 완료 직후 끝났어! 표정을 유지하는 시간이다. 정확히 4000ms는 아직 끝났어로 본다.
const doneWindowMs = 4000;

// 무대 표정과 한 줄 상태를 여러 세션 스냅샷에서 계산한다. 우선순위는 로그인 중 > 다시 로그인 > 연결 필요 > 연결 중 > 연결 안 됨 > 실패 > 작업 중 > 끝남 > 대기다.
// 연결 전 분기는 단일 세션 시절 홈 무대와 같은 결과를 낸다. 허용 대기 분기는 A2에서 추가한다.
export function deriveStage(snap: RegistrySnapshot, nowMs: number): { face: Face; line: string; runningCount: number } {
  const sessions = Object.values(snap.sessions);
  const runningCount = sessions.filter(s => s.running).length;
  const pre = preConnected(snap);
  if (pre) return { ...pre, runningCount };

  if (sessions.some(s => s.failed)) return { face: 'error', line: '실패한 대화가 있어', runningCount };
  if (runningCount === 1) return { face: 'working', line: '작업 중', runningCount };
  if (runningCount >= 2) return { face: 'working', line: `작업 중 · ${runningCount}개`, runningCount };
  if (sessions.some(s => s.lastDoneAt !== undefined && nowMs - s.lastDoneAt <= doneWindowMs)) {
    return { face: 'done', line: '끝났어!', runningCount };
  }
  return { face: 'idle', line: '대기 중 · 연결됨', runningCount };
}

function preConnected(snap: RegistrySnapshot): { face: Face; line: string } | undefined {
  const { auth, connection, warning } = snap;
  if (auth.signingIn) return { face: 'thinking', line: '로그인 중' };
  if (auth.phase === '다시 로그인 필요' || connection === 'reauth-required') return { face: 'error', line: '다시 로그인 필요' };
  if (!auth.authenticated) return { face: 'sleepy', line: '연결 필요' };
  if (connection === 'connecting' || connection === 'reconnecting') {
    return { face: 'thinking', line: warning ? '연결이 오래 끊겨 있어' : '연결 중' };
  }
  if (connection !== 'open') return { face: 'sleepy', line: '연결 안 됨' };
  return undefined;
}
