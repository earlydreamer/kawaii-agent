/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ModelChip } from "./ModelChip";
import type { ConnectionSummary } from "../../shared/protocol";

const connection: ConnectionSummary = {
  state: "connected",
  sessionId: "stored",
  model: "a",
  capabilities: { features: { model_options: true } },
  modelOptions: { model: "a", provider: "p", models: [{ id: "a", provider: "p" }, { id: "b", provider: "p" }] },
};

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "agentClient");
});

function openPopover() {
  fireEvent.click(screen.getByRole("button", { name: /실행 모델/ }));
  return screen.getByRole("listbox", { name: "실행 모델" });
}

describe("ModelChip", () => {
  it("does not let an old option request unlock a newer session's pending option", async () => {
    const settle: Array<() => void> = [];
    const setSessionModelOption = vi.fn(() => new Promise<void>(resolve => { settle.push(resolve); }));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { setSessionModelOption } });
    const target: ConnectionSummary = { ...connection, generation: 1, modelOptions: { ...connection.modelOptions!, models: [
      { id: "a", provider: "p", capabilities: { reasoning: true } },
    ] }, modelSettings: { configuredReasoning: "medium" } };
    const { rerender } = render(<ModelChip connection={target} />);
    openPopover(); fireEvent.change(screen.getByLabelText("추론 강도"), { target: { value: "high" } });
    rerender(<ModelChip connection={{ ...target, sessionId: "next", generation: 2 }} />);
    openPopover(); fireEvent.change(screen.getByLabelText("추론 강도"), { target: { value: "low" } });
    expect(setSessionModelOption).toHaveBeenLastCalledWith("reasoning", "low", expect.objectContaining({ sessionId: "next", generation: 2 }));
    await act(async () => settle[0]());
    expect(screen.getByLabelText("추론 강도")).toHaveProperty("disabled", true);
    await act(async () => settle[1]());
    expect(screen.getByLabelText("추론 강도")).toHaveProperty("disabled", false);
  });
  it("shows catalog rows and marks the current session model", () => {
    render(<ModelChip connection={connection} />);

    const listbox = openPopover();

    const options = within(listbox).getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0].textContent).toContain("a");
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    expect(options[1].textContent).toContain("b");
    expect(screen.getByText("이 세션의 모델과 옵션이에요.")).toBeTruthy();
  });

  it("keeps the server selection on failure and follows confirmed session updates", async () => {
    const selectModel = vi.fn().mockRejectedValueOnce(new Error("switch failed"));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { selectModel } });
    const { rerender } = render(<ModelChip connection={connection} />);

    fireEvent.click(screen.getByRole("button", { name: /실행 모델 a/ }));
    fireEvent.click(within(screen.getByRole("listbox", { name: "실행 모델" })).getByRole("option", { name: /b/ }));

    expect((await screen.findByRole("alert")).textContent).toContain("switch failed");
    expect(selectModel).toHaveBeenCalledWith("p::b", { sessionId: "stored", baseUrl: undefined, profileId: undefined });
    expect(screen.getByRole("button", { name: /실행 모델 a/ })).toBeTruthy();

    rerender(<ModelChip connection={{ ...connection, sessionId: "other", model: "b" }} />);
    expect(screen.getByRole("button", { name: /실행 모델 b/ })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("disables the chip while a run is busy and explains why", () => {
    render(<ModelChip connection={connection} busy />);

    const chip = screen.getByRole("button", { name: /실행 모델 a/ });
    expect(chip).toHaveProperty("disabled", true);
    expect(chip.getAttribute("title")).toBe("실행이 끝난 뒤 모델을 바꿀 수 있어요.");
  });

  it("lets unknown model support be retried without a false unsupported label", async () => {
    const refreshModels = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, "agentClient", { configurable: true, value: { refreshModels } });
    const target: ConnectionSummary = { state: "connected", sessionId: "stored", modelOptionsError: "조회 실패" };
    render(<ModelChip connection={target} />);

    const listbox = openPopover();

    expect(within(listbox).queryByText("이 Hermes 버전 미지원")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("조회 실패");
    fireEvent.click(screen.getByRole("button", { name: "모델 목록 새로고침" }));
    await waitFor(() => expect(refreshModels).toHaveBeenCalledWith(target));
  });

  it("resets a pending refresh on session change without letting the stale request end a newer one", async () => {
    const settle: Array<() => void> = [];
    const refreshModels = vi.fn(() => new Promise<void>((resolve) => { settle.push(resolve); }));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { refreshModels } });
    const { rerender } = render(<ModelChip connection={connection} />);
    openPopover();

    fireEvent.click(screen.getByRole("button", { name: "모델 목록 새로고침" }));
    expect(screen.getByRole("button", { name: "모델 목록 불러오는 중…" })).toHaveProperty("disabled", true);

    const next: ConnectionSummary = { ...connection, sessionId: "other", model: "c",
      modelOptions: { model: "c", provider: "p", models: [{ id: "c", provider: "p" }] } };
    rerender(<ModelChip connection={next} />);
    openPopover();
    fireEvent.click(screen.getByRole("button", { name: "모델 목록 새로고침" }));
    expect(refreshModels).toHaveBeenLastCalledWith(next);

    await act(async () => settle[0]());
    expect(screen.getByRole("button", { name: "모델 목록 불러오는 중…" })).toHaveProperty("disabled", true);
    await act(async () => settle[1]());
    expect(screen.getByRole("button", { name: "모델 목록 새로고침" })).toHaveProperty("disabled", false);
  });

  it("keeps an unlisted current model display-only instead of selectable", async () => {
    const selectModel = vi.fn();
    Object.defineProperty(window, "agentClient", { configurable: true, value: { selectModel } });
    const target: ConnectionSummary = {
      state: "connected", sessionId: "stored", model: "legacy",
      capabilities: { features: { model_options: true } },
      modelOptions: { model: "legacy", provider: "p", models: [{ id: "a", provider: "p" }] },
    };
    render(<ModelChip connection={target} />);

    const listbox = openPopover();
    const fallback = within(listbox).getByRole("option", { name: /legacy/ });
    expect(fallback.getAttribute("aria-selected")).toBe("true");
    expect(fallback.getAttribute("aria-disabled")).toBe("true");
    expect(fallback.textContent).toContain("목록에 없는 현재 모델");

    fireEvent.click(fallback);

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(selectModel).not.toHaveBeenCalled();
  });

  it("renders nothing while disconnected", () => {
    render(<ModelChip connection={{ state: "disconnected" }} />);

    expect(screen.queryByRole("button", { name: /실행 모델/ })).toBeNull();
  });
});
