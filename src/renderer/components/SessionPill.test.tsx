/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionPill } from "./SessionPill";

afterEach(() => {
  cleanup();
});

it("edits with cancel/Escape, trims input, prevents duplicates, and preserves title on failure", async () => {
  let fail!: (error: Error) => void;
  const renameSession = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
  window.agentClient = { renameSession } as unknown as typeof window.agentClient;
  const connection = { state: "connected" as const, sessionId: "a", sessions: [{ id: "a", title: "현재" }] };
  render(<SessionPill connection={connection} />);
  fireEvent.click(screen.getByRole("button", { name: "현재" }));
  fireEvent.click(screen.getByRole("button", { name: "세션 이름 변경" }));
  expect(document.activeElement).toBe(screen.getByLabelText("세션 이름"));
  fireEvent.change(screen.getByLabelText("세션 이름"), { target: { value: "취소할 제목" } });
  fireEvent.click(screen.getByRole("button", { name: "취소" }));
  expect(renameSession).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "세션 이름 변경" }));
  fireEvent.keyDown(screen.getByLabelText("세션 이름"), { key: "Escape" });
  expect(screen.queryByLabelText("세션 이름")).toBeNull();
  expect(screen.getByRole("listbox")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "세션 이름 변경" }));
  fireEvent.change(screen.getByLabelText("세션 이름"), { target: { value: "   " } });
  expect((screen.getByRole("button", { name: "저장" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("세션 이름"), { target: { value: "  바꿀 제목  " } });
  const save = screen.getByRole("button", { name: "저장" });
  fireEvent.click(save); fireEvent.click(save);
  expect(renameSession).toHaveBeenCalledOnce();
  expect(renameSession).toHaveBeenCalledWith("바꿀 제목", connection);
  fail(new Error("저장 실패"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("저장 실패"));
  expect(screen.getByRole("button", { name: "현재" })).toBeTruthy();
  expect((screen.getByLabelText("세션 이름") as HTMLInputElement).value).toBe("  바꿀 제목  ");
});

it("closes the editor when selection changes and ignores the previous save error", async () => {
  let fail!: (error: Error) => void;
  window.agentClient = { renameSession: () => new Promise<void>((_resolve, reject) => { fail = reject; }) } as unknown as typeof window.agentClient;
  const connection = { state: "connected" as const, sessionId: "a", sessions: [{ id: "a", title: "이전" }, { id: "b", title: "다음" }] };
  const { rerender } = render(<SessionPill connection={connection} />);
  fireEvent.click(screen.getByRole("button", { name: "이전" }));
  fireEvent.click(screen.getByRole("button", { name: "세션 이름 변경" }));
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  rerender(<SessionPill connection={{ ...connection, sessionId: "b" }} />);
  fail(new Error("이전 요청 실패"));
  await waitFor(() => expect(screen.getByRole("button", { name: "다음" })).toBeTruthy());
  expect(screen.queryByLabelText("세션 이름")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

describe("SessionPill", () => {
  it("shows the current session title", () => {
    render(
      <SessionPill
        connection={{
          state: "connected",
          sessionId: "sess-2",
          sessions: [
            { id: "sess-1", title: "이전" },
            { id: "sess-2", title: "지금 대화" },
          ],
        }}
      />,
    );
    expect(screen.getByRole("button", { name: "지금 대화" })).toBeTruthy();
  });

  it("shows fork origin for a branched session", () => {
    render(
      <SessionPill
        connection={{
          state: "connected",
          sessionId: "child",
          sessions: [
            { id: "sess-1", title: "원본 대화" },
            { id: "child", title: "분기", parentSessionId: "sess-1" },
          ],
        }}
      />,
    );
    expect(screen.getByText("원본: 원본 대화")).toBeTruthy();
  });

  it("hides when disconnected", () => {
    render(<SessionPill connection={{ state: "disconnected", sessions: [{ id: "sess-1" }] }} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

it("keeps empty lists accessible with refresh and reports list errors", async () => {
  const refreshSessions = vi.fn().mockResolvedValue(undefined);
  window.agentClient = { refreshSessions } as unknown as typeof window.agentClient;
  const { rerender } = render(<SessionPill connection={{ state: "connected", sessions: [] }} />);
  fireEvent.click(screen.getByRole("button", { name: "새 대화" }));
  expect(screen.getByText(/저장된 대화가 없어/)).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("button", { name: "세션 새로고침" }), { key: "ArrowDown" });
  fireEvent.click(screen.getByRole("button", { name: "세션 새로고침" }));
  await waitFor(() => expect(refreshSessions).toHaveBeenCalledOnce());
  rerender(<SessionPill connection={{ state: "connected", sessions: [], sessionListError: "목록 실패" }} />);
  expect(screen.getByRole("alert").textContent).toBe("목록 실패");
});

it("moves keyboard focus without changing selection and keeps the menu on failed switch", async () => {
  const switchSession = vi.fn().mockRejectedValue(new Error("전환 실패"));
  window.agentClient = { switchSession } as unknown as typeof window.agentClient;
  const connection = { state: "connected" as const, baseUrl: "https://nas", profileId: "p", sessionId: "a",
    sessions: [{ id: "a", title: "현재", preview: "내용" }, { id: "b", title: "둘째" }, { id: "c", title: "셋째" }] };
  render(<SessionPill connection={connection} />);
  fireEvent.click(screen.getByRole("button", { name: "현재" }));
  const options = screen.getAllByRole("option");
  fireEvent.keyDown(options[0], { key: "ArrowDown" });
  expect(document.activeElement).toBe(options[1]);
  fireEvent.keyDown(options[1], { key: "ArrowDown" });
  expect(document.activeElement).toBe(options[2]);
  expect(options[0].getAttribute("aria-selected")).toBe("true");
  expect(options[2].getAttribute("aria-selected")).toBe("false");
  fireEvent.click(options[2]);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("전환 실패"));
  expect(switchSession).toHaveBeenCalledWith("c", connection);
  expect(screen.getByRole("listbox")).toBeTruthy();
  fireEvent.keyDown(options[2], { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("sends the selected fork target once while pending and shows failure without closing", async () => {
  let reject!: (error: Error) => void;
  const forkSession = vi.fn(() => new Promise<void>((_resolve, fail) => { reject = fail; }));
  window.agentClient = { forkSession } as unknown as typeof window.agentClient;
  const connection = { state: "connected" as const, sessionId: "parent", sessions: [{ id: "parent", title: "원본" }], capabilities: { features: { session_fork: true } } };
  render(<SessionPill connection={connection} />);
  fireEvent.click(screen.getByRole("button", { name: "원본" }));
  const button = screen.getByRole("button", { name: "이 세션 포크" });
  fireEvent.click(button); fireEvent.click(button);
  expect(forkSession).toHaveBeenCalledOnce();
  expect(forkSession).toHaveBeenCalledWith(connection);
  reject(new Error("포크 실패"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("포크 실패"));
  expect(screen.getByRole("listbox")).toBeTruthy();
});

it("toggles inclusive listing and restores the selected session with pending/error handling", async () => {
  const refreshSessions = vi.fn().mockResolvedValue(undefined);
  let fail!: (error: Error) => void;
  const setSessionHidden = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
  window.agentClient = { refreshSessions, setSessionHidden } as unknown as typeof window.agentClient;
  const connection = { state: "connected" as const, sessionId: "a", sessions: [{ id: "a", title: "seed" }] };
  const { rerender } = render(<SessionPill connection={connection} />);
  fireEvent.click(screen.getByRole("button", { name: "seed" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "숨긴 세션 포함" }));
  await waitFor(() => expect(refreshSessions).toHaveBeenCalledWith(true));
  rerender(<SessionPill connection={{ ...connection, sessionListIncludesHidden: true }} />);
  const restore = screen.getByRole("button", { name: "목록에 복원" });
  await waitFor(() => expect((restore as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(restore); fireEvent.click(restore);
  expect(setSessionHidden).toHaveBeenCalledOnce();
  expect(setSessionHidden).toHaveBeenCalledWith(false, { ...connection, sessionListIncludesHidden: true });
  fail(new Error("미지원"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("미지원"));
  expect(screen.getByRole("option", { name: "seed" }).getAttribute("aria-selected")).toBe("true");
});

it("shows a hide persistence error after its own draft transition changes the selection", async () => {
  let fail!: (error: Error) => void;
  window.agentClient = { setSessionHidden: () => new Promise<void>((_resolve, reject) => { fail = reject; }) } as unknown as typeof window.agentClient;
  const connection = { state: "connected" as const, sessionId: "a", sessions: [{ id: "a", title: "seed" }] };
  const { rerender } = render(<SessionPill connection={connection} />);
  fireEvent.click(screen.getByRole("button", { name: "seed" }));
  fireEvent.click(screen.getByRole("button", { name: "현재 세션 숨기기" }));
  rerender(<SessionPill connection={{ ...connection, sessionId: "draft", sessions: [] }} />);
  fail(new Error("숨김 완료, 선택 저장 실패"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("숨김 완료, 선택 저장 실패"));
});

it("requires titled irreversible confirmation, supports cancel/Escape, and guards active runs and duplicates", async () => {
  let fail!: (error: Error) => void;
  const deleteSession = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
  window.agentClient = { deleteSession } as unknown as typeof window.agentClient;
  const connection = { state: "connected" as const, sessionId: "a", sessions: [{ id: "a", title: "삭제 대상" }] };
  const { rerender } = render(<SessionPill connection={connection} />);
  fireEvent.click(screen.getByRole("button", { name: "삭제 대상" }));
  fireEvent.click(screen.getByRole("button", { name: "현재 세션 영구 삭제" }));
  expect(screen.getByRole("alertdialog").textContent).toContain("삭제 대상");
  expect(screen.getByRole("alertdialog").textContent).toContain("되돌릴 수 없어");
  expect(deleteSession).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "삭제 취소" }));
  fireEvent.click(screen.getByRole("button", { name: "현재 세션 영구 삭제" }));
  fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  rerender(<SessionPill connection={connection} busy />);
  expect((screen.getByRole("button", { name: "현재 세션 영구 삭제" }) as HTMLButtonElement).disabled).toBe(true);
  rerender(<SessionPill connection={connection} />);
  fireEvent.click(screen.getByRole("button", { name: "현재 세션 영구 삭제" }));
  const confirm = screen.getByRole("button", { name: "영구 삭제 확인" });
  fireEvent.click(confirm); fireEvent.click(confirm);
  expect(deleteSession).toHaveBeenCalledOnce(); expect(deleteSession).toHaveBeenCalledWith(connection);
  rerender(<SessionPill connection={{ ...connection, sessionId: undefined, sessions: [] }} />);
  fail(new Error("삭제 완료, 다음 대화 실패"));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("삭제 완료, 다음 대화 실패"));
});

it("shows the recent-list boundary, loads more within the app cap, and states the server count after expanding", async () => {
  const loadMoreSessions = vi.fn(async () => undefined);
  window.agentClient = { loadMoreSessions } as unknown as typeof window.agentClient;
  const sessions = Array.from({ length: 200 }, (_, index) => ({ id: `s${index}`, title: `세션 ${index}` }));
  const connection = { state: "connected" as const, baseUrl: "http://127.0.0.1:1", profileId: "p", sessionId: "s0", sessions,
    sessionListLimit: 200, sessionListMayHaveMore: true };
  const { rerender } = render(<SessionPill connection={connection} />);
  fireEvent.click(screen.getByRole("button", { name: "세션 0" }));
  expect(screen.getByText("최근 활동순 200개를 보여주고 있어요.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "더 불러오기" }));
  await waitFor(() => expect(loadMoreSessions).toHaveBeenCalledWith(connection));
  rerender(<SessionPill connection={{ ...connection, sessionListLoading: true }} />);
  expect((screen.getByRole("button", { name: "더 불러오기" }) as HTMLButtonElement).disabled).toBe(true);
  const expanded = [...sessions, ...Array.from({ length: 50 }, (_, index) => ({ id: `s${200 + index}` }))];
  rerender(<SessionPill connection={{ ...connection, sessions: expanded, sessionListLimit: 400, sessionListMayHaveMore: false }} />);
  expect(screen.getByText("서버가 돌려준 세션 250개를 모두 보여주고 있어요.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "더 불러오기" })).toBeNull();
  rerender(<SessionPill connection={{ ...connection, sessionListLimit: 1000, sessionListMayHaveMore: true }} />);
  expect(screen.getByText("최근 활동순으로 최대 1000개까지만 보여줘요. 그보다 오래된 세션이 있어도 이 목록에서는 열 수 없어요.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "더 불러오기" })).toBeNull();
  rerender(<SessionPill connection={{ ...connection, sessionListLimit: 500, sessionListMayHaveMore: true, sessionListServerCapped: true }} />);
  expect(screen.getByText("이 서버는 출처별로 최근 활동순 최대 500개씩까지만 보여줘요. 그보다 오래된 세션이 있어도 이 목록에서는 열 수 없어요.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "더 불러오기" })).toBeNull();
  rerender(<SessionPill connection={{ ...connection, sessionListMayHaveMore: false }} />);
  expect(screen.queryByText(/최근 활동순|서버가 돌려준|이 서버는/)).toBeNull();
});

it("groups cron runs below conversations and keeps keyboard order over the grouped list", () => {
  const connection = { state: "connected" as const, sessionId: "chat", sessions: [
    { id: "run-1", title: "실행 1", source: "cron" },
    { id: "chat", title: "주제 대화", source: "desktop" },
    { id: "run-2", title: "실행 2", source: "cron" },
    { id: "tg", title: "텔레그램", source: "telegram" },
  ]};
  render(<SessionPill connection={connection} />);
  fireEvent.click(screen.getByRole("button", { name: "주제 대화" }));
  const options = screen.getAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual(["주제 대화", "텔레그램", "실행 1", "실행 2"]);
  expect(screen.getByText("대화")).toBeTruthy();
  expect(screen.getByText("자동 실행")).toBeTruthy();
  fireEvent.keyDown(options[0], { key: "ArrowDown" });
  expect(document.activeElement).toBe(options[1]);
  fireEvent.keyDown(options[1], { key: "End" });
  expect(document.activeElement).toBe(options[3]);
});

it("lists pinned sessions first, opens off-list pins via resume, and offers a browser entry point", async () => {
  const openStoredSession = vi.fn(async () => undefined);
  const switchSession = vi.fn(async () => undefined);
  const setSessionPinned = vi.fn(async () => undefined);
  const showHistoryWindow = vi.fn(async () => undefined);
  window.agentClient = { openStoredSession, switchSession, setSessionPinned, showHistoryWindow } as unknown as typeof window.agentClient;
  const connection = {
    state: "connected" as const, baseUrl: "https://nas", profileId: "p", sessionId: "chat",
    sessions: [
      { id: "chat", title: "지금 대화", source: "desktop" },
      { id: "other", title: "다른 대화", source: "desktop" },
    ],
    pinnedSessions: [
      { id: "pin-off", title: "밀려난 고정", pinnedAt: 1 },
      { id: "other", pinnedAt: 2 },
    ],
  };
  render(<SessionPill connection={connection} />);
  fireEvent.click(screen.getByRole("button", { name: "지금 대화" }));
  expect(screen.getByText("고정한 대화")).toBeTruthy();
  const options = screen.getAllByRole("option");
  // 고정 → 대화 순서를 유지하고 목록 소속 고정 행은 한 번만 나온다.
  expect(options.map((option) => option.textContent)).toEqual([
    expect.stringContaining("밀려난 고정"),
    expect.stringContaining("다른 대화"),
    expect.stringContaining("지금 대화"),
  ]);
  // 목록 밖 고정은 명시적 이어가기(openStoredSession)로 열고 목록 소속은 switchSession을 쓴다.
  fireEvent.click(options[0]);
  await waitFor(() => expect(openStoredSession).toHaveBeenCalledWith("pin-off", connection));
  expect(switchSession).not.toHaveBeenCalled();
  // 선택 성공 시 팝오버가 닫히므로 다시 연다.
  fireEvent.click(screen.getByRole("button", { name: "지금 대화" }));
  fireEvent.click(screen.getAllByRole("option")[1]);
  await waitFor(() => expect(switchSession).toHaveBeenCalledWith("other", connection));
  // 현재 세션 고정 토글과 찾아보기 진입점.
  fireEvent.click(screen.getByRole("button", { name: "지금 대화" }));
  fireEvent.click(screen.getByRole("button", { name: "현재 세션 고정" }));
  await waitFor(() => expect(setSessionPinned).toHaveBeenCalledWith("chat", true, connection));
  fireEvent.click(screen.getByRole("button", { name: "대화 찾아보기" }));
  expect(showHistoryWindow).toHaveBeenCalledOnce();
  expect(screen.queryByRole("listbox")).toBeNull();
});
