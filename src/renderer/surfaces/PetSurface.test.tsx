/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentClientApi, UserTypingSignal } from "../../shared/ipc";
import type { ConnectionSummary, StoredSettings } from "../../shared/protocol";
import { PetSurface } from "./PetSurface";

const connection: ConnectionSummary = { state: "connected", sessionId: "s1", mode: "local-attach" };
const settings: StoredSettings = {
  connection: { baseUrl: "http://127.0.0.1:9122", mode: "local-attach", routing: "follow-active" },
  closeBehavior: "tray",
  alwaysOnTop: true,
  clickThrough: false,
  characterState: "idle",
  companionDetached: true,
};

function agentClientMock() {
  return {
    toggleCharacterWindow: vi.fn(async () => undefined),
    showCharacterWindow: vi.fn(async () => undefined),
    petDragTo: vi.fn(async () => undefined),
    setCompanionDetached: vi.fn(async () => undefined),
    setClickThrough: vi.fn(async () => undefined),
    hidePetWindow: vi.fn(async () => undefined),
    openPendingActionTarget: vi.fn(async () => undefined),
    attachPetFiles: vi.fn(async () => undefined),
    connect: vi.fn(async () => undefined),
    getFilePath: vi.fn(() => "C:/dropped/x"),
    getAvatarManifest: vi.fn(async () => undefined),
  } as unknown as AgentClientApi;
}

function renderPet(props: Partial<Parameters<typeof PetSurface>[0]> = {}) {
  const agentClient = agentClientMock();
  Object.defineProperty(window, "agentClient", { configurable: true, value: agentClient });
  const view = render(
    <PetSurface
      connection={connection}
      pendingActions={[]}
      activeRuns={[]}
      characterState="idle"
      settings={settings}
      {...props}
    />,
  );
  return { ...view, agentClient };
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "agentClient");
});

