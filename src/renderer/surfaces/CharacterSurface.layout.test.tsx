/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentClientApi } from "../../shared/ipc";
import type { ConnectionSummary, StoredSettings } from "../../shared/protocol";
import type { ActivityItem, ChatMessage, PendingAction } from "../types";
import { CharacterSurface } from "./CharacterSurface";

const connection: ConnectionSummary = {
  state: "connected",
  baseUrl: "http://127.0.0.1:8642",
  mode: "local-attach",
  profileId: "charlotte",
  sessionId: "current",
  model: "claude-sonnet-4",
  capabilities: { features: { skills_api: true, model_options: true } },
  modelOptions: { model: "claude-sonnet-4", provider: "anthropic", models: [{ id: "claude-sonnet-4", provider: "anthropic" }] },
  usage: { input: 1200, output: 3400, context: { used: 42_000, max: 100_000, percent: 42 } },
  sessions: [
    { id: "current", title: "지금 대화" },
    { id: "recent", title: "어제 작업", preview: "문서 정리" },
  ],
};

const settings: StoredSettings = {
  connection: { baseUrl: "http://127.0.0.1:8642", mode: "local-attach", routing: "follow-active" },
  closeBehavior: "tray",
  alwaysOnTop: true,
  clickThrough: false,
  characterState: "idle",
};

const messages: ChatMessage[] = [
  { id: "m1", role: "user", text: "안녕" },
  { id: "m2", role: "assistant", text: "반가워" },
];

function agentClientMock() {
  return {
    getActivityWindowState: vi.fn(async () => "closed"),
    onActivityWindowStateChanged: vi.fn(() => () => undefined),
    getSkills: vi.fn(async () => [{ name: "research", description: "자료를 조사해." }]),
    createSession: vi.fn(async () => undefined),
    switchSession: vi.fn(async () => undefined),
    setAlwaysOnTop: vi.fn(async () => undefined),
    setClickThrough: vi.fn(async () => undefined),
    showHistoryWindow: vi.fn(async () => undefined),
    showManagementWindow: vi.fn(async () => undefined),
    toggleActivityWindow: vi.fn(async () => undefined),
    closeCurrentWindow: vi.fn(async () => undefined),
    getFilePath: vi.fn(() => undefined),
    onPetAttach: vi.fn(() => () => undefined),
    setCompanionDetached: vi.fn(async () => undefined),
  } as unknown as AgentClientApi;
}

function renderSurface(props: Partial<Parameters<typeof CharacterSurface>[0]> = {}) {
  const agentClient = agentClientMock();
  Object.defineProperty(window, "agentClient", { configurable: true, value: agentClient });
  const view = render(
    <CharacterSurface
      messages={messages}
      activities={[{ id: "act-1", kind: "completed", tool: "terminal" }, { id: "act-2", kind: "completed", tool: "read_file" }, { id: "act-3", kind: "completed", tool: "terminal" }]}
      connection={connection}
      characterState="idle"
      settings={settings}
      onSend={async () => undefined}
      onStop={() => undefined}
      onSteer={async () => "queued" as const}
      {...props}
    />,
  );
  return { ...view, agentClient };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  Reflect.deleteProperty(window, "agentClient");
});

describe("CharacterSurface header", () => {
  it("keeps the session pill and action names without the English eyebrow title", () => {
    const view = renderSurface();

    expect(view.container.querySelector(".eyebrow")).toBeNull();
    expect(view.container.querySelector(".surface-title")).toBeNull();
    expect(screen.getByRole("button", { name: "지금 대화" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "새 세션" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "더보기" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "창 닫기" })).toBeTruthy();
  });

  it("disables 새 세션 while disconnected", () => {
    renderSurface({ connection: { state: "disconnected" } });

    expect(screen.getByRole("button", { name: "새 세션" })).toHaveProperty("disabled", true);
  });
});

