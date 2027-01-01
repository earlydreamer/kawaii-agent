import { describe, expect, it, vi } from 'vitest';
import { ActivityLog } from './activity-log';

function setup(limit?: number) {
  let now = 1_000;
  const changed = vi.fn();
  const log = new ActivityLog({ now: () => now, changed }, limit);
  return { log, changed, tick: (ms: number) => { now += ms; } };
}

describe('ActivityLog', () => {
  it('최신 항목이 먼저 오고 at은 기록 시각이다', () => {
    const { log, changed, tick } = setup();
    log.add({ key: 'a', kind: 'turn' });
    tick(5);
    log.add({ key: 'b', kind: 'error', failed: true });
    expect(log.list().map(item => item.key)).toEqual(['b', 'a']);
    expect(log.list()[0]).toMatchObject({ at: 1_005, failed: true });
    expect(log.list()[1].at).toBe(1_000);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('상한을 넘으면 가장 오래된 항목부터 버린다', () => {
    const { log } = setup(3);
    for (const key of ['1', '2', '3', '4']) log.add({ key, kind: 'turn' });
    expect(log.list().map(item => item.key)).toEqual(['4', '3', '2']);
  });

  it('기본 상한은 200건이다', () => {
    const { log } = setup();
    for (let i = 0; i < 205; i++) log.add({ key: `k${i}`, kind: 'turn' });
    expect(log.list()).toHaveLength(200);
    expect(log.list()[0].key).toBe('k204');
  });

  it('같은 key는 무시하고 changed를 부르지 않는다', () => {
    const { log, changed } = setup();
    log.add({ key: 'same', kind: 'tool.start', tool: 'first' });
    log.add({ key: 'same', kind: 'tool.start', tool: 'second' });
    expect(log.list()).toHaveLength(1);
    expect(log.list()[0].tool).toBe('first');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('같은 key의 tool.start에 다른 turn 번호가 와도 기존 turn·at·기록 수를 바꾸지 않는다', () => {
    const { log, changed, tick } = setup();
    log.add({ key: 'live:old:start', kind: 'tool.start', runtimeSessionId: 'live', tool: 'shell', turn: 1 });
    tick(50);
    log.add({ key: 'live:old:start', kind: 'tool.start', runtimeSessionId: 'live', tool: 'shell', turn: 3 });
    expect(log.list()).toHaveLength(1);
    expect(log.list()[0]).toMatchObject({ key: 'live:old:start', turn: 1, at: 1_000 });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('상한으로 밀려난 key도 다시 들어오면 무시한다', () => {
    const { log } = setup(1);
    log.add({ key: 'old', kind: 'turn' });
    log.add({ key: 'new', kind: 'turn' });
    log.add({ key: 'old', kind: 'turn' });
    expect(log.list().map(item => item.key)).toEqual(['new']);
  });

  it('list는 복사본을 돌려줘서 바깥 수정이 기록을 바꾸지 않는다', () => {
    const { log } = setup();
    log.add({ key: 'a', kind: 'turn', detail: '원래' });
    log.list()[0].detail = '바뀜';
    expect(log.list()[0].detail).toBe('원래');
  });

  it('clear는 기록과 key를 비우고, 비어 있으면 changed를 부르지 않는다', () => {
    const { log, changed } = setup();
    log.clear();
    expect(changed).not.toHaveBeenCalled();
    log.add({ key: 'a', kind: 'turn' });
    log.clear();
    expect(log.list()).toEqual([]);
    expect(changed).toHaveBeenCalledTimes(2);
    log.add({ key: 'a', kind: 'turn' });
    expect(log.list()).toHaveLength(1);
  });
});