describe("PetSurface pointer input", () => {
  it("opens the chat window on a plain click", () => {
    const { agentClient, container } = renderPet();
    const surface = container.querySelector(".pet-surface")!;

    fireEvent.pointerDown(surface, { button: 0, pointerId: 1, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(surface, { pointerId: 1, clientX: 50, clientY: 50 });

    expect(agentClient.toggleCharacterWindow).toHaveBeenCalledOnce();
    expect(agentClient.petDragTo).not.toHaveBeenCalled();
  });

  it("drags instead of clicking when the pointer moves past the threshold", async () => {
    const { agentClient, container } = renderPet();
    const surface = container.querySelector(".pet-surface")!;

    fireEvent.pointerDown(surface, { button: 0, pointerId: 1, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(surface, { pointerId: 1, clientX: 80, clientY: 90, screenX: 300, screenY: 400 });
    fireEvent.pointerUp(surface, { pointerId: 1, clientX: 80, clientY: 90 });

    await waitFor(() => expect(agentClient.petDragTo).toHaveBeenCalledWith(
      { screenX: 300, screenY: 400, offsetX: 50, offsetY: 50 },
    ));
    expect(agentClient.toggleCharacterWindow).not.toHaveBeenCalled();
  });
  it("lifts while dragging and lands with a reaction on drop", async () => {
    const { agentClient, container } = renderPet();
    const surface = container.querySelector(".pet-surface")!;

    fireEvent.pointerDown(surface, { button: 0, pointerId: 2, clientX: 50, clientY: 50, screenX: 200, screenY: 300 });
    fireEvent.pointerMove(surface, { pointerId: 2, clientX: 80, clientY: 90, screenX: 240, screenY: 330 });
    expect(surface.classList.contains("pet-lifted")).toBe(true);
    expect(container.querySelector(".avatar")?.hasAttribute("data-lifted")).toBe(true);
    expect(surface.getAttribute("aria-label")).toContain("이동 중");

    fireEvent.pointerUp(surface, { pointerId: 2, clientX: 80, clientY: 90, screenX: 240, screenY: 330 });
    expect(surface.classList.contains("pet-lifted")).toBe(false);
    expect(surface.classList.contains("pet-landing")).toBe(true);
    await waitFor(() => expect(container.querySelector(".avatar")?.getAttribute("data-reaction")).toBe("land"));
    expect(agentClient.toggleCharacterWindow).not.toHaveBeenCalled();
  });

  it("reacts to user typing only while idle", async () => {
    let typingListener: ((signal: UserTypingSignal) => void) | undefined;
    const agentClient = agentClientMock();
    (agentClient as unknown as { onUserTyping: AgentClientApi["onUserTyping"] }).onUserTyping = (listener) => {
      typingListener = listener;
      return () => { typingListener = undefined; };
    };
    Object.defineProperty(window, "agentClient", { configurable: true, value: agentClient });
    const { container, rerender } = render(
      <PetSurface
        connection={connection}
        pendingActions={[]}
        activeRuns={[]}
        characterState="idle"
        settings={settings}
      />,
    );
    act(() => typingListener?.({ active: true, seq: 1, caretRatio: 0.7 }));
    const surface = container.querySelector(".pet-surface")!;
    expect(surface.getAttribute("aria-label")).toContain("입력 중");
    await waitFor(() => expect(container.querySelector(".avatar")?.getAttribute("data-reaction")).toBe("typing-nod"));

    rerender(
      <PetSurface
        connection={connection}
        pendingActions={[]}
        activeRuns={[{ runId: "r1", sessionId: "s1" }]}
        characterState="working"
        settings={settings}
      />,
    );
    expect(surface.getAttribute("aria-label")).toContain("작업 중");
  });

  it("does not replay an older external reaction after typing or landing ends", async () => {
    let typingListener: ((signal: UserTypingSignal) => void) | undefined;
    const agentClient = agentClientMock();
    (agentClient as unknown as { onUserTyping: AgentClientApi["onUserTyping"] }).onUserTyping = (listener) => {
      typingListener = listener;
      return () => { typingListener = undefined; };
    };
    Object.defineProperty(window, "agentClient", { configurable: true, value: agentClient });
    const { container } = render(
      <PetSurface
        connection={connection}
        pendingActions={[]}
        activeRuns={[]}
        characterState="idle"
        reaction={{ name: "wave", seq: 1 }}
        settings={settings}
      />,
    );
    await waitFor(() => expect(container.querySelector(".avatar")?.getAttribute("data-reaction")).toBe("wave"));
    act(() => typingListener?.({ active: true, seq: 1, caretRatio: 0.5 }));
    await waitFor(() => expect(container.querySelector(".avatar")?.getAttribute("data-reaction")).toBe("typing-nod"));
    act(() => typingListener?.({ active: false, seq: 2, caretRatio: 0.5 }));
    await waitFor(() => expect(container.querySelector(".pet-surface")?.getAttribute("aria-label")).toContain("대기 중"));
    expect(container.querySelector(".avatar")?.getAttribute("data-reaction")).toBe("typing-nod");
  });

  it("clears lifted state on lostpointercapture", async () => {
    const { container } = renderPet();
    const surface = container.querySelector(".pet-surface")!;
    fireEvent.pointerDown(surface, { button: 0, pointerId: 3, clientX: 50, clientY: 50, screenX: 100, screenY: 100 });
    fireEvent.pointerMove(surface, { pointerId: 3, clientX: 80, clientY: 90, screenX: 130, screenY: 140 });
    expect(surface.classList.contains("pet-lifted")).toBe(true);
    fireEvent(surface, new Event("lostpointercapture", { bubbles: true }));
    expect(surface.classList.contains("pet-lifted")).toBe(false);
    expect(surface.classList.contains("pet-landing")).toBe(true);
  });
});

describe("PetSurface context menu", () => {
  it("offers chat, merge, click-through and hide", async () => {
    const { agentClient, container } = renderPet();
    fireEvent.contextMenu(container.querySelector(".pet-surface")!);

    const menu = screen.getByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "대화 창 열기" }));
    expect(agentClient.showCharacterWindow).toHaveBeenCalledOnce();
    expect(agentClient.toggleCharacterWindow).not.toHaveBeenCalled();

    fireEvent.contextMenu(container.querySelector(".pet-surface")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "다시 합치기" }));
    expect(agentClient.setCompanionDetached).toHaveBeenCalledWith(false);

    fireEvent.contextMenu(container.querySelector(".pet-surface")!);
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "클릭 통과" }));
    expect(agentClient.setClickThrough).toHaveBeenCalledWith(true);

    fireEvent.contextMenu(container.querySelector(".pet-surface")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "숨기기" }));
    expect(agentClient.hidePetWindow).toHaveBeenCalledOnce();
  });

  it("auto-enables chibi in pet mode and exposes manual twin toggle only for twin-capable packs", async () => {
    const twinManifest = {
      version: 2 as const,
      kind: "keshin2d" as const,
      name: "쿠라게",
      dialect: "upstream" as const,
      runtime: "upstream" as const,
      hasTwin: true,
      layerCount: 10,
    };
    const agentClient = agentClientMock();
    (agentClient as unknown as { getAvatarManifest: ReturnType<typeof vi.fn> }).getAvatarManifest = vi.fn(async () => twinManifest);
    Object.defineProperty(window, "agentClient", { configurable: true, value: agentClient });
    const { container } = render(
      <PetSurface
        connection={connection}
        pendingActions={[]}
        activeRuns={[]}
        characterState="idle"
        settings={{ ...settings, avatarPack: "kurage02" }}
      />,
    );
    await waitFor(() => expect(container.querySelector("iframe.avatar-keshin-frame")).not.toBeNull());
    await act(async () => {});
    const iframe = container.querySelector<HTMLIFrameElement>("iframe.avatar-keshin-frame")!;
    expect(iframe.getAttribute("src")).toContain("&chibi=1");

    const postMessage = vi.fn();
    Object.defineProperty(iframe, "contentWindow", { configurable: true, value: { postMessage } });
    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "kawaii:keshin:ready", expressions: ["通常"], hasTwin: true, chibi: true },
      }));
    });

    fireEvent.contextMenu(container.querySelector(".pet-surface")!);
    const toggleItem = screen.getByRole("menuitemcheckbox", { name: "원래 모습으로" });
    expect(toggleItem.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggleItem);
    await waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "kawaii:keshin:twin", chibi: false }, "*"));

    // Ignore initial unready twin-state report so manual pet toggle is preserved while loading.
    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "kawaii:keshin:twin-state", chibi: true, moving: false, ready: false, failed: false },
      }));
    });

    fireEvent.contextMenu(container.querySelector(".pet-surface")!);
    expect(screen.getByRole("menuitemcheckbox", { name: "치비로 변신" }).getAttribute("aria-checked")).toBe("false");

    // Hide the twin toggle after the child reports a fatal failure.
    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "kawaii:keshin:twin-state", chibi: false, moving: false, ready: false, failed: true },
      }));
    });
    fireEvent.contextMenu(container.querySelector(".pet-surface")!);
    expect(screen.queryByRole("menuitemcheckbox", { name: /치비로 변신|원래 모습으로/ })).toBeNull();
  });

  it("omits the twin toggle when the pack does not support twin", () => {
    const { container } = renderPet();
    fireEvent.contextMenu(container.querySelector(".pet-surface")!);
    expect(screen.queryByRole("menuitemcheckbox", { name: /치비로 변신|원래 모습으로/ })).toBeNull();
  });
});

