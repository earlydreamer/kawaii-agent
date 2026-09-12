/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectionSummary, StoredSettings } from "../../shared/protocol";
import { SettingsModal } from "./SettingsModal";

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
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "agentClient");
});

describe("SettingsModal model list", () => {
  it("loads tool configuration explicitly and clears it when the draft profile or server changes", async () => {
    const getToolsets = vi.fn().mockResolvedValue([{ name: "web", label: "Web", description: "Search", enabled: true, configured: false, tools: ["web_search"], platform: "cli" }]);
    const saveConnection = vi.fn();
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getToolsets, saveConnection } });
    const remote = { ...settings, connection: { ...settings.connection, mode: "remote" as const, transport: "gateway" as const, routing: "pinned" as const, profileId: "current" } };
    const connection = { state: "connected", baseUrl: remote.connection.baseUrl, profileId: "current" } as ConnectionSummary;
    render(<SettingsModal settings={remote} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    expect(getToolsets).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "도구 구성 불러오기" }));
    await screen.findByText("Web · 설정 켜짐 · 설정 필요");
    expect(screen.getByText(/실제 실행 성공/)).toBeTruthy();
    expect(screen.getByText("web_search")).toBeTruthy();
    expect(getToolsets).toHaveBeenCalledWith(connection);
    expect(saveConnection).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/고정 profile ID/), { target: { value: "other" } });
    expect(screen.queryByText("web_search")).toBeNull();
    expect(screen.queryByRole("button", { name: "도구 구성 불러오기" })).toBeNull();
    fireEvent.change(screen.getByLabelText(/고정 profile ID/), { target: { value: "current" } });
    expect(screen.queryByText("web_search")).toBeNull();
    expect(screen.getByRole("button", { name: "도구 구성 불러오기" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Hermes 주소"), { target: { value: "https://other.example" } });
    expect(screen.queryByRole("button", { name: "도구 구성 불러오기" })).toBeNull();
  });

  it("toggles one toolset, prevents duplicate clicks, and reloads the same profile before confirming", async () => {
    const row = { name: "web", label: "Web", description: "Search", enabled: true, configured: false, tools: ["web_search"], platform: "cli" };
    const getToolsets = vi.fn().mockResolvedValueOnce([row]).mockResolvedValueOnce([{ ...row, enabled: false }]);
    let finish!: (value: unknown) => void;
    const setToolsetEnabled = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getToolsets, setToolsetEnabled } });
    const connection = { state: "connected", baseUrl: settings.connection.baseUrl, profileId: "current" } as ConnectionSummary;
    const remote = { ...settings, connection: { ...settings.connection, mode: "remote" as const, transport: "gateway" as const, routing: "pinned" as const, profileId: "current" } };
    render(<SettingsModal settings={remote} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "도구 구성 불러오기" }));
    await screen.findByText("Web · 설정 켜짐 · 설정 필요");

    const toggle = screen.getByRole("checkbox", { name: "Web 도구 묶음 사용" });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(setToolsetEnabled).toHaveBeenCalledOnce();
    expect(toggle).toHaveProperty("disabled", true);
    finish({ ok: true, name: "web", enabled: false, postSetupStarted: "cua_driver" });

    await waitFor(() => expect(getToolsets).toHaveBeenCalledTimes(2));
    await screen.findByText(/추가 설치 작업\(cua_driver\)/);
    expect(toggle).toHaveProperty("checked", false);
    expect(setToolsetEnabled).toHaveBeenCalledWith("web", false, connection);
  });

  it("keeps the server-confirmed state visible after a failed toggle and retries through reload", async () => {
    const row = { name: "web", label: "Web", description: "Search", enabled: true, configured: false, tools: ["web_search"], platform: "cli" };
    const getToolsets = vi.fn().mockResolvedValue([row]);
    const setToolsetEnabled = vi.fn().mockRejectedValue(new Error("변경 권한이 없어"));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getToolsets, setToolsetEnabled } });
    const connection = { state: "connected", baseUrl: settings.connection.baseUrl, profileId: "current" } as ConnectionSummary;
    render(<SettingsModal settings={settings} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "도구 구성 불러오기" }));
    await screen.findByRole("checkbox", { name: "Web 도구 묶음 사용" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Web 도구 묶음 사용" }));
    expect((await screen.findByRole("alert")).textContent).toContain("변경 권한이 없어");
    expect(screen.getByRole("checkbox", { name: "Web 도구 묶음 사용" })).toHaveProperty("checked", true);
    expect(getToolsets).toHaveBeenCalledTimes(2);
  });

  it("discards a late toolset response after reconnecting and supports retry after error or empty results", async () => {
    let finish!: (value: unknown) => void;
    const getToolsets = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockRejectedValueOnce(new Error("도구 구성 조회 실패")).mockResolvedValueOnce([]);
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getToolsets } });
    const connection = { state: "connected", baseUrl: settings.connection.baseUrl, profileId: "current" } as ConnectionSummary;
    const props = { settings, onClose: () => undefined, onSaved: async () => undefined };
    const { rerender } = render(<SettingsModal {...props} connection={connection} />);
    fireEvent.click(screen.getByRole("button", { name: "도구 구성 불러오기" }));
    expect(screen.getByRole("button", { name: "도구 구성 불러오는 중…" })).toHaveProperty("disabled", true);
    rerender(<SettingsModal {...props} connection={{ ...connection, state: "disconnected" }} />);
    finish([{ name: "stale", label: "Stale", description: "", configured: true, enabled: true, tools: [] }]);
    rerender(<SettingsModal {...props} connection={{ ...connection, baseUrl: "http://127.0.0.1:33333" }} />);
    expect(screen.queryByText(/Stale/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "도구 구성 불러오기" }));
    expect((await screen.findByRole("alert")).textContent).toContain("도구 구성 조회 실패");
    fireEvent.click(screen.getByRole("button", { name: "도구 구성 불러오기" }));
    await screen.findByText("서버가 반환한 도구 묶음이 없어.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("loads profiles explicitly and saves the selected name only on submit", async () => {
    const getProfiles = vi.fn().mockResolvedValue(["charlotte", "other"]), saveConnection = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfiles, saveConnection } });
    const connection = { state: "connected", baseUrl: settings.connection.baseUrl, profileId: "charlotte" } as ConnectionSummary;
    render(<SettingsModal settings={settings} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    expect(getProfiles).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "서버 프로필 목록 불러오기" }));
    fireEvent.change(await screen.findByLabelText("서버 프로필 선택"), { target: { value: "other" } });
    expect(getProfiles).toHaveBeenCalledWith(connection);
    expect(screen.getByLabelText(/고정 profile ID/)).toHaveProperty("value", "other");
    expect(screen.getByLabelText("프로필 연결 방식")).toHaveProperty("value", "pinned");
    expect(saveConnection).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "저장하고 연결" }));
    await waitFor(() => expect(saveConnection).toHaveBeenCalledWith(expect.objectContaining({ profileId: "other", routing: "pinned" }), undefined));
  });

  it("discards pending profiles when the draft server changes and keeps manual input on empty or failed reads", async () => {
    let finish!: (names: string[]) => void;
    const getProfiles = vi.fn().mockImplementationOnce(() => new Promise<string[]>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("프로필 조회 실패"));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfiles } });
    const remote = { ...settings, connection: { ...settings.connection, mode: "remote" as const, transport: "gateway" as const, profileId: "manual" } };
    const connection = { state: "connected", baseUrl: remote.connection.baseUrl, profileId: "manual" } as ConnectionSummary;
    render(<SettingsModal settings={remote} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "서버 프로필 목록 불러오기" }));
    expect(screen.getByRole("button", { name: "프로필 불러오는 중…" })).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Hermes 주소"), { target: { value: "https://other.example" } });
    finish(["stale"]);
    expect(screen.queryByLabelText("서버 프로필 선택")).toBeNull();
    expect(screen.queryByRole("button", { name: "서버 프로필 목록 불러오기" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Hermes 주소"), { target: { value: remote.connection.baseUrl } });
    fireEvent.click(screen.getByRole("button", { name: "서버 프로필 목록 불러오기" }));
    await screen.findByText(/서버가 반환한 프로필이 없어/);
    expect(screen.getByLabelText(/고정 profile ID/)).toHaveProperty("value", "manual");
    fireEvent.click(screen.getByRole("button", { name: "서버 프로필 목록 불러오기" }));
    await screen.findByRole("alert");
    expect(screen.getByLabelText(/고정 profile ID/)).toHaveProperty("value", "manual");
    fireEvent.change(screen.getByLabelText("연결 모드"), { target: { value: "local-attach" } });
    expect(screen.queryByRole("button", { name: "서버 프로필 목록 불러오기" })).toBeNull();
  });

  it("shows the previous remote address separately and requires entering the confirmed Gateway address", async () => {
    const saveConnection = vi.fn(async () => undefined);
    Object.defineProperty(window, "agentClient", { configurable: true, value: { saveConnection } });
    render(<SettingsModal settings={{ ...settings, connection: { ...settings.connection, mode: "remote", baseUrl: "https://old-api.example" } }}
      onClose={() => undefined} onSaved={async () => undefined} />);
    const address = screen.getByLabelText("Hermes 주소");
    expect(address).toHaveProperty("value", "");
    expect(address).toHaveProperty("required", true);
    expect(screen.getByText(/이전 원격 주소:/).textContent).toContain("https://old-api.example");
    fireEvent.click(screen.getByRole("button", { name: "저장하고 연결" }));
    expect(saveConnection).not.toHaveBeenCalled();
    fireEvent.change(address, { target: { value: "https://gateway.example" } });
    fireEvent.click(screen.getByRole("button", { name: "저장하고 연결" }));
    await waitFor(() => expect(saveConnection).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: "https://gateway.example" }), undefined));
  });
  it("wraps keyboard focus at the dialog boundaries without blocking inner tab stops", () => {
    render(<SettingsModal settings={settings} onClose={() => undefined} onSaved={async () => undefined} />);
    const first = screen.getByLabelText("Hermes 주소");
    const last = screen.getByRole("button", { name: "취소" });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: "Tab" });
    expect(document.activeElement).toBe(first);

    const inner = screen.getByRole("combobox", { name: "연결 모드" });
    inner.focus();
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    inner.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    fireEvent.change(inner, { target: { value: "remote" } });
    expect(document.activeElement).toBe(inner);
  });

  it("prevents duplicate submits until saving and its success callback finish", async () => {
    let finishSave!: () => void;
    let finishConnection!: () => void;
    const saveConnection = vi.fn(() => new Promise<void>((resolve) => { finishSave = resolve; }));
    const onSaved = vi.fn(() => new Promise<void>((resolve) => { finishConnection = resolve; }));
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { saveConnection },
    });
    render(<SettingsModal settings={settings} onClose={() => undefined} onSaved={onSaved} />);
    const form = screen.getByRole("dialog", { name: "연결 설정" });
    const submit = screen.getByRole("button", { name: "저장하고 연결" });

    fireEvent.click(submit);
    fireEvent.click(submit);
    fireEvent.submit(form);
    expect(saveConnection).toHaveBeenCalledOnce();
    expect(submit).toHaveProperty("disabled", true);
    expect(onSaved).not.toHaveBeenCalled();

    finishSave();
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    fireEvent.submit(form);
    expect(saveConnection).toHaveBeenCalledOnce();
    expect(submit).toHaveProperty("disabled", true);

    finishConnection();
    await waitFor(() => expect(submit).toHaveProperty("disabled", false));
    expect(screen.getByRole("button", { name: "저장하고 연결" })).toBe(submit);
  });

  it("keeps post-save connection failures in the existing diagnostic path", async () => {
    const saveConnection = vi.fn(async () => undefined);
    const reason = "실행 중에는 활성 프로필을 바꿀 수 없어.";
    const logError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { saveConnection },
    });
    const onSaved = vi.fn(async () => {
      unmount();
      throw new Error(reason);
    });
    const { unmount } = render(
      <SettingsModal settings={settings} onClose={() => undefined} onSaved={onSaved} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "저장하고 연결" }));

    await waitFor(() => expect(logError).toHaveBeenCalledWith(reason));
    expect(saveConnection).toHaveBeenCalledOnce();
    expect(onSaved).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows a save failure, preserves edits, and clears the error when retrying", async () => {
    const reason = "실행 중에는 연결 프로필이나 모델을 바꿀 수 없어.";
    let finishRetry!: () => void;
    const saveConnection = vi.fn()
      .mockRejectedValueOnce(new Error(reason))
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finishRetry = resolve; }));
    const onSaved = vi.fn(async () => undefined);
    const onClose = vi.fn();
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { saveConnection },
    });
    render(<SettingsModal settings={settings} onClose={onClose} onSaved={onSaved} />);
    const address = screen.getByLabelText("Hermes 주소");
    fireEvent.change(address, { target: { value: "http://127.0.0.1:9234" } });
    fireEvent.change(screen.getByRole("combobox", { name: "창 닫기" }), {
      target: { value: "quit" },
    });
    fireEvent.click(screen.getByRole("button", { name: "저장하고 연결" }));

    expect((await screen.findByRole("alert")).textContent).toContain(reason);
    expect(screen.getByRole("button", { name: "저장하고 연결" })).toHaveProperty("disabled", false);
    expect(screen.getByRole("dialog", { name: "연결 설정" })).toBeTruthy();
    expect(address).toHaveProperty("value", "http://127.0.0.1:9234");
    expect(screen.getByRole("combobox", { name: "창 닫기" })).toHaveProperty("value", "quit");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "저장하고 연결" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(saveConnection).toHaveBeenNthCalledWith(2,
      expect.objectContaining({ baseUrl: "http://127.0.0.1:9234", closeBehavior: "quit" }),
      undefined,
    );
    finishRetry();
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  });

  it("does not ask for an API key in local profile mode", () => {
    render(
      <SettingsModal
        settings={settings}
        connection={{ state: "disconnected" }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.queryByLabelText(/API key/)).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("선택된 Hermes profile");
  });

  it("saves local mode without sending a key", async () => {
    const saveConnection = vi.fn(async () => undefined);
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { saveConnection },
    });
    render(
      <SettingsModal
        settings={settings}
        connection={{ state: "disconnected" }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "저장하고 연결" }));

    await waitFor(() => expect(saveConnection).toHaveBeenCalledOnce());
    expect(saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "local-attach", closeBehavior: "tray" }),
      undefined,
    );
  });

  it("explains the active-run close policy and saves full quit", async () => {
    const saveConnection = vi.fn(async () => undefined);
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { saveConnection },
    });
    render(
      <SettingsModal
        settings={settings}
        connection={{ state: "disconnected" }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.getByText(/확인 없이 창만 숨겨요/)).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "창 닫기" }), {
      target: { value: "quit" },
    });
    expect(screen.getByText(/실행 중인 작업이 있으면 종료 전에 확인해요/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "저장하고 연결" }));
    await waitFor(() => expect(saveConnection).toHaveBeenCalledOnce());
    expect(saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({ closeBehavior: "quit" }),
      undefined,
    );
  });

  it("uses server login instead of an API key in remote mode", () => {
    render(
      <SettingsModal
        settings={{ ...settings, connection: { ...settings.connection, mode: "remote" } }}
        connection={{ state: "disconnected" }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.queryByLabelText(/API key/)).toBeNull();
    expect(screen.getByText(/실행 중인 Hermes 서버 주소/).textContent).toContain("서버 로그인 창");
  });

  it("shows catalog rows when model_options is enabled", () => {
    const connection: ConnectionSummary = {
      state: "connected",
      capabilities: { features: { model_options: true } },
      modelOptions: {
        models: [
          { id: "gpt-4.1", provider: "openai" },
          { id: "claude-sonnet-4", provider: "anthropic" },
        ],
      },
    };

    render(
      <SettingsModal
        settings={settings}
        connection={connection}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.getByRole("region", { name: "모델 목록" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "실행 모델" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "gpt-4.1 (openai)" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "claude-sonnet-4 (anthropic)" })).toBeTruthy();
  });

  it("shows the server session model instead of an old local preference", () => {
    render(
      <SettingsModal
        settings={{ ...settings, preferredRunModel: "old-model", preferredRunProvider: "openai" }}
        connection={{
          state: "connected",
          capabilities: { features: { model_options: true } },
          model: "gpt-4.1",
          modelOptions: { model: "gpt-4.1", provider: "openai", models: [{ id: "gpt-4.1", provider: "openai" }] },
        }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.getByLabelText("실행 모델")).toHaveProperty("value", "openai::gpt-4.1");
  });

  it("hides the catalog when the capability is missing", () => {
    render(
      <SettingsModal
        settings={settings}
        connection={{ state: "connected" }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.queryByRole("region", { name: "모델 목록" })).toBeNull();
    expect(screen.queryByText("gpt-4.1")).toBeNull();
  });

  it("explains session scope and preserves old lock settings without exposing the HTTP control", () => {
    render(
      <SettingsModal
        settings={{ ...settings, lockCurrentSessionModel: true }}
        connection={{
          state: "connected",
          capabilities: { features: { model_options: true, session_model_lock: true } },
          modelOptions: { models: [{ id: "gpt-4.1", provider: "openai" }] },
        }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.queryByRole("checkbox", { name: "현재 세션에 모델 고정" })).toBeNull();
    expect(screen.getByText(/모델 선택은 현재 세션에 바로 적용돼요/)).toBeTruthy();
  });

  it("hides session lock when the capability is missing", () => {
    render(
      <SettingsModal
        settings={settings}
        connection={{
          state: "connected",
          capabilities: { features: { model_options: true } },
          modelOptions: { models: [{ id: "gpt-4.1", provider: "openai" }] },
        }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.queryByRole("checkbox", { name: "현재 세션에 모델 고정" })).toBeNull();
  });
});

describe("SettingsModal profile skills", () => {
  const skill = { name: "web-search", description: "검색 스킬", enabled: true, category: "research", provenance: "hub" };
  const remote = { ...settings, connection: { ...settings.connection, mode: "remote" as const, transport: "gateway" as const, routing: "pinned" as const, profileId: "current" } };
  const connection = { state: "connected", baseUrl: settings.connection.baseUrl, profileId: "current" } as ConnectionSummary;

  it("loads skills explicitly and clears them when the draft profile or server changes", async () => {
    const getProfileSkills = vi.fn().mockResolvedValue({ skills: [skill], skipped: 1 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfileSkills } });
    render(<SettingsModal settings={remote} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    expect(getProfileSkills).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "스킬 설정 불러오기" }));
    await screen.findByText("web-search · 켜짐");
    expect(screen.getByText("research · 허브 설치")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "스킬 설정" })).getByText(/켜짐·꺼짐은 Gateway가 보고한 값이며, 에이전트가 실제로 사용하는 상태와 다를 수 있어요\./)).toBeTruthy();
    expect(screen.getByText(/스킬 1개 · 켜짐 1개 · 이름·상태를 읽지 못한 항목 1개는 건너뛰었어\./)).toBeTruthy();
    expect(getProfileSkills).toHaveBeenCalledWith(connection);
    fireEvent.change(screen.getByLabelText(/고정 profile ID/), { target: { value: "other" } });
    expect(screen.queryByText("web-search · 켜짐")).toBeNull();
    expect(screen.queryByRole("button", { name: "스킬 설정 불러오기" })).toBeNull();
    fireEvent.change(screen.getByLabelText(/고정 profile ID/), { target: { value: "current" } });
    expect(screen.queryByText("web-search · 켜짐")).toBeNull();
    fireEvent.change(screen.getByLabelText("Hermes 주소"), { target: { value: "https://other.example" } });
    expect(screen.queryByRole("button", { name: "스킬 설정 불러오기" })).toBeNull();
  });

  it("toggles one skill, prevents duplicate clicks, and reloads the same profile before confirming", async () => {
    const getProfileSkills = vi.fn().mockResolvedValueOnce({ skills: [skill], skipped: 0 })
      .mockResolvedValueOnce({ skills: [{ ...skill, enabled: false }], skipped: 0 });
    let finish!: (value: unknown) => void;
    const setProfileSkillEnabled = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfileSkills, setProfileSkillEnabled } });
    render(<SettingsModal settings={remote} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "스킬 설정 불러오기" }));
    await screen.findByText("web-search · 켜짐");

    const toggle = screen.getByRole("checkbox", { name: "web-search 스킬 사용" });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(setProfileSkillEnabled).toHaveBeenCalledOnce();
    expect(toggle).toHaveProperty("disabled", true);
    finish({ ok: true, name: "web-search", enabled: false });

    await waitFor(() => expect(getProfileSkills).toHaveBeenCalledTimes(2));
    await screen.findByText(/스킬 끄기 요청이 저장됐고 같은 프로필을 다시 조회했어\. 표시된 상태는 Gateway가 보고한 값이야\. 에이전트의 실제 적용 여부는 확인하지 않았어\./);
    expect(toggle).toHaveProperty("checked", false);
    expect(setProfileSkillEnabled).toHaveBeenCalledWith("web-search", false, connection);
  });

  it("keeps the server-confirmed state visible after a failed toggle and retries through reload", async () => {
    const getProfileSkills = vi.fn().mockResolvedValue({ skills: [skill], skipped: 0 });
    const setProfileSkillEnabled = vi.fn().mockRejectedValue(new Error("변경할 권한이 없어"));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfileSkills, setProfileSkillEnabled } });
    render(<SettingsModal settings={settings} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "스킬 설정 불러오기" }));
    await screen.findByRole("checkbox", { name: "web-search 스킬 사용" });
    fireEvent.click(screen.getByRole("checkbox", { name: "web-search 스킬 사용" }));
    expect((await screen.findByRole("alert")).textContent).toContain("변경할 권한이 없어");
    expect(screen.getByRole("checkbox", { name: "web-search 스킬 사용" })).toHaveProperty("checked", true);
    expect(getProfileSkills).toHaveBeenCalledTimes(2);
  });

  it("discards a late skill response after reconnecting and supports retry after error or empty results", async () => {
    let finish!: (value: unknown) => void;
    const getProfileSkills = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockRejectedValueOnce(new Error("스킬 설정 조회 실패")).mockResolvedValueOnce({ skills: [], skipped: 2 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfileSkills } });
    const props = { settings, onClose: () => undefined, onSaved: async () => undefined };
    const { rerender } = render(<SettingsModal {...props} connection={connection} />);
    fireEvent.click(screen.getByRole("button", { name: "스킬 설정 불러오기" }));
    expect(screen.getByRole("button", { name: "스킬 설정 불러오는 중…" })).toHaveProperty("disabled", true);
    rerender(<SettingsModal {...props} connection={{ ...connection, state: "disconnected" }} />);
    finish({ skills: [{ name: "stale-skill", description: "", enabled: true }], skipped: 0 });
    rerender(<SettingsModal {...props} connection={{ ...connection, baseUrl: "http://127.0.0.1:33333" }} />);
    expect(screen.queryByText(/stale-skill/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "스킬 설정 불러오기" }));
    expect((await screen.findByRole("alert")).textContent).toContain("스킬 설정 조회 실패");
    fireEvent.click(screen.getByRole("button", { name: "스킬 설정 불러오기" }));
    await screen.findByText("표시할 수 있는 스킬이 없어. 이름·상태를 읽지 못한 항목 2개는 건너뛰었어.");
    expect(screen.queryByText("서버가 반환한 스킬이 없어.")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("SettingsModal MCP servers", () => {
  const server = { name: "files", transport: "stdio", enabled: true, toolFilter: { include: ["read_file", "list_*"] } };
  const remote = { ...settings, connection: { ...settings.connection, mode: "remote" as const, transport: "gateway" as const, routing: "pinned" as const, profileId: "current" } };
  const connection = { state: "connected", baseUrl: settings.connection.baseUrl, profileId: "current" } as ConnectionSummary;

  it("loads MCP servers explicitly and clears them when the draft profile or server changes", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [server], skipped: 1 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers } });
    render(<SettingsModal settings={remote} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    expect(getMcpServers).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByText("files · 켜짐");
    expect(within(screen.getByRole("region", { name: "MCP 서버" })).getByText(/켜짐·꺼짐은 Gateway가 보고한 값이며, 에이전트가 실제로 사용하는 상태와 다를 수 있어요\./)).toBeTruthy();
    expect(screen.getByText("로컬 프로세스")).toBeTruthy();
    expect(screen.getByText('도구 이름 필터 · 지정한 이름·패턴 2개로 제한: "read_file", "list_*"')).toBeTruthy();
    expect(screen.getByText(/MCP 서버 1개 · 켜짐 1개 · 이름·상태를 읽지 못한 항목 1개는 건너뛰었어\./)).toBeTruthy();
    expect(getMcpServers).toHaveBeenCalledWith(connection);
    fireEvent.change(screen.getByLabelText(/고정 profile ID/), { target: { value: "other" } });
    expect(screen.queryByText("files · 켜짐")).toBeNull();
    expect(screen.queryByRole("button", { name: "MCP 서버 불러오기" })).toBeNull();
    fireEvent.change(screen.getByLabelText(/고정 profile ID/), { target: { value: "current" } });
    expect(screen.queryByText("files · 켜짐")).toBeNull();
    fireEvent.change(screen.getByLabelText("Hermes 주소"), { target: { value: "https://other.example" } });
    expect(screen.queryByRole("button", { name: "MCP 서버 불러오기" })).toBeNull();
  });

  it("toggles one server, prevents duplicate clicks, and reloads the same profile before confirming", async () => {
    const getMcpServers = vi.fn().mockResolvedValueOnce({ servers: [server], skipped: 0 })
      .mockResolvedValueOnce({ servers: [{ ...server, enabled: false }], skipped: 0 });
    let finish!: (value: unknown) => void;
    const setMcpServerEnabled = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, setMcpServerEnabled } });
    render(<SettingsModal settings={remote} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByText("files · 켜짐");

    const toggle = screen.getByRole("checkbox", { name: "files MCP 서버 사용" });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(setMcpServerEnabled).toHaveBeenCalledOnce();
    expect(toggle).toHaveProperty("disabled", true);
    finish({ ok: true, name: "files", enabled: false });

    await waitFor(() => expect(getMcpServers).toHaveBeenCalledTimes(2));
    await screen.findByText(/MCP 서버 끄기 요청이 저장됐고 같은 프로필을 다시 조회했어\. 표시된 상태는 Gateway가 보고한 값이야\. 에이전트의 실제 적용 여부는 확인하지 않았어\./);
    expect(toggle).toHaveProperty("checked", false);
    expect(setMcpServerEnabled).toHaveBeenCalledWith("files", false, connection);
  });

  it("keeps the server-confirmed state visible after a failed toggle and retries through reload", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [server], skipped: 0 });
    const setMcpServerEnabled = vi.fn().mockRejectedValue(new Error("변경할 권한이 없어"));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, setMcpServerEnabled } });
    render(<SettingsModal settings={settings} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByRole("checkbox", { name: "files MCP 서버 사용" });
    fireEvent.click(screen.getByRole("checkbox", { name: "files MCP 서버 사용" }));
    expect((await screen.findByRole("alert")).textContent).toContain("변경할 권한이 없어");
    expect(screen.getByRole("checkbox", { name: "files MCP 서버 사용" })).toHaveProperty("checked", true);
    expect(getMcpServers).toHaveBeenCalledTimes(2);
  });

  it("discards a late response after reconnecting and distinguishes empty from skipped-only results", async () => {
    let finish!: (value: unknown) => void;
    const getMcpServers = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockRejectedValueOnce(new Error("MCP 서버 조회 실패"))
      .mockResolvedValueOnce({ servers: [], skipped: 0 })
      .mockResolvedValueOnce({ servers: [], skipped: 2 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers } });
    const props = { settings, onClose: () => undefined, onSaved: async () => undefined };
    const { rerender } = render(<SettingsModal {...props} connection={connection} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    expect(screen.getByRole("button", { name: "MCP 서버 불러오는 중…" })).toHaveProperty("disabled", true);
    rerender(<SettingsModal {...props} connection={{ ...connection, state: "disconnected" }} />);
    finish({ servers: [{ name: "stale-server", transport: "http", enabled: true }], skipped: 0 });
    rerender(<SettingsModal {...props} connection={{ ...connection, baseUrl: "http://127.0.0.1:33333" }} />);
    expect(screen.queryByText(/stale-server/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    expect((await screen.findByRole("alert")).textContent).toContain("MCP 서버 조회 실패");
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByText("등록된 MCP 서버가 없어.");
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByText("표시할 수 있는 MCP 서버가 없어. 이름·상태를 읽지 못한 항목 2개는 건너뛰었어.");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("SettingsModal MCP tool filter", () => {
  const connection = { state: "connected", baseUrl: settings.connection.baseUrl, profileId: "current" } as ConnectionSummary;

  it("states the actual filter mode instead of claiming every tool is used", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [
      { name: "guarded", transport: "http", enabled: true, auth: "oauth", toolFilter: { exclude: ["delete_*"] } },
      { name: "open", transport: "http", enabled: true },
    ], skipped: 0 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers } });
    render(<SettingsModal settings={settings} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByText("guarded · 켜짐");
    expect(screen.getByText('도구 이름 필터 · 제외한 이름·패턴 1개: "delete_*"')).toBeTruthy();
    expect(screen.getByText("HTTP · 인증 oauth")).toBeTruthy();
    expect(screen.getAllByText("도구 이름 필터가 없어.")).toHaveLength(1);
  });
});

describe("SettingsModal MCP filter label edge cases", () => {
  const connection = { state: "connected", baseUrl: settings.connection.baseUrl, profileId: "current" } as ConnectionSummary;

  it("keeps an empty pattern visible, says exclude is ignored, and warns about coerced entries", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [
      { name: "blank", transport: "http", enabled: true, toolFilter: { include: [""] } },
      { name: "both", transport: "http", enabled: true, toolFilter: { include: ["read_*"], exclude: ["delete_all"] } },
      { name: "typed", transport: "http", enabled: true, toolFilter: { include: ["null"], coerced: true } },
      { name: "blocking", transport: "http", enabled: true, toolFilter: { include: ["123"], coerced: true } },
    ], skipped: 0 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers } });
    render(<SettingsModal settings={settings} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByText("blank · 켜짐");
    expect(screen.getByText('도구 이름 필터 · 지정한 이름·패턴 1개로 제한: ""')).toBeTruthy();
    expect(screen.getByText('도구 이름 필터 · 지정한 이름·패턴 1개로 제한: "read_*" · exclude는 include가 있어 서버가 무시해')).toBeTruthy();
    expect(screen.getByText(/"null" · 문자열이 아닌 항목은 앱이 텍스트로 바꿔 보여줘\. 서버 표기와 다를 수 있어/)).toBeTruthy();
    expect(screen.getByText('도구 이름 필터 · 지정한 이름·패턴 1개로 제한: "123" · 문자열이 아닌 항목은 앱이 텍스트로 바꿔 보여줘. 서버 표기와 다를 수 있어')).toBeTruthy();
    expect(screen.queryByText("도구 이름 필터가 없어.")).toBeNull();
  });
});

