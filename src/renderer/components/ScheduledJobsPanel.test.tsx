/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectionSummary, CronJobSummary } from "../../shared/protocol";
import { ScheduledJobsPanel } from "./ScheduledJobsPanel";

const target = { baseUrl: "http://gw", profileId: "p1" } as ConnectionSummary;
const otherTarget = { baseUrl: "http://gw", profileId: "p2" } as ConnectionSummary;

const scheduledJob: CronJobSummary = {
  id: "job-1", name: "아침 브리핑", prompt: "hello",
  scheduleDisplay: "every 1h", scheduleKind: "interval",
  enabled: true, state: "scheduled",
  nextRunAt: "2999-01-01T09:00:00+09:00",
  lastRunAt: "2026-09-18T08:00:00+09:00", lastStatus: "ok",
  failureStreak: 0, noAgent: false,
  profile: "p1", isDefaultProfile: false,
};

const runningJob: CronJobSummary = {
  ...scheduledJob, id: "job-2", name: "실행 중 잡",
  latestExecution: { id: "e1", source: "builtin", status: "running", startedAt: "t" },
};

const finishedJob: CronJobSummary = {
  ...scheduledJob, id: "job-3", name: "끝난 잡", lastStatus: "error",
  latestExecution: { id: "e2", source: "builtin", status: "completed", startedAt: "t", finishedAt: "t2" },
};

const unknownJob: CronJobSummary = {
  ...scheduledJob, id: "job-4", name: "중단 잡",
  latestExecution: { id: "e3", source: "builtin", status: "unknown", error: "owner died" },
};

function mockClient(overrides: Record<string, unknown> = {}) {
  const client = {
    getCronJobs: vi.fn().mockResolvedValue([]),
    getCronJobRuns: vi.fn().mockResolvedValue({ runs: [], limit: 50 }),
    createCronJob: vi.fn().mockResolvedValue({ ok: true, job: scheduledJob }),
    updateCronJob: vi.fn().mockResolvedValue({ ok: true, job: scheduledJob }),
    setCronJobPaused: vi.fn().mockResolvedValue({ ok: true, job: scheduledJob }),
    triggerCronJob: vi.fn().mockResolvedValue({ ok: true, job: scheduledJob }),
    deleteCronJob: vi.fn().mockResolvedValue({ ok: true }),
    getCronDeliveryTargets: vi.fn().mockResolvedValue([
      { id: "local", name: "Local (save only)", homeTargetSet: true },
      { id: "bot-chat:p1", name: "Bot chat", homeTargetSet: true },
      { id: "telegram", name: "Telegram", homeTargetSet: false },
    ]),
    onManagementWindowHidden: vi.fn().mockReturnValue(() => {}),
    ...overrides,
  };
  Object.defineProperty(window, "agentClient", { configurable: true, value: client });
  return client;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "agentClient");
});

