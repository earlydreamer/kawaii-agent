/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CharacterSurface } from "./CharacterSurface";
import type { ChatMessage } from "../types";
import type { ConnectionSummary } from "../../shared/protocol";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it.each([false, true])("clears at local receipt and restores the exact failed input explicitly (image=%s)", async (attach) => {
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {}, onPetAttach: () => () => {},
  } });
  const send = vi.fn(async () => ({ runId: "pending" }));
  const props = { messages: [] as ChatMessage[], activities: [], connection: { state: "connected" as const, sessionId: "one" },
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
    getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {}, onPetAttach: () => () => {},
  } });
  let finish!: () => void;
  const send = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const props = { messages: [{ id: "image", role: "user" as const, text: "look", images: [{ path: "/server/a.png", name: "a.png", previewUrl: "data:image/png;base64,YQ==" }, { path: "/server/b.png", name: "b.png" }] }],
    activities: [], connection: { state: "connected" as const, sessionId: "one" }, characterState: "idle", onSend: send, onStop: () => {}, onSteer: vi.fn() };
  const view = render(<CharacterSurface {...props} />);
  expect(screen.getByAltText("a.png")).toBeTruthy();
  expect(screen.getByText("이미지 · 원본을 아직 불러오지 않았어요")).toBeTruthy();
  fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [new File(["bytes"], "picked.png", { type: "image/png" })] } });
  await screen.findByAltText("picked.png");
  fireEvent.submit(view.container.querySelector("form")!);
  fireEvent.submit(view.container.querySelector("form")!);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith("", expect.objectContaining({ name: "picked.png" }), undefined);
  expect(screen.getByRole("button", { name: "보내는 중" }).hasAttribute("disabled")).toBe(true);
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
    getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {}, onPetAttach: () => () => {}, getFilePath,
  } });
  const send = vi.fn(async () => ({ runId: "pending" }));
  const view = render(<CharacterSurface messages={[]} activities={[]} characterState="idle"
    connection={{ state: "connected", mode, sessionId: "one" }} onSend={send} onStop={() => {}} onSteer={vi.fn()} />);
  fireEvent.change(view.container.querySelector('input[type="file"]')!, {
    target: { files: [new File(["CLIENT"], "selected.txt", { type: "text/plain" })] },
  });
  await screen.findByText("selected.txt");
  await waitFor(() => expect(screen.getByRole("button", { name: "보내기" })).toHaveProperty("disabled", false));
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
    getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {}, onPetAttach: () => () => {}, getFilePath,
  } });
  const send = vi.fn(async () => undefined);
  const view = render(<CharacterSurface messages={[]} activities={[]} characterState="idle"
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

it.each(["file", "image"] as const)("keeps the other pending attachment when removing a %s chip", async (removed) => {
  const readers: FileReader[] = [];
  vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) { readers.push(this); });
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {}, onPetAttach: () => () => {}, getFilePath: vi.fn(),
  } });
  const send = vi.fn(async () => undefined);
  const view = render(<CharacterSurface messages={[]} activities={[]} characterState="idle"
    connection={{ state: "connected", mode: "remote", sessionId: "one" }} onSend={send} onStop={() => {}} onSteer={vi.fn()} />);
  const attachmentInput = view.container.querySelector('input[type="file"]')!;
  const first = new File(["CLIENT"], removed === "file" ? "removed.txt" : "removed.png", { type: removed === "file" ? "text/plain" : "image/png" });
  const next = new File(["CLIENT"], removed === "file" ? "kept.png" : "kept.txt", { type: removed === "file" ? "image/png" : "text/plain" });
  fireEvent.change(attachmentInput, { target: { files: [first] } });
  act(() => {
    Object.defineProperty(readers[0], "result", { value: `data:${first.type};base64,Q0xJRU5U` });
    readers[0].dispatchEvent(new ProgressEvent("load"));
  });
  expect(screen.getByText(first.name)).toBeTruthy();
  fireEvent.change(attachmentInput, { target: { files: [next] } });
  fireEvent.click(screen.getByRole("button", { name: `첨부 제거 ${first.name}` }));
  await act(async () => {
    Object.defineProperty(readers[1], "result", { value: `data:${next.type};base64,Q0xJRU5U` });
    readers[1].dispatchEvent(new ProgressEvent("load"));
  });
  expect(screen.queryByText(first.name)).toBeNull();
  expect(screen.getByText(next.name)).toBeTruthy();
  await act(async () => fireEvent.submit(view.container.querySelector("form")!));
  const attachment = { name: next.name, mimeType: next.type, size: 6, dataUrl: `data:${next.type};base64,Q0xJRU5U` };
  expect(send).toHaveBeenCalledWith("", removed === "file" ? attachment : undefined, removed === "image" ? attachment : undefined);
});

