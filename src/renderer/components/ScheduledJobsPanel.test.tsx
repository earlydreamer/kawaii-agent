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
    fireEvent.click(screen.getByRole("button", { name: "목록 불러오기" }));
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
    fireEvent.click(screen.getByRole("button", { name: "목록 불러오기" }));
    expect(await screen.findByText("등록된 예약 작업이 없어요.")).toBeTruthy();
  });

  it("surfaces unsupported and permission failures as distinct messages", async () => {
    const client = mockClient({
      getCronJobs: vi.fn().mockRejectedValue(new Error("이 서버는 예약 작업 조회를 지원하지 않아.")),
    });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "목록 불러오기" }));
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
    fireEvent.click(screen.getByRole("button", { name: "목록 불러오기" }));
    expect(await screen.findByText("아침 브리핑")).toBeTruthy();
    const row = screen.getByText("아침 브리핑").closest("li")!;
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => /실행 이력/.test(b.textContent ?? ""))!);
    await waitFor(() => expect(client.getCronJobRuns).toHaveBeenCalledWith("job-1", target));
    expect(client.getCronJobRuns).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/기록된 실행 세션이 없어요/)).toBeTruthy();
  });

  it("renders session runs with ended time and marks only is_active rows as in-progress", async () => {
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
    fireEvent.click(screen.getByRole("button", { name: "목록 불러오기" }));
    const row = (await screen.findByText("아침 브리핑")).closest("li")!;
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => /실행 이력/.test(b.textContent ?? ""))!);
    expect(await screen.findByText("요약")).toBeTruthy();
    expect(screen.getByText(/메시지 4/)).toBeTruthy();
    // 과거 완료 실행은 "진행 중"이 아니다 — is_active인 행만.
    expect(screen.getAllByText("진행 중").length).toBe(1);
    expect(screen.getByText("보관됨")).toBeTruthy();
    expect(screen.getByText(/종료 기록 없음/)).toBeTruthy();
  });

  it("does not show a finished or unknown execution as currently running", async () => {
    mockClient({ getCronJobs: vi.fn().mockResolvedValue([finishedJob, unknownJob]) });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "목록 불러오기" }));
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
    fireEvent.click(screen.getByRole("button", { name: "목록 불러오기" }));
    // 이전 대상의 응답이 대상 전환 뒤에 도착해도 새 대상에 섞이지 않는다.
    rerender(<ScheduledJobsPanel target={otherTarget} disabled={false} />);
    await act(async () => { finish([scheduledJob]); });
    expect(screen.queryByText("아침 브리핑")).toBeNull();
    // 새 대상에서 다시 불러오면 그 대상으로 요청한다.
    fireEvent.click(screen.getByRole("button", { name: "목록 불러오기" }));
    await waitFor(() => expect(client.getCronJobs).toHaveBeenCalledWith(otherTarget));
    expect(await screen.findByText("등록된 예약 작업이 없어요.")).toBeTruthy();
  });

  it("reports a run-history failure inside the expanded job only", async () => {
    const client = mockClient({
      getCronJobs: vi.fn().mockResolvedValue([scheduledJob]),
      getCronJobRuns: vi.fn().mockRejectedValue(new Error("이 서버는 실행 이력 조회를 지원하지 않아.")),
    });
    render(<ScheduledJobsPanel target={target} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "목록 불러오기" }));
    const row = (await screen.findByText("아침 브리핑")).closest("li")!;
    fireEvent.click(Array.from(row.querySelectorAll("button")).find((b) => /실행 이력/.test(b.textContent ?? ""))!);
    await waitFor(() => expect(client.getCronJobRuns).toHaveBeenCalled());
    expect(await screen.findByText(/지원하지 않아/)).toBeTruthy();
    // 목록 자체는 그대로 유지된다.
    expect(screen.getByText("아침 브리핑")).toBeTruthy();
  });
});