describe("CharacterSurface 더보기 menu", () => {
  it("groups activity, history, window toggles, management and settings", async () => {
    const { agentClient } = renderSurface();

    fireEvent.click(screen.getByRole("button", { name: "더보기" }));
    const menu = screen.getByRole("menu", { name: "더보기" });

    expect(within(menu).getByRole("menuitemcheckbox", { name: "활동 창 열기 (3건)" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "대화 찾아보기" })).toBeTruthy();
    expect(within(menu).getByRole("menuitemcheckbox", { name: "항상 위에 표시" }).getAttribute("aria-checked")).toBe("true");
    expect(within(menu).getByRole("menuitemcheckbox", { name: /클릭 통과/ }).getAttribute("aria-checked")).toBe("false");
    expect(within(menu).getByRole("menuitem", { name: /관리/ })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "설정" })).toBeTruthy();

    fireEvent.click(within(menu).getByRole("menuitem", { name: "대화 찾아보기" }));
    await waitFor(() => expect(agentClient.showHistoryWindow).toHaveBeenCalledOnce());
  });

  it("shows the twin chibi toggle in 더보기 only for docked twin-capable packs", async () => {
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
    const { container, rerender } = render(
      <CharacterSurface
        messages={messages}
        activities={[]}
        connection={connection}
        characterState="idle"
        settings={{ ...settings, avatarPack: "kurage02", companionDetached: false }}
        onSend={async () => undefined}
        onStop={() => undefined}
        onSteer={async () => "queued" as const}
      />,
    );
    await waitFor(() => expect(container.querySelector("iframe.avatar-keshin-frame")).not.toBeNull());
    await act(async () => {});
    const iframe = container.querySelector<HTMLIFrameElement>("iframe.avatar-keshin-frame")!;
    const postMessage = vi.fn();
    Object.defineProperty(iframe, "contentWindow", { configurable: true, value: { postMessage } });
    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "kawaii:keshin:ready", expressions: ["通常"], hasTwin: true, chibi: false },
      }));
    });

    fireEvent.click(screen.getByRole("button", { name: "더보기" }));
    const menu = screen.getByRole("menu", { name: "더보기" });
    const twinItem = within(menu).getByRole("menuitemcheckbox", { name: /치비로 변신/ });
    expect(twinItem.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(twinItem);
    await waitFor(() => expect(postMessage).toHaveBeenCalledWith({ type: "kawaii:keshin:twin", chibi: true }, "*"));

    // Ignore initial unready twin-state report (chibi: false, ready: false) while user toggled to chibi.
    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "kawaii:keshin:twin-state", chibi: false, moving: false, ready: false, failed: false },
      }));
    });
    fireEvent.click(screen.getByRole("button", { name: "더보기" }));
    expect(within(screen.getByRole("menu", { name: "더보기" })).getByRole("menuitemcheckbox", { name: /원래 모습으로/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(screen.getByRole("menu", { name: "더보기" }), { key: "Escape" });

    // Hide the twin toggle after the child reports a fatal failure.
    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "kawaii:keshin:twin-state", chibi: false, moving: false, ready: false, failed: true },
      }));
    });
    fireEvent.click(screen.getByRole("button", { name: "더보기" }));
    expect(within(screen.getByRole("menu", { name: "더보기" })).queryByRole("menuitemcheckbox", { name: /치비로 변신|원래 모습으로/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu", { name: "더보기" }), { key: "Escape" });

    rerender(
      <CharacterSurface
        messages={messages}
        activities={[]}
        connection={connection}
        characterState="idle"
        settings={{ ...settings, avatarPack: "kurage02", companionDetached: true }}
        onSend={async () => undefined}
        onStop={() => undefined}
        onSteer={async () => "queued" as const}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "더보기" }));
    expect(screen.queryByRole("menuitemcheckbox", { name: /치비로 변신|원래 모습으로/ })).toBeNull();
  });

  it("toggles always-on-top and click-through through existing IPC", async () => {
    const { agentClient } = renderSurface();

    fireEvent.click(screen.getByRole("button", { name: "더보기" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "항상 위에 표시" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /클릭 통과/ }));

    await waitFor(() => {
      expect(agentClient.setAlwaysOnTop).toHaveBeenCalledWith(false);
      expect(agentClient.setClickThrough).toHaveBeenCalledWith(true);
    });
  });
});

