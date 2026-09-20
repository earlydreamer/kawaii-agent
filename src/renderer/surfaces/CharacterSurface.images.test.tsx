/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CharacterSurface } from "./CharacterSurface";
import type { ChatMessage } from "../types";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it.each([false, true])("clears at local receipt and restores the exact failed input explicitly (image=%s)", async (attach) => {
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {},
  } });
  const send = vi.fn(async () => ({ runId: "pending" }));
  const props = { messages: [] as ChatMessage[], activities: 0, connection: { state: "connected" as const, sessionId: "one" },
    characterState: "idle", onSend: send, onStop: () => {}, onSteer: vi.fn() };
  const view = render(<CharacterSurface {...props} />);
  const input = view.container.querySelector("textarea")!;
  fireEvent.change(input, { target: { value: "  원문 그대로  " } });
  if (attach) {
    fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [new File(["original bytes"], "retry.png", { type: "image/png" })] } });
    await screen.findByAltText("retry.png");
  }
  fireEvent.submit(view.container.querySelector("form")!);
  await waitFor(() => expect(input.value).toBe(""));
  expect(screen.queryByAltText("retry.png")).toBeNull();
  const pending: ChatMessage = { id: "user-pending", runId: "pending", role: "user", text: "원문 그대로", delivery: "uncertain" };
  view.rerender(<CharacterSurface {...props} messages={[pending]} />);
  expect(screen.queryByRole("button", { name: "입력 복원" })).toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
  view.rerender(<CharacterSurface {...props} messages={[{ ...pending, delivery: "failed" }]} />);
  fireEvent.change(input, { target: { value: "다음 초안" } });
  expect(screen.getByRole("button", { name: "입력 복원" }).hasAttribute("disabled")).toBe(true);
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "입력 복원" }));
  expect(input.value).toBe("  원문 그대로  ");
  if (attach) expect(screen.getByAltText("retry.png").getAttribute("src")).toBe("data:image/png;base64,b3JpZ2luYWwgYnl0ZXM=");
  expect(send).toHaveBeenCalledTimes(1);
  view.rerender(<CharacterSurface {...props} connection={{ state: "connected", sessionId: "two" }} messages={[]} />);
  expect(screen.queryByRole("button", { name: "입력 복원" })).toBeNull();
});
it("keeps the preview on failure, blocks duplicate sends and renders current/history image states", async () => {
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {},
  } });
  let finish!: () => void;
  const send = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const props = { messages: [{ id: "image", role: "user" as const, text: "look", images: [{ path: "/server/a.png", name: "a.png", previewUrl: "data:image/png;base64,YQ==" }, { path: "/server/b.png", name: "b.png" }] }],
    activities: 0, connection: { state: "connected" as const, sessionId: "one" }, characterState: "idle", onSend: send, onStop: () => {}, onSteer: vi.fn() };
  const view = render(<CharacterSurface {...props} />);
  expect(screen.getByAltText("a.png")).toBeTruthy();
  expect(screen.getByText("이미지 · 원본을 아직 불러오지 않았어")).toBeTruthy();
  fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [new File(["bytes"], "picked.png", { type: "image/png" })] } });
  await screen.findByAltText("picked.png");
  fireEvent.submit(view.container.querySelector("form")!);
  fireEvent.submit(view.container.querySelector("form")!);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith("", expect.objectContaining({ name: "picked.png" }), undefined);
  expect(screen.getByRole("button", { name: "전송 중" }).hasAttribute("disabled")).toBe(true);
  await act(async () => finish());
  expect(screen.queryByAltText("picked.png")).toBeNull();
  send.mockRejectedValueOnce(new Error("업로드 거부"));
  fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [new File(["next"], "retry.png", { type: "image/png" })] } });
  await screen.findByAltText("retry.png");
  fireEvent.submit(view.container.querySelector("form")!);
  await screen.findByText("업로드 거부");
  expect(screen.getByAltText("retry.png")).toBeTruthy();
  view.rerender(<CharacterSurface {...props} connection={{ state: "connected", sessionId: "two" }} />);
  await waitFor(() => expect(screen.queryByAltText("retry.png")).toBeNull());
});

it.each(["remote", undefined] as const)("sends only the selected file bytes and name when mode is %s", async (mode) => {
  const getFilePath = vi.fn(() => "C:/client/selected.txt");
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {}, getFilePath,
  } });
  const send = vi.fn(async () => ({ runId: "pending" }));
  const view = render(<CharacterSurface messages={[]} activities={0} characterState="idle"
    connection={{ state: "connected", mode, sessionId: "one" }} onSend={send} onStop={() => {}} onSteer={vi.fn()} />);
  fireEvent.change(view.container.querySelector('input[type="file"]')!, {
    target: { files: [new File(["CLIENT"], "selected.txt", { type: "text/plain" })] },
  });
  await screen.findByText("selected.txt");
  fireEvent.submit(view.container.querySelector("form")!);
  await waitFor(() => expect(screen.queryByText("selected.txt")).toBeNull());
  expect(send).toHaveBeenCalledWith("", undefined, {
    name: "selected.txt", mimeType: "text/plain", size: 6, dataUrl: "data:text/plain;base64,Q0xJRU5U",
  });
  expect(getFilePath).not.toHaveBeenCalled();
});

