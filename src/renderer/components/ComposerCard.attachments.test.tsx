/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ComposerCard } from "./ComposerCard";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
function setup(mode: "remote" | "local-attach" = "remote") {
  Object.defineProperty(window, "agentClient", { configurable: true, value: { getFilePath: vi.fn() } });
  const send = vi.fn(async () => ({ runId: "multi" }));
  const props = { connection: { state: "connected" as const, mode, sessionId: "one" }, connectionEpoch: 0,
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

it("turns the eleventh attachment into an error chip and blocks submission", async () => {
  const { container, send } = setup();
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: Array.from({ length: 11 }, (_, index) =>
    new File([`f${index}`], `f${index}.txt`, { type: "text/plain" })) } });
  expect(await screen.findByText("첨부는 한 번에 10개, 합계 74MB까지 보낼 수 있어요.")).toBeTruthy();
  await waitFor(() => expect(screen.queryByText("읽는 중…")).toBeNull());
  expect(screen.getByText("f10.txt")).toBeTruthy();
  fireEvent.submit(container.querySelector("form")!);
  expect(send).not.toHaveBeenCalled();
});

it("leaves a paste that carries plain text to the default text insertion", () => {
  const { send } = setup();
  const input = screen.getByRole("textbox");
  const pasted = new File(["pixels"], "clipboard.png", { type: "image/png" });
  expect(fireEvent.paste(input, { clipboardData: { files: [pasted], types: ["text/plain", "image/png"], getData: () => "plain text" } })).toBe(true);
  expect(screen.queryByAltText("clipboard.png")).toBeNull();
  expect(send).not.toHaveBeenCalled();
});

it("attaches a pasted image when the clipboard carries only blank plain text", async () => {
  const { container, send } = setup();
  const input = screen.getByRole("textbox");
  const pasted = new File(["pixels"], "blank-text.png", { type: "image/png" });
  expect(fireEvent.paste(input, { clipboardData: { files: [pasted], types: ["text/plain", "image/png"], getData: () => "  " } })).toBe(false);
  await waitFor(() => expect(screen.getByRole("button", { name: "보내기" })).toHaveProperty("disabled", false));
  expect(screen.getByAltText("blank-text.png")).toBeTruthy();
  fireEvent.submit(container.querySelector("form")!);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send).toHaveBeenCalledWith("", expect.objectContaining({ name: "blank-text.png" }), undefined);
});

it("keeps local-attach path files out of the 74MB total while still applying the ten-file cap", async () => {
  const { container } = setup("local-attach");
  const getFilePath = vi.fn((file: File) => `C:/local/${file.name}`);
  Object.defineProperty(window, "agentClient", { configurable: true, value: { getFilePath } });
  const big = (name: string) => {
    const file = new File(["x"], name, { type: "application/pdf" });
    Object.defineProperty(file, "size", { value: 40 * 1024 * 1024 });
    return file;
  };
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [big("a.pdf"), big("b.pdf")] } });
  expect(getFilePath).toHaveBeenCalledTimes(2);
  expect(screen.getByText("a.pdf")).toBeTruthy();
  expect(screen.getByText("b.pdf")).toBeTruthy();
  expect(container.querySelectorAll(".attach-chip-error")).toHaveLength(0);
});

it("aligns drop items to files so a leading string item does not shift the folder filter", () => {
  const { props } = setup();
  const input = screen.getByRole("textbox");
  fireEvent.drop(input, { dataTransfer: { types: ["Files"], files: [new File(["x"], "folder"), new File(["note"], "note.txt", { type: "text/plain" })], items: [
    { kind: "string", webkitGetAsEntry: () => null },
    { kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }) }, { kind: "file", webkitGetAsEntry: () => ({ isDirectory: false }) },
  ] } });
  expect(props.onLocalError).toHaveBeenCalledWith("파일만 첨부할 수 있어요. 폴더 안의 파일을 선택해주세요.");
  expect(screen.queryByText("folder")).toBeNull();
  expect(screen.getByText("note.txt")).toBeTruthy();
});

it("keeps pet-dropped attachments as chips while a run is active", () => {
  const { rerender, props } = setup();
  rerender(<ComposerCard {...props} activeRunId="busy" command={{ n: 1, kind: "attach-attachments",
    file: { name: "pet.txt", mimeType: "text/plain", size: 3, path: "C:/pet.txt" } }} />);
  expect(screen.getByText("pet.txt")).toBeTruthy();
  expect(props.onLocalError).not.toHaveBeenCalled();
});

it("applies the ten-file cap to pet-dropped attachments and blocks submission", () => {
  const { container, rerender, props, send } = setup();
  rerender(<ComposerCard {...props} command={{ n: 1, kind: "attach-attachments", file: Array.from({ length: 11 }, (_, index) => ({
    name: `pet${index}.txt`, mimeType: "text/plain", size: 3, path: `C:/pet${index}.txt`,
  })) }} />);
  expect(container.querySelectorAll(".attach-chip-error")).toHaveLength(1);
  expect(screen.getByText("pet10.txt")).toBeTruthy();
  expect(screen.getByText("첨부는 한 번에 10개, 합계 74MB까지 보낼 수 있어요.")).toBeTruthy();
  fireEvent.submit(container.querySelector("form")!);
  expect(send).not.toHaveBeenCalled();
});

it("applies the 74MB total to pet-dropped content attachments and blocks submission", () => {
  const { container, rerender, props, send } = setup();
  rerender(<ComposerCard {...props} command={{ n: 1, kind: "attach-attachments", file: {
    name: "big.bin", mimeType: "application/octet-stream", size: 64 * 1024 * 1024, dataUrl: "data:application/octet-stream;base64,YQ==",
  } }} />);
  rerender(<ComposerCard {...props} command={{ n: 2, kind: "attach-attachments", file: {
    name: "extra.bin", mimeType: "application/octet-stream", size: 11 * 1024 * 1024, dataUrl: "data:application/octet-stream;base64,YQ==",
  } }} />);
  expect(container.querySelectorAll(".attach-chip-error")).toHaveLength(1);
  expect(screen.getByText("extra.bin")).toBeTruthy();
  expect(screen.getByText("big.bin")).toBeTruthy();
  fireEvent.submit(container.querySelector("form")!);
  expect(send).not.toHaveBeenCalled();
});

it("drops folder entries from a file drop and reports them while attaching the rest", async () => {
  const { props } = setup();
  const input = screen.getByRole("textbox");
  fireEvent.drop(input, { dataTransfer: { types: ["Files"], files: [new File(["x"], "folder"), new File(["note"], "note.txt", { type: "text/plain" })], items: [
    { kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }) }, { kind: "file", webkitGetAsEntry: () => ({ isDirectory: false }) },
  ] } });
  expect(props.onLocalError).toHaveBeenCalledWith("파일만 첨부할 수 있어요. 폴더 안의 파일을 선택해주세요.");
  expect(screen.queryByText("folder")).toBeNull();
  await waitFor(() => expect(screen.getByText("note.txt")).toBeTruthy());
});
