/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentClientApi } from "../../shared/ipc";
import type { ConnectionSummary } from "../../shared/protocol";
import type { SessionListItem } from "../../shared/session-list";
import { HistorySurface } from "./HistorySurface";

type Snapshot = Awaited<ReturnType<AgentClientApi["getActivityLog"]>>;
type Records = Snapshot["activities"];
afterEach(cleanup);

function snapshot(activities: Records, status: Partial<Snapshot> = {}): Snapshot {
  return { activities, skippedLines: 0, truncated: false, ...status };
}

function connection(overrides: Partial<ConnectionSummary> = {}): ConnectionSummary {
  return { state: "disconnected", ...overrides };
}

function setup(records: Records, status: Partial<Snapshot> = {}, summary: ConnectionSummary = connection()) {
  const getActivityLog = vi.fn().mockResolvedValue(snapshot(records, status));
  window.agentClient = { getActivityLog, closeCurrentWindow: vi.fn() } as unknown as AgentClientApi;
  render(<HistorySurface connection={summary} />);
  return getActivityLog;
}

function browserSetup(sessions: SessionListItem[], pinnedSessions?: ConnectionSummary["pinnedSessions"]) {
  const api = {
    getActivityLog: vi.fn().mockResolvedValue(snapshot([])),
    closeCurrentWindow: vi.fn(),
    openStoredSession: vi.fn().mockResolvedValue(undefined),
    setSessionPinned: vi.fn().mockResolvedValue(undefined),
    getCronJobs: vi.fn().mockResolvedValue([]),
    getCronJobRuns: vi.fn().mockResolvedValue({ runs: [], limit: 50 }),
    getSessionTimeline: vi.fn().mockResolvedValue({ sessionId: "", supported: true, entries: [], hasMore: false }),
    getSessionRequestDetail: vi.fn().mockResolvedValue({
      sessionId: "", rowId: 0, requestText: "", status: "unconfirmed",
      steps: [], assistantNotes: 0, scopeConfirmed: false, truncated: false,
    }),
    getSessionMessages: vi.fn().mockResolvedValue({ sessionId: "", messages: [], hasMore: false }),
  };
  window.agentClient = api as unknown as AgentClientApi;
  render(<HistorySurface connection={connection({
    state: "connected", baseUrl: "https://nas.example", profileId: "alice",
    sessions, pinnedSessions,
  })} />);
  return api;
}

