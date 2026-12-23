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
  await screen.findByText("큰 파일이라 앞부분만 표시했어요.");
  expect(document.querySelector("pre")?.textContent).toBe("<script>window.unsafe=true</script>");
  expect(document.querySelector("script")).toBeNull();
  // 본문은 effect의 showModal() 전에 렌더된다. 닫힌 dialog 안의 버튼은 접근성 트리에 없으니 열릴 때까지 기다린다.
  fireEvent.click(await screen.findByRole("button", { name: "닫기" }));
  expect(document.querySelector("pre")).toBeNull();
});

it("shows a save-only notice for binary previews instead of decoded text", async () => {
  const read = vi.fn().mockResolvedValue({ text: "", byteSize: 4096, truncated: false, binary: true });
  Object.defineProperty(window, "agentClient", { configurable: true, value: { readSessionFile: read } });
  render(<MessageFile file={file} target={target} busy={false} />);
  fireEvent.click(screen.getByRole("button", { name: "보고서 텍스트 미리보기" }));
  await screen.findByText(/바이너리 파일이에요/);
  expect(document.querySelector("pre")).toBeNull();
});

it("saves to a user-picked path only after the OS dialog resolves and reports cancellation quietly", async () => {
  const save = vi.fn()
    .mockResolvedValueOnce({ saved: false })
    .mockResolvedValueOnce({ saved: true, path: "C:/Users/me/Downloads/report.html" })
    .mockRejectedValueOnce(new Error("파일을 저장할 권한이 없어."));
  Object.defineProperty(window, "agentClient", { configurable: true, value: { saveSessionFile: save } });
  render(<MessageFile file={file} target={target} busy={false} />);
  const button = screen.getByRole("button", { name: "보고서 저장" });
  fireEvent.click(button);
  await vi.waitFor(() => expect(save).toHaveBeenCalledWith("/server/report.html", target));
  await vi.waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  expect(screen.queryByRole("status")).toBeNull();
  fireEvent.click(button);
  await screen.findByText("저장했어요: C:/Users/me/Downloads/report.html");
  fireEvent.click(button);
  await screen.findByRole("alert");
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

it("labels .bin attachments as file info before fetching preview metadata", () => {
  render(<MessageFile file={{ path: "/server/binary.bin", name: "binary.bin" }} target={target} busy={false} />);
  expect(screen.getByRole("button", { name: "binary.bin 파일 정보" })).toBeTruthy();
});
