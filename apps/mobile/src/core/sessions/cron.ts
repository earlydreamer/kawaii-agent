/**
 * 모바일 자동 실행 잡 목록과 실행 이력 파싱. 데스크톱 `src/main/management/cron.ts`의
 * normalizeCronJob·getCronJobRuns 매핑을 따르되, 모바일 화면에 필요한 필드만 남긴다.
 * 서버가 준 값만 쓰고 성공·진행률·읽기 가능 여부를 추정해 채우지 않는다.
 */
import { isResumableCronRun, isSyntheticCronOutput } from '../../../../../src/shared/cron-run';

export interface CronJobRow {
  id: string;
  name: string;
  scheduleDisplay?: string;
  enabled: boolean;
  state: string;
  lastRunAt?: string;
  lastStatus?: string;
  running: boolean;
  deliver?: string;
  failureDeliver?: string;
}

export interface CronRunRow {
  id: string;
  title?: string;
  preview?: string;
  startedAtMs: number;
  endedAtMs?: number;
  output: boolean;
  readOnly: boolean;
}

const JOB_ERROR = '자동 실행 목록을 확인하지 못했어요.';
const RUN_ERROR = '실행 이력 응답 형식을 확인하지 못했어요.';
const PROFILE_ERROR = '다른 프로필의 실행 이력이 반환됐어요. 다시 불러와주세요.';

/** 데스크톱 optStr과 같다. 공백만 있는 문자열은 없는 값으로 본다. */
const optStr = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);
const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v as Record<string, unknown> : {});

/** `GET /api/cron/jobs` 응답의 잡 목록. 배열이 아니거나 행이 하나라도 잘못되면 전체를 거부한다. */
export function parseCronJobs(payload: unknown): CronJobRow[] {
  if (!Array.isArray(payload)) throw new Error(JOB_ERROR);
  const ids = new Set<string>();
  return (payload as unknown[]).map((raw) => {
    const j = asRecord(raw);
    if (typeof j.id !== 'string' || !j.id.trim() || ids.has(j.id) || typeof j.enabled !== 'boolean') {
      throw new Error(JOB_ERROR);
    }
    ids.add(j.id);
    const latest = j.latest_execution && typeof j.latest_execution === 'object'
      ? j.latest_execution as Record<string, unknown> : undefined;
    const running = !!latest && typeof latest.id === 'string'
      && typeof latest.status === 'string' && (latest.status === 'claimed' || latest.status === 'running');
    return {
      id: j.id,
      name: optStr(j.name) ?? j.id,
      scheduleDisplay: optStr(j.schedule_display),
      enabled: j.enabled,
      state: optStr(j.state) ?? 'scheduled',
      lastRunAt: optStr(j.last_run_at),
      lastStatus: optStr(j.last_status),
      running,
      ...(optStr(j.deliver) ? { deliver: optStr(j.deliver) } : {}),
      ...(optStr(j.failure_deliver) ? { failureDeliver: optStr(j.failure_deliver) } : {}),
    };
  });
}

/**
 * `GET /api/cron/jobs/{id}/runs` 응답의 실행 이력. 시각은 서버 epoch 초이고, 쓰기 판정은
 * 공유 `isResumableCronRun`에 초 단위 값 그대로 넘긴 뒤 화면용 ms 값만 출력한다.
 */
export function parseCronRuns(payload: unknown, profile: string, nowMs = Date.now()): CronRunRow[] {
  const item = asRecord(payload);
  if (!Array.isArray(item.runs)) throw new Error(RUN_ERROR);
  return (item.runs as unknown[]).map((raw) => {
    const s = asRecord(raw);
    if (typeof s.id !== 'string' || !s.id.trim() || typeof s.started_at !== 'number' || !Number.isFinite(s.started_at)) {
      throw new Error(RUN_ERROR);
    }
    if (typeof s.profile === 'string' && s.profile !== profile) throw new Error(PROFILE_ERROR);
    const endedAt = typeof s.ended_at === 'number' && Number.isFinite(s.ended_at) ? s.ended_at : undefined;
    const lastActive = typeof s.last_active === 'number' && Number.isFinite(s.last_active) ? s.last_active : undefined;
    const output = isSyntheticCronOutput(s.id, optStr(s.source));
    const readOnly = output || !isResumableCronRun({
      endedAt,
      lastActive,
      schedulerOwned: typeof s.scheduler_owned === 'boolean' ? s.scheduler_owned : undefined,
      isActive: typeof s.is_active === 'boolean' ? s.is_active : undefined,
    }, nowMs);
    return {
      id: s.id,
      title: optStr(s.title),
      preview: optStr(s.preview),
      startedAtMs: s.started_at * 1000,
      ...(endedAt !== undefined ? { endedAtMs: endedAt * 1000 } : {}),
      output,
      readOnly,
    };
  });
}