describe("SettingsModal MCP connection test", () => {
  const server = { name: "files", transport: "stdio", enabled: true };
  const connection = { state: "connected", baseUrl: settings.connection.baseUrl, profileId: "current" } as ConnectionSummary;

  it("probes on explicit click, disables MCP actions, and clears results on reload", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [server], skipped: 0 });
    let finish!: (value: unknown) => void;
    const testMcpServer = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, testMcpServer } });
    render(<SettingsModal settings={settings} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByText("files · 켜짐");
    expect(testMcpServer).not.toHaveBeenCalled();

    const button = screen.getByRole("button", { name: "연결 테스트" });
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "연결 테스트 중… 최대 1분" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "MCP 서버 불러오기" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("checkbox", { name: "files MCP 서버 사용" })).toHaveProperty("disabled", true);
    expect(testMcpServer).toHaveBeenCalledOnce();
    expect(testMcpServer).toHaveBeenCalledWith("files", connection);
    finish({ ok: true, tools: [{ name: "read_file", description: "읽기" }], prompts: 2, resources: 0 });

    await screen.findByText(/테스트에서 이름을 확인한 도구 항목 1개 · 프롬프트 2개\. read_file/);
    expect(screen.getByText(/도구 이름 필터 적용 전 응답/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "연결 테스트" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByText("files · 켜짐");
    expect(screen.queryByText(/테스트에서 이름을 확인한 도구 항목/)).toBeNull();
  });

  it("shows a fixed message on server-side failure and never renders server text", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [server], skipped: 0 });
    const testMcpServer = vi.fn().mockResolvedValue({ ok: false, tools: [], prompts: 0, resources: 0 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, testMcpServer } });
    render(<SettingsModal settings={settings} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByRole("button", { name: "연결 테스트" });
    fireEvent.click(screen.getByRole("button", { name: "연결 테스트" }));
    expect((await screen.findByRole("alert")).textContent).toContain("성공으로 확인되지 않았어");
    expect(document.body.textContent).not.toContain("로그");
    expect(document.body.textContent).not.toContain("npx");
  });

  it("surfaces an IPC rejection without wedging the button", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [server], skipped: 0 });
    const testMcpServer = vi.fn().mockRejectedValue(new Error("연결 테스트를 할 권한이 없어."));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, testMcpServer } });
    render(<SettingsModal settings={settings} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByRole("button", { name: "연결 테스트" });
    fireEvent.click(screen.getByRole("button", { name: "연결 테스트" }));
    expect((await screen.findByRole("alert")).textContent).toContain("권한이 없어");
    expect(screen.getByRole("button", { name: "연결 테스트" })).toHaveProperty("disabled", false);
  });

  it("bounds reported names and invalidates the probe when toggling", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [server], skipped: 0 });
    const testMcpServer = vi.fn().mockResolvedValue({ ok: true,
      tools: Array.from({ length: 22 }, (_, index) => ({ name: `tool_${index}` })), prompts: 0, resources: 0 });
    let finish!: (value: unknown) => void;
    const setMcpServerEnabled = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, testMcpServer, setMcpServerEnabled } });
    render(<SettingsModal settings={settings} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    fireEvent.click(await screen.findByRole("button", { name: "연결 테스트" }));
    await screen.findByText(/나머지 2개 생략/);
    expect(document.body.textContent).not.toContain("tool_20");
    fireEvent.click(screen.getByRole("checkbox", { name: "files MCP 서버 사용" }));
    expect(screen.queryByText(/테스트에서 이름을 확인한 도구 항목/)).toBeNull();
    finish({ ok: true, name: "files", enabled: false });
    await waitFor(() => expect(getMcpServers).toHaveBeenCalledTimes(2));
  });

  it("mentions possible OAuth authentication without claiming a connection failure", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [{ ...server, auth: "oauth" }], skipped: 0 });
    const testMcpServer = vi.fn().mockResolvedValue({ ok: false, tools: [], prompts: 0, resources: 0 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, testMcpServer } });
    render(<SettingsModal settings={settings} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    fireEvent.click(await screen.findByRole("button", { name: "연결 테스트" }));
    expect((await screen.findByRole("alert")).textContent).toContain("OAuth 인증이 필요하거나 만료됐을 수 있어");
    expect(document.body.textContent).not.toContain("붙지 못했어");
  });

  it("shows no unrequested probe for server names inherited from Object.prototype", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers:
      ["constructor", "toString", "__proto__"].map((name) => ({ ...server, name })), skipped: 0 });
    const testMcpServer = vi.fn().mockResolvedValue({ ok: true, tools: [], prompts: 0, resources: 0 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, testMcpServer } });
    render(<SettingsModal settings={settings} connection={connection} onClose={() => undefined} onSaved={async () => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByText("__proto__ · 켜짐");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(testMcpServer).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button", { name: "연결 테스트" })[2]);
    await screen.findByText(/테스트에서 이름을 확인한 도구 항목 0개/);
    expect(testMcpServer).toHaveBeenCalledWith("__proto__", connection);
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByText("__proto__ · 켜짐");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/테스트에서 이름을 확인한 도구 항목/)).toBeNull();
  });
});
