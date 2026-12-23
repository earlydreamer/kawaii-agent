import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ConnectionSummary,
  CronDeliveryTarget,
  CronJobInput,
  CronJobRunList,
  CronJobSummary,
  CronEditorOptions, ProfileSkillSummary, ToolsetSummary,
} from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";
import { isResumableCronRun, isSyntheticCronOutput } from "../../shared/cron-run";
import { cronDraft, cronDraftInput, type CronDraft as Draft } from "../lib/cron-editor";

type RunsState = {
  loading?: boolean;
  error?: string;
  list?: CronJobRunList;
};

/** 생성·편집 폼의 초안 — 편집에서 schedule을 비우면 서버의 현재 일정을 유지한다. */
const EMPTY_DRAFT: Draft = cronDraft();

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

function isTerminal(job: CronJobSummary): boolean {
  return job.state === "completed" || job.state === "error";
}

function targetLabel(t: CronDeliveryTarget): string {
  const base = t.id === "local" ? "local — 서버 파일로만 저장" : (t.name ?? t.id);
  // C01: `local`·`bot-chat:<프로필>`만 1차 검증 대상 — 그 외 대상은 미검증으로 표기한다.
  const verified = t.id === "local" || t.id.startsWith("bot-chat:");
  const suffix = t.homeTargetSet === false ? " · 홈 채널 미설정" : verified ? "" : " · 미검증";
  return `${base}${suffix}`;
}

/**
 * 예약 작업 목록·실행 이력·생성·편집·일시정지·재개·삭제 표면.
 * 실행 주체는 서버 측 스케줄러다(C01 계약): 보기·편집만으로는 잡이 실행되지 않고,
 * 수동 실행은 C04 범위라 이 패널에 없다. mutation 성공 뒤에는 항상 목록을
 * 서버에서 다시 불러와 표시를 맞춘다. `completed`/`error`는 끝난 잡이라
 * 재개·일시정지를 보내지 않는다.
 */
