/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CharacterSurface } from "./CharacterSurface";
import type { ChatMessage } from "../types";

afterEach(cleanup);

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
