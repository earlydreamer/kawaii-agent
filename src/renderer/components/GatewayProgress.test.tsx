/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GatewayProgress } from "./GatewayProgress";
import { emptySessionProgress } from "../../shared/session-progress";

afterEach(() => { cleanup(); vi.useRealTimers(); });

it("expires successive notices and restores only unexpired notices when a window reopens", async () => {
  vi.useFakeTimers(); vi.setSystemTime(10_000);
  const notices = [{ id: "a", text: "short", level: "info", expiresAt: 10_100 },
    { id: "b", text: "long", level: "warn", expiresAt: 10_300 }, { id: "c", text: "sticky", level: "error" }];
  const view = render(<GatewayProgress notices={notices} />);
  await act(() => vi.advanceTimersByTimeAsync(101));
  expect(screen.queryByText("서버 알림 · short")).toBeNull();
  expect(screen.getByText("서버 알림 · long")).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(200));
  expect(screen.queryByText("서버 알림 · long")).toBeNull();
  view.unmount();
  render(<GatewayProgress notices={notices} />);
  expect(screen.queryByText("서버 알림 · short")).toBeNull();
  expect(screen.getByText("서버 알림 · sticky")).toBeTruthy();
});

it("keeps server and session notices distinct and removes cleared notices on the next snapshot", () => {
  const progress = { ...emptySessionProgress(), notices: [{ id: "same", text: "session", level: "info" }] };
  const view = render(<GatewayProgress progress={progress} notices={[{ id: "same", text: "global", level: "info" }]} />);
  expect(screen.getByText("session")).toBeTruthy(); expect(screen.getByText("서버 알림 · global")).toBeTruthy();
  view.rerender(<GatewayProgress progress={emptySessionProgress()} notices={[]} />);
  expect(screen.queryByText("session")).toBeNull(); expect(screen.queryByText("서버 알림 · global")).toBeNull();
});

it("shows the reported parent and terminal result without inventing completion or exposing reasoning by default", () => {
  render(<GatewayProgress progress={{ ...emptySessionProgress(), subagents: [
    { id: "child", parentId: "parent", goal: "audit", terminal: false, status: "running", parentEnded: true, thinking: "private displayed thought" },
    { id: "ended", goal: "finished event", terminal: true },
  ] }} />);
  expect(screen.getByText(/부모 턴이 끝났어/)).toBeTruthy();
  expect(screen.getByText("부모: parent")).toBeTruthy();
  expect(screen.getByText(/종료 보고 · 결과 미확인/)).toBeTruthy();
  const disclosure = screen.getByText("하위 작업 추론").closest("details");
  expect(disclosure?.open).toBe(false);
});

it("requests a roster once per mounted target callback and supports explicit refresh", () => {
  const first = vi.fn(async () => undefined), second = vi.fn(async () => undefined);
  const progress = { ...emptySessionProgress(), status: { kind: "compressing", text: "working" } };
  const view = render(<GatewayProgress progress={progress} onRefresh={first} />);
  expect(first).toHaveBeenCalledTimes(1);
  view.rerender(<GatewayProgress progress={progress} onRefresh={first} />);
  expect(first).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "하위 작업 상태 새로고침" }));
  expect(first).toHaveBeenCalledTimes(2);
  view.rerender(<GatewayProgress onRefresh={second} />);
  expect(second).toHaveBeenCalledTimes(1);
});