describe("CharacterSurface conversation sheet", () => {
  it("defaults to half, cycles on handle click and persists the choice", async () => {
    const view = renderSurface();
    const surface = view.container.querySelector(".character-surface")!;
    const handle = screen.getByRole("button", { name: "대화 시트 높이 조절" });

    expect(surface.getAttribute("data-snap")).toBe("half");
    fireEvent.click(handle);
    expect(surface.getAttribute("data-snap")).toBe("full");
    await waitFor(() => expect(localStorage.getItem("character-sheet-snap")).toBe("full"));
    fireEvent.click(handle);
    expect(surface.getAttribute("data-snap")).toBe("peek");
  });

  it("adjusts the sheet with arrow keys and Home/End", () => {
    const view = renderSurface();
    const surface = view.container.querySelector(".character-surface")!;
    const handle = screen.getByRole("button", { name: "대화 시트 높이 조절" });

    fireEvent.keyDown(handle, { key: "ArrowDown" });
    expect(surface.getAttribute("data-snap")).toBe("peek");
    fireEvent.keyDown(handle, { key: "ArrowDown" });
    expect(surface.getAttribute("data-snap")).toBe("peek");
    fireEvent.keyDown(handle, { key: "Home" });
    expect(surface.getAttribute("data-snap")).toBe("full");
    fireEvent.keyDown(handle, { key: "End" });
    expect(surface.getAttribute("data-snap")).toBe("peek");
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    expect(surface.getAttribute("data-snap")).toBe("half");
  });

  it("restores the last sheet height from localStorage", () => {
    localStorage.setItem("character-sheet-snap", "full");

    const view = renderSurface();

    expect(view.container.querySelector(".character-surface")!.getAttribute("data-snap")).toBe("full");
  });

  it("shrinks the character to a mini avatar in the header while full", () => {
    localStorage.setItem("character-sheet-snap", "full");

    const view = renderSurface();

    expect(view.container.querySelector(".surface-header .avatar-mini")).toBeTruthy();
  });

  it("forces the sheet open for an error banner", () => {
    const view = renderSurface({ error: "연결이 끊겼어" });

    expect(view.container.querySelector(".character-surface")!.getAttribute("data-snap")).toBe("full");
    expect(screen.getByRole("alert").textContent).toContain("연결이 끊겼어");
  });
});

describe("CharacterSurface empty stage", () => {
  it("centers a greeting with working starter chips", async () => {
    const { agentClient } = renderSurface({ messages: [] });
    const view = document.querySelector(".character-surface")!;

    expect(view.getAttribute("data-snap")).toBe("peek");
    expect(screen.queryByRole("log")).toBeNull();
    expect(screen.getByText("오늘은 무엇부터 시작할까요?")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /어제 작업 이어가기/ }));
    await waitFor(() => expect(agentClient.switchSession).toHaveBeenCalledWith("recent", connection));

    fireEvent.click(screen.getByRole("button", { name: "스킬 불러오기" }));
    expect(screen.getByRole("menu", { name: "첨부·스킬" })).toBeTruthy();
  });

  it("clears a stale session-switch error when a retry succeeds", async () => {
    const { agentClient } = renderSurface({ messages: [] });
    vi.mocked(agentClient.switchSession).mockRejectedValueOnce(new Error("전환 실패"));
    const chip = screen.getByRole("button", { name: /어제 작업 이어가기/ });

    fireEvent.click(chip);
    expect((await screen.findByRole("alert")).textContent).toContain("전환 실패");
    expect(document.querySelector(".character-surface")!.getAttribute("data-snap")).toBe("full");

    fireEvent.click(chip);

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    await waitFor(() => expect(agentClient.switchSession).toHaveBeenCalledTimes(2));
  });

  it("routes the attach chip into the composer file input", async () => {
    renderSurface({ messages: [] });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const click = vi.spyOn(input, "click");

    fireEvent.click(screen.getByRole("button", { name: "파일 첨부" }));

    await waitFor(() => expect(click).toHaveBeenCalled());
  });
});