it.each(["file", "image"] as const)("keeps every %s read and the other attachment kind when reads finish out of order", async (replaced) => {
  const readers: FileReader[] = [];
  vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) { readers.push(this); });
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {}, onPetAttach: () => () => {}, getFilePath: vi.fn(),
  } });
  const view = render(<CharacterSurface messages={[]} activities={[]} characterState="idle"
    connection={{ state: "connected", mode: "remote", sessionId: "one" }} onSend={vi.fn()} onStop={() => {}} onSteer={vi.fn()} />);
  const attachmentInput = view.container.querySelector('input[type="file"]')!;
  const mime = replaced === "file" ? "text/plain" : "image/png", extension = replaced === "file" ? "txt" : "png";
  const files = [new File(["CLIENT"], `old.${extension}`, { type: mime }),
    new File(["CLIENT"], replaced === "file" ? "other.png" : "other.txt", { type: replaced === "file" ? "image/png" : "text/plain" }),
    new File(["CLIENT"], `new.${extension}`, { type: mime })];
  for (const file of files) fireEvent.change(attachmentInput, { target: { files: [file] } });
  await act(async () => {
    for (const index of [1, 2, 0]) {
      Object.defineProperty(readers[index], "result", { value: `data:${files[index].type};base64,Q0xJRU5U` });
      readers[index].dispatchEvent(new ProgressEvent("load"));
    }
  });
  expect(screen.getByText(files[0].name)).toBeTruthy();
  expect(screen.getByText(files[1].name)).toBeTruthy();
  expect(screen.getByText(files[2].name)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each(["mode", "connection epoch"])("discards both attachment reads from the previous %s while preserving the draft", async (change) => {
  const readers: FileReader[] = [];
  vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) { readers.push(this); });
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {}, onPetAttach: () => () => {}, getFilePath: vi.fn(),
  } });
  const send = vi.fn(async () => undefined);
  const props = { messages: [] as ChatMessage[], activities: [], characterState: "idle",
    connection: { state: "connected" as const, mode: "remote" as const, sessionId: "one" },
    connectionEpoch: 0, onSend: send, onStop: () => {}, onSteer: vi.fn() };
  const view = render(<CharacterSurface {...props} />);
  const input = view.container.querySelector("textarea")!;
  fireEvent.change(input, { target: { value: "  draft to keep  " } });
  fireEvent.change(view.container.querySelector('input[type="file"]')!, {
    target: { files: [new File(["CLIENT"], "old.txt", { type: "text/plain" })] },
  });
  fireEvent.change(view.container.querySelector('input[type="file"]')!, {
    target: { files: [new File(["CLIENT"], "old.png", { type: "image/png" })] },
  });
  view.rerender(<CharacterSurface {...props}
    connection={{ ...props.connection, mode: change === "mode" ? "local-attach" : "remote" }}
    connectionEpoch={change === "connection epoch" ? 1 : 0} />);
  act(() => {
    for (const [index, reader] of readers.entries()) {
      Object.defineProperty(reader, "result", { value: `data:${index ? "image/png" : "text/plain"};base64,Q0xJRU5U` });
      reader.dispatchEvent(new ProgressEvent("load"));
      reader.dispatchEvent(new ProgressEvent("error"));
    }
  });
  expect(screen.queryByText("old.txt")).toBeNull();
  expect(screen.queryByAltText("old.png")).toBeNull();
  expect(screen.queryByText("파일을 읽지 못했어.")).toBeNull();
  expect(screen.queryByText("이미지 미리보기를 읽지 못했어.")).toBeNull();
  expect(input.value).toBe("  draft to keep  ");
  await act(async () => fireEvent.submit(view.container.querySelector("form")!));
  expect(send).toHaveBeenCalledWith("  draft to keep  ", undefined, undefined);
});