describe("ScheduledJobsPanel", () => {
  it("loads the job list for the explicit target and renders schedule, last run, and state", async () => {
    const client = mockClient({ getCronJobs: vi.fn().mockResolvedValue([scheduledJob, runningJob]) });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    await waitFor(() => expect(client.getCronJobs).toHaveBeenCalledWith(target));
    expect(await screen.findByText("아침 브리핑")).toBeTruthy();
    expect(screen.getAllByText(/every 1h/).length).toBe(2);
    expect(screen.getAllByText(/마지막 실행/).length).toBe(2);
    // claimed/running만 "실행 중" 배지로 표시한다.
    expect(screen.getByText("실행 중")).toBeTruthy();
    expect(screen.getAllByText("예약됨").length).toBe(2);
  });

  it("shows the empty state honestly instead of an error", async () => {
    mockClient();
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    expect(await screen.findByText("등록된 예약 작업이 없어요.")).toBeTruthy();
  });

  it("surfaces unsupported and permission failures as distinct messages", async () => {
    const client = mockClient({
      getCronJobs: vi.fn().mockRejectedValue(new Error("이 서버는 예약 작업 조회를 지원하지 않아.")),
    });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(/지원하지 않아/)).toBeTruthy();
    client.getCronJobs.mockRejectedValue(new Error("예약 작업을 읽을 권한이 없어. Gateway 로그인을 확인해줘."));
    fireEvent.click(screen.getByRole("button", { name: "목록 불러오기" }));
    expect(await screen.findByText(/권한이 없어/)).toBeTruthy();
  });

  it("loads run history only for the expanded job and keeps no-agent emptiness honest", async () => {
    const client = mockClient({
      getCronJobs: vi.fn().mockResolvedValue([scheduledJob, finishedJob]),
      getCronJobRuns: vi.fn().mockResolvedValue({ runs: [], limit: 50 }),
    });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    expect(await screen.findByText("아침 브리핑")).toBeTruthy();
    const row = screen.getByText("아침 브리핑").closest("li")!;
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => /실행 이력/.test(b.textContent ?? ""))!);
    await waitFor(() => expect(client.getCronJobRuns).toHaveBeenCalledWith("job-1", target));
    expect(client.getCronJobRuns).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/서버가 반환한 실행 이력이 없어/)).toBeTruthy();
  });

  it("renders ended runs and uses activity only when ownership is unavailable", async () => {
    const client = mockClient({
      getCronJobs: vi.fn().mockResolvedValue([scheduledJob]),
      getCronJobRuns: vi.fn().mockResolvedValue({
        runs: [
          { id: "s1", startedAt: 1000, endedAt: 2000, isActive: false, archived: false, messageCount: 4, preview: "요약" },
          { id: "s2", startedAt: 3000, isActive: true, archived: true },
        ],
        limit: 50,
      }),
    });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    const row = (await screen.findByText("아침 브리핑")).closest("li")!;
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => /실행 이력/.test(b.textContent ?? ""))!);
    expect(await screen.findByText("요약")).toBeTruthy();
    expect(screen.getByText(/메시지 4/)).toBeTruthy();
    // 소유 필드가 없는 이전 서버는 공식 activity fallback을 사용한다.
    expect(screen.getAllByText("진행 중").length).toBe(1);
    expect(screen.getByText("보관됨")).toBeTruthy();
    expect(screen.getByText(/종료 기록 없음/)).toBeTruthy();
  });

  it("prioritizes ended time and scheduler ownership over activity in the run list", async () => {
    mockClient({ getCronJobs: vi.fn().mockResolvedValue([scheduledJob]), getCronJobRuns: vi.fn().mockResolvedValue({ runs: [
      { id: "zombie", startedAt: 1, schedulerOwned: false, isActive: true, preview: "orphan" },
      { id: "owned", startedAt: 1, schedulerOwned: true, isActive: false, preview: "long-running" },
      { id: "closed", startedAt: 1, endedAt: 2, schedulerOwned: true, isActive: true, preview: "closed" },
      { id: "cron_output:j:latest", source: "cron_output", startedAt: 1, isActive: true, preview: "output" },
    ], limit: 50 }) });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    const row = (await screen.findByText("아침 브리핑")).closest("li")!;
    fireEvent.click(Array.from(row.querySelectorAll("button")).find(b => /실행 이력/.test(b.textContent ?? ""))!);
    await screen.findByText("long-running");
    expect(screen.getAllByText("진행 중")).toHaveLength(1);
    expect(screen.getByText("진행 중").closest("li")?.textContent).toContain("long-running");
    for (const preview of ["orphan", "closed", "output"]) expect(screen.getByText(preview).closest("li")?.textContent).not.toContain("진행 중");
  });

  it("does not show a finished or unknown execution as currently running", async () => {
    mockClient({ getCronJobs: vi.fn().mockResolvedValue([finishedJob, unknownJob]) });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    expect(await screen.findByText("끝난 잡")).toBeTruthy();
    expect(screen.queryByText("실행 중")).toBeNull();
    expect(screen.queryByText("실행 대기 중")).toBeNull();
    expect(screen.getByText(/중단됐어/)).toBeTruthy();
  });

  it("resets jobs and in-flight replies when the target changes", async () => {
    let finish!: (value: CronJobSummary[]) => void;
    const client = mockClient({
      getCronJobs: vi.fn()
        .mockImplementationOnce(() => new Promise<CronJobSummary[]>((resolve) => { finish = resolve; }))
        .mockResolvedValue([]),
    });
    const { rerender } = render(<ScheduledJobsPanel target={target} disabled={false} />);
    // 이전 대상의 응답이 대상 전환 뒤에 도착해도 새 대상에 섞이지 않는다.
    rerender(<ScheduledJobsPanel target={otherTarget} disabled={false} />);
    await act(async () => { finish([scheduledJob]); });
    expect(screen.queryByText("아침 브리핑")).toBeNull();
    // 새 대상은 자동으로 다시 조회한다.
    await waitFor(() => expect(client.getCronJobs).toHaveBeenCalledWith(otherTarget));
    expect(await screen.findByText("등록된 예약 작업이 없어요.")).toBeTruthy();
  });

  it("reports a run-history failure inside the expanded job only", async () => {
    const client = mockClient({
      getCronJobs: vi.fn().mockResolvedValue([scheduledJob]),
      getCronJobRuns: vi.fn().mockRejectedValue(new Error("이 서버는 실행 이력 조회를 지원하지 않아.")),
    });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    const row = (await screen.findByText("아침 브리핑")).closest("li")!;
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => /실행 이력/.test(b.textContent ?? ""))!);
    await waitFor(() => expect(client.getCronJobRuns).toHaveBeenCalled());
    expect(await screen.findByText(/지원하지 않아/)).toBeTruthy();
    // 목록 자체는 그대로 유지된다.
    expect(screen.getByText("아침 브리핑")).toBeTruthy();
  });

  it("creates a job through the explicit draft and re-queries the server", async () => {
    const client = mockClient();
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    await screen.findByText("등록된 예약 작업이 없어요.");
    fireEvent.click(screen.getByRole("button", { name: "새 예약 작업" }));
    await waitFor(() => expect(client.getCronDeliveryTargets).toHaveBeenCalledWith(target));
    fireEvent.change(screen.getByPlaceholderText("예: 매일 아침 브리핑"), { target: { value: "저녁 요약" } });
    fireEvent.change(screen.getByPlaceholderText(/every 1h/), { target: { value: "every 2h" } });
    fireEvent.change(screen.getByPlaceholderText("예약마다 에이전트에게 보낼 지시"), { target: { value: "요약해줘" } });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "bot-chat:p1" } });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(client.createCronJob).toHaveBeenCalledWith(
      { name: "저녁 요약", prompt: "요약해줘", schedule: "every 2h", deliver: "bot-chat:p1", noAgent: false },
      target,
    ));
    // 성공 뒤 목록을 서버에서 다시 불러오고 폼을 닫는다. (자동 조회 1회 + 재조회 1회)
    await waitFor(() => expect(client.getCronJobs).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/만들고 목록을 다시 불러왔어/)).toBeTruthy();
    expect(screen.queryByPlaceholderText(/every 1h/)).toBeNull();
  });

  it("keeps the draft when create validation fails and surfaces the server detail", async () => {
    const client = mockClient({
      createCronJob: vi.fn().mockRejectedValue(new Error("invalid schedule string")),
    });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    await screen.findByText("등록된 예약 작업이 없어요.");
    fireEvent.click(screen.getByRole("button", { name: "새 예약 작업" }));
    fireEvent.change(screen.getByPlaceholderText(/every 1h/), { target: { value: "??" } });
    fireEvent.change(screen.getByPlaceholderText("예약마다 에이전트에게 보낼 지시"), { target: { value: "유지돼야 할 초안" } });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    expect(await screen.findByText("invalid schedule string")).toBeTruthy();
    // 초안이 그대로 남아 있고 목록 재조회는 일어나지 않는다 — 마운트 시 자동 조회 1회만이다.
    expect((screen.getByPlaceholderText("예약마다 에이전트에게 보낼 지시") as HTMLTextAreaElement).value)
      .toBe("유지돼야 할 초안");
    expect(client.getCronJobs).toHaveBeenCalledTimes(1);
  });

  it("treats a 424 as saved-but-unregistered instead of a plain failure", async () => {
    const client = mockClient({
      createCronJob: vi.fn().mockResolvedValue({ ok: false, jobSaved: true, jobId: "j-424", error: "scheduler unavailable" }),
    });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    await screen.findByText("등록된 예약 작업이 없어요.");
    fireEvent.click(screen.getByRole("button", { name: "새 예약 작업" }));
    fireEvent.change(screen.getByPlaceholderText(/every 1h/), { target: { value: "every 1h" } });
    fireEvent.change(screen.getByPlaceholderText("예약마다 에이전트에게 보낼 지시"), { target: { value: "p" } });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    expect(await screen.findByText(/작업을 저장했지만 등록·설정 확인을 마치지 못했어요/)).toBeTruthy();
    expect(screen.getByText(/scheduler unavailable/).textContent).toContain("같은 작업을 다시 만들지 말고");
    // 잡이 저장됐으므로 폼은 닫고 서버 목록을 다시 불러온다 — 재생성 유도가 아니다.
    await waitFor(() => expect(client.getCronJobs).toHaveBeenCalledTimes(2));
    expect(screen.queryByPlaceholderText(/every 1h/)).toBeNull();
  });

  it("edits a job with a blank-schedule keep and re-queries on success", async () => {
    const client = mockClient({ getCronJobs: vi.fn().mockResolvedValue([scheduledJob]) });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    const row = (await screen.findByText("아침 브리핑")).closest("li")!;
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "수정")!);
    fireEvent.change(row.querySelector("textarea")!, { target: { value: "수정된 프롬프트" } });
    // 일정을 비우면 서버의 현재 일정을 유지한다 — schedule 키를 보내지 않는다.
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "수정 저장")!);
    await waitFor(() => expect(client.updateCronJob).toHaveBeenCalledWith("job-1", {
      prompt: "수정된 프롬프트",
    }, target));
    await waitFor(() => expect(client.getCronJobs).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/수정하고 목록을 다시 불러왔어요/)).toBeTruthy();
  });

  it("keeps the edit draft when the server rejects the update", async () => {
    const client = mockClient({
      getCronJobs: vi.fn().mockResolvedValue([scheduledJob]),
      updateCronJob: vi.fn().mockRejectedValue(new Error("cannot enable completed job")),
    });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    const row = (await screen.findByText("아침 브리핑")).closest("li")!;
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "수정")!);
    fireEvent.change(row.querySelector("textarea")!, { target: { value: "유지될 수정 초안" } });
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => b.textContent === "수정 저장")!);
    expect(await screen.findByText("cannot enable completed job")).toBeTruthy();
    expect((row.querySelector("textarea")! as HTMLTextAreaElement).value).toBe("유지될 수정 초안");
    expect(client.getCronJobs).toHaveBeenCalledTimes(1);
  });

  it("pauses and resumes a live job through the server verb", async () => {
    const pausedJob = { ...scheduledJob, id: "job-9", name: "멈춘 잡", enabled: false, state: "paused" };
    const client = mockClient({ getCronJobs: vi.fn().mockResolvedValue([scheduledJob, pausedJob]) });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    expect(await screen.findByText("아침 브리핑")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "일시정지" }));
    await waitFor(() => expect(client.setCronJobPaused).toHaveBeenCalledWith("job-1", true, target));
    fireEvent.click(screen.getByRole("button", { name: "재개" }));
    await waitFor(() => expect(client.setCronJobPaused).toHaveBeenCalledWith("job-9", false, target));
    await waitFor(() => expect(client.getCronJobs.mock.calls.length).toBeGreaterThanOrEqual(3));
  });

  it("requires an explicit confirm before deleting and re-queries afterwards", async () => {
    const client = mockClient({ getCronJobs: vi.fn().mockResolvedValue([scheduledJob]) });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    expect(await screen.findByText("아침 브리핑")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    // 1단계 클릭만으로는 삭제되지 않는다 — 확인 단계가 필요하다.
    expect(client.deleteCronJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "정말 삭제" }));
    await waitFor(() => expect(client.deleteCronJob).toHaveBeenCalledWith("job-1", target));
    await waitFor(() => expect(client.getCronJobs).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/삭제하고 목록을 다시 불러왔어요/)).toBeTruthy();
  });

  it("offers no pause/resume verb for terminal jobs", async () => {
    const terminalJob = { ...scheduledJob, id: "job-t", name: "완료된 잡", state: "completed", enabled: false };
    mockClient({ getCronJobs: vi.fn().mockResolvedValue([terminalJob]) });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    expect(await screen.findByText("완료된 잡")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "일시정지" })).toBeNull();
    expect(screen.queryByRole("button", { name: "재개" })).toBeNull();
    expect(screen.getByText(/끝난 작업이에요/)).toBeTruthy();
  });

  it("keeps the list when a row mutation fails", async () => {
    const client = mockClient({
      getCronJobs: vi.fn().mockResolvedValue([scheduledJob]),
      setCronJobPaused: vi.fn().mockRejectedValue(new Error("작업을 찾을 수 없거나 이미 끝난 상태야. 목록을 다시 불러와줘.")),
    });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    expect(await screen.findByText("아침 브리핑")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "일시정지" }));
    expect(await screen.findByText(/끝난 상태/)).toBeTruthy();
    expect(screen.getByText("아침 브리핑")).toBeTruthy();
  });

  it("triggers a job once, shows the returned result, and re-queries", async () => {
    const client = mockClient({
      getCronJobs: vi.fn().mockResolvedValue([scheduledJob]),
      triggerCronJob: vi.fn().mockResolvedValue({ ok: true, job: { ...scheduledJob, lastStatus: "ok" } }),
    });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    expect(await screen.findByText("아침 브리핑")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "지금 실행" }));
    await waitFor(() => expect(client.triggerCronJob).toHaveBeenCalledWith("job-1", target));
    expect(await screen.findByText(/실행이 끝났어요 — 성공/)).toBeTruthy();
    await waitFor(() => expect(client.getCronJobs).toHaveBeenCalledTimes(2));
  });

  it("locks only the trigger button while the run is in flight", async () => {
    let release: ((v: unknown) => void) | undefined;
    const client = mockClient({
      getCronJobs: vi.fn().mockResolvedValue([scheduledJob]),
      triggerCronJob: vi.fn().mockImplementation(() => new Promise((resolve) => { release = resolve; })),
    });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    expect(await screen.findByText("아침 브리핑")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "지금 실행" }));
    // 실행 중에는 같은 잡을 다시 실행할 수 없다 — 버튼이 잠기고 재클릭해도 호출이 늘지 않는다.
    await waitFor(() => expect(screen.getByRole("button", { name: "실행 중…" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "실행 중…" }));
    expect(client.triggerCronJob).toHaveBeenCalledTimes(1);
    await act(async () => { release?.({ ok: true, job: scheduledJob }); });
    await waitFor(() => expect(screen.getByRole("button", { name: "지금 실행" })).toBeTruthy());
  });

  it("surfaces a 409 as already-running and keeps the job listed", async () => {
    const client = mockClient({
      getCronJobs: vi.fn().mockResolvedValue([scheduledJob]),
      triggerCronJob: vi.fn().mockResolvedValue({
        ok: false, alreadyRunning: true, error: "이미 실행 중이거나 다른 스케줄러가 실행을 잡았어.",
      }),
    });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    expect(await screen.findByText("아침 브리핑")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "지금 실행" }));
    expect(await screen.findByText(/이미 실행 중/)).toBeTruthy();
    await waitFor(() => expect(client.getCronJobs).toHaveBeenCalledTimes(2));
    expect(screen.getByText("아침 브리핑")).toBeTruthy();
  });

  it("treats a missed trigger response as unknown outcome and re-queries instead of failing", async () => {
    const client = mockClient({
      getCronJobs: vi.fn().mockResolvedValue([scheduledJob]),
      triggerCronJob: vi.fn().mockResolvedValue({
        ok: false, outcomeUnknown: true,
        error: "실행 응답을 받지 못했어 — 서버에서는 계속 실행됐을 수 있어. 목록을 다시 불러와 결과를 확인해줘.",
      }),
    });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    expect(await screen.findByText("아침 브리핑")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "지금 실행" }));
    expect(await screen.findByText(/계속 실행됐을 수 있어/)).toBeTruthy();
    await waitFor(() => expect(client.getCronJobs).toHaveBeenCalledTimes(2));
  });

  it("offers no run verb for terminal jobs", async () => {
    const terminalJob = { ...scheduledJob, id: "job-t", name: "완료된 잡", state: "completed", enabled: false };
    mockClient({ getCronJobs: vi.fn().mockResolvedValue([terminalJob]) });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    expect(await screen.findByText("완료된 잡")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "지금 실행" })).toBeNull();
  });
});
