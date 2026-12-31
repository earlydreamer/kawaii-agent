/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UserTypingSignal } from "../../shared/ipc";
import type { StoredSettings } from "../../shared/protocol";

const logRenderSpy = vi.fn();
vi.mock("../components/ConversationLog", () => ({
  ConversationLog: () => {
    logRenderSpy();
    return <div data-testid="mock-conv-log" />;
  },
}));

import { CharacterSurface } from "./CharacterSurface";

const settings: StoredSettings = {
  connection: {
    baseUrl: "http://127.0.0.1:9122",
    mode: "local-attach",
    routing: "follow-active",
  },
  closeBehavior: "tray",
  alwaysOnTop: true,
  clickThrough: false,
  characterState: "idle",
  avatarPack: "builtin:classic-2d",
};

afterEach(() => {
  cleanup();
  logRenderSpy.mockClear();
  Reflect.deleteProperty(window, "agentClient");
});

describe("CharacterSurface typing isolation and cleanup", () => {
  it("does not re-render ConversationLog on typing, sends active:false on unmount, and never replays an older reaction", async () => {
    const notifyUserTyping = vi.fn();
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: {
        getActivityWindowState: async () => "closed",
        onActivityWindowStateChanged: () => () => undefined,
        onPetAttach: () => () => undefined,
        notifyUserTyping,
      },
    });
    const messages = [{ id: "m1", role: "assistant" as const, text: "안녕", timestamp: 1 }];
    const { container, rerender } = render(
      <CharacterSurface
        messages={messages}
        activities={[]}
        connection={{ state: "connected", sessionId: "s1" }}
        characterState="idle"
        reaction={{ name: "wave", seq: 1 }}
        settings={settings}
        onSend={async () => undefined}
        onStop={() => undefined}
        onSteer={async () => "queued" as const}
      />,
    );

    await waitFor(() => expect(container.querySelector(".avatar")?.getAttribute("data-reaction")).toBe("wave"));
    const textbox = screen.getByRole("textbox", { name: "메시지 입력" });
    // Transition hasDraft false -> true once before measuring subsequent keystrokes.
    fireEvent.change(textbox, { target: { value: "가" } });
    const rendersBeforeTyping = logRenderSpy.mock.calls.length;

    fireEvent.change(textbox, { target: { value: "가나" } });
    fireEvent.change(textbox, { target: { value: "가나다" } });
    fireEvent.change(textbox, { target: { value: "가나다라" } });

    expect(logRenderSpy.mock.calls.length).toBe(rendersBeforeTyping);
    expect(notifyUserTyping).toHaveBeenCalledWith(expect.objectContaining({ active: true }));
    await waitFor(() => expect(container.querySelector(".avatar")?.getAttribute("data-reaction")).toBe("typing-nod"));
    expect(container.querySelector(".avatar")?.getAttribute("aria-label")).toContain("대기 중");

    // Switching to read-only unmounts ComposerCard and must send active:false.
    rerender(
      <CharacterSurface
        messages={messages}
        activities={[]}
        connection={{ state: "connected", sessionId: "s1", sessionReadOnly: true }}
        characterState="idle"
        reaction={{ name: "wave", seq: 1 }}
        settings={settings}
        onSend={async () => undefined}
        onStop={() => undefined}
        onSteer={async () => "queued" as const}
      />,
    );
    const signals = notifyUserTyping.mock.calls.map(([arg]) => arg as UserTypingSignal);
    expect(signals.at(-1)?.active).toBe(false);
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector(".avatar")?.getAttribute("data-reaction")).toBe("typing-nod");
  });
});
