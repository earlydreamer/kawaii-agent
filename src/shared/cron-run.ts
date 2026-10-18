/** 공식 v0.22.2 Desktop app/cron/open-cron-run.ts의 쓰기 판정. 시각은 epoch 초다. */
export interface CronRunLiveness {
  endedAt?: number;
  schedulerOwned?: boolean;
  isActive?: boolean;
  lastActive?: number;
}

export function isSyntheticCronOutput(id: string, source?: string): boolean {
  return source === "cron_output" || id.trim().startsWith("cron_output:");
}

/** 스케줄러가 생성하는 공식 저장 ID. 복원 후 목록 밖의 실행도 전송 전에 확인한다. */
export function isCronRunSessionId(id: string): boolean {
  return /^cron_.+_\d{8}_\d{6}$/.test(id.trim());
}

export function isResumableCronRun(run: CronRunLiveness, nowMs = Date.now()): boolean {
  if (run.endedAt != null) return true;
  if (typeof run.schedulerOwned === "boolean") return run.schedulerOwned;
  // 이 필드가 없는 이전 서버만 공식 300초 activity fallback을 사용한다.
  if (typeof run.isActive === "boolean") return run.isActive;
  return typeof run.lastActive === "number" && nowMs - run.lastActive * 1000 < 300_000;
}
