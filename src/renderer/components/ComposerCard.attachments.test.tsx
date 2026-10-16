/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ComposerCard } from "./ComposerCard";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
function setup() {
  Object.defineProperty(window, "agentClient", { configurable: true, value: { getFilePath: vi.fn() } });
  const send = vi.fn(async () => ({ runId: "multi" }));
  const props = { connection: { state: "connected" as const, mode: "remote" as const }, connectionEpoch: 0,
    targetKey: "one", conversationUnavailable: false, plusOpen: false, onPlusOpenChange: vi.fn(),
    onLocalError: vi.fn(), onSend: send, onSteer: vi.fn(), onStop: vi.fn() };
  return { ...render(<ComposerCard {...props} />), send, props };
}

it("sends every selected mixed attachment, preserves order and removes only the requested occurrence", async () => {
  const { container, send } = setup();
  const picker = container.querySelector('input[type="file"]')!;
  expect(picker.hasAttribute("multiple")).toBe(true);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "keep draft" } });
  fireEvent.change(picker, { target: { files: [
    new File(["one"], "one.png", { type: "image/png" }), new File(["two"], "two.png", { type: "image/png" }),
    new File(["keep"], "keep.txt", { type: "text/plain" }), new File(["remove"], "remove.txt", { type: "text/plain" }),
  ] } });
  await waitFor(() => expect(screen.getByRole("button", { name: "보내기" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "첨부 제거 remove.txt" }));
  fireEvent.submit(container.querySelector("form")!);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send).toHaveBeenCalledWith("keep draft", [expect.objectContaining({ name: "one.png" }), expect.objectContaining({ name: "two.png" })], expect.objectContaining({ name: "keep.txt" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: /첨부 제거/ })).toBeNull());
});

it("appends clipboard images and dropped files without clearing the text or existing attachments", async () => {
  const { container, send } = setup();
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: "original" } });
  const pasted = new File(["pixels"], "clipboard.png", { type: "image/png" });
  expect(fireEvent.paste(input, { clipboardData: { files: [pasted] } })).toBe(false);
  expect(fireEvent.drop(input, { dataTransfer: { files: [new File(["note"], "drop.txt", { type: "text/plain" })], types: ["Files"] } })).toBe(false);
  await waitFor(() => expect(screen.getByRole("button", { name: "보내기" })).toHaveProperty("disabled", false));
  expect((input as HTMLTextAreaElement).value).toBe("original");
  expect(fireEvent.paste(input, { clipboardData: { files: [], getData: () => "plain text" } })).toBe(true);
  fireEvent.submit(container.querySelector("form")!);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send).toHaveBeenCalledWith("original", expect.objectContaining({ name: "clipboard.png" }), expect.objectContaining({ name: "drop.txt" }));
});

it("does not resurrect a removed pending read and keeps a failed multi-send available", async () => {
  const readers: FileReader[] = [];
  vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) { readers.push(this); });
  const { container, send } = setup();
  send.mockRejectedValueOnce(new Error("rejected"));
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [
    new File(["a"], "gone.png", { type: "image/png" }), new File(["b"], "keep.png", { type: "image/png" }),
    new File(["c"], "also.png", { type: "image/png" }),
  ] } });
  fireEvent.submit(container.querySelector("form")!);
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "첨부 제거 gone.png" }));
  act(() => {
    for (const reader of readers.reverse()) {
      Object.defineProperty(reader, "result", { value: "data:image/png;base64,YQ==" });
      reader.dispatchEvent(new ProgressEvent("load"));
    }
  });
  expect(screen.queryByText("gone.png")).toBeNull();
  fireEvent.submit(container.querySelector("form")!);
  await waitFor(() => expect(screen.getByRole("button", { name: "보내기" })).toHaveProperty("disabled", false));
  expect(send).toHaveBeenCalledWith("", [expect.objectContaining({ name: "keep.png" }), expect.objectContaining({ name: "also.png" })], undefined);
  expect(screen.getByAltText("keep.png")).toBeTruthy();
  expect(screen.getByAltText("also.png")).toBeTruthy();
});

it("blocks dropped-file navigation during a run without replacing the draft or attaching", () => {
  const { container, rerender, props, send } = setup();
  rerender(<ComposerCard {...props} activeRunId="busy" />);
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: "keep" } });
  expect(fireEvent.drop(input, { dataTransfer: { types: ["Files"], files: [new File(["x"], "ignored.txt")] } })).toBe(false);
  expect(screen.queryByRole("button", { name: /첨부 제거/ })).toBeNull();
  expect((input as HTMLTextAreaElement).value).toBe("keep");
  expect(send).not.toHaveBeenCalled();
  expect(fireEvent.drop(window, { dataTransfer: { types: ["Files"], files: [] } })).toBe(false);
});