describe("CharacterSurface companion detached", () => {
  const detachedSettings: StoredSettings = { ...settings, companionDetached: true };

  it("renders a conversation-only window — no stage, no sheet handle, mini avatar in header", () => {
    const view = renderSurface({ settings: detachedSettings });

    expect(view.container.querySelector(".backstage")).toBeNull();
    expect(view.container.querySelector(".char-stage")).toBeNull();
    expect(view.container.querySelector(".sheet-handle")).toBeNull();
    expect(view.container.querySelector(".surface-header .avatar-mini")).toBeTruthy();
    expect(view.container.querySelector(".character-surface")!.getAttribute("data-snap")).toBe("full");
  });

  it("offers merge-back in the more menu and calls the companion IPC", async () => {
    const { agentClient } = renderSurface({ settings: detachedSettings });

    fireEvent.click(screen.getByRole("button", { name: "더보기" }));
    const toggle = screen.getByRole("menuitemcheckbox", { name: /컴패니언 합치기/ });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);

    await waitFor(() => expect(agentClient.setCompanionDetached).toHaveBeenCalledWith(false));
  });

  it("offers detach when merged", async () => {
    const { agentClient } = renderSurface();

    fireEvent.click(screen.getByRole("button", { name: "더보기" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /컴패니언 분리/ }));

    await waitFor(() => expect(agentClient.setCompanionDetached).toHaveBeenCalledWith(true));
  });

  it("routes a pet-drop payload into the composer attachment slots", async () => {
    const { agentClient } = renderSurface({ settings: detachedSettings });

    // 펫 창이 보낸 첨부를 시뮬레이션 — 구독된 리스너를 직접 부른다.
    const listener = vi.mocked(agentClient.onPetAttach).mock.calls[0]?.[0];
    const file = { name: "note.txt", mimeType: "text/plain", size: 12, path: "C:/dropped/note.txt" };
    act(() => listener!({ file: [file, { ...file, name: "second.txt" }], sessionId: "current",
      error: "large.png: 10MB 이하 이미지만 첨부할 수 있어." }));

    expect(document.querySelector(".attach-chips")?.textContent).toContain("note.txt");
    expect(document.querySelector(".attach-chips")?.textContent).toContain("second.txt");
    expect(screen.getByText(/large\.png: 10MB/)).toBeTruthy();
  });

  it("drops a pet attachment whose session no longer matches", async () => {
    const { agentClient } = renderSurface({ settings: detachedSettings });

    // 드롭 읽기 사이에 세션이 바뀐 경우 — 다른 세션의 컴포저를 채우지 않는다.
    const listener = vi.mocked(agentClient.onPetAttach).mock.calls[0]?.[0];
    const file = { name: "old.txt", mimeType: "text/plain", size: 12, path: "C:/dropped/old.txt" };
    act(() => listener!({ file, sessionId: "other-session" }));

    expect(document.querySelector(".attach-chips")?.textContent ?? "").not.toContain("old.txt");
  });
});

