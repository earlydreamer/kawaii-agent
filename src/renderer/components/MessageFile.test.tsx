/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageFile } from "./MessageFile";

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
});
afterEach(cleanup);
const file = { path: "/server/report.html", name: "보고서" };
const target = { state: "connected" as const, sessionId: "current" };

it("loads only on click, renders HTML as text, marks truncation and releases on close", async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error("파일이 없어."))
    .mockResolvedValueOnce({ text: "<script>window.unsafe=true</script>", byteSize: 600000, truncated: true });
  Object.defineProperty(window, "agentClient", { configurable: true, value: { readSessionFile: read } });
  render(<MessageFile file={file} target={target} busy={false} />);
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "보고서 텍스트 미리보기" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "보고서 텍스트 미리보기" }));
  await screen.findByText("큰 파일이라 앞부분만 표시했어.");
  expect(document.querySelector("pre")?.textContent).toBe("<script>window.unsafe=true</script>");
  expect(document.querySelector("script")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(document.querySelector("pre")).toBeNull();
});

it("blocks busy clicks and discards a pending preview after session unmount", async () => {
  let finish!: (value: object) => void;
  const read = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
  Object.defineProperty(window, "agentClient", { configurable: true, value: { readSessionFile: read } });
  const view = render(<MessageFile file={file} target={target} busy />);
  fireEvent.click(screen.getByRole("button", { name: "보고서 텍스트 미리보기" }));
  expect(read).not.toHaveBeenCalled();
  view.rerender(<MessageFile file={file} target={target} busy={false} />);
  fireEvent.click(screen.getByRole("button", { name: "보고서 텍스트 미리보기" }));
  fireEvent.click(screen.getByRole("button", { name: "보고서 텍스트 미리보기" }));
  expect(read).toHaveBeenCalledOnce(); view.unmount();
  await act(async () => finish({ text: "old session", byteSize: 11, truncated: false }));
  expect(document.querySelector("dialog")).toBeNull();
});
