/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActivityWindowState, AgentClientApi } from "../../shared/ipc";
import { CharacterSurface } from "./CharacterSurface";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "agentClient");
});

function renderSurface(initialState: ActivityWindowState) {
  let stateListener: ((state: ActivityWindowState) => void) | undefined;
  const toggleActivityWindow = vi.fn(async () => undefined);
  const unsubscribe = vi.fn();
  const agentClient = {
    getActivityWindowState: vi.fn(async () => initialState),
    toggleActivityWindow,
    onActivityWindowStateChanged: vi.fn((listener: (state: ActivityWindowState) => void) => {
      stateListener = listener;
      return unsubscribe;
    }),
  } as unknown as AgentClientApi;
  Object.defineProperty(window, "agentClient", {
    configurable: true,
    value: agentClient,
  });
  const result = render(
    <CharacterSurface
      messages={[]}
      activities={3}
      connection={{ state: "disconnected" }}
      characterState="idle"
      onSend={async () => undefined}
      onStop={() => undefined}
      onSteer={async () => undefined}
    />,
  );
  return {
    ...result,
    agentClient,
    toggleActivityWindow,
    unsubscribe,
    emitState: (state: ActivityWindowState) => stateListener?.(state),
  };
}

describe("CharacterSurface activity button", () => {
  it("restores the main-process state after a renderer mount", async () => {
    const { agentClient } = renderSurface("visible");

    const button = await screen.findByRole("button", { name: "활동 창 숨기기 (3건)" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(agentClient.getActivityWindowState).toHaveBeenCalledOnce();
  });

  it("follows visible and closed state events", async () => {
    const { emitState } = renderSurface("closed");
    await waitFor(() => expect(screen.getByRole("button", { name: "활동 창 열기 (3건)" })).toBeTruthy());

    act(() => emitState("visible"));
    expect(screen.getByRole("button", { name: "활동 창 숨기기 (3건)" }).getAttribute("aria-pressed")).toBe("true");

    act(() => emitState("closed"));
    expect(screen.getByRole("button", { name: "활동 창 열기 (3건)" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("requests a toggle and removes its state listener on unmount", async () => {
    const { toggleActivityWindow, unsubscribe, unmount } = renderSurface("closed");
    await waitFor(() => expect(screen.getByRole("button", { name: "활동 창 열기 (3건)" })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "활동 창 열기 (3건)" }));
    expect(toggleActivityWindow).toHaveBeenCalledOnce();

    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