describe("CharacterSurface composer card", () => {
  it("places the model chip inside the composer and disables it during a run", () => {
    const view = renderSurface({ activeRunId: "run-1" });
    const card = view.container.querySelector(".composer-card")!;
    const chip = within(card as HTMLElement).getByRole("button", { name: /실행 모델 claude-sonnet-4/ });

    expect(chip).toHaveProperty("disabled", true);
    expect(chip.getAttribute("title")).toContain("실행이 끝난 뒤");
  });

  it("shows a usage chip with the context percentage and detail popover", () => {
    renderSurface();

    const chip = screen.getByRole("button", { name: /컨텍스트 사용량 42%/ });
    fireEvent.click(chip);

    const popover = screen.getByRole("dialog", { name: "사용량" });
    expect(popover.textContent).toContain("42k");
    expect(popover.textContent).toContain("100k");
  });

  it("keeps attachments inside the composer card with a 36px removal button", async () => {
    const readers: FileReader[] = [];
    vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) { readers.push(this); });
    const view = renderSurface();
    const input = view.container.querySelector('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File(["DATA"], "note.txt", { type: "text/plain" })] } });
    await act(async () => {
      Object.defineProperty(readers[0], "result", { value: "data:text/plain;base64,REFUQQ==" });
      readers[0].dispatchEvent(new ProgressEvent("load"));
    });

    const card = view.container.querySelector(".composer-card")!;
    const remove = within(card as HTMLElement).getByRole("button", { name: "첨부 제거 note.txt" });
    expect(card.textContent).toContain("4 B");
    expect(remove.className).toContain("attach-chip-remove");
  });
});

describe("CharacterSurface 문구", () => {
  it("shows delivery states as a caption outside the bubble", () => {
    const view = renderSurface({
      messages: [
        { id: "u1", role: "user", text: "진행해", delivery: "sending" },
        { id: "u2", role: "user", text: "됐어", delivery: "accepted" },
        { id: "u3", role: "user", text: "어?", delivery: "uncertain" },
      ],
    });

    for (const label of ["보내는 중…", "전달됨", "전달 여부 확인 필요"]) {
      const caption = screen.getByText(label);
      expect(caption.closest(".message")).toBeNull();
      expect(caption.closest(".message-delivery")).toBeTruthy();
    }
    expect(view.container.querySelector('.message-delivery[data-delivery="uncertain"]')).toBeTruthy();
  });

  it("keeps the server address out of the connection meta and in the tooltip", () => {
    const view = renderSurface();

    const meta = view.container.querySelector(".connection-meta")!;
    expect(meta.textContent).toBe("charlotte");
    expect(meta.textContent).not.toContain("8642");
    expect(meta.getAttribute("title")).toBe("http://127.0.0.1:8642");
  });

  it("uses the companion name in the composer placeholder", () => {
    renderSurface();

    expect(screen.getByPlaceholderText("charlotte에게 메시지 보내기")).toBeTruthy();
  });

  it("points to connection before drafting while disconnected", () => {
    renderSurface({ connection: { state: "disconnected" } });

    expect(screen.getByPlaceholderText("연결하면 메시지를 보낼 수 있어요")).toBeTruthy();
  });

  it("hides the provider slug in the model picker rows", () => {
    renderSurface();

    fireEvent.click(screen.getByRole("button", { name: /실행 모델/ }));
    const option = screen.getByRole("option", { name: "claude-sonnet-4" });

    expect(option.textContent).not.toContain("anthropic");
  });
});