it("uses a selected local path only for a confirmed local connection", async () => {
  const getFilePath = vi.fn(() => "C:/client/selected.txt");
  const read = vi.spyOn(FileReader.prototype, "readAsDataURL");
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {}, getFilePath,
  } });
  const send = vi.fn(async () => undefined);
  const view = render(<CharacterSurface messages={[]} activities={0} characterState="idle"
    connection={{ state: "connected", mode: "local-attach", sessionId: "one" }} onSend={send} onStop={() => {}} onSteer={vi.fn()} />);
  const selected = new File(["CLIENT"], "selected.txt", { type: "text/plain" });
  fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [selected] } });
  expect(screen.getByText("selected.txt")).toBeTruthy();
  expect(getFilePath).toHaveBeenCalledWith(selected);
  expect(read).not.toHaveBeenCalled();
  fireEvent.submit(view.container.querySelector("form")!);
  await waitFor(() => expect(screen.queryByText("selected.txt")).toBeNull());
  expect(send).toHaveBeenCalledWith("", undefined, { name: "selected.txt", mimeType: "text/plain", size: 6, path: "C:/client/selected.txt" });
});

it.each(["mode", "connection epoch"])("discards file reads from the previous %s while preserving the draft", async (change) => {
  let reader!: FileReader;
  vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) { reader = this; });
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {}, getFilePath: vi.fn(),
  } });
  const send = vi.fn(async () => undefined);
  const props = { messages: [] as ChatMessage[], activities: 0, characterState: "idle",
    connection: { state: "connected" as const, mode: "remote" as const, sessionId: "one" },
    connectionEpoch: 0, onSend: send, onStop: () => {}, onSteer: vi.fn() };
  const view = render(<CharacterSurface {...props} />);
  const input = view.container.querySelector("textarea")!;
  fireEvent.change(input, { target: { value: "  draft to keep  " } });
  fireEvent.change(view.container.querySelector('input[type="file"]')!, {
    target: { files: [new File(["CLIENT"], "old.txt", { type: "text/plain" })] },
  });
  view.rerender(<CharacterSurface {...props}
    connection={{ ...props.connection, mode: change === "mode" ? "local-attach" : "remote" }}
    connectionEpoch={change === "connection epoch" ? 1 : 0} />);
  act(() => {
    Object.defineProperty(reader, "result", { value: "data:text/plain;base64,Q0xJRU5U" });
    reader.dispatchEvent(new ProgressEvent("load"));
    reader.dispatchEvent(new ProgressEvent("error"));
  });
  expect(screen.queryByText("old.txt")).toBeNull();
  expect(screen.queryByText("파일을 읽지 못했어.")).toBeNull();
  expect(input.value).toBe("  draft to keep  ");
  await act(async () => fireEvent.submit(view.container.querySelector("form")!));
  expect(send).toHaveBeenCalledWith("  draft to keep  ", undefined, undefined);
});

it.each(["파일 내용이 없어. 원격 첨부할 파일을 다시 선택해줘.", "업로드 거부"])(
  "preserves the draft and selected file when main rejects the send: %s", async (message) => {
    Object.defineProperty(window, "agentClient", { configurable: true, value: {
      getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {}, getFilePath: vi.fn(),
    } });
    const send = vi.fn().mockRejectedValue(new Error(message));
    const view = render(<CharacterSurface messages={[]} activities={0} characterState="idle"
      connection={{ state: "connected", mode: "remote", sessionId: "one" }} onSend={send} onStop={() => {}} onSteer={vi.fn()} />);
    const input = view.container.querySelector("textarea")!;
    fireEvent.change(input, { target: { value: "  draft to keep  " } });
    fireEvent.change(view.container.querySelector('input[type="file"]')!, {
      target: { files: [new File(["CLIENT"], "selected.txt", { type: "text/plain" })] },
    });
    await screen.findByText("selected.txt");
    fireEvent.submit(view.container.querySelector("form")!);
    await screen.findByText(message);
    expect(input.value).toBe("  draft to keep  ");
    expect(screen.getByText("selected.txt")).toBeTruthy();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("  draft to keep  ", undefined, {
      name: "selected.txt", mimeType: "text/plain", size: 6, dataUrl: "data:text/plain;base64,Q0xJRU5U",
    });
  },
);