it.each<{ name: string; before?: Partial<ConnectionSummary>; after?: Partial<ConnectionSummary>; keep: boolean }>([
  { name: "same remote conversation", keep: true },
  { name: "same local target on a new port", before: { mode: "local-attach", localTargetId: "local-a" },
    after: { baseUrl: "http://127.0.0.1:9123" }, keep: true },
  { name: "different local target on the same endpoint", before: { mode: "local-attach", localTargetId: "local-a" },
    after: { localTargetId: "local-b" }, keep: false },
  { name: "different actual profile with the same stored ID", after: { serverProfile: "other" }, keep: false },
  { name: "different server with the same stored ID", after: { baseUrl: "https://other.example" }, keep: false },
  { name: "different stored conversation", after: { sessionId: "two" }, keep: false },
])("restores ready attachments only for $name after reconnect", async ({ before, after, keep }) => {
  Object.defineProperty(window, "agentClient", { configurable: true, value: {
    getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {}, onPetAttach: () => () => {}, getFilePath: vi.fn(),
  } });
  const send = vi.fn(async () => undefined);
  const connection: ConnectionSummary = { state: "connected", mode: "remote", baseUrl: "http://127.0.0.1:9122",
    serverProfile: "default", sessionId: "one", generation: 1, ...before };
  const props = { messages: [] as ChatMessage[], activities: [], characterState: "idle",
    connection, connectionEpoch: 1, onSend: send, onStop: () => {}, onSteer: vi.fn() };
  const view = render(<CharacterSurface {...props} />);
  const input = screen.getByRole("textbox", { name: "메시지 입력" }) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "keep this draft" } });
  fireEvent.change(view.container.querySelector('input[type="file"]')!, {
    target: { files: [new File(["ready"], "ready.png", { type: "image/png" }),
      new File(["ready"], "ready.txt", { type: "text/plain" })] },
  });
  await screen.findByAltText("ready.png");
  await waitFor(() => expect(screen.getByRole("button", { name: "보내기" })).toHaveProperty("disabled", false));

  const waiting = { ...connection, sessionId: undefined, serverProfile: undefined, generation: 2 };
  view.rerender(<CharacterSurface {...props} connectionEpoch={2} connection={{ ...waiting, state: "reconnecting" }} />);
  expect(screen.queryByAltText("ready.png")).toBeNull();
  expect(screen.queryByText("ready.txt")).toBeNull();
  expect(screen.getByRole("button", { name: "보내기" })).toHaveProperty("disabled", true);
  fireEvent.submit(view.container.querySelector("form")!);
  view.rerender(<CharacterSurface {...props} connectionEpoch={3} connection={{ ...waiting, state: "connected",
    capabilities: { features: { run_submission: false } } }} />);
  expect(screen.queryByAltText("ready.png")).toBeNull();
  view.rerender(<CharacterSurface {...props} connectionEpoch={3} connection={{ ...connection, generation: 2, ...after }} />);
  expect(input.value).toBe("keep this draft");
  expect(send).not.toHaveBeenCalled();
  if (keep) {
    expect(screen.getByAltText("ready.png").getAttribute("src")).toBe("data:image/png;base64,cmVhZHk=");
    expect(screen.getByText("ready.txt")).toBeTruthy();
    await act(async () => fireEvent.submit(view.container.querySelector("form")!));
    expect(send).toHaveBeenCalledWith("keep this draft", expect.objectContaining({ name: "ready.png" }),
      expect.objectContaining({ name: "ready.txt", dataUrl: "data:text/plain;base64,cmVhZHk=" }));
  } else {
    expect(screen.queryByAltText("ready.png")).toBeNull();
    expect(screen.queryByText("ready.txt")).toBeNull();
    view.rerender(<CharacterSurface {...props} connectionEpoch={3} connection={{ ...connection, generation: 2 }} />);
    expect(screen.queryByAltText("ready.png")).toBeNull();
  }
});

it.each(["파일 내용이 없어. 원격 첨부할 파일을 다시 선택해줘.", "업로드 거부"])(
  "preserves the draft and selected file when main rejects the send: %s", async (message) => {
    Object.defineProperty(window, "agentClient", { configurable: true, value: {
      getActivityWindowState: async () => "closed", onActivityWindowStateChanged: () => () => {}, onPetAttach: () => () => {}, getFilePath: vi.fn(),
    } });
    const send = vi.fn().mockRejectedValue(new Error(message));
    const view = render(<CharacterSurface messages={[]} activities={[]} characterState="idle"
      connection={{ state: "connected", mode: "remote", sessionId: "one" }} onSend={send} onStop={() => {}} onSteer={vi.fn()} />);
    const input = view.container.querySelector("textarea")!;
    fireEvent.change(input, { target: { value: "  draft to keep  " } });
    fireEvent.change(view.container.querySelector('input[type="file"]')!, {
      target: { files: [new File(["CLIENT"], "selected.txt", { type: "text/plain" })] },
    });
    await screen.findByText("selected.txt");
    await waitFor(() => expect(screen.getByRole("button", { name: "보내기" })).toHaveProperty("disabled", false));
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
