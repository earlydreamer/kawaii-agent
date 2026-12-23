/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MessageImage } from "./MessageImage";
afterEach(cleanup);
it("loads on demand, preserves an unavailable placeholder and releases the original when closed", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  const read = vi.fn().mockRejectedValueOnce(new Error("이미지 원본이 없거나 만료됐어.")).mockResolvedValueOnce("data:image/png;base64,YQ==");
  Object.defineProperty(window, "agentClient", { configurable: true, value: { readSessionImage: read } });
  render(<MessageImage image={{ path: "/server/a.png", name: "a.png" }} target={{ state: "connected", sessionId: "current" }} />);
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "a.png 원본 보기" }));
  await screen.findByText("이미지 원본이 없거나 만료됐어.");
  expect(screen.getByText("이미지 · 원본을 아직 불러오지 않았어요")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "a.png 원본 보기" }));
  await screen.findByAltText("a.png 원본");
  // 이미지는 effect의 showModal() 전에 렌더된다. 닫힌 dialog 안의 버튼은 접근성 트리에 없으니 열릴 때까지 기다린다.
  fireEvent.click(await screen.findByRole("button", { name: "원본 닫기" }));
  expect(screen.queryByAltText("a.png 원본")).toBeNull();
});
it("does not show an original that finishes loading after the session component unmounts", async () => {
  let finish!: (value: string) => void;
  const read = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
  Object.defineProperty(window, "agentClient", { configurable: true, value: { readSessionImage: read } });
  const view = render(<MessageImage image={{ path: "/server/a.png", name: "a.png" }} target={{ state: "connected" }} />);
  fireEvent.click(screen.getByRole("button", { name: "a.png 원본 보기" }));
  fireEvent.click(screen.getByRole("button", { name: "a.png 원본 보기" }));
  expect(read).toHaveBeenCalledTimes(1); view.unmount();
  await act(async () => finish("data:image/png;base64,YQ=="));
  expect(screen.queryByAltText("a.png 원본")).toBeNull();
});
