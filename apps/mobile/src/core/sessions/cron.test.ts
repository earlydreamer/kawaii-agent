import { describe, expect, it } from 'vitest';
import { parseCronJobs, parseCronRuns } from './cron';

const JOB_ERROR = '자동 실행 목록을 확인하지 못했어요.';
const RUN_ERROR = '실행 이력 응답 형식을 확인하지 못했어요.';
const PROFILE_ERROR = '다른 프로필의 실행 이력이 반환됐어요. 다시 불러와주세요.';

/** 서버 잡 행. 필드는 데스크톱 normalizeCronJob이 읽는 snake_case 이름이다. */
const job = (id: string, extra: Record<string, unknown> = {}) => ({ id, enabled: true, ...extra });
/** 서버 실행 이력 행. 시각은 epoch 초다. */
const run = (id: string, extra: Record<string, unknown> = {}) => ({ id, started_at: 1_700_000_000, ...extra });

describe('parseCronJobs', () => {
  it('배열이 아니면 목록 오류를 던진다', () => {
    expect(() => parseCronJobs({ jobs: [] })).toThrow(JOB_ERROR);
    expect(() => parseCronJobs(null)).toThrow(JOB_ERROR);
  });

  it('id가 비었거나 enabled가 boolean이 아니면 거부한다', () => {
    expect(() => parseCronJobs([{ id: '  ', enabled: true }])).toThrow(JOB_ERROR);
    expect(() => parseCronJobs([{ id: 'a' }])).toThrow(JOB_ERROR);
    expect(() => parseCronJobs(['bad'])).toThrow(JOB_ERROR);
  });

  it('중복 id는 거부한다', () => {
    expect(() => parseCronJobs([job('a'), job('a')])).toThrow(JOB_ERROR);
  });

  it('배달 대상은 origin과 쉼표 목록을 해석하지 않고 서버 문자열 그대로 보존한다', () => {
    const [row] = parseCronJobs([job('a', { deliver: 'origin,ntfy:topic', failure_deliver: 'origin' })]);
    expect(row).toMatchObject({ deliver: 'origin,ntfy:topic', failureDeliver: 'origin' });
  });

  it('name이 없으면 id를 쓰고 state가 없으면 scheduled를 쓴다', () => {
    const [row] = parseCronJobs([job('daily')]);
    expect(row).toMatchObject({ id: 'daily', name: 'daily', state: 'scheduled', enabled: true, running: false });
  });

  it('state는 서버 값 그대로 두며 enabled에 맞춰 바꾸지 않는다', () => {
    const [row] = parseCronJobs([job('a', { state: 'paused' })]);
    expect(row.state).toBe('paused');
    expect(row.enabled).toBe(true);
  });

  it('schedule_display·last_run_at·last_status는 서버 문자열 그대로 옮기고 공백만 있는 값은 버린다', () => {
    const [row] = parseCronJobs([job('a', {
      name: '아침 요약',
      schedule_display: '0 9 * * *',
      last_run_at: '2026-11-14T09:00:00Z',
      last_status: 'ok',
    })]);
    expect(row).toMatchObject({
      name: '아침 요약',
      scheduleDisplay: '0 9 * * *',
      lastRunAt: '2026-11-14T09:00:00Z',
      lastStatus: 'ok',
    });
    const [blank] = parseCronJobs([job('b', { schedule_display: '   ', last_status: '' })]);
    expect(blank.scheduleDisplay).toBeUndefined();
    expect(blank.lastStatus).toBeUndefined();
  });

  it('running은 latest_execution.status가 claimed·running일 때만 true다', () => {
    const exec = (status: unknown) => ({ latest_execution: { id: 'e1', status } });
    expect(parseCronJobs([job('a', exec('claimed'))])[0].running).toBe(true);
    expect(parseCronJobs([job('a', exec('running'))])[0].running).toBe(true);
    expect(parseCronJobs([job('a', exec('succeeded'))])[0].running).toBe(false);
    expect(parseCronJobs([job('a', exec('failed'))])[0].running).toBe(false);
    expect(parseCronJobs([job('a', { latest_execution: { status: 'running' } })])[0].running).toBe(false);
  });
});

describe('parseCronRuns', () => {
  const NOW = 1_700_000_000_000 + 60_000; // 방금 시작된 것처럼 보이는 고정 시각

  it('runs 배열이 없으면 이력 형식 오류를 던진다', () => {
    expect(() => parseCronRuns([], 'p1', NOW)).toThrow(RUN_ERROR);
    expect(() => parseCronRuns({ runs: 'x' }, 'p1', NOW)).toThrow(RUN_ERROR);
  });

  it('id가 비었거나 started_at이 유한한 숫자가 아니면 거부한다', () => {
    expect(() => parseCronRuns({ runs: [{ id: ' ', started_at: 1 }] }, 'p1', NOW)).toThrow(RUN_ERROR);
    expect(() => parseCronRuns({ runs: [{ id: 'r', started_at: '1' }] }, 'p1', NOW)).toThrow(RUN_ERROR);
  });

  it('다른 프로필의 행이 섞이면 프로필 오류를 던진다', () => {
    expect(() => parseCronRuns({ runs: [run('r', { profile: 'other' })] }, 'p1', NOW)).toThrow(PROFILE_ERROR);
  });

  it('started_at·ended_at 초를 ms로 바꾼다', () => {
    const [row] = parseCronRuns({ runs: [run('r1', { ended_at: 1_700_000_100 })] }, 'p1', NOW);
    expect(row.startedAtMs).toBe(1_700_000_000_000);
    expect(row.endedAtMs).toBe(1_700_000_100_000);
  });

  it('ended_at이 있는 끝난 실행은 읽기 전용이 아니다', () => {
    const [row] = parseCronRuns({ runs: [run('r1', { ended_at: 1_700_000_100, source: 'cron' })] }, 'p1', NOW);
    expect(row.output).toBe(false);
    expect(row.readOnly).toBe(false);
  });

  it('cron_output 행은 출력 행이며 읽기 전용이다', () => {
    const [bySource] = parseCronRuns({ runs: [run('r1', { source: 'cron_output', ended_at: 1_700_000_100 })] }, 'p1', NOW);
    expect(bySource).toMatchObject({ output: true, readOnly: true });
    const [byId] = parseCronRuns({ runs: [run('cron_output:abc')] }, 'p1', NOW);
    expect(byId).toMatchObject({ output: true, readOnly: true });
  });

  it('끝나지 않았고 스케줄러 소유도 아니며 last_active가 오래된 실행은 읽기 전용이다', () => {
    const [row] = parseCronRuns({
      runs: [run('r1', { scheduler_owned: false, is_active: false, last_active: 1_700_000_000 })],
    }, 'p1', NOW + 10 * 60_000);
    expect(row.output).toBe(false);
    expect(row.readOnly).toBe(true);
  });

  it('프로필이 같은 행과 프로필 필드가 없는 행은 허용한다', () => {
    const rows = parseCronRuns({ runs: [run('r1', { profile: 'p1' }), run('r2')] }, 'p1', NOW);
    expect(rows.map(r => r.id)).toEqual(['r1', 'r2']);
  });

  it('title·preview는 공백만 있으면 버린다', () => {
    const [row] = parseCronRuns({ runs: [run('r1', { title: '요약', preview: '  ' })] }, 'p1', NOW);
    expect(row.title).toBe('요약');
    expect(row.preview).toBeUndefined();
  });
});
