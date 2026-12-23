/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentClientApi, SteerResult } from "../../shared/ipc";
import type { ConnectionSummary, FileAttachment, HermesSkill, ImageAttachment } from "../../shared/protocol";
import { CharacterSurface } from "./CharacterSurface";

const skills: HermesSkill[] = [
  { name: "research", description: "자료를 조사해." },
  { name: "review", description: "자료를 검토해." },
];

const defaultConnection: ConnectionSummary = {
  state: "connected",
  baseUrl: "http://127.0.0.1:8642",
  profileId: "charlotte",
  capabilities: { features: { skills_api: true } },
};

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "agentClient");
});

function renderSurface(
  getSkills: AgentClientApi["getSkills"] = async () => skills,
  connection: ConnectionSummary = defaultConnection,
  options: {
    activeRunId?: string;
    onSend?: (text: string, image?: ImageAttachment | ImageAttachment[], file?: FileAttachment | FileAttachment[]) => Promise<{ runId: string } | void>;
    onSteer?: (text: string) => Promise<SteerResult>;
  } = {},
) {
  const { activeRunId, onSend = vi.fn(async () => undefined), onSteer = async () => "queued" as const } = options;
  const agentClient = {
    getActivityWindowState: vi.fn(async () => "closed"),
    onActivityWindowStateChanged: vi.fn(() => () => undefined),
    onPetAttach: () => () => undefined,
    getSkills: vi.fn(getSkills),
  } as unknown as AgentClientApi;
  Object.defineProperty(window, "agentClient", {
    configurable: true,
    value: agentClient,
  });
  const view = render(
    <CharacterSurface
      messages={[]}
      activities={[]}
      connection={connection}
      activeRunId={activeRunId}
      characterState="idle"
      onSend={onSend}
      onStop={() => undefined}
      onSteer={onSteer}
    />,
  );
  return {
    ...view,
    getSkills: agentClient.getSkills,
    onSend,
    textarea: screen.getByRole("textbox", { name: "메시지 입력" }) as HTMLTextAreaElement,
  };
}

