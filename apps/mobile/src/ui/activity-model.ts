import type { ActivityEntry } from '../core/activity/activity-log';

export type ActivityMark = 'running' | 'ok' | 'failed' | 'neutral';

/**
 * 활동 기록마다 보일 상태를 정한다. `activity`는 최신 항목이 앞이다.
 * 도구 시작은 세션이 실행 중이고, 완료도 턴 종료도 아직 뒤따르지 않았으며 같은 턴 경계일 때만 진행 중이다.
 */
export function activityMarks(
  activity: readonly ActivityEntry[],
  runningRuntimes: ReadonlySet<string> | ReadonlyMap<string, number | undefined>,
): Map<string, ActivityMark> {
  const marks = new Map<string, ActivityMark>();
  const completed = new Set<string>();
  const isMap = 'get' in runningRuntimes;
  // 최신순으로 훑으므로 어떤 기록에 닿았을 때 이미 본 턴 종료는 모두 그 기록보다 나중 일이다.
  const endedRuntimes = new Set<string>();
  const isCurrentTurn = (entry: ActivityEntry, runtimeId: string): boolean => {
    if (!isMap) return runningRuntimes.has(runtimeId);
    if (!runningRuntimes.has(runtimeId)) return false;
    const activeTurn = runningRuntimes.get(runtimeId);
    if (activeTurn === undefined) return true;
    return entry.turn !== undefined ? entry.turn === activeTurn : activeTurn === 0;
  };
  const markOf = (entry: ActivityEntry): ActivityMark => {
    if (entry.failed || entry.kind === 'error') return 'failed';
    switch (entry.kind) {
      case 'tool.start': {
        const runtimeId = entry.runtimeSessionId;
        return runtimeId !== undefined && isCurrentTurn(entry, runtimeId) && !endedRuntimes.has(runtimeId)
          && !completed.has(entry.key.replace(/:start$/, ':complete')) ? 'running' : 'neutral';
      }
      case 'turn': return entry.status === 'complete' ? 'ok' : 'neutral';
      // 답을 보내지 않고 취소나 대조로 닫힌 요청이다.
      case 'request.ended': return 'neutral';
      case 'tool.complete':
      case 'request.answered': return 'ok';
    }
  };
  for (const entry of activity) {
    marks.set(entry.key, markOf(entry));
    if (entry.kind === 'tool.complete') completed.add(entry.key);
    if (entry.kind === 'turn' && entry.runtimeSessionId !== undefined) endedRuntimes.add(entry.runtimeSessionId);
  }
  return marks;
}
