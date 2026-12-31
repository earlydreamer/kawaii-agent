import { describe, expect, it } from 'vitest';
import type { ActivityEntry, ActivityKind } from '../src/core/activity/activity-log';
import { activityMarks } from '../src/ui/activity-model';

const entry = (key: string, kind: ActivityKind, runtimeSessionId: string, extra: Partial<ActivityEntry> = {}): ActivityEntry =>
  ({ key, kind, at: 0, runtimeSessionId, ...extra });
const start = (runtime: string, tool: string) => entry(`${runtime}:${tool}:start`, 'tool.start', runtime);
const complete = (runtime: string, tool: string, failed = false) => entry(`${runtime}:${tool}:complete`, 'tool.complete', runtime, { failed });
const turn = (runtime: string, id: string, status: string) => entry(`${runtime}:${id}:turn`, 'turn', runtime, { status, failed: status === 'error' });

/** 일어난 순서로 적은 기록을 화면과 같은 최신순으로 넘긴다. */
const marks = (happened: ActivityEntry[], ...running: string[]) => Object.fromEntries(activityMarks([...happened].reverse(), new Set(running)));

describe('활동 기록 상태', () => {
  it('실행 중인 턴의 도구 시작만 진행 중이다', () => {
    expect(marks([start('a', 't1')], 'a')).toEqual({ 'a:t1:start': 'running' });
    expect(marks([start('a', 't1')])).toEqual({ 'a:t1:start': 'neutral' });
  });

  it('완료 없이 턴이 중단되면 중립이다', () => {
    const happened = [start('a', 't1'), turn('a', '1', 'interrupted')];
    expect(marks(happened)).toEqual({ 'a:t1:start': 'neutral', 'a:1:turn': 'neutral' });
  });

  it('같은 세션에서 다음 턴이 시작돼도 이전 턴의 도구는 다시 돌지 않는다', () => {
    const happened = [start('a', 't1'), turn('a', '1', 'interrupted'), start('a', 't2')];
    expect(marks(happened, 'a')).toMatchObject({ 'a:t1:start': 'neutral', 'a:t2:start': 'running' });
    expect(marks(happened.slice(0, 2), 'a')).toMatchObject({ 'a:t1:start': 'neutral' });
  });

  it('완료가 도착한 도구 시작은 중립이고 완료 기록이 결과를 보인다', () => {
    expect(marks([start('a', 't1'), start('a', 't2'), complete('a', 't1'), complete('a', 't2', true)], 'a')).toEqual({
      'a:t1:start': 'neutral', 'a:t2:start': 'neutral', 'a:t1:complete': 'ok', 'a:t2:complete': 'failed',
    });
  });

  it('다른 세션의 턴 종료는 서로 영향을 주지 않는다', () => {
    const happened = [start('a', 't1'), start('b', 't1'), turn('b', '1', 'complete')];
    expect(marks(happened, 'a', 'b')).toEqual({ 'a:t1:start': 'running', 'b:t1:start': 'neutral', 'b:1:turn': 'ok' });
  });

  it('답을 보낸 요청만 성공이고 답 없이 닫힌 요청은 중립이다', () => {
    expect(marks([entry('answered:1', 'request.answered', 'a'), entry('ended:2', 'request.ended', 'a')])).toEqual({ 'answered:1': 'ok', 'ended:2': 'neutral' });
  });

  it('턴 실패와 서버 오류는 실패다', () => {
    expect(marks([turn('a', '1', 'error'), entry('a:error:1', 'error', 'a')])).toEqual({ 'a:1:turn': 'failed', 'a:error:1': 'failed' });
  });

  it('턴 경계 Map을 넘기면 이전 턴의 미종료 도구는 다시 실행 중이 되지 않는다', () => {
    const happened = [
      entry('a:old:start', 'tool.start', 'a', { turn: 0 }),
      entry('a:new:start', 'tool.start', 'a', { turn: 2 }),
    ];
    expect(Object.fromEntries(activityMarks([...happened].reverse(), new Map([['a', 2]])))).toEqual({
      'a:old:start': 'neutral',
      'a:new:start': 'running',
    });
  });
});