export function ScheduledJobsPanel({ target, disabled }: {
  target: Pick<ConnectionSummary, "baseUrl" | "profileId">;
  disabled: boolean;
}) {
  const [jobs, setJobs] = useState<CronJobSummary[]>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [runs, setRuns] = useState<Record<string, RunsState>>({});
  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [editing, setEditing] = useState<{ jobId: string; draft: Draft; original: CronJobSummary }>();
  const [confirmDelete, setConfirmDelete] = useState<string>();
  const [mutating, setMutating] = useState<Record<string, boolean>>({});
  const [triggering, setTriggering] = useState<Record<string, boolean>>({});
  const [formError, setFormError] = useState<string>();
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [targets, setTargets] = useState<CronDeliveryTarget[]>();
  const [targetsError, setTargetsError] = useState<string>();
  const [advanced, setAdvanced] = useState<CronEditorOptions>();
  const [profileSkills, setProfileSkills] = useState<ProfileSkillSummary[]>([]);
  const [toolsets, setToolsets] = useState<ToolsetSummary[]>([]);
  const [advancedError, setAdvancedError] = useState<string>();
  const mounted = useRef(true);
  const epoch = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // 대상이 바뀌면 전부 초기화 — 이전 프로필의 잡·이력·초안이 새 대상에 섞이지 않게 한다.
  useEffect(() => {
    ++epoch.current;
    setJobs(undefined);
    setError(undefined);
    setNotice(undefined);
    setLoading(false);
    setExpanded({});
    setRuns({});
    setCreateOpen(false);
    setDraft(EMPTY_DRAFT);
    setEditing(undefined);
    setConfirmDelete(undefined);
    setMutating({});
    setTriggering({});
    setFormError(undefined);
    setRowError({});
    setTargets(undefined);
    setTargetsError(undefined);
    setAdvanced(undefined); setProfileSkills([]); setToolsets([]); setAdvancedError(undefined);
    if (target.profileId) void load();
  }, [target.baseUrl, target.profileId]);

  const fresh = (requestEpoch: number) => mounted.current && requestEpoch === epoch.current;

  async function loadAdvanced() {
    const requestEpoch = epoch.current;
    const results = await Promise.allSettled([
      Promise.resolve().then(() => window.agentClient.getCronEditorOptions(target)),
      Promise.resolve().then(() => window.agentClient.getProfileSkills(target)),
      Promise.resolve().then(() => window.agentClient.getToolsets(target)),
    ]);
    if (!fresh(requestEpoch)) return;
    const [options, skills, tools] = results;
    if (options.status === "fulfilled") setAdvanced(options.value);
    if (skills.status === "fulfilled") setProfileSkills(skills.value.skills);
    if (tools.status === "fulfilled") setToolsets(tools.value);
    setAdvancedError(results.some(result => result.status === "rejected") ? "일부 고급 입력 지원·선택지를 읽지 못했어요. 확인한 선택지와 기존 값을 유지해 주세요." : undefined);
  }

  async function load() {
    const requestEpoch = epoch.current;
    setLoading(true);
    setError(undefined);
    try {
      const result = await window.agentClient.getCronJobs(target);
      if (fresh(requestEpoch)) setJobs(result);
    } catch (reason) {
      if (fresh(requestEpoch)) setError(toErrorMessage(reason));
    } finally {
      if (fresh(requestEpoch)) setLoading(false);
    }
  }

  async function loadTargets() {
    const requestEpoch = epoch.current;
    setTargetsError(undefined);
    try {
      const result = await window.agentClient.getCronDeliveryTargets(target);
      if (fresh(requestEpoch)) setTargets(result);
    } catch (reason) {
      if (fresh(requestEpoch)) {
        setTargetsError(toErrorMessage(reason));
        setTargets([{ id: "local", name: "Local (save only)", homeTargetSet: true }]);
      }
    }
  }

  async function loadRuns(jobId: string) {
    const requestEpoch = epoch.current;
    setRuns((prev) => ({ ...prev, [jobId]: { ...prev[jobId], loading: true, error: undefined } }));
    try {
      const result = await window.agentClient.getCronJobRuns(jobId, target);
      if (fresh(requestEpoch)) setRuns((prev) => ({ ...prev, [jobId]: { list: result } }));
    } catch (reason) {
      if (fresh(requestEpoch)) setRuns((prev) => ({ ...prev, [jobId]: { error: toErrorMessage(reason) } }));
    }
  }

  function toggleRuns(jobId: string) {
    const next = !expanded[jobId];
    setExpanded((prev) => ({ ...prev, [jobId]: next }));
    if (next && !runs[jobId]?.list && !runs[jobId]?.loading) void loadRuns(jobId);
  }

  function openCreate() {
    setCreateOpen(true);
    setFormError(undefined);
    setNotice(undefined);
    if (!targets) void loadTargets();
    void loadAdvanced();
  }

  function openEdit(job: CronJobSummary) {
    setEditing({
      jobId: job.id,
      draft: cronDraft(job), original: job,
    });
    setConfirmDelete(undefined);
    setNotice(undefined);
    setRowError((prev) => ({ ...prev, [job.id]: "" }));
    if (!targets) void loadTargets();
    void loadAdvanced();
  }

  function draftToInput(d: Draft, forUpdate: boolean): CronJobInput {
    return cronDraftInput(d, forUpdate ? editing?.original : undefined);
  }

  function flag(key: string, on: boolean) {
    setMutating((prev) => ({ ...prev, [key]: on }));
  }

  async function submitCreate() {
    const requestEpoch = epoch.current;
    flag("create", true);
    setFormError(undefined);
    setNotice(undefined);
    try {
      const result = await window.agentClient.createCronJob(draftToInput(draft, false), target);
      if (!fresh(requestEpoch)) return;
      if (result.jobSaved || result.outcomeUnknown) {
        setNotice(result.outcomeUnknown
          ? (result.error ?? "생성 접수 여부를 확인하지 못했어요. 재생성하지 말고 목록에서 확인해 주세요.")
          : `잡은 저장됐지만 등록·설정 확인을 마치지 못했어요${result.error ? ` — ${result.error}` : ""}. 같은 잡을 다시 만들지 말고 목록에서 확인해 주세요.`);
        setCreateOpen(false);
        setDraft(EMPTY_DRAFT);
        await load();
        return;
      }
      if (!result.ok) {
        setFormError(result.error ?? "저장하지 못했어요.");
        return;
      }
      setNotice("예약 작업을 만들고 목록을 다시 불러왔어요.");
      setCreateOpen(false);
      setDraft(EMPTY_DRAFT);
      await load();
    } catch (reason) {
      if (fresh(requestEpoch)) setFormError(toErrorMessage(reason));
    } finally {
      if (fresh(requestEpoch)) flag("create", false);
    }
  }

  async function submitEdit() {
    if (!editing) return;
    const requestEpoch = epoch.current;
    const jobId = editing.jobId;
    flag(jobId, true);
    setRowError((prev) => ({ ...prev, [jobId]: "" }));
    setNotice(undefined);
    try {
      const result = await window.agentClient.updateCronJob(jobId, draftToInput(editing.draft, true), target);
      if (!fresh(requestEpoch)) return;
      if (!result.ok) {
        setRowError((prev) => ({ ...prev, [jobId]: result.error ?? "수정하지 못했어요." }));
        if (result.jobSaved) { setEditing(undefined); await load(); }
        return;
      }
      setNotice("예약 작업을 수정하고 목록을 다시 불러왔어요.");
      setEditing(undefined);
      await load();
    } catch (reason) {
      if (fresh(requestEpoch)) setRowError((prev) => ({ ...prev, [jobId]: toErrorMessage(reason) }));
    } finally {
      if (fresh(requestEpoch)) flag(jobId, false);
    }
  }

  async function togglePaused(job: CronJobSummary) {
    const requestEpoch = epoch.current;
    const paused = job.enabled;
    flag(job.id, true);
    setRowError((prev) => ({ ...prev, [job.id]: "" }));
    setNotice(undefined);
    try {
      const result = await window.agentClient.setCronJobPaused(job.id, paused, target);
      if (!fresh(requestEpoch)) return;
      if (!result.ok) {
        setRowError((prev) => ({ ...prev, [job.id]: result.error ?? "상태를 바꾸지 못했어요." }));
        return;
      }
      setNotice(paused ? "예약 작업을 일시정지하고 목록을 다시 불러왔어요." : "예약 작업을 다시 켜고 목록을 다시 불러왔어요.");
      await load();
    } catch (reason) {
      if (fresh(requestEpoch)) setRowError((prev) => ({ ...prev, [job.id]: toErrorMessage(reason) }));
    } finally {
      if (fresh(requestEpoch)) flag(job.id, false);
    }
  }

  /**
   * 수동 실행 — trigger는 동기 호출이라 반환 시점에 실행이 끝나 있다.
   * in-flight 동안은 그 잡의 실행 버튼만 잠가 중복 클릭·자동 재실행을 막고,
   * 결과는 돌아온 잡의 lastStatus로 표시한 뒤 목록을 다시 불러온다.
   * 응답 미수신(끊김·타임아웃·대상 변경)은 실패로 단정하지 않고 재조회로 회수한다.
   */
  async function trigger(job: CronJobSummary) {
    const requestEpoch = epoch.current;
    setTriggering((prev) => ({ ...prev, [job.id]: true }));
    setRowError((prev) => ({ ...prev, [job.id]: "" }));
    setNotice(undefined);
    try {
      const result = await window.agentClient.triggerCronJob(job.id, target);
      if (!fresh(requestEpoch)) return;
      if (result.ok) {
        const status = result.job?.lastStatus ? (STATUS_LABEL[result.job.lastStatus] ?? result.job.lastStatus) : undefined;
        setNotice(status ? `'${job.name}' 실행이 끝났어요 — ${status}.` : `'${job.name}' 실행이 끝났어요.`);
      } else if (result.conflict) {
        setRowError((prev) => ({ ...prev, [job.id]: result.error ?? "실행 요청이 충돌했어요. 목록과 이력을 다시 확인해 주세요." }));
      } else if (result.outcomeUnknown) {
        setRowError((prev) => ({ ...prev, [job.id]: result.error ?? "실행 결과를 확인하지 못했어요." }));
      } else {
        setRowError((prev) => ({ ...prev, [job.id]: result.error ?? "실행하지 못했어요." }));
      }
      await load();
    } catch (reason) {
      if (fresh(requestEpoch)) {
        setRowError((prev) => ({ ...prev, [job.id]: toErrorMessage(reason) }));
        await load();
      }
    } finally {
      if (fresh(requestEpoch)) setTriggering((prev) => ({ ...prev, [job.id]: false }));
    }
  }

  async function remove(job: CronJobSummary) {
    const requestEpoch = epoch.current;
    flag(job.id, true);
    setRowError((prev) => ({ ...prev, [job.id]: "" }));
    setNotice(undefined);
    try {
      const result = await window.agentClient.deleteCronJob(job.id, target);
      if (!fresh(requestEpoch)) return;
      if (!result.ok) {
        setRowError((prev) => ({ ...prev, [job.id]: result.error ?? "삭제하지 못했어요." }));
        return;
      }
      setConfirmDelete(undefined);
      setNotice("예약 작업을 삭제하고 목록을 다시 불러왔어요.");
      await load();
    } catch (reason) {
      if (fresh(requestEpoch)) {
        setConfirmDelete(undefined);
        setRowError((prev) => ({ ...prev, [job.id]: toErrorMessage(reason) }));
      }
    } finally {
      if (fresh(requestEpoch)) flag(job.id, false);
    }
  }

  const busy = disabled || loading;
  const overdue = (job: CronJobSummary) =>
    job.enabled && job.state === "scheduled" && job.nextRunAt !== undefined
      && !Number.isNaN(new Date(job.nextRunAt).getTime()) && new Date(job.nextRunAt).getTime() < Date.now();

  const sorted = useMemo(() => (jobs ?? []).slice(), [jobs]);

  function jobForm(d: Draft, setD: (patch: Partial<Draft>) => void, busyForm: boolean, original?: CronJobSummary) {
    const supports = (key: string) => advanced?.fields.includes(key) === true;
    const choose = (label: string, selected: string[], available: Array<{ id: string; name: string }>, onChange: (value: string[]) => void) => {
      const rows = [...available, ...selected.filter(id => !available.some(row => row.id === id)).map(id => ({ id, name: `${id} (기존 값·현재 선택지에 없음)` }))];
      return <fieldset disabled={busyForm}><legend>{label}</legend>{rows.length ? rows.map(row => <label key={row.id} className="cron-check">
        <input type="checkbox" checked={selected.includes(row.id)} onChange={event => onChange(event.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />
        <span>{row.name}</span></label>) : <span className="muted">확인한 선택지가 없어요. 기존 값은 유지해요.</span>}</fieldset>;
    };
    return <div className="cron-job-form">
      <label className="cron-field">
        <span>이름 <span className="muted">(비우면 id 표시)</span></span>
        <input value={d.name} disabled={busyForm} onChange={(e) => setD({ name: e.target.value })}
          placeholder="예: 매일 아침 브리핑" />
      </label>
      <label className="cron-field">
        <span>일정</span>
        <input value={d.schedule} disabled={busyForm} onChange={(e) => setD({ schedule: e.target.value })}
          placeholder="every 1h · 30 9 * * * · at 2026-09-18 09:00" />
        <span className="muted cron-hint">서버가 다시 해석해 다음 실행 시각을 계산해요. 편집에서 비우면 현재 일정을 유지해요.</span>
      </label>
      <label className="cron-check">
        <input type="checkbox" checked={d.noAgent} disabled={busyForm}
          onChange={(e) => setD({ noAgent: e.target.checked })} />
        <span>프롬프트 없이 스크립트만 실행 (no_agent)</span>
      </label>
      {d.noAgent ? (
        <label className="cron-field">
          <span>스크립트 파일명</span>
          <input value={d.script} disabled={busyForm} onChange={(e) => setD({ script: e.target.value })}
            placeholder="backup.py" />
          <span className="muted cron-hint">프로필의 scripts/ 아래에 둔 파일명이에요.</span>
        </label>
      ) : (
        <label className="cron-field">
          <span>프롬프트</span>
          <textarea rows={3} value={d.prompt} disabled={busyForm} onChange={(e) => setD({ prompt: e.target.value })}
            placeholder="예약마다 에이전트에게 보낼 지시" />
        </label>
      )}
      <label className="cron-field">
        <span>전달 대상</span>
        <select value={d.deliver} disabled={busyForm} onChange={(e) => setD({ deliver: e.target.value })}>
          {(targets ?? [{ id: "local", name: "Local (save only)", homeTargetSet: true }]).map((t) => (
            <option key={t.id} value={t.id}>{targetLabel(t)}</option>
          ))}
        </select>
        {targetsError ? <span className="muted cron-hint">전달 대상을 불러오지 못했어요({targetsError}) — local로만 저장할 수 있어요.</span> : null}
      </label>
      <details>
        <summary>고급 예약 설정</summary>
        {advancedError ? <p className="muted">{advancedError}</p> : null}
        {!advanced ? <p className="muted">서버의 고급 입력 지원을 확인한 뒤 선택할 수 있어요. 기본 필드는 계속 쓸 수 있어요.</p> : null}
        {supports("model") && supports("provider") && !d.noAgent ? <label className="cron-field"><span>실행 모델·제공자</span>
          <select aria-label="예약 실행 모델" value={d.modelChoice} disabled={busyForm} onChange={event => setD({ modelChoice: event.target.value })}>
            <option value="">서버 프로필 기본값</option>
            {d.modelChoice && !advanced!.models.some(model => JSON.stringify([model.provider, model.id]) === d.modelChoice)
              ? <option value={d.modelChoice} disabled>기존 모델 설정 {d.modelChoice}</option> : null}
            {advanced!.models.map(model => <option key={JSON.stringify([model.provider, model.id])} value={JSON.stringify([model.provider, model.id])}>{model.id} · {model.provider}</option>)}
          </select></label> : null}
        {supports("skills") && !d.noAgent ? choose("실행 스킬", d.skills, profileSkills.filter(skill => skill.enabled).map(skill => ({ id: skill.name, name: skill.name })), skills => setD({ skills })) : null}
        {supports("workdir") ? <label className="cron-field"><span>서버 작업 경로</span><input aria-label="서버 작업 경로" value={d.workdir} disabled={busyForm} onChange={event => setD({ workdir: event.target.value })} />
          <span className="muted cron-hint">연결한 서버의 경로예요. 비우면 서버 기본값을 사용해요.</span></label> : null}
        {supports("repeat") ? <label className="cron-field"><span>반복 횟수</span><input aria-label="반복 횟수" type="number" min="1" step="1" value={d.repeat} disabled={busyForm} onChange={event => setD({ repeat: event.target.value })} />
          <span className="muted cron-hint">총 실행 횟수예요{original?.repeat ? ` · 완료 ${original.repeat.completed}회` : ""}. 생성에서 비우면 일정의 서버 기본값, 편집에서 지우면 횟수 제한을 해제해요. 유한 횟수는 일시정지 상태로 저장·확인한 뒤 활성화해요.</span></label> : null}
        {supports("enabled_toolsets") && !d.noAgent ? <div>
          <label className="cron-field"><span>도구 구성 범위</span><select aria-label="도구 구성 범위" value={d.enabledToolsets === null ? "inherit" : "selected"} disabled={busyForm}
            onChange={event => setD({ enabledToolsets: event.target.value === "inherit" ? null : [] })}><option value="inherit">서버 기본값 상속</option><option value="selected">선택한 구성만</option></select></label>
          {d.enabledToolsets !== null ? choose("허용 도구 구성", d.enabledToolsets, toolsets.map(tool => ({ id: tool.name, name: tool.label || tool.name })), enabledToolsets => setD({ enabledToolsets })) : null}
          <p className="muted cron-hint">이 안정판 REST 경로에서는 빈 허용 목록을 새로 저장할 수 없어요. 기존의 빈 목록은 바꾸지 않으면 유지돼요.</p>
        </div> : null}
        {supports("context_from") ? choose("참조할 예약 결과", d.contextFrom, [{ id: "self", name: "이 작업의 이전 결과 (self)" }, ...(jobs ?? []).filter(job => job.id !== original?.id).map(job => ({ id: job.id, name: job.name }))], contextFrom => setD({ contextFrom })) : null}
      </details>
    </div>;
  }

  return <section className="scheduled-jobs-panel" aria-label="예약 작업">
    <h3>예약 작업</h3>
    <p className="muted">
      {target.profileId ? `${target.profileId} 프로필` : "서버 기본 프로필"}에 저장된 예약 작업이에요.
      최신 상태와 실행 결과는 목록을 다시 불러와 확인해 주세요.
    </p>
    <div className="button-row">
      <button className="quiet-button" type="button" disabled={busy} onClick={() => void load()}>
        {loading ? "불러오는 중…" : "목록 불러오기"}
      </button>
      <button className="quiet-button" type="button" disabled={busy}
        onClick={() => (createOpen ? setCreateOpen(false) : openCreate())}>
        {createOpen ? "작성 닫기" : "새 예약 작업"}
      </button>
    </div>
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    {notice ? <p className="muted" role="status">{notice}</p> : null}
    {createOpen ? <div className="credential-row cron-job-row cron-job-editor">
      <div className="credential-head"><strong>새 예약 작업</strong></div>
      {jobForm(draft, (patch) => setDraft((prev) => ({ ...prev, ...patch })), busy || mutating.create === true)}
      {formError ? <p className="error-banner" role="alert">{formError}</p> : null}
      <div className="button-row">
        <button className="quiet-button" type="button" disabled={busy || mutating.create === true}
          onClick={() => void submitCreate()}>
          {mutating.create === true ? "저장 중…" : "저장"}
        </button>
        <button className="quiet-button" type="button" disabled={mutating.create === true}
          onClick={() => { setCreateOpen(false); setFormError(undefined); }}>
          취소
        </button>
      </div>
    </div> : null}
    {jobs && jobs.length === 0 ? <p className="muted">등록된 예약 작업이 없어요.</p> : null}
    {sorted.length > 0 ? <ul className="credential-list cron-job-list">
      {sorted.map((job) => {
        const live = job.latestExecution
          && (job.latestExecution.status === "claimed" || job.latestExecution.status === "running");
        const isExpanded = expanded[job.id] === true;
        const rs = runs[job.id];
        const terminal = isTerminal(job);
        const rowBusy = mutating[job.id] === true;
        const isEditing = editing?.jobId === job.id;
        return <li key={job.id} className="credential-row cron-job-row">
          <div className="credential-head">
            <strong>{job.name}</strong>
            <span className="cron-state-badge">{STATE_LABEL[job.state] ?? job.state}</span>
            {!job.enabled && job.state !== "paused" ? <span className="muted">비활성</span> : null}
            {live ? <span className="cron-live-badge">{EXECUTION_LABEL[job.latestExecution!.status]}</span> : null}
          </div>
          <p className="muted">
            {job.scheduleDisplay ?? job.scheduleKind ?? "일정 없음"}
            {job.nextRunAt ? ` · 저장된 예약 시각 ${formatIso(job.nextRunAt)}` : ""}
            {overdue(job) ? " · 예정 시각이 지났어요 — 목록을 다시 불러와 실행 결과를 확인해 주세요" : ""}
          </p>
          {job.lastRunAt ? <p className="muted">
            마지막 실행 {formatIso(job.lastRunAt)}
            {job.lastStatus ? ` · ${STATUS_LABEL[job.lastStatus] ?? job.lastStatus}` : ""}
            {job.failureStreak > 0 ? ` · 연속 실패 ${job.failureStreak}회` : ""}
          </p> : null}
          {job.lastError ? <p className="error-banner" role="alert">{job.lastError}</p> : null}
          {job.lastDeliveryError ? <p className="muted">전달 실패: {job.lastDeliveryError}</p> : null}
          {job.latestExecution && !live && job.latestExecution.status === "unknown" ? (
            <p className="muted">마지막 실행이 중단됐어요 — 실행 주체 프로세스가 종료돼 결과를 확인할 수 없어요.</p>
          ) : null}
          {job.deliver && job.deliver !== "local" ? <p className="muted">전달 대상: {job.deliver}</p> : null}
          {rowError[job.id] ? <p className="error-banner" role="alert">{rowError[job.id]}</p> : null}
          {isEditing && editing ? <div className="cron-job-editor">
            {jobForm(editing.draft, (patch) => setEditing({ ...editing, draft: { ...editing.draft, ...patch } }), disabled || rowBusy, editing.original)}
            <div className="button-row">
              <button className="quiet-button" type="button" disabled={disabled || rowBusy}
                onClick={() => void submitEdit()}>
                {rowBusy ? "저장 중…" : "수정 저장"}
              </button>
              <button className="quiet-button" type="button" disabled={rowBusy} onClick={() => setEditing(undefined)}>
                편집 닫기
              </button>
            </div>
          </div> : null}
          <div className="button-row">
            <button className="quiet-button" type="button" disabled={disabled || rowBusy}
              aria-expanded={isExpanded}
              onClick={() => toggleRuns(job.id)}>
              {isExpanded ? "이력 닫기" : "실행 이력"}
            </button>
            {!isEditing ? (
              <button className="quiet-button" type="button" disabled={disabled || rowBusy}
                onClick={() => openEdit(job)}>
                수정
              </button>
            ) : null}
            {terminal ? (
              <span className="muted cron-hint">끝난 작업이에요 — 다시 예약하려면 새로 만들어 주세요.</span>
            ) : (<>
              <button className="quiet-button" type="button"
                disabled={disabled || triggering[job.id] === true || live}
                title={job.enabled ? undefined : "일시정지된 작업이에요 — 실행하면 예약이 다시 켜져요"}
                onClick={() => void trigger(job)}>
                {triggering[job.id] === true ? "실행 중…" : "지금 실행"}
              </button>
              <button className="quiet-button" type="button" disabled={disabled || rowBusy}
                onClick={() => void togglePaused(job)}>
                {job.enabled ? "일시정지" : "재개"}
              </button>
            </>)}
            {confirmDelete === job.id ? <>
              <button className="quiet-button danger" type="button" disabled={rowBusy}
                onClick={() => void remove(job)}>
                {rowBusy ? "삭제 중…" : "정말 삭제"}
              </button>
              <button className="quiet-button" type="button" disabled={rowBusy}
                onClick={() => setConfirmDelete(undefined)}>
                취소
              </button>
            </> : (
              <button className="quiet-button danger" type="button" disabled={disabled || rowBusy}
                onClick={() => { setConfirmDelete(job.id); setEditing(undefined); }}>
                삭제
              </button>
            )}
          </div>
          {isExpanded ? <div className="cron-runs">
            {rs?.loading ? <p className="muted">이력을 불러오는 중…</p> : null}
            {rs?.error ? <p className="error-banner" role="alert">{rs.error}</p> : null}
            {rs?.list ? (
              rs.list.runs.length === 0 ? (
                <p className="muted">
                  서버가 반환한 실행 이력이 없어요.
                </p>
              ) : (
                <ul className="credential-list">
                  {rs.list.runs.map((run) => (
                    <li key={run.id} className="credential-row cron-run-row">
                      <div className="credential-head">
                        <span>{formatEpoch(run.startedAt)}</span>
                        {!isSyntheticCronOutput(run.id, run.source) && run.endedAt == null && isResumableCronRun(run)
                          ? <span className="cron-live-badge">진행 중</span> : null}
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
          </div> : null}
        </li>;
      })}
    </ul> : null}
  </section>;
}