describe("session browser", () => {
  it("splits sessions into pinned, conversation, telegram, api and other sections", async () => {
    browserSetup([
      { id: "conv-1", source: "cli", title: "주제 대화", lastActive: 50 },
      { id: "tg-1", source: "telegram", title: "방 대화", lastActive: 40,
        origin: { platform: "telegram", chatId: "-100", chatType: "supergroup", chatName: "개발 그룹", threadId: "9" } },
      { id: "api-1", source: "api_server", title: "API 호출", lastActive: 30 },
      { id: "cron-1", source: "cron", title: "반복 실행", lastActive: 20 },
      { id: "pin-1", source: "cli", title: "고정 대화", lastActive: 10 },
    ], [{ id: "pin-1", title: "고정 대화", pinnedAt: 1 }]);
    expect(screen.getByRole("heading", { name: "고정한 대화" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "내 대화" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Telegram" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "API 요청" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "이전 기기 기록" })).toBeTruthy();
    // 고정된 세션은 다른 영역에 중복으로 나타나지 않는다.
    expect(document.querySelectorAll(".browser-row")).toHaveLength(5);
    // 텔레그램 행은 방·토픽 트리 아래에 둔다.
    expect(screen.getByText("개발 그룹")).toBeTruthy();
    expect(screen.getByText("그룹")).toBeTruthy();
    // cron 세션은 대화 목록을 밀지 않고 자동 실행 영역에 접어 둔다.
    const automation = screen.getByRole("heading", { name: "자동 실행" }).closest("section")!;
    expect(within(automation).getByText("반복 실행")).toBeTruthy();
    const convo = screen.getByRole("heading", { name: "내 대화" }).closest("section")!;
    expect(within(convo).queryByText("반복 실행")).toBeNull();
  });

  it("keeps a pinned telegram session only in the pinned section", async () => {
    browserSetup([
      { id: "tg-pin", source: "telegram", title: "고정 텔레그램", lastActive: 10,
        origin: { platform: "telegram", chatId: "-100", chatType: "group", chatName: "모임방" } },
      { id: "tg-2", source: "telegram", title: "일반 방 대화", lastActive: 5,
        origin: { platform: "telegram", chatId: "-100", chatType: "group", chatName: "모임방" } },
    ], [{ id: "tg-pin", title: "고정 텔레그램", pinnedAt: 1 }]);
    expect(document.querySelectorAll(".browser-row")).toHaveLength(2);
    // 고정 세션이 방 트리에 중복되지 않고, 비어 있지 않은 방에는 다른 세션만 남는다.
    const telegram = screen.getByRole("heading", { name: "Telegram" }).closest("section")!;
    expect(within(telegram).queryByText("고정 텔레그램")).toBeNull();
    expect(within(telegram).getByText("일반 방 대화")).toBeTruthy();
  });

  it.each(["pendingAction", "running", "uncertain"] as const)(
    "keeps %s attention on a collapsed Telegram bot summary", async (attention) => {
      browserSetup([
        { id: "tg-attention", source: "telegram", title: "Needs attention", [attention]: true,
          origin: { platform: "telegram", transportProfile: "bot-attention", chatId: "-100", threadId: "9" } },
        { id: "tg-idle", source: "telegram", title: "Idle conversation",
          origin: { platform: "telegram", transportProfile: "bot-idle", chatId: "-200" } },
      ]);
      const bot = (await screen.findByText("bot-attention")).closest("details")!;
      bot.open = false;
      fireEvent(bot, new Event("toggle"));
      expect(bot.open).toBe(false);
      expect(within(bot.querySelector("summary")!).getByText("확인 필요")).toBeTruthy();
      const idle = screen.getByText("bot-idle").closest("details")!;
      expect(within(idle.querySelector("summary")!).queryByText("확인 필요")).toBeNull();
    });

  it("opens a session only through the explicit continue action", async () => {
    const api = browserSetup([{ id: "conv-1", source: "cli", title: "주제 대화" }]);
    await screen.findByText("주제 대화");
    fireEvent.click(screen.getByRole("button", { name: "주제 대화 이어가기" }));
    await waitFor(() => expect(api.openStoredSession)
      .toHaveBeenCalledWith("conv-1", { baseUrl: "https://nas.example", profileId: "alice" }));
  });

  it("toggles a local pin scoped to the current connection", async () => {
    const api = browserSetup([{ id: "conv-1", source: "cli", title: "주제 대화" }]);
    await screen.findByText("주제 대화");
    fireEvent.click(screen.getByRole("button", { name: "주제 대화 고정" }));
    await waitFor(() => expect(api.setSessionPinned)
      .toHaveBeenCalledWith("conv-1", true, { baseUrl: "https://nas.example", profileId: "alice" }, { title: "주제 대화", preview: undefined }));
  });

  it("loads cron runs only when a job is expanded", async () => {
    const api = browserSetup([]);
    api.getCronJobs.mockResolvedValue([{ id: "job-1", name: "뉴스 수집", enabled: true, state: "idle", failureStreak: 0, profile: "alice", isDefaultProfile: false, prompt: "", noAgent: false }]);
    // jobs는 연결 시점 조회이므로 재렌더한다.
    cleanup();
    render(<HistorySurface connection={connection({
      state: "connected", baseUrl: "https://nas.example", profileId: "alice", sessions: [],
    })} />);
    await screen.findByText("뉴스 수집");
    expect(api.getCronJobRuns).not.toHaveBeenCalled();
    const job = screen.getByText("뉴스 수집").closest("details")!;
    job.open = true;
    fireEvent(job, new Event("toggle"));
    await waitFor(() => expect(api.getCronJobRuns).toHaveBeenCalledWith("job-1", { baseUrl: "https://nas.example", profileId: "alice" }));
    await screen.findByText("서버가 반환한 실행 이력이 없어요.");
  });

  it("keeps output previews out of session actions and leaves zombie transcripts readable", async () => {
    const api = browserSetup([{ id: "cron_j_20261019_120000", source: "cron", title: "고아 실행" }]);
    api.getCronJobs.mockResolvedValue([{ id: "j", name: "예약", enabled: false, profile: "alice", prompt: "", noAgent: false }]);
    api.getCronJobRuns.mockResolvedValue({ runs: [
      { id: "cron_output:j:latest", source: "cron_output", title: "스크립트 기록", preview: "기록된 출력", startedAt: 1 },
      { id: "cron_j_20261019_120000", source: "cron", title: "고아 실행", startedAt: 2, isActive: true, schedulerOwned: false },
      { id: "cron_j_20261019_130000", source: "cron", title: "장기 실행", startedAt: 3, isActive: false, schedulerOwned: true },
      { id: "cron_j_20261019_140000", source: "cron", title: "종료 실행", startedAt: 4, endedAt: 5, schedulerOwned: false },
    ], limit: 20 });
    cleanup(); render(<HistorySurface connection={connection({ state: "connected", baseUrl: "https://nas.example", profileId: "alice", sessions: [
      { id: "cron_j_20261019_120000", source: "cron", title: "고아 실행" },
    ] })} />);
    const job = (await screen.findByText("예약")).closest("details")!;
    job.open = true; fireEvent(job, new Event("toggle"));
    const output = (await screen.findByText("스크립트 기록")).closest("li")!;
    expect(within(output).getByText("기록된 출력")).toBeTruthy();
    expect(within(output).queryByRole("button")).toBeNull();
    expect(screen.getAllByText("고아 실행")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "고아 실행 이어가기" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "고아 실행 작업 이력" }));
    await waitFor(() => expect(api.getSessionTimeline).toHaveBeenCalledWith("cron_j_20261019_120000", undefined, expect.anything()));
    expect(api.openStoredSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "장기 실행 이어가기" }));
    await waitFor(() => expect(api.openStoredSession).toHaveBeenCalledWith("cron_j_20261019_130000", expect.anything()));
    expect(screen.getByRole("button", { name: "종료 실행 이어가기" })).toBeTruthy();
  });

  it("lets legacy synthetic pins be removed without opening a session or timeline", async () => {
    const api = browserSetup([], [{ id: "cron_output:j:latest", title: "이전 출력 고정", pinnedAt: 1 }]);
    expect(screen.queryByRole("button", { name: "이전 출력 고정 이어가기" })).toBeNull();
    expect(screen.queryByRole("button", { name: "이전 출력 고정 작업 이력" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "이전 출력 고정 고정 해제" }));
    await waitFor(() => expect(api.setSessionPinned).toHaveBeenCalledWith("cron_output:j:latest", false, expect.anything(), undefined));
    expect(api.openStoredSession).not.toHaveBeenCalled(); expect(api.getSessionTimeline).not.toHaveBeenCalled();
  });

  it("loads the request timeline only when a session's history is expanded", async () => {
    const api = browserSetup([{ id: "conv-1", source: "cli", title: "주제 대화" }]);
    await screen.findByText("주제 대화");
    expect(api.getSessionTimeline).not.toHaveBeenCalled();
    api.getSessionTimeline.mockResolvedValue({
      sessionId: "conv-1", supported: true,
      entries: [{ rowId: 10, preview: "첫 요청", at: 1700000000000 }],
      total: 1, hasMore: false,
    });
    fireEvent.click(screen.getByRole("button", { name: "주제 대화 작업 이력" }));
    await waitFor(() => expect(api.getSessionTimeline)
      .toHaveBeenCalledWith("conv-1", undefined, { baseUrl: "https://nas.example", profileId: "alice" }));
    await screen.findByText("첫 요청");
    expect(screen.getByText("요청 1건 표시 중 · 서버 전체 1건")).toBeTruthy();
  });

  it("fetches a request's detail on selection with the next row as scope boundary", async () => {
    const api = browserSetup([{ id: "conv-1", source: "cli", title: "주제 대화" }]);
    await screen.findByText("주제 대화");
    api.getSessionTimeline.mockResolvedValue({
      sessionId: "conv-1", supported: true,
      entries: [
        { rowId: 10, preview: "첫 요청", at: 1700000000000 },
        { rowId: 20, preview: "다음 요청", at: 1700000100000 },
      ],
      total: 2, hasMore: true, nextCursor: 20,
    });
    api.getSessionRequestDetail.mockResolvedValue({
      sessionId: "conv-1", rowId: 10, requestText: "NAS 상태 확인해 줘",
      answerExcerpt: "연결은 정상이야", status: "answered",
      steps: [{ callId: "c1", name: "terminal", at: 1700000005000 }],
      assistantNotes: 1, scopeConfirmed: true, truncated: false,
    });
    fireEvent.click(screen.getByRole("button", { name: "주제 대화 작업 이력" }));
    await screen.findByText("첫 요청");
    expect(api.getSessionRequestDetail).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("첫 요청"));
    await waitFor(() => expect(api.getSessionRequestDetail)
      .toHaveBeenCalledWith("conv-1", 10, 20, { baseUrl: "https://nas.example", profileId: "alice" }));
    await screen.findByText("답변 발췌: 연결은 정상이야");
    expect(screen.getByText("응답 있음")).toBeTruthy();
    expect(screen.getByText("terminal")).toBeTruthy();
  });

  it("pages the timeline through next_cursor as after_row_id", async () => {
    const api = browserSetup([{ id: "conv-1", source: "cli", title: "주제 대화" }]);
    await screen.findByText("주제 대화");
    api.getSessionTimeline
      .mockResolvedValueOnce({
        sessionId: "conv-1", supported: true,
        entries: [{ rowId: 10, preview: "첫 요청" }], hasMore: true, nextCursor: 10,
      })
      .mockResolvedValueOnce({
        sessionId: "conv-1", supported: true,
        entries: [{ rowId: 20, preview: "다음 요청" }], hasMore: false,
      });
    fireEvent.click(screen.getByRole("button", { name: "주제 대화 작업 이력" }));
    await screen.findByText("다음 요청 불러오기");
    fireEvent.click(screen.getByText("다음 요청 불러오기"));
    await waitFor(() => expect(api.getSessionTimeline)
      .toHaveBeenLastCalledWith("conv-1", 10, { baseUrl: "https://nas.example", profileId: "alice" }));
    await screen.findByText("다음 요청");
    expect(screen.queryByText("다음 요청 불러오기")).toBeNull();
  });

  it("keeps the timeline and cursor after a next-page failure and retries without an IPC prefix", async () => {
    const api = browserSetup([{ id: "conv-1", source: "cli", title: "주제 대화" }]);
    await screen.findByText("주제 대화");
    const message = "서버에서 작업 이력을 불러오지 못했어. 다시 시도해줘.";
    api.getSessionTimeline
      .mockResolvedValueOnce({ sessionId: "conv-1", supported: true,
        entries: [{ rowId: 10, preview: "첫 요청" }], hasMore: true, nextCursor: 10 })
      .mockRejectedValueOnce(new Error(`Error invoking remote method 'session:timeline': Error: ${message}`))
      .mockResolvedValueOnce({ sessionId: "conv-1", supported: true,
        entries: [{ rowId: 20, preview: "다음 요청" }], hasMore: false });
    fireEvent.click(screen.getByRole("button", { name: "주제 대화 작업 이력" }));
    fireEvent.click(await screen.findByRole("button", { name: "다음 요청 불러오기" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", message);
    expect(screen.getByText("첫 요청")).toBeTruthy();
    expect(screen.queryByText(/Error invoking remote method/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "다음 요청 불러오기" }));
    await screen.findByText("다음 요청");
    expect(api.getSessionTimeline.mock.calls.slice(1)).toEqual([
      ["conv-1", 10, { baseUrl: "https://nas.example", profileId: "alice" }],
      ["conv-1", 10, { baseUrl: "https://nas.example", profileId: "alice" }],
    ]);
    expect(screen.getByText("첫 요청")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the unsupported notice and retries a failed fallback read without an IPC prefix", async () => {
    const api = browserSetup([{ id: "conv-1", source: "cli", title: "주제 대화" }]);
    await screen.findByText("주제 대화");
    const message = "서버에서 대화 내용을 불러오지 못했어. 다시 시도해줘.";
    api.getSessionTimeline.mockResolvedValue({ sessionId: "conv-1", supported: false, entries: [], hasMore: false });
    api.getSessionMessages
      .mockRejectedValueOnce(new Error(`Error invoking remote method 'session:messages': Error: ${message}`))
      .mockResolvedValueOnce({ sessionId: "conv-1", hasMore: false,
        messages: [{ id: 1, role: "user", text: "저장된 요청" }] });
    fireEvent.click(screen.getByRole("button", { name: "주제 대화 작업 이력" }));
    fireEvent.click(await screen.findByRole("button", { name: "저장된 메시지 읽기" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", message);
    expect(screen.getByText("이 서버는 요청 목차를 지원하지 않아요. 저장된 대화 메시지를 대신 읽을 수 있어요.")).toBeTruthy();
    expect(screen.queryByText(/Error invoking remote method/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "저장된 메시지 읽기" }));
    await screen.findByText("저장된 요청");
    expect(api.getSessionMessages).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "메시지 다시 읽기" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.openStoredSession).not.toHaveBeenCalled();
  });

  it("offers stored-message reading with a clear notice when the timeline is unsupported", async () => {
    const api = browserSetup([{ id: "conv-1", source: "cli", title: "주제 대화" }]);
    await screen.findByText("주제 대화");
    api.getSessionTimeline.mockResolvedValue({ sessionId: "conv-1", supported: false, entries: [], hasMore: false });
    api.getSessionMessages.mockResolvedValue({
      sessionId: "conv-1", hasMore: false,
      messages: [{ id: 1, role: "user", text: "오래된 요청" }, { id: 2, role: "assistant", text: "오래된 답변" }],
    });
    fireEvent.click(screen.getByRole("button", { name: "주제 대화 작업 이력" }));
    await screen.findByText("이 서버는 요청 목차를 지원하지 않아요. 저장된 대화 메시지를 대신 읽을 수 있어요.");
    expect(api.getSessionMessages).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "저장된 메시지 읽기" }));
    await waitFor(() => expect(api.getSessionMessages)
      .toHaveBeenCalledWith("conv-1", { baseUrl: "https://nas.example", profileId: "alice" }));
    await screen.findByText("오래된 답변");
  });

  it("shows the local log notice without server sections when disconnected", async () => {
    window.agentClient = {
      getActivityLog: vi.fn().mockResolvedValue(snapshot([])),
      closeCurrentWindow: vi.fn(),
    } as unknown as AgentClientApi;
    render(<HistorySurface connection={connection()} />);
    await screen.findByText("이전 기기 기록");
    expect(screen.getByText("연결된 서버가 없어 서버 대화 목록은 표시할 수 없어요. 아래의 이전 기기 기록만 볼 수 있어요.")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "내 대화" })).toBeNull();
  });
});