describe("PetSurface status bubbles", () => {
  it("shows a persistent approval bubble with an open action", () => {
    const { agentClient } = renderPet({
      pendingActions: [
        { generation: 1, sessionId: "s1", runId: "r1", actionId: "a1", kind: "approval", choices: [] },
        { generation: 1, sessionId: "s2", runId: "r2", actionId: "a2", kind: "approval", choices: [] },
      ],
    });

    expect(screen.getByRole("alert").textContent).toContain("허용 대기 2건");
    expect(screen.getByLabelText("대기 2건")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "열기" }));
    expect(agentClient.openPendingActionTarget).toHaveBeenCalledOnce();
  });

  it("offers reconnect on connection error", () => {
    const { agentClient } = renderPet({ connection: { state: "error", message: "끊김" } });
    expect(screen.getByRole("alert").textContent).toContain("Hermes 연결이 끊겼어");
    fireEvent.click(screen.getByRole("button", { name: "다시 연결" }));
    expect(agentClient.connect).toHaveBeenCalledOnce();
  });

  it("keeps quiet while working and celebrates briefly when done", () => {
    const { rerender } = renderPet({ activeRuns: [{ runId: "r1", sessionId: "s1" }], characterState: "working" });
    expect(screen.queryByRole("alert")).toBeNull();

    rerender(
      <PetSurface
        connection={connection}
        pendingActions={[]}
        activeRuns={[]}
        characterState="idle"
        lastDoneAt={Date.now()}
        settings={settings}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("완료했어요!");
  });
});

describe("PetSurface file drop", () => {
  it("announces the drop target and forwards attachments to the chat window", async () => {
    const { agentClient, container } = renderPet();
    const surface = container.querySelector(".pet-surface")!;

    fireEvent.dragOver(surface);
    expect(screen.getByText("여기에 놓으면 첨부해요")).toBeTruthy();

    const file = new File([new Uint8Array(12)], "note.txt", { type: "text/plain" });
    fireEvent.drop(surface, { dataTransfer: { files: [file] } });

    await waitFor(() => expect(agentClient.attachPetFiles).toHaveBeenCalledWith(
      expect.objectContaining({ file: [expect.objectContaining({ name: "note.txt", path: "C:/dropped/x" })] }),
    ));
  });
});
