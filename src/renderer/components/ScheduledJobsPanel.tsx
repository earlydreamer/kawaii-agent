import { useEffect, useMemo, useRef, useState } from "react";
import type { ConnectionSummary, CronJobRunList, CronJobSummary } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";

type RunsState = {
  loading?: boolean;
  error?: string;
  list?: CronJobRunList;
};

const STATE_LABEL: Record<string, string> = {
  scheduled: "예약됨",
  paused: "일시정지",
  completed: "완료",
  error: "오류",
};

const EXECUTION_LABEL: Record<string, string> = {
  claimed: "실행 대기 중",
  running: "실행 중",
  completed: "완료",
  failed: "실패",
  unknown: "중단됨 — 결과 미확인",
};

const STATUS_LABEL: Record<string, string> = {
  ok: "성공",
  error: "실패",
  blocked_config: "설정 차단",
};

function formatIso(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function formatEpoch(sec?: number): string {
  if (sec === undefined) return "—";
  return new Date(sec * 1000).toLocaleString();
}

/**
 * 예약 작업 목록·실행 이력 — `GET /api/cron/jobs` + `/runs` 읽기 전용 표면.
 * 실행 주체는 서버 측 스케줄러다(C01 계약): 이 패널은 캐시된 서버 상태를 보여줄 뿐
 * 잡을 실행·재시도하지 않는다. "실행 중" 표시는 `latest_execution`의
 * claimed/running에서만 온다 — 과거 실행 상태를 현재 실행으로 표시하지 않는다.
 */
export function ScheduledJobsPanel({ target, disabled }: {
  target: Pick<ConnectionSummary, "baseUrl" | "profileId">;
  disabled: boolean;
}) {
  const [jobs, setJobs] = useState<CronJobSummary[]>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [runs, setRuns] = useState<Record<string, RunsState>>({});
  const mounted = useRef(true);
  const epoch = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // 대상이 바뀌면 전부 초기화 — 이전 프로필의 잡·이력이 새 대상에 섞이지 않게 한다.
  useEffect(() => {
    ++epoch.current;
    setJobs(undefined);
    setError(undefined);
    setLoading(false);
    setExpanded({});
    setRuns({});
  }, [target.baseUrl, target.profileId]);

  async function load() {
    const requestEpoch = epoch.current;
    setLoading(true);
    setError(undefined);
    try {
      const result = await window.agentClient.getCronJobs(target);
      if (mounted.current && requestEpoch === epoch.current) setJobs(result);
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) setError(toErrorMessage(reason));
    } finally {
      if (mounted.current && requestEpoch === epoch.current) setLoading(false);
    }
  }

  async function loadRuns(jobId: string) {
    const requestEpoch = epoch.current;
    setRuns((prev) => ({ ...prev, [jobId]: { ...prev[jobId], loading: true, error: undefined } }));
    try {
      const result = await window.agentClient.getCronJobRuns(jobId, target);
      if (mounted.current && requestEpoch === epoch.current) {
        setRuns((prev) => ({ ...prev, [jobId]: { list: result } }));
      }
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) {
        setRuns((prev) => ({ ...prev, [jobId]: { error: toErrorMessage(reason) } }));
      }
    }
  }

  function toggleRuns(jobId: string) {
    const next = !expanded[jobId];
    setExpanded((prev) => ({ ...prev, [jobId]: next }));
    if (next && !runs[jobId]?.list && !runs[jobId]?.loading) void loadRuns(jobId);
  }

  const busy = disabled || loading;
  const overdue = (job: CronJobSummary) =>
    job.enabled && job.state === "scheduled" && job.nextRunAt !== undefined
      && !Number.isNaN(new Date(job.nextRunAt).getTime()) && new Date(job.nextRunAt).getTime() < Date.now();

  const sorted = useMemo(() => (jobs ?? []).slice(), [jobs]);

  return <section className="scheduled-jobs-panel" aria-label="예약 작업">
    <h3>예약 작업</h3>
    <p className="muted">
      {target.profileId ? `${target.profileId} 프로필` : "서버 기본 프로필"}에 저장된 예약 작업이에요.
      실행은 서버 측 스케줄러가 담당해요 — 이 목록은 조회만 해요.
    </p>
    <div className="button-row">
      <button className="quiet-button" type="button" disabled={busy} onClick={() => void load()}>
        {loading ? "불러오는 중…" : "목록 불러오기"}
      </button>
    </div>
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    {jobs && jobs.length === 0 ? <p className="muted">등록된 예약 작업이 없어요.</p> : null}
    {sorted.length > 0 ? <ul className="credential-list cron-job-list">
      {sorted.map((job) => {
        const live = job.latestExecution
          && (job.latestExecution.status === "claimed" || job.latestExecution.status === "running");
        const isExpanded = expanded[job.id] === true;
        const rs = runs[job.id];
        return <li key={job.id} className="credential-row cron-job-row">
          <div className="credential-head">
            <strong>{job.name}</strong>
            <span className="cron-state-badge">{STATE_LABEL[job.state] ?? job.state}</span>
            {!job.enabled && job.state !== "paused" ? <span className="muted">비활성</span> : null}
            {live ? <span className="cron-live-badge">{EXECUTION_LABEL[job.latestExecution!.status]}</span> : null}
          </div>
          <p className="muted">
            {job.scheduleDisplay ?? job.scheduleKind ?? "일정 없음"}
            {job.nextRunAt ? ` · 다음 ${formatIso(job.nextRunAt)}` : ""}
            {overdue(job) ? " · 예정 시각이 지났어 — 다음 스케줄러 tick에서 실행돼요" : ""}
          </p>
          {job.lastRunAt ? <p className="muted">
            마지막 실행 {formatIso(job.lastRunAt)}
            {job.lastStatus ? ` · ${STATUS_LABEL[job.lastStatus] ?? job.lastStatus}` : ""}
            {job.failureStreak > 0 ? ` · 연속 실패 ${job.failureStreak}회` : ""}
          </p> : null}
          {job.lastError ? <p className="error-banner" role="alert">{job.lastError}</p> : null}
          {job.lastDeliveryError ? <p className="muted">전달 실패: {job.lastDeliveryError}</p> : null}
          {job.latestExecution && !live && job.latestExecution.status === "unknown" ? (
            <p className="muted">마지막 실행이 중단됐어 — 실행 주체 프로세스가 종료돼 결과를 확인할 수 없어요.</p>
          ) : null}
          {job.deliver && job.deliver !== "local" ? <p className="muted">전달 대상: {job.deliver}</p> : null}
          <div className="button-row">
            <button className="quiet-button" type="button" disabled={disabled}
              aria-expanded={isExpanded}
              onClick={() => toggleRuns(job.id)}>
              {isExpanded ? "이력 닫기" : "실행 이력"}
            </button>
          </div>
          {isExpanded ? <div className="cron-runs">
            {rs?.loading ? <p className="muted">이력을 불러오는 중…</p> : null}
            {rs?.error ? <p className="error-banner" role="alert">{rs.error}</p> : null}
            {rs?.list ? (
              rs.list.runs.length === 0 ? (
                <p className="muted">
                  기록된 실행 세션이 없어요. 스크립트만 실행하는 작업은 세션 이력을 남기지 않아요
                  — 마지막 실행 시각과 상태를 위에서 확인해줘요.
                </p>
              ) : (
                <ul className="credential-list">
                  {rs.list.runs.map((run) => (
                    <li key={run.id} className="credential-row cron-run-row">
                      <div className="credential-head">
                        <span>{formatEpoch(run.startedAt)}</span>
                        {run.isActive ? <span className="cron-live-badge">진행 중</span> : null}
                        {run.archived ? <span className="muted">보관됨</span> : null}
                      </div>
                      <p className="muted">
                        {run.endedAt !== undefined ? `종료 ${formatEpoch(run.endedAt)}` : "종료 기록 없음"}
                        {run.messageCount !== undefined ? ` · 메시지 ${run.messageCount}` : ""}
                      </p>
                      {run.preview ? <p className="muted cron-run-preview">{run.preview}</p> : null}
                    </li>
                  ))}
                </ul>
              )
            ) : null}
            {!rs?.loading && !rs?.error && !rs?.list ? null : null}
          </div> : null}
        </li>;
      })}
    </ul> : null}
  </section>;
}