describe("session history", () => {
  it("pairs started/completed records by event id and sorts calls by recorded time", async () => {
    setup([
      { id: "same", kind: "started", tool: "same", sessionId: "a", recordedAt: 1000 },
      { id: "same", kind: "completed", tool: "same", sessionId: "a", recordedAt: 3000, result: "saved result", duration: 0.6 },
      { id: "bad", kind: "completed", tool: "legacy", recordedAt: 1e20 },
      { id: "middle", kind: "completed", tool: "middle", sessionId: "a", recordedAt: 2000 },
    ]);
    await screen.findByText("활동 이벤트 4개 · 호출 3건");
    expect([...document.querySelectorAll("summary strong")].map((element) => element.textContent)).toEqual(["same", "middle", "legacy"]);
    expect(screen.getByText("기록 시각 미확인")).toBeTruthy();
    expect(screen.getByText("세션 미확인")).toBeTruthy();
    expect(screen.queryByText("실행 중")).toBeNull();
    const newest = document.querySelector("details")!;
    fireEvent.click(newest.querySelector("summary")!);
    expect(newest.open).toBe(true);
    expect(newest.textContent).toContain("saved result");
    expect(newest.textContent).toContain("0.6s");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "a" } });
    expect([...document.querySelectorAll("summary strong")].map((element) => element.textContent)).toEqual(["same", "middle"]);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } });
    expect(document.querySelectorAll("details")).toHaveLength(3);
  });

  it("marks a started-only record as missing its completion instead of running", async () => {
    setup([{ id: "orphan", kind: "started", tool: "half", sessionId: "s", recordedAt: 500 }]);
    await screen.findByText("활동 이벤트 1개 · 호출 1건");
    expect(screen.getByText("완료 기록 없음")).toBeTruthy();
    expect(screen.queryByText("실행 중")).toBeNull();
  });

  it("refreshes the snapshot without dropping a selected session from the filter", async () => {
    const getActivityLog = setup([{ id: "old", kind: "started", tool: "old", sessionId: "old-session" }]);
    await screen.findByText("활동 이벤트 1개 · 호출 1건");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "old-session" } });
    let complete!: (value: Snapshot) => void;
    getActivityLog.mockReturnValueOnce(new Promise<Snapshot>((resolve) => { complete = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
    expect((screen.getByRole("button", { name: "불러오는 중…" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => complete(snapshot([{ id: "new", kind: "completed", tool: "new", sessionId: "new-session", recordedAt: 10 }])));
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("old-session");
    expect(screen.getByText("이 세션에 저장된 활동이 없어요.")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } });
    expect(screen.getByText("new")).toBeTruthy();
    expect(getActivityLog).toHaveBeenCalledTimes(2);
    expect(getActivityLog.mock.calls.every((args) => args.length === 0)).toBe(true);
  });

  it("handles empty records and permits retry after a failed refresh", async () => {
    const getActivityLog = setup([]);
    await screen.findByText("아직 저장된 활동이 없어요.");
    getActivityLog.mockRejectedValueOnce(new Error("IPC unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
    await screen.findByRole("alert");
    await waitFor(() => expect((screen.getByRole("button", { name: "새로고침" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "새로고침" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(window.agentClient.closeCurrentWindow).toHaveBeenCalledOnce();
  });

  it("shows a read failure as an error instead of an empty history", async () => {
    const getActivityLog = vi.fn().mockRejectedValue(new Error("Error invoking remote method 'activity:list'"));
    window.agentClient = { getActivityLog, closeCurrentWindow: vi.fn() } as unknown as AgentClientApi;
    render(<HistorySurface connection={connection()} />);
    expect((await screen.findByRole("alert")).textContent).toBe("저장된 활동 기록을 읽지 못했어요. 파일 권한이나 디스크 상태를 확인한 뒤 새로고침해주세요.");
    expect(screen.queryByText("아직 저장된 활동이 없어요.")).toBeNull();
    expect(screen.queryByText("활동 이벤트 0개 · 호출 0건")).toBeNull();
  });

  it("labels each record with its recorded connection and leaves unscoped records unclassified", async () => {
    setup([
      { id: "legacy", kind: "completed", tool: "legacy-tool", sessionId: "s", recordedAt: 1000 },
      { id: "scoped", kind: "completed", tool: "scoped-tool", sessionId: "s", recordedAt: 2000,
        connectionScope: "[\"https://nas.example\",\"alice\"]", connectionLabel: "nas.example · alice" },
    ]);
    await screen.findByText("활동 이벤트 2개 · 호출 2건");
    const [scoped, legacy] = [...document.querySelectorAll("details")];
    expect(scoped.textContent).toContain("nas.example · alice");
    expect(legacy.textContent).toContain("출처 미확인");
    expect(legacy.textContent).not.toContain("nas.example");
  });

  it("explains skipped lines, the bounded window and a recent write failure", async () => {
    const failedAt = new Date(2026, 8, 24, 9, 30).getTime();
    setup([{ id: "a", kind: "completed", tool: "a", recordedAt: 1000 }], { skippedLines: 2, truncated: true, lastWriteFailureAt: failedAt });
    await screen.findByText("활동 이벤트 1개 · 호출 1건");
    expect(screen.getByText("손상된 기록 2줄은 건너뛰었어요.")).toBeTruthy();
    expect(screen.getByText("최근 기록만 불러왔어요. 더 오래된 기록은 파일에 그대로 남아 있어요.")).toBeTruthy();
    expect(screen.getByText(`활동 기록 저장에 실패한 적이 있어요(마지막 ${new Date(failedAt).toLocaleString("ko-KR")}). 일부 기록이 빠졌을 수 있어요.`)).toBeTruthy();
  });

  it("frames the records as app-collected activity rather than server history", async () => {
    setup([]);
    await screen.findByText("아직 저장된 활동이 없어요.");
    expect(screen.getByText("이 앱이 연결된 동안 받은 도구 활동만 모은 기록이에요. 서버의 대화 이력이나 전체 실행 기록은 아니에요.")).toBeTruthy();
  });
});

it("uses polite copy when a connected server has no sessions to show", async () => {
  browserSetup([]);
  await screen.findByText("서버에 표시할 대화가 아직 없어요.");
});