describe("CharacterSurface 실행 요약", () => {
  const runActivities: ActivityItem[] = [
    { id: "run-1:t1:start", kind: "started", tool: "terminal", detail: "ls -la\n상세 출력", startedAt: 1000, runId: "run-1" },
    { id: "run-1:t1:complete", kind: "completed", tool: "terminal", duration: 3.2, completedAt: 4200, runId: "run-1" },
  ];

  it("renders a run summary between the user message and the reply of the same run", () => {
    renderSurface({
      messages: [
        { id: "u1", role: "user", text: "목록 보여줘", runId: "run-1" },
        { id: "a1", role: "assistant", text: "여기 있어", runId: "run-1" },
      ],
      activities: runActivities,
    });

    const summary = screen.getByText(/작업 1개/).closest("summary")!;
    expect(summary.textContent).toContain("터미널 1");
    expect(summary.textContent).toContain("3.2초");
    const details = summary.closest("details")!;
    const userMessage = screen.getByText("목록 보여줘").closest("article")!;
    const reply = screen.getByText("여기 있어").closest("article")!;
    expect(userMessage.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(details.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("ls -la")).toBeTruthy();
  });

  it("shows progress while the run is active", () => {
    renderSurface({
      messages: [{ id: "u1", role: "user", text: "해줘", runId: "run-1" }],
      activities: [runActivities[0]],
      activeRunId: "run-1",
    });

    expect(screen.getByText(/진행 중/)).toBeTruthy();
  });

  it("does not group activities without a runId or stored items", () => {
    renderSurface({
      messages: [{ id: "u1", role: "user", text: "해줘", runId: "run-1" }],
      activities: [
        { id: "no-run", kind: "completed", tool: "terminal", duration: 1 },
        { id: "stored-1", kind: "completed", tool: "terminal", duration: 1, runId: "run-1", stored: true },
      ],
    });

    expect(screen.queryByText(/작업 \d+개/)).toBeNull();
  });

  it("attaches the summary once even when a run has multiple user messages", () => {
    renderSurface({
      messages: [
        { id: "u1", role: "user", text: "해줘", runId: "run-1" },
        { id: "u2", role: "user", text: "이것도 같이", runId: "run-1" },
      ],
      activities: runActivities,
    });

    expect(screen.getAllByText(/작업 1개/)).toHaveLength(1);
  });
});

describe("CharacterSurface 도킹 카드", () => {
  const approval: PendingAction = {
    generation: 1, sessionId: "current", runId: "run-9", actionId: "act-1", kind: "approval",
    command: "kubectl get pods -n dukku", choices: ["deny", "once", "session"],
  };

  it("docks a current-session request above the composer and forces the sheet to full", () => {
    const view = renderSurface({ pendingActions: [approval] });
    const surface = view.container.querySelector(".character-surface")!;

    expect(surface.getAttribute("data-snap")).toBe("full");
    const dock = screen.getByRole("group", { name: "명령 실행 허용 요청" });
    expect(dock.textContent).toContain("kubectl get pods -n dukku");
    const composer = view.container.querySelector(".composer-card")!;
    const log = view.container.querySelector(".conversation-panel")!;
    expect(log.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(dock.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("leaves another session's request out of the dock", () => {
    const view = renderSurface({ pendingActions: [{ ...approval, sessionId: "other-session" }] });

    expect(screen.queryByRole("group", { name: "명령 실행 허용 요청" })).toBeNull();
    expect(view.container.querySelector(".character-surface")!.getAttribute("data-snap")).toBe("half");
  });

  it("keeps a second pending request of the same session docked", () => {
    renderSurface({
      pendingActions: [
        approval,
        { ...approval, actionId: "act-2", command: "rm -rf /tmp/x" },
      ],
    });

    const docks = screen.getAllByRole("group", { name: "명령 실행 허용 요청" });
    expect(docks).toHaveLength(2);
    expect(docks[1].textContent).toContain("rm -rf /tmp/x");
  });

  it("resolves through the shared approval callback", async () => {
    const onResolveAction = vi.fn(async () => undefined);
    renderSurface({ pendingActions: [approval], onResolveAction });

    fireEvent.click(screen.getByRole("button", { name: "이번 한 번 허용" }));

    await waitFor(() => expect(onResolveAction).toHaveBeenCalledWith("once", approval));
  });

  it("docks a clarify request with the question form", () => {
    renderSurface({
      pendingActions: [{
        ...approval, kind: "clarify", command: undefined,
        questions: [{ id: "q1", question: "어느 환경에 배포할까?", choices: ["개발", "운영"], multiSelect: false }],
      }],
    });

    const dock = screen.getByRole("group", { name: "질문 응답 요청" });
    expect(within(dock).getByText("어느 환경에 배포할까?")).toBeTruthy();
    expect(within(dock).getByRole("button", { name: "답변 보내기" })).toBeTruthy();
  });
});