describe("CharacterSurface skill autocomplete", () => {
  it("filters, cycles, and selects without sending", async () => {
    const { getSkills, onSend, textarea } = renderSurface();

    expect(textarea.getAttribute("aria-autocomplete")).toBe("list");
    expect(textarea.getAttribute("role")).toBeNull();
    expect(textarea.getAttribute("aria-haspopup")).toBe("listbox");
    expect(textarea.hasAttribute("aria-expanded")).toBe(false);
    expect(textarea.hasAttribute("aria-controls")).toBe(false);
    expect(textarea.hasAttribute("aria-activedescendant")).toBe(false);
    fireEvent.change(textarea, { target: { value: "앞 /re" } });

    await waitFor(() => expect(getSkills).toHaveBeenCalledOnce());
    const listbox = await screen.findByRole("listbox", { name: "스킬 자동완성" });
    const options = within(listbox).getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    expect(textarea.getAttribute("aria-controls")).toBe(listbox.id);
    expect(textarea.getAttribute("aria-activedescendant")).toBe(options[0].id);

    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(options[1].getAttribute("aria-selected")).toBe("true");
    expect(textarea.getAttribute("aria-activedescendant")).toBe(options[1].id);
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(textarea.value).toBe("앞 /review ");
    expect(textarea.hasAttribute("aria-controls")).toBe(false);
    expect(textarea.hasAttribute("aria-activedescendant")).toBe(false);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("selects with Tab and keeps the trailing text", async () => {
    const { onSend, textarea } = renderSurface();

    fireEvent.change(textarea, { target: { value: "/res 뒤" } });
    textarea.setSelectionRange(4, 4);
    fireEvent.select(textarea);
    await screen.findByRole("option", { name: /\/research/ });
    fireEvent.keyDown(textarea, { key: "Tab" });

    expect(textarea.value).toBe("/research 뒤");
    expect(textarea.selectionStart).toBe("/research ".length);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("moves the caret after an existing separator when the value is unchanged", async () => {
    const { textarea } = renderSurface();

    fireEvent.change(textarea, { target: { value: "/research " } });
    textarea.setSelectionRange("/research".length, "/research".length);
    fireEvent.select(textarea);
    await screen.findByRole("option", { name: /\/research/ });
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(textarea.value).toBe("/research ");
    expect(textarea.selectionStart).toBe("/research ".length);
  });

  it("keeps Shift+Enter as a newline while suggestions are open", async () => {
    const { onSend, textarea } = renderSurface();

    fireEvent.change(textarea, { target: { value: "/res" } });
    await screen.findByRole("option", { name: /\/research/ });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });

    expect(textarea.value).toBe("/res");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("preserves skill input and refuses steering before it reaches the main process", async () => {
    const onSteer = vi.fn(async () => { throw new Error("스킬은 현재 실행이 끝난 뒤 보내줘."); });
    const { onSend, textarea } = renderSurface(
      undefined,
      {
        ...defaultConnection,
        capabilities: { features: { skills_api: true, run_steer: true } },
      },
      { activeRunId: "run-1", onSteer },
    );

    fireEvent.change(textarea, { target: { value: "/res" } });
    await screen.findByRole("option", { name: /\/research/ });
    fireEvent.keyDown(textarea, { key: "Enter", ctrlKey: true });

    await screen.findByRole("alert"); expect(onSteer).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect((await screen.findByRole("alert")).textContent).toContain("현재 실행이 끝난 뒤");
    expect(textarea.value).toBe("/res");
  });

  it("closes autocomplete before a send promise settles", async () => {
    let resolveSend!: () => void;
    const sendPending = new Promise<void>((resolve) => {
      resolveSend = resolve;
    });
    const onSend = vi.fn(() => sendPending);
    const { textarea } = renderSurface(undefined, defaultConnection, { onSend });

    fireEvent.change(textarea, { target: { value: "/research" } });
    await screen.findByRole("listbox", { name: "스킬 자동완성" });
    expect(screen.getByRole("option", { name: /\/research/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "보내기" }));

    await waitFor(() => expect(onSend).toHaveBeenCalledWith("/research", undefined, undefined));
    expect(screen.queryByRole("listbox", { name: "스킬 자동완성" })).toBeNull();
    expect(screen.queryByRole("option", { name: /\/research/ })).toBeNull();
    expect(textarea.value).toBe("/research");

    resolveSend();
    await waitFor(() => expect(textarea.value).toBe(""));
  });

  it("closes the popup with Escape without changing the input", async () => {
    const { textarea } = renderSurface();

    fireEvent.change(textarea, { target: { value: "/res" } });
    await screen.findByRole("listbox", { name: "스킬 자동완성" });
    fireEvent.keyDown(textarea, { key: "Escape" });

    expect(screen.queryByRole("listbox", { name: "스킬 자동완성" })).toBeNull();
    expect(textarea.hasAttribute("aria-controls")).toBe(false);
    expect(textarea.hasAttribute("aria-activedescendant")).toBe(false);
    expect(textarea.value).toBe("/res");
  });

  it("keeps the + menu and autocomplete mutually exclusive", async () => {
    const { textarea } = renderSurface();

    fireEvent.change(textarea, { target: { value: "/res" } });
    await screen.findByRole("option", { name: /\/research/ });

    fireEvent.click(screen.getByRole("button", { name: "첨부·스킬" }));

    const menu = screen.getByRole("menu", { name: "첨부·스킬" });
    expect(within(menu).getAllByRole("menuitem", { name: /^\// })).toHaveLength(skills.length);
    expect(screen.queryByRole("listbox", { name: "스킬 자동완성" })).toBeNull();
    fireEvent.click(within(menu).getAllByRole("menuitem", { name: /^\// })[0]);
    expect(textarea.value).toBe("/research ");
    expect(screen.queryByRole("menu", { name: "첨부·스킬" })).toBeNull();

    fireEvent.change(textarea, { target: { value: "/rev" } });
    textarea.setSelectionRange(4, 4);
    fireEvent.select(textarea);

    await waitFor(() => {
      expect(screen.queryByRole("menu", { name: "첨부·스킬" })).toBeNull();
      expect(screen.getByRole("listbox", { name: "스킬 자동완성" })).toBeTruthy();
    });
  });

  it("does not select or send during IME composition", async () => {
    const { onSend, textarea } = renderSurface();

    fireEvent.change(textarea, { target: { value: "/res" } });
    const option = await screen.findByRole("option", { name: /\/research/ });
    fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });
    expect(textarea.value).toBe("/res");
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.compositionStart(textarea);
    fireEvent.click(option);
    fireEvent.click(screen.getByRole("button", { name: "보내기" }));

    expect(textarea.value).toBe("/res");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("sends committed Korean text once without losing or duplicating the final syllable", async () => {
    const { onSend, textarea } = renderSurface();
    fireEvent.compositionStart(textarea);
    fireEvent.change(textarea, { target: { value: "일반 한글 전송 확인 끝" } });
    fireEvent.compositionEnd(textarea, { data: "끝" });
    fireEvent.keyDown(textarea, { key: "Enter" });

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend).toHaveBeenCalledWith("일반 한글 전송 확인 끝", undefined, undefined);
    await waitFor(() => expect(textarea.value).toBe(""));
  });

  it("does not send when Enter confirms a Japanese conversion during composition", () => {
    const { onSend, textarea } = renderSurface();
    fireEvent.compositionStart(textarea);
    fireEvent.change(textarea, { target: { value: "にほんご" } });
    fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });
    fireEvent.change(textarea, { target: { value: "日本語" } });
    fireEvent.compositionEnd(textarea, { data: "日本語" });

    expect(onSend).not.toHaveBeenCalled();
    expect(textarea.value).toBe("日本語");
  });

  it("preserves unknown slash input after a catalog error or empty result and still sends ordinary text", async () => {
    const getSkills = vi.fn<AgentClientApi["getSkills"]>(async () => {
      throw new Error("스킬 목록 오류");
    });
    const { onSend, textarea } = renderSurface(getSkills);

    fireEvent.change(textarea, { target: { value: "/missing" } });
    await screen.findByText("스킬 목록 오류");
    fireEvent.click(screen.getByRole("button", { name: "보내기" }));
    await screen.findByRole("alert"); expect(onSend).not.toHaveBeenCalled(); expect(textarea.value).toBe("/missing");
    fireEvent.change(textarea, { target: { value: "ordinary" } }); fireEvent.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("ordinary", undefined, undefined));

    cleanup();
    const empty = renderSurface(async () => []);
    fireEvent.change(empty.textarea, { target: { value: "/missing" } });
    await screen.findByText("일치하는 스킬이 없어요.");
    fireEvent.click(screen.getByRole("button", { name: "보내기" }));
    await screen.findByRole("alert"); expect(empty.onSend).not.toHaveBeenCalled(); expect(empty.textarea.value).toBe("/missing");
    fireEvent.change(empty.textarea, { target: { value: "ordinary" } }); fireEvent.click(screen.getByRole("button", { name: "보내기" }));
    await waitFor(() => expect(empty.onSend).toHaveBeenCalledWith("ordinary", undefined, undefined));
  });

  it("revalidates follow-active skills after the catalog pointer changes", async () => {
    const oldSkills: HermesSkill[] = [{ name: "old", description: "이전 catalog야." }];
    const nextSkills: HermesSkill[] = [{ name: "old", description: "새 catalog야." }];
    let pointerChanged = false;
    let resolveNext!: (value: HermesSkill[]) => void;
    const nextRequest = new Promise<HermesSkill[]>((resolve) => {
      resolveNext = resolve;
    });
    const getSkills = vi.fn(async () => pointerChanged ? nextRequest : oldSkills);
    const { getSkills: requestSkills, textarea } = renderSurface(getSkills, {
      ...defaultConnection,
      routing: "follow-active",
    });

    fireEvent.change(textarea, { target: { value: "/o" } });
    await screen.findByRole("option", { name: /\/old/ });
    fireEvent.change(textarea, { target: { value: "/ol" } });
    expect(requestSkills).toHaveBeenCalledOnce();
    expect(screen.getByRole("option", { name: /\/old/ })).toBeTruthy();
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(screen.queryByRole("option", { name: /\/old/ })).toBeNull();
    pointerChanged = true;
    fireEvent.change(textarea, { target: { value: "" } });
    fireEvent.change(textarea, { target: { value: "/old" } });

    await waitFor(() => expect(requestSkills).toHaveBeenCalledTimes(2));
    expect(screen.getByText("사용 가능한 스킬을 불러오는 중…")).toBeTruthy();
    expect(screen.queryByRole("option", { name: /\/old/ })).toBeNull();
    await act(async () => {
      resolveNext(nextSkills);
      await nextRequest;
    });
    expect(await screen.findByRole("option", { name: /새 catalog야/ })).toBeTruthy();
    expect(requestSkills).toHaveBeenCalledTimes(2);
  });

  it.each(["keyboard", "click"] as const)("revalidates before %s selection in follow-active", async (selection) => {
    let resolveNext!: (value: HermesSkill[]) => void;
    const nextRequest = new Promise<HermesSkill[]>((resolve) => {
      resolveNext = resolve;
    });
    const getSkills = vi.fn<AgentClientApi["getSkills"]>()
      .mockResolvedValueOnce(skills)
      .mockImplementationOnce(() => nextRequest);
    const { getSkills: requestSkills, textarea } = renderSurface(getSkills, {
      ...defaultConnection,
      routing: "follow-active",
    });

    fireEvent.change(textarea, { target: { value: "/res" } });
    const oldOption = await screen.findByRole("option", { name: /\/research/ });
    if (selection === "keyboard") {
      fireEvent.keyDown(textarea, { key: "Enter" });
    } else {
      fireEvent.click(oldOption);
    }

    await waitFor(() => expect(requestSkills).toHaveBeenCalledTimes(2));
    expect(screen.getByText("사용 가능한 스킬을 불러오는 중…")).toBeTruthy();
    expect(screen.queryByRole("option", { name: /\/research/ })).toBeNull();
    expect(textarea.value).toBe("/res");
    await act(async () => {
      resolveNext([{ name: "fresh", description: "새 catalog야." }]);
      await nextRequest;
    });
    expect(textarea.value).toBe("/res");
    expect(screen.queryByRole("option", { name: /\/research/ })).toBeNull();
    expect(requestSkills).toHaveBeenCalledTimes(2);
  });

  it("keeps a follow-active selection when reconnecting changes the request version", async () => {
    let resolveNext!: (value: HermesSkill[]) => void;
    const nextRequest = new Promise<HermesSkill[]>((resolve) => {
      resolveNext = resolve;
    });
    const getSkills = vi.fn<AgentClientApi["getSkills"]>()
      .mockResolvedValueOnce(skills)
      .mockImplementationOnce(() => nextRequest);
    const { getSkills: requestSkills, rerender, textarea } = renderSurface(getSkills, {
      ...defaultConnection,
      routing: "follow-active",
    });

    fireEvent.change(textarea, { target: { value: "/res" } });
    fireEvent.click(await screen.findByRole("option", { name: /\/research/ }));
    await waitFor(() => expect(requestSkills).toHaveBeenCalledTimes(2));

    rerender(
      <CharacterSurface
        messages={[]}
        activities={[]}
        connection={{ ...defaultConnection, routing: "follow-active", state: "reconnecting" }}
        connectionEpoch={1}
        characterState="idle"
        onSend={async () => undefined}
        onStop={() => undefined}
        onSteer={async () => "queued" as const}
      />,
    );

    await act(async () => {
      resolveNext(skills);
      await nextRequest;
    });

    expect(textarea.value).toBe("/research ");
  });

  it.each(["send", "ctrl-enter"] as const)("cancels a pending selection before %s submission", async (submission) => {
    let resolveSelection!: (value: HermesSkill[]) => void;
    let resolveSubmission!: () => void;
    const selectionRequest = new Promise<HermesSkill[]>((resolve) => {
      resolveSelection = resolve;
    });
    const submissionRequest = new Promise<void>((resolve) => {
      resolveSubmission = resolve;
    });
    const onSend = vi.fn(() => submissionRequest);
    const onSteer = vi.fn(() => submissionRequest.then(() => "queued" as const));
    const { getSkills: requestSkills, textarea } = renderSurface(
      vi.fn<AgentClientApi["getSkills"]>()
        .mockResolvedValueOnce(skills)
        .mockImplementationOnce(() => selectionRequest),
      {
        ...defaultConnection,
        routing: "follow-active",
        capabilities: { features: { skills_api: true, run_steer: true } },
      },
      submission === "send"
        ? { onSend }
        : { activeRunId: "run-1", onSteer },
    );

    fireEvent.change(textarea, { target: { value: "/res" } });
    await screen.findByRole("option", { name: /research/ });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(requestSkills).toHaveBeenCalledTimes(2));

    fireEvent.change(textarea, { target: { value: "ordinary while catalog waits" } });
    if (submission === "send") {
      fireEvent.click(screen.getByRole("button", { name: "보내기" }));
      await waitFor(() => expect(onSend).toHaveBeenCalledWith("ordinary while catalog waits", undefined, undefined));
    } else {
      fireEvent.keyDown(textarea, { key: "Enter", ctrlKey: true });
      await waitFor(() => expect(onSteer).toHaveBeenCalledWith("ordinary while catalog waits"));
    }
    expect(textarea.value).toBe("ordinary while catalog waits");

    await act(async () => {
      resolveSelection(skills);
      await selectionRequest;
    });
    expect(textarea.value).toBe("ordinary while catalog waits");

    await act(async () => {
      resolveSubmission();
      await submissionRequest;
    });
    await waitFor(() => expect(textarea.value).toBe(""));
  });

  it("revalidates explicit panel selections in follow-active", async () => {
    let resolveNext!: (value: HermesSkill[]) => void;
    const nextRequest = new Promise<HermesSkill[]>((resolve) => {
      resolveNext = resolve;
    });
    const getSkills = vi.fn<AgentClientApi["getSkills"]>()
      .mockResolvedValueOnce([{ name: "old", description: "오래된 catalog야." }])
      .mockImplementationOnce(() => nextRequest);
    const { getSkills: requestSkills, textarea } = renderSurface(getSkills, {
      ...defaultConnection,
      routing: "follow-active",
    });

    fireEvent.click(screen.getByRole("button", { name: "첨부·스킬" }));
    const skillItem = await screen.findByRole("menuitem", { name: /\/old/ });
    expect(requestSkills).toHaveBeenCalledOnce();
    fireEvent.click(skillItem);

    await waitFor(() => expect(requestSkills).toHaveBeenCalledTimes(2));
    expect(textarea.value).toBe("");
    await act(async () => {
      resolveNext([{ name: "fresh", description: "새 catalog야." }]);
      await nextRequest;
    });
    expect(textarea.value).toBe("");
  });

  it("preserves explicit panel edits during follow-active validation", async () => {
    let resolveNext!: (value: HermesSkill[]) => void;
    const nextRequest = new Promise<HermesSkill[]>((resolve) => {
      resolveNext = resolve;
    });
    const getSkills = vi.fn<AgentClientApi["getSkills"]>()
      .mockResolvedValueOnce([{ name: "old", description: "오래된 catalog야." }])
      .mockImplementationOnce(() => nextRequest);
    const { getSkills: requestSkills, textarea } = renderSurface(getSkills, {
      ...defaultConnection,
      routing: "follow-active",
    });

    fireEvent.click(screen.getByRole("button", { name: "첨부·스킬" }));
    const skillItem = await screen.findByRole("menuitem", { name: /\/old/ });
    fireEvent.click(skillItem);
    await waitFor(() => expect(requestSkills).toHaveBeenCalledTimes(2));

    const editedInput = "내가 입력한 내용";
    fireEvent.change(textarea, { target: { value: editedInput } });
    textarea.setSelectionRange(editedInput.length, editedInput.length);
    fireEvent.select(textarea);
    await act(async () => {
      resolveNext([{ name: "old", description: "최신 catalog야." }]);
      await nextRequest;
    });

    expect(textarea.value).toBe(editedInput);
    expect(textarea.selectionStart).toBe(editedInput.length);
  });

  it("replaces the latest slash token after follow-active validation", async () => {
    let resolveNext!: (value: HermesSkill[]) => void;
    const nextRequest = new Promise<HermesSkill[]>((resolve) => {
      resolveNext = resolve;
    });
    const getSkills = vi.fn<AgentClientApi["getSkills"]>()
      .mockResolvedValueOnce(skills)
      .mockImplementationOnce(() => nextRequest);
    const { textarea } = renderSurface(getSkills, { ...defaultConnection, routing: "follow-active" });

    fireEvent.change(textarea, { target: { value: "/res" } });
    fireEvent.click(await screen.findByRole("option", { name: /\/research/ }));
    await waitFor(() => expect(getSkills).toHaveBeenCalledTimes(2));

    fireEvent.change(textarea, { target: { value: "앞 /re 뒤" } });
    textarea.setSelectionRange("앞 /re".length, "앞 /re".length);
    fireEvent.select(textarea);
    await act(async () => {
      resolveNext(skills);
      await nextRequest;
    });

    expect(textarea.value).toBe("앞 /research 뒤");
    expect(textarea.selectionStart).toBe("앞 /research ".length);
  });

  it("retries a transient catalog error after autocomplete reopens", async () => {
    const recoveredSkills: HermesSkill[] = [{ name: "recovered", description: "다시 불러온 스킬이야." }];
    const getSkills = vi.fn<AgentClientApi["getSkills"]>()
      .mockRejectedValueOnce(new Error("일시적인 스킬 목록 오류"))
      .mockResolvedValueOnce(recoveredSkills);
    const { getSkills: requestSkills, textarea } = renderSurface(getSkills);

    fireEvent.change(textarea, { target: { value: "/re" } });
    await screen.findByText("일시적인 스킬 목록 오류");
    expect(requestSkills).toHaveBeenCalledOnce();

    fireEvent.keyDown(textarea, { key: "Escape" });
    fireEvent.change(textarea, { target: { value: "" } });
    fireEvent.change(textarea, { target: { value: "/re" } });

    expect(await screen.findByRole("option", { name: /\/recovered/ })).toBeTruthy();
    expect(requestSkills).toHaveBeenCalledTimes(2);
  });

  it("reloads an empty catalog when the connection target changes", async () => {
    const nextSkills: HermesSkill[] = [{ name: "target", description: "새 target의 스킬이야." }];
    const getSkills = vi.fn<AgentClientApi["getSkills"]>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(nextSkills);
    const { getSkills: requestSkills, rerender, textarea } = renderSurface(getSkills);

    fireEvent.change(textarea, { target: { value: "/tar" } });
    await screen.findByText("일치하는 스킬이 없어요.");
    expect(requestSkills).toHaveBeenCalledOnce();

    rerender(
      <CharacterSurface
        messages={[]}
        activities={[]}
        connection={{
          ...defaultConnection,
          baseUrl: "http://127.0.0.1:9122",
          profileId: "other-profile",
        }}
        characterState="idle"
        onSend={async () => undefined}
        onStop={() => undefined}
        onSteer={async () => "queued" as const}
      />,
    );

    await waitFor(() => expect(requestSkills).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("option", { name: /\/target/ })).toBeTruthy();
  });

  it("does not show the previous target's options before the reset effect flushes", async () => {
    const nextConnection: ConnectionSummary = {
      ...defaultConnection,
      baseUrl: "http://127.0.0.1:9122",
      profileId: "other-profile",
    };
    const nextSkills: HermesSkill[] = [{ name: "target", description: "새 target의 스킬이야." }];
    const getSkills = vi.fn<AgentClientApi["getSkills"]>()
      .mockResolvedValueOnce(skills)
      .mockResolvedValueOnce(nextSkills);
    const onSend = vi.fn(async () => undefined);
    const agentClient = {
      getActivityWindowState: vi.fn(async () => "closed"),
      onActivityWindowStateChanged: vi.fn(() => () => undefined),
    onPetAttach: () => () => undefined,
      getSkills: vi.fn(getSkills),
    } as unknown as AgentClientApi;
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: agentClient,
    });

    const committedOptions: string[][] = [];
    function SurfaceWithCommitProbe({ connection }: { connection: ConnectionSummary }) {
      useLayoutEffect(() => {
        if (connection.profileId === nextConnection.profileId) {
          committedOptions.push(
            Array.from(document.querySelectorAll('[role="option"] strong')).map((option) => option.textContent ?? ""),
          );
        }
      }, [connection.baseUrl, connection.profileId]);
      return (
        <CharacterSurface
          messages={[]}
          activities={[]}
          connection={connection}
          characterState="idle"
          onSend={onSend}
          onStop={() => undefined}
          onSteer={async () => "queued" as const}
        />
      );
    }

    const view = render(<SurfaceWithCommitProbe connection={defaultConnection} />);
    const textarea = screen.getByRole("textbox", { name: "메시지 입력" }) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "/re" } });
    await screen.findByRole("option", { name: /\/research/ });
    fireEvent.change(textarea, { target: { value: "/" } });

    view.rerender(<SurfaceWithCommitProbe connection={nextConnection} />);

    expect(committedOptions).toEqual([[]]);
    await waitFor(() => expect(agentClient.getSkills).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("option", { name: /\/target/ })).toBeTruthy();
  });

  it("reloads the catalog after a same-address profile reconnect", async () => {
    const nextSkills: HermesSkill[] = [{ name: "reconnected", description: "재연결된 스킬이야." }];
    const getSkills = vi.fn<AgentClientApi["getSkills"]>()
      .mockResolvedValueOnce(skills)
      .mockResolvedValueOnce(nextSkills);
    const { getSkills: requestSkills, rerender, textarea } = renderSurface(getSkills);

    fireEvent.change(textarea, { target: { value: "/re" } });
    await screen.findByRole("option", { name: /\/research/ });
    expect(requestSkills).toHaveBeenCalledOnce();

    rerender(
      <CharacterSurface
        messages={[]}
        activities={[]}
        connection={defaultConnection}
        connectionEpoch={1}
        characterState="idle"
        onSend={async () => undefined}
        onStop={() => undefined}
        onSteer={async () => "queued" as const}
      />,
    );

    expect(screen.queryByRole("option", { name: /\/research/ })).toBeNull();
    await waitFor(() => expect(requestSkills).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("option", { name: /\/reconnected/ })).toBeTruthy();
  });

  it("does not let an old in-flight catalog overwrite a same-address reconnect", async () => {
    const oldSkills: HermesSkill[] = [{ name: "old", description: "이전 연결의 스킬이야." }];
    const nextSkills: HermesSkill[] = [{ name: "new", description: "새 연결의 스킬이야." }];
    let resolveOld!: (value: HermesSkill[]) => void;
    let resolveNext!: (value: HermesSkill[]) => void;
    const oldRequest = new Promise<HermesSkill[]>((resolve) => {
      resolveOld = resolve;
    });
    const nextRequest = new Promise<HermesSkill[]>((resolve) => {
      resolveNext = resolve;
    });
    const getSkills = vi.fn<AgentClientApi["getSkills"]>()
      .mockImplementationOnce(() => oldRequest)
      .mockImplementationOnce(() => nextRequest);
    const { getSkills: requestSkills, rerender, textarea } = renderSurface(getSkills);

    fireEvent.change(textarea, { target: { value: "/" } });
    await waitFor(() => expect(requestSkills).toHaveBeenCalledOnce());

    rerender(
      <CharacterSurface
        messages={[]}
        activities={[]}
        connection={defaultConnection}
        connectionEpoch={1}
        characterState="idle"
        onSend={async () => undefined}
        onStop={() => undefined}
        onSteer={async () => "queued" as const}
      />,
    );
    await waitFor(() => expect(requestSkills).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveOld(oldSkills);
      await oldRequest;
    });
    expect(screen.queryByRole("option", { name: /\/old/ })).toBeNull();

    await act(async () => {
      resolveNext(nextSkills);
      await nextRequest;
    });
    expect(await screen.findByRole("option", { name: /\/new/ })).toBeTruthy();
  });

  it("scrolls the highlighted option into view in a long list", async () => {
    const longSkills = Array.from({ length: 24 }, (_, index) => ({
      name: `skill-${index}`,
      description: `설명 ${index}`,
    }));
    const scrolledElements: Element[] = [];
    const scrollIntoView = vi.fn(function (this: Element) {
      scrolledElements.push(this);
    });
    const originalDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });

    try {
      const { textarea } = renderSurface(async () => longSkills);
      fireEvent.change(textarea, { target: { value: "/skill" } });
      const listbox = await screen.findByRole("listbox", { name: "스킬 자동완성" });
      const options = await within(listbox).findAllByRole("option");
      expect(options).toHaveLength(longSkills.length);
      scrolledElements.length = 0;
      textarea.focus();

      fireEvent.keyDown(textarea, { key: "ArrowDown" });

      expect(document.activeElement).toBe(textarea);
      expect(scrolledElements).toEqual([options[1]]);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalDescriptor);
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      }
    }
  });
});
