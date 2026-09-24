/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ModelSelector } from "./ModelSelector";
import type { ConnectionSummary } from "../../shared/protocol";

const connection: ConnectionSummary = { state: "connected", sessionId: "stored", model: "a",
  capabilities: { features: { model_options: true } },
  modelOptions: { model: "a", provider: "p", models: [{ id: "a", provider: "p" }, { id: "b", provider: "p" }] } };
afterEach(cleanup);
it("keeps server selection on failure and follows confirmed session updates", async () => {
  const selectModel = vi.fn().mockRejectedValueOnce(new Error("switch failed"));
  Object.defineProperty(window, "agentClient", { configurable: true, value: { selectModel } });
  const { rerender } = render(<ModelSelector connection={connection} />);
  fireEvent.change(screen.getByLabelText("실행 모델"), { target: { value: "p::b" } });
  expect((await screen.findByRole("alert")).textContent).toContain("switch failed");
  expect(screen.getByLabelText("실행 모델")).toHaveProperty("value", "p::a");
  expect(selectModel).toHaveBeenCalledWith("p::b", { sessionId: "stored", baseUrl: undefined, profileId: undefined });
  rerender(<ModelSelector connection={{ ...connection, sessionId: "other", model: "b" }} />);
  expect(screen.getByLabelText("실행 모델")).toHaveProperty("value", "p::b");
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  rerender(<ModelSelector connection={connection} busy />);
  expect(screen.getByLabelText("실행 모델")).toHaveProperty("disabled", true);
});

it("lets unknown model support be retried without a mutation or a false unsupported label", async () => {
  const refreshModels = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(window, "agentClient", { configurable: true, value: { refreshModels } });
  const target: ConnectionSummary = { state: "connected", sessionId: "stored", modelOptionsError: "조회 실패" };
  render(<ModelSelector connection={target} busy />);
  expect(screen.getByLabelText("실행 모델")).toHaveProperty("disabled", true);
  expect(screen.queryByText("이 Hermes 버전 미지원")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "모델 목록 새로고침" }));
  await waitFor(() => expect(refreshModels).toHaveBeenCalledWith(target));
});

it("resets a pending refresh on session change without letting the stale request end a newer one", async () => {
  const settle: Array<() => void> = [];
  const refreshModels = vi.fn(() => new Promise<void>((resolve) => { settle.push(resolve); }));
  Object.defineProperty(window, "agentClient", { configurable: true, value: { refreshModels } });
  const { rerender } = render(<ModelSelector connection={connection} />);
  fireEvent.click(screen.getByRole("button", { name: "모델 목록 새로고침" }));
  expect(screen.getByRole("button", { name: "모델 목록 불러오는 중…" })).toHaveProperty("disabled", true);
  const next: ConnectionSummary = { ...connection, sessionId: "other", model: "c",
    modelOptions: { model: "c", provider: "p", models: [{ id: "c", provider: "p" }] } };
  rerender(<ModelSelector connection={next} />);
  expect(screen.getByLabelText("실행 모델")).toHaveProperty("value", "p::c");
  fireEvent.click(screen.getByRole("button", { name: "모델 목록 새로고침" }));
  expect(refreshModels).toHaveBeenLastCalledWith(next);
  await act(async () => settle[0]());
  expect(screen.getByRole("button", { name: "모델 목록 불러오는 중…" })).toHaveProperty("disabled", true);
  await act(async () => settle[1]());
  expect(screen.getByRole("button", { name: "모델 목록 새로고침" })).toHaveProperty("disabled", false);
});
