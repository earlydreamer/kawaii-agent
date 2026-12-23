import type {
  ConnectionSummary,
  CronDeliveryTarget,
  CronJobExecution,
  CronJobInput,
  CronJobMutationResult,
  CronJobRun,
  CronJobRunList,
  CronJobSummary,
  CronEditorOptions,
} from "../../shared/protocol";
import { GatewayAuthError } from "../transport/gateway-auth";
import type { ManagementContext } from "./context";

/** 예약 작업 목록·이력·등록·변경·수동 실행. 모든 요청은 확인된 관리 profileId를 명시한다. */
export class CronManagement {
  constructor(private readonly ctx: ManagementContext,
    private readonly onRuns?: (runs: CronJobRun[], request: number) => void,
    private readonly beginRunsRead?: () => number) {}

  async getEditorOptions(target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<CronEditorOptions> {
    this.requireProfile();
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("현재 서버와 프로필을 확인해주세요.");
    const schema = await gateway!.getApiSchema() as { components?: { schemas?: { CronJobCreate?: { properties?: Record<string, unknown> } } } };
    if (!current()) throw new Error("예약 입력 지원 정보를 읽는 동안 연결이 바뀌었어요.");
    const properties = schema?.components?.schemas?.CronJobCreate?.properties;
    if (!properties || typeof properties !== "object") throw new Error("서버의 예약 고급 입력 지원을 확인하지 못했어요.");
    return { fields: ["model", "provider", "skills", "workdir", "repeat", "enabled_toolsets", "context_from"]
      .filter(key => Object.hasOwn(properties, key) && (key !== "repeat" || Object.hasOwn(properties, "paused"))),
      models: this.ctx.summary.modelOptions?.models ?? [] };
  }

  /** 프로필을 생략하면 서버 프로세스 기본값으로 해석되므로 확인된 관리 profileId만 쓴다. */
  private requireProfile(): string {
    const profile = this.ctx.summary.profileId;
    if (!profile) throw new Error("관리 대상 프로필을 확인한 뒤 예약 작업을 다시 불러와주세요.");
    return profile;
  }

  /**
   * `GET /api/cron/jobs?profile=` — 현재 연결 프로필의 예약 작업 목록.
   * `state`는 서버의 effective state를 그대로 통과시킨다. `latest_execution`의
   * `claimed`/`running`만 "실행 중"으로 취급할 수 있다 — 과거 실행 상태를
   * 현재 실행으로 표시하면 안 된다.
   */
  async listCronJobs(
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronJobSummary[]> {
    const profileId = this.requireProfile();
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 예약 작업을 다시 불러와주세요.");
    let value: unknown;
    try { value = await gateway!.listCronJobs(profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 예약 작업 조회를 지원하지 않아요.");
        if (error.status === 404) throw new Error("예약 작업이나 API 경로를 찾지 못했어요. 현재 연결과 프로필을 확인해주세요.");
        if (error.status === 401 || error.status === 403) throw new Error("예약 작업을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 예약 작업을 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("예약 작업을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    if (!Array.isArray(value)) throw new Error("예약 작업 응답 형식을 확인하지 못했어요.");
    const ids = new Set<string>();
    return (value as unknown[]).map((row) => this.normalizeCronJob(row, ids));
  }

  /** `GET /api/cron/jobs`·mutation 응답의 잡 행 정규화 — ids가 주어지면 중복 id도 거부한다. */
  private normalizeCronJob(row: unknown, ids?: Set<string>): CronJobSummary {
    const optStr = (v: unknown) => typeof v === "string" && v.trim() ? v : undefined;
    const j = row && typeof row === "object" ? row as Record<string, unknown> : {};
    if (typeof j.id !== "string" || !j.id.trim() || (ids?.has(j.id) ?? false)
      || typeof j.enabled !== "boolean") {
      throw new Error("예약 작업 응답 형식을 확인하지 못했어요.");
    }
    ids?.add(j.id);
    const schedule = j.schedule && typeof j.schedule === "object" ? j.schedule as Record<string, unknown> : {};
    const latest = j.latest_execution && typeof j.latest_execution === "object"
      ? j.latest_execution as Record<string, unknown> : undefined;
    const latestExecution: CronJobExecution | undefined = latest && typeof latest.id === "string" && typeof latest.status === "string"
      ? {
          id: latest.id,
          source: optStr(latest.source) ?? "",
          status: latest.status,
          claimedAt: optStr(latest.claimed_at),
          startedAt: optStr(latest.started_at),
          finishedAt: optStr(latest.finished_at),
          error: optStr(latest.error),
        }
      : undefined;
    const strings = (value: unknown): string[] | undefined => Array.isArray(value) && value.every(item => typeof item === "string") ? value as string[] : undefined;
    const repeat = j.repeat && typeof j.repeat === "object" ? j.repeat as Record<string, unknown> : undefined;
    return {
      id: j.id,
      name: optStr(j.name) ?? j.id,
      prompt: typeof j.prompt === "string" ? j.prompt : "",
      scheduleDisplay: optStr(j.schedule_display),
      scheduleKind: optStr(schedule.kind),
      enabled: j.enabled,
      state: optStr(j.state) ?? "scheduled",
      pausedAt: optStr(j.paused_at),
      nextRunAt: optStr(j.next_run_at),
      lastRunAt: optStr(j.last_run_at),
      lastStatus: optStr(j.last_status),
      lastError: optStr(j.last_error),
      lastDeliveryError: optStr(j.last_delivery_error),
      failureStreak: typeof j.failure_streak === "number" && Number.isFinite(j.failure_streak) ? j.failure_streak : 0,
      deliver: optStr(j.deliver),
      noAgent: j.no_agent === true,
      ...(typeof j.script === "string" ? { script: j.script } : {}),
      ...(typeof j.model === "string" ? { model: j.model } : {}),
      ...(typeof j.provider === "string" ? { provider: j.provider } : {}),
      ...(typeof j.workdir === "string" ? { workdir: j.workdir } : {}),
      ...(strings(j.skills) ? { skills: strings(j.skills) } : typeof j.skill === "string" && j.skill ? { skills: [j.skill] } : {}),
      ...(strings(j.enabled_toolsets) ? { enabledToolsets: strings(j.enabled_toolsets) } : {}),
      ...(strings(j.context_from) ? { contextFrom: strings(j.context_from) } : {}),
      ...(repeat && (repeat.times === null || (Number.isSafeInteger(repeat.times) && Number(repeat.times) > 0))
        && Number.isSafeInteger(repeat.completed) && Number(repeat.completed) >= 0
        ? { repeat: { times: repeat.times as number | null, completed: repeat.completed as number } } : {}),
      createdAt: optStr(j.created_at),
      profile: optStr(j.profile) ?? this.ctx.summary.profileId ?? "",
      isDefaultProfile: j.is_default_profile === true,
      ...(latestExecution ? { latestExecution } : {}),
    };
  }

  /**
   * `GET /api/cron/jobs/{id}/runs?profile=` — agent 세션과 cron_output 출력 이력.
   * source와 스케줄러 소유 판정을 보존해 출력 행을 대화로 재개하지 않는다.
   */
  async getCronJobRuns(
    jobId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronJobRunList> {
    const profileId = this.requireProfile();
    if (typeof jobId !== "string" || !jobId.trim()) throw new Error("작업을 확인해주세요.");
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 실행 이력을 다시 불러와주세요.");
    const request = this.beginRunsRead?.() ?? 0;
    let value: unknown;
    try { value = await gateway!.getCronJobRuns(jobId.trim(), profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 405) throw new Error("이 서버는 실행 이력 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("실행 이력을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 실행 이력을 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("실행 이력을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (!Array.isArray(item.runs)) throw new Error("실행 이력 응답 형식을 확인하지 못했어요.");
    const optStr = (v: unknown) => typeof v === "string" && v.trim() ? v : undefined;
    const runs = (item.runs as unknown[]).map((row: unknown): CronJobRun => {
      const s = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof s.id !== "string" || !s.id.trim() || typeof s.started_at !== "number" || !Number.isFinite(s.started_at)) {
        throw new Error("실행 이력 응답 형식을 확인하지 못했어요.");
      }
      if (typeof s.profile === "string" && s.profile !== profileId) throw new Error("다른 프로필의 실행 이력이 반환됐어요. 다시 불러와주세요.");
      return {
        id: s.id,
        title: optStr(s.title),
        preview: optStr(s.preview),
        model: optStr(s.model),
        source: optStr(s.source),
        startedAt: s.started_at,
        lastActive: typeof s.last_active === "number" && Number.isFinite(s.last_active) ? s.last_active : undefined,
        endedAt: typeof s.ended_at === "number" && Number.isFinite(s.ended_at) ? s.ended_at : undefined,
        schedulerOwned: typeof s.scheduler_owned === "boolean" ? s.scheduler_owned : undefined,
        isActive: typeof s.is_active === "boolean" ? s.is_active : undefined,
        archived: s.archived === true,
        messageCount: typeof s.message_count === "number" && Number.isFinite(s.message_count) ? s.message_count : undefined,
        profile: optStr(s.profile),
      };
    });
    this.onRuns?.(runs, request);
    return {
      runs,
      limit: typeof item.limit === "number" && Number.isFinite(item.limit) ? item.limit : runs.length,
    };
  }

  /** create/update 입력을 서버 필드로 옮긴다 — 값이 있는 키만 보낸다. */
  private cronJobPayload(input: CronJobInput, forUpdate: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {};
    if (input.name !== undefined) body.name = input.name;
    if (input.prompt !== undefined) body.prompt = input.prompt;
    if (input.schedule !== undefined) body.schedule = input.schedule;
    if (input.deliver !== undefined) body.deliver = input.deliver;
    if (input.script !== undefined) body.script = input.script;
    if (input.noAgent !== undefined) body.no_agent = input.noAgent;
    for (const key of ["model", "provider", "workdir"] as const) {
      if (input[key] !== undefined) {
        if (input[key] !== null && typeof input[key] !== "string") throw new Error("예약 고급 입력 형식을 확인해주세요.");
        body[key] = input[key];
      }
    }
    for (const [key, wire] of [["skills", "skills"], ["enabledToolsets", "enabled_toolsets"], ["contextFrom", "context_from"]] as const) {
      const value = input[key];
      if (value === undefined) continue;
      if (key === "enabledToolsets" && value === null) { body[wire] = null; continue; }
      if (!Array.isArray(value) || value.some(item => typeof item !== "string" || !item.trim())) throw new Error("선택한 스킬·도구·문맥 목록을 확인해주세요.");
      if (key === "enabledToolsets" && !value.length) throw new Error("이 안정판 REST 경로는 빈 도구 허용 목록을 보존하지 못해요. 기본값 상속이나 하나 이상의 도구 구성을 선택해주세요.");
      body[wire] = value;
    }
    if (input.repeat !== undefined) {
      if (input.repeat !== null && (!Number.isSafeInteger(input.repeat) || input.repeat < 1)) throw new Error("반복 횟수는 1 이상의 정수로 입력해주세요.");
      body.repeat = input.repeat;
    }
    if (forUpdate) return body;
    // 생성은 서버 검증과 같은 최소 조합만 클라이언트에서도 확인한다 —
    // prompt·script·skills가 전부 빈 payload와 no_agent인데 script 없음은 400.
    if (typeof body.schedule !== "string" || !body.schedule.trim()) {
      throw new Error("일정을 입력해주세요. 예: every 1h, 30 9 * * *, at 2026-09-18 09:00");
    }
    if (body.no_agent === true && (typeof body.script !== "string" || !body.script.trim())) {
      throw new Error("스크립트 실행을 켰으면 실행할 스크립트 파일명을 입력해주세요.");
    }
    if (typeof body.prompt !== "string" || !body.prompt.trim()) {
      if ((typeof body.script !== "string" || !body.script.trim()) && !(Array.isArray(body.skills) && body.skills.length)) {
        throw new Error("실행할 프롬프트나 스크립트를 입력해주세요.");
      }
    }
    return body;
  }

  private advancedKeys(body: Record<string, unknown>): string[] {
    return ["model", "provider", "skills", "workdir", "repeat", "enabled_toolsets", "context_from"].filter(key => Object.hasOwn(body, key));
  }

  private async requireAdvancedSupport(body: Record<string, unknown>, target: Pick<ConnectionSummary, "baseUrl" | "profileId">): Promise<void> {
    const keys = this.advancedKeys(body);
    if (!keys.length) return;
    const supported = (await this.getEditorOptions(target)).fields;
    if (keys.some(key => !supported.includes(key))) throw new Error("이 서버에서 선택한 고급 예약 필드 지원을 확인하지 못했어요. 저장하지 않았어요.");
  }

  private verifyAdvanced(job: CronJobSummary, body: Record<string, unknown>, creating: boolean): void {
    const actual: Record<string, unknown> = { model: job.model ?? null, provider: job.provider ?? null, workdir: job.workdir ?? null,
      skills: job.skills ?? [], enabled_toolsets: job.enabledToolsets ?? null, context_from: job.contextFrom ?? [], repeat: job.repeat?.times };
    for (const key of this.advancedKeys(body)) {
      if (key === "repeat" && creating && body.repeat === null) continue; // 생성 null은 일정 종류의 공식 기본값이다.
      const expected = ["model", "provider", "workdir"].includes(key) && !body[key] ? null : body[key];
      if (JSON.stringify(actual[key]) !== JSON.stringify(expected)) throw new Error(`서버에 저장된 ${key} 값이 요청과 달라요. 같은 작업을 다시 만들지 말고 목록에서 확인해주세요.`);
    }
  }

  /**
   * `POST /api/cron/jobs?profile=` — 잡 생성. 424(`job_saved:true`)는
   * 실패가 아니라 "저장됐지만 스케줄러 등록 실패"라 결과로 돌려준다 — 재생성하면
   * 같은 잡이 두 개 생기므로 수정/resume으로 재시도해야 한다.
   */
  async createCronJob(
    input: CronJobInput,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronJobMutationResult> {
    const profileId = this.requireProfile();
    const body = this.cronJobPayload(input, false);
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 예약 작업을 다시 만들어주세요.");
    if (this.advancedKeys(body).length) await this.requireAdvancedSupport(body, target);
    if (!current()) throw new Error("예약 입력 지원을 확인하는 동안 연결이 바뀌었어요. 저장하지 않았어요.");
    // 공식 atomic paused 생성으로 유한 횟수를 확인하기 전 실행하지 않는다.
    const finite = typeof body.repeat === "number";
    if (finite) body.paused = true;
    let value: unknown;
    try { value = await gateway!.createCronJob(body, profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 424) {
          // 실제 응답은 {detail:{error,job_id,job_saved,...}} — detail 객체 안에
          // 구조화 필드가 들어온다(구형 서버의 top-level 형태도 함께 받는다).
          const d = error.body?.detail && typeof error.body.detail === "object"
            ? error.body.detail as Record<string, unknown>
            : error.body ?? {};
          return {
            ok: false,
            jobSaved: d.job_saved === true,
            jobId: typeof d.job_id === "string" ? d.job_id : undefined,
            error: error.detail ?? "작업을 저장했지만 스케줄러에 등록하지 못했어요.",
          };
        }
        if (error.status === 400) throw new Error(error.detail ?? "예약 작업 입력을 확인해주세요.");
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 예약 작업 생성을 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("예약 작업을 바꿀 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      if (finite) return { ok: false, outcomeUnknown: true,
        error: "예약 생성 응답을 확인하지 못했어요. 일시정지된 작업이 저장됐을 수 있으니 재생성하지 말고 목록에서 확인해주세요." };
      throw new Error("서버에 예약 작업을 만들지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) {
      if (finite) return { ok: false, jobSaved: true,
        jobId: value && typeof value === "object" && typeof (value as Record<string, unknown>).id === "string" ? (value as { id: string }).id : undefined,
        error: "저장 응답 뒤 연결이 바뀌었어요. 원래 서버·프로필의 목록에서 일시정지된 작업을 확인해주세요." };
      throw new Error("예약 작업을 만드는 동안 연결이 바뀌었어요. 목록을 다시 불러와주세요.");
    }
    let job = this.normalizeCronJob(value);
    const createdId = job.id;
    if (this.advancedKeys(body).length) {
      try {
        const rows = await gateway!.listCronJobs(profileId);
        if (!current() || !Array.isArray(rows)) throw new Error("저장 뒤 목록을 확인하지 못했어요.");
        const saved = rows.find(row => row && typeof row === "object" && (row as Record<string, unknown>).id === job.id);
        if (!saved) throw new Error("저장 뒤 작업을 다시 찾지 못했어요.");
        job = this.normalizeCronJob(saved);
        if (job.profile !== profileId) throw new Error("저장된 작업의 프로필을 확인하지 못했어요.");
        this.verifyAdvanced(job, body, true);
        if (finite) {
          if (job.enabled) throw new Error("유한 횟수 확인 전 일시정지 상태를 확인하지 못했어요.");
          job = this.normalizeCronJob(await gateway!.resumeCronJob(job.id, profileId));
          if (!current() || job.profile !== profileId || job.id !== createdId || !job.enabled) throw new Error("예약 활성화 결과를 확인하지 못했어요.");
          this.verifyAdvanced(job, body, true);
        }
      } catch (error) {
        return { ok: false, jobSaved: true, jobId: createdId, error: `${error instanceof Error ? error.message : "고급 설정 저장을 확인하지 못했어요."} 저장된 작업을 재생성하지 말고 목록에서 확인해주세요.` };
      }
    }
    return { ok: true, job };
  }

  /**
   * `PUT /api/cron/jobs/{id}?profile=` — `{updates:{...}}` 부분 갱신.
   * schedule 문자열도 서버가 재파싱해 `next_run_at`을 재계산한다.
   * terminal 잡을 활성화하는 갱신은 서버가 400으로 거절한다.
   */
  async updateCronJob(
    jobId: string,
    input: CronJobInput,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronJobMutationResult> {
    const profileId = this.requireProfile();
    if (typeof jobId !== "string" || !jobId.trim()) throw new Error("작업을 확인해주세요.");
    const updates = this.cronJobPayload(input, true);
    if (Object.keys(updates).length === 0) throw new Error("바꿀 항목을 입력해주세요.");
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 예약 작업을 다시 수정해주세요.");
    if (this.advancedKeys(updates).length) await this.requireAdvancedSupport(updates, target);
    if (!current()) throw new Error("예약 입력 지원을 확인하는 동안 연결이 바뀌었어요. 수정하지 않았어요.");
    let value: unknown;
    try { value = await gateway!.updateCronJob(jobId.trim(), updates, profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 400) throw new Error(error.detail ?? "예약 작업 수정 내용을 확인해주세요.");
        if (error.status === 404) throw new Error("작업을 찾지 못했어요. 목록을 다시 불러와주세요.");
        if (error.status === 405) throw new Error("이 서버는 예약 작업 수정을 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("예약 작업을 바꿀 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 예약 작업을 수정하지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("예약 작업을 수정하는 동안 연결이 바뀌었어요. 목록을 다시 불러와주세요.");
    const job = this.normalizeCronJob(value);
    if (job.id !== jobId.trim()) throw new Error("예약 작업 응답 형식을 확인하지 못했어요.");
    if (this.advancedKeys(updates).length) {
      try {
        const rows = await gateway!.listCronJobs(profileId);
        if (!current() || !Array.isArray(rows)) throw new Error("수정 뒤 목록을 확인하지 못했어요.");
        const saved = rows.find(row => row && typeof row === "object" && (row as Record<string, unknown>).id === job.id);
        if (!saved) throw new Error("수정 뒤 작업을 다시 찾지 못했어요.");
        const actual = this.normalizeCronJob(saved);
        if (actual.profile !== profileId) throw new Error("수정된 작업의 프로필을 확인하지 못했어요.");
        this.verifyAdvanced(actual, updates, false);
        return { ok: true, job: actual };
      } catch (error) {
        return { ok: false, jobSaved: true, jobId: job.id, error: error instanceof Error ? error.message : "수정된 고급 설정을 확인하지 못했어요. 목록에서 확인해주세요." };
      }
    }
    return { ok: true, job };
  }

  /**
   * `POST .../{id}/pause|resume?profile=` — 실행 여부 토글. pause는
   * `enabled=false,state=paused`, resume은 `next_run_at`을 지금부터 재계산한다.
   * terminal/미존재 잡은 서버가 404로 거절한다.
   */
  async setCronJobPaused(
    jobId: string,
    paused: boolean,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronJobMutationResult> {
    const profileId = this.requireProfile();
    if (typeof jobId !== "string" || !jobId.trim()) throw new Error("작업을 확인해주세요.");
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 예약 작업 상태를 다시 바꿔주세요.");
    let value: unknown;
    try {
      value = paused
        ? await gateway!.pauseCronJob(jobId.trim(), profileId)
        : await gateway!.resumeCronJob(jobId.trim(), profileId);
    } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 400) throw new Error(error.detail ?? "이 상태에서는 바꿀 수 없어요.");
        if (error.status === 404) throw new Error("작업을 찾을 수 없거나 이미 끝난 상태예요. 목록을 다시 불러와주세요.");
        if (error.status === 405) throw new Error("이 서버는 예약 작업 일시정지·재개를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("예약 작업을 바꿀 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error(paused ? "서버에서 예약 작업을 멈추지 못했어요. 다시 시도해주세요." : "서버에서 예약 작업을 다시 켜지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("예약 작업 상태를 바꾸는 동안 연결이 바뀌었어요. 목록을 다시 불러와주세요.");
    return { ok: true, job: this.normalizeCronJob(value) };
  }

  /**
   * `POST .../{id}/trigger?profile=` — 수동 실행. 동기 호출이라 반환된 잡에는
   * 실행 결과(last_run_at/last_status)가 이미 반영돼 있다. paused 잡은 서버가
   * force=True로 원자적 resume+실행한다. 409는 서버 버전에 따라 claim 또는 실행 조건 충돌을
   * 뜻하므로 `conflict`로, 응답 미수신(타임아웃·끊김·대상 변경)은 실패가
   * 아니라 `outcomeUnknown`으로 돌려준다 — 서버 측 실행은 계속됐을 수 있으니
   * 호출자는 목록을 다시 불러 회수해야 한다.
   */
  async triggerCronJob(
    jobId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronJobMutationResult> {
    const profileId = this.requireProfile();
    if (typeof jobId !== "string" || !jobId.trim()) throw new Error("작업을 확인해주세요.");
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 예약 작업을 다시 실행해주세요.");
    let value: unknown;
    try { value = await gateway!.triggerCronJob(jobId.trim(), profileId); } catch (error) {
      if (!current()) return { ok: false, outcomeUnknown: true,
        error: "실행 응답 전에 연결이 바뀌었어요. 서버 상태를 다시 조회해주세요." };
      if (error instanceof GatewayAuthError) {
        if (error.status === 409) {
          return {
            ok: false,
            conflict: true,
            error: "서버가 실행 요청 충돌을 보고했어요. 실행 여부는 목록과 이력을 다시 조회해 확인해주세요.",
          };
        }
        if (error.status === 400) throw new Error(error.detail ?? "이 상태에서는 실행할 수 없어요.");
        if (error.status === 404) throw new Error("작업을 찾지 못했어요. 목록을 다시 불러와주세요.");
        if (error.status === 405) throw new Error("이 서버는 예약 작업 수동 실행을 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("예약 작업을 실행할 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      return {
        ok: false,
        outcomeUnknown: true,
        error: "실행 응답을 받지 못했어요. 서버에서는 계속 실행됐을 수 있어요. 목록을 다시 불러와 결과를 확인해주세요.",
      };
    }
    if (!current()) {
      return {
        ok: false,
        outcomeUnknown: true,
        error: "실행이 끝나기 전에 연결이 바뀌었어요. 서버에서는 계속 실행됐을 수 있어요. 목록을 다시 불러와주세요.",
      };
    }
    return { ok: true, job: this.normalizeCronJob(value) };
  }

  /** `DELETE /api/cron/jobs/{id}?profile=` — 잡 삭제. 되돌릴 수 없다. */
  async deleteCronJob(
    jobId: string,
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronJobMutationResult> {
    const profileId = this.requireProfile();
    if (typeof jobId !== "string" || !jobId.trim()) throw new Error("작업을 확인해주세요.");
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 예약 작업을 다시 삭제해주세요.");
    let value: unknown;
    try { value = await gateway!.deleteCronJob(jobId.trim(), profileId); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404) throw new Error("작업을 찾지 못했어요. 목록을 다시 불러와주세요.");
        if (error.status === 405) throw new Error("이 서버는 예약 작업 삭제를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("예약 작업을 바꿀 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 예약 작업을 삭제하지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("예약 작업을 삭제하는 동안 연결이 바뀌었어요. 목록을 다시 불러와주세요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (item.ok !== true) throw new Error("예약 작업 삭제 응답 형식을 확인하지 못했어요.");
    return { ok: true };
  }

  /**
   * `GET /api/cron/delivery-targets` — deliver 선택지. `local` + `bot-chat:<프로필>`만
   * 1차 지원이고 나머지 플랫폼 대상은 미검증으로 표시한다.
   */
  async getCronDeliveryTargets(
    target: Pick<ConnectionSummary, "baseUrl" | "profileId">,
  ): Promise<CronDeliveryTarget[]> {
    const profileId = this.requireProfile();
    const { gateway, current } = this.ctx.capture(target);
    if (!current()) throw new Error("연결된 서버와 프로필을 확인하고 전달 대상을 다시 불러와주세요.");
    let value: unknown;
    try { value = await gateway!.getCronDeliveryTargets(); } catch (error) {
      if (error instanceof GatewayAuthError) {
        if (error.status === 404 || error.status === 405) throw new Error("이 서버는 전달 대상 조회를 지원하지 않아요.");
        if (error.status === 401 || error.status === 403) throw new Error("전달 대상을 읽을 권한이 없어요. Gateway 로그인을 확인해주세요.");
      }
      throw new Error("서버에서 전달 대상을 불러오지 못했어요. 다시 시도해주세요.");
    }
    if (!current()) throw new Error("전달 대상을 불러오는 동안 연결이 바뀌었어요. 다시 불러와주세요.");
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (!Array.isArray(item.targets)) throw new Error("전달 대상 응답 형식을 확인하지 못했어요.");
    return (item.targets as unknown[]).map((row): CronDeliveryTarget => {
      const t = row && typeof row === "object" ? row as Record<string, unknown> : {};
      if (typeof t.id !== "string" || !t.id.trim()) throw new Error("전달 대상 응답 형식을 확인하지 못했어요.");
      return {
        id: t.id,
        name: typeof t.name === "string" && t.name.trim() ? t.name : undefined,
        homeTargetSet: t.home_target_set === true,
      };
    });
  }
}
