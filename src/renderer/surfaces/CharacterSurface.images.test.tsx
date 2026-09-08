/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CharacterSurface } from "./CharacterSurface";

afterEach(cleanup);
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
  expect(send).toHaveBeenCalledWith("", expect.objectContaining({ name: "picked.png" }));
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
