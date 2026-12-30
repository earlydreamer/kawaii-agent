/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

describe("SettingsModal", () => {

  it("shows the previous remote address separately and requires entering the confirmed Gateway address", async () => {
    const saveConnection = vi.fn(async () => undefined);
    Object.defineProperty(window, "agentClient", { configurable: true, value: { saveConnection, listAvatarPacks: async () => ({ packs: [], directory: "avatars" }) } });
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
    const last = screen.getByRole("button", { name: "닫기" });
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
      value: { saveConnection, listAvatarPacks: async () => ({ packs: [], directory: "avatars" }) },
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
      value: { saveConnection, listAvatarPacks: async () => ({ packs: [], directory: "avatars" }) },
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
      value: { saveConnection, listAvatarPacks: async () => ({ packs: [], directory: "avatars" }) },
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
      value: { saveConnection, listAvatarPacks: async () => ({ packs: [], directory: "avatars" }) },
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
      value: { saveConnection, listAvatarPacks: async () => ({ packs: [], directory: "avatars" }) },
    });
    render(
      <SettingsModal
        settings={settings}
        connection={{ state: "disconnected" }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.getByText(/확인 없이 창만 숨겨/)).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "창 닫기" }), {
      target: { value: "quit" },
    });
    expect(screen.getByText(/실행 중인 작업이 있으면 종료 전에 확인해/)).toBeTruthy();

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

  it("moved session model selection out to the composer chip", () => {
    render(
      <SettingsModal
        settings={{ ...settings, preferredRunModel: "old-model", preferredRunProvider: "openai" }}
        connection={{
          state: "connected",
          capabilities: { features: { model_options: true, session_model_lock: true } },
          model: "gpt-4.1",
          modelOptions: { model: "gpt-4.1", provider: "openai", models: [{ id: "gpt-4.1", provider: "openai" }] },
        }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.queryByRole("region", { name: "모델 목록" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "실행 모델" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "현재 세션에 모델 고정" })).toBeNull();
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

  it("moved management panels out and links to the management window", () => {
    const showManagementWindow = vi.fn();
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { showManagementWindow },
    });
    render(
      <SettingsModal
        settings={settings}
        connection={{ state: "connected", baseUrl: settings.connection.baseUrl, profileId: "current" }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.queryByRole("button", { name: "도구 구성 불러오기" })).toBeNull();
    expect(screen.queryByRole("button", { name: "스킬 설정 불러오기" })).toBeNull();
    expect(screen.queryByRole("button", { name: "MCP 서버 불러오기" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "관리 창 열기" }));
    expect(showManagementWindow).toHaveBeenCalledOnce();
  });

  it("lists avatar packs, persists selection immediately and keeps a missing pack visible", async () => {
    const listAvatarPacks = vi.fn(async () => ({
      directory: "C:/userData/avatars",
      selected: "gone",
      packs: [
        { name: "good", displayName: "좋은 팩", valid: true },
        { name: "bad", displayName: "bad", valid: false, error: "avatar.json이 올바르지 않아." },
      ],
    }));
    const selectAvatarPack = vi.fn(async () => settings);
    Object.defineProperty(window, "agentClient", { configurable: true, value: { listAvatarPacks, selectAvatarPack } });
    render(<SettingsModal settings={{ ...settings, avatarPack: "gone" }} onClose={() => undefined} onSaved={async () => undefined} />);
    const select = await screen.findByRole("combobox", { name: "캐릭터 팩" });
    expect(select).toHaveProperty("value", "gone");
    const options = [...select.querySelectorAll("option")].map((option) => option.textContent);
    expect(options).toEqual(["기본 캐릭터 (Keshin2D)", "기존 2D 아바타 (폴백)", "좋은 팩", "bad (오류)", "gone (없어짐)"]);
    expect(select.querySelector('option[value="bad"]')).toHaveProperty("disabled", true);

    fireEvent.change(select, { target: { value: "builtin:classic-2d" } });
    await waitFor(() => expect(selectAvatarPack).toHaveBeenCalledWith("builtin:classic-2d"));

    fireEvent.change(select, { target: { value: "good" } });
    await waitFor(() => expect(selectAvatarPack).toHaveBeenCalledWith("good"));

    // 선택 저장이 실패하면 이전 값으로 되돌리고 오류를 표시한다.
    selectAvatarPack.mockRejectedValueOnce(new Error("레이어 파일이 없거나 읽을 수 없어"));
    fireEvent.change(select, { target: { value: "" } });
    await screen.findByRole("alert");
    expect(select).toHaveProperty("value", "gone");
  });

  it("does not mark builtin:classic-2d as missing", async () => {
    const listAvatarPacks = vi.fn(async () => ({
      directory: "C:/userData/avatars",
      selected: "builtin:classic-2d",
      packs: [],
    }));
    const selectAvatarPack = vi.fn(async () => settings);
    Object.defineProperty(window, "agentClient", { configurable: true, value: { listAvatarPacks, selectAvatarPack } });
    render(<SettingsModal settings={{ ...settings, avatarPack: "builtin:classic-2d" }} onClose={() => undefined} onSaved={async () => undefined} />);
    const select = await screen.findByRole("combobox", { name: "캐릭터 팩" });
    expect(select).toHaveProperty("value", "builtin:classic-2d");
    const options = [...select.querySelectorAll("option")].map((option) => option.textContent);
    expect(options).toEqual(["기본 캐릭터 (Keshin2D)", "기존 2D 아바타 (폴백)"]);
  });

  it("hides tailnet discovery in local mode and fills remote URL without auto-saving", async () => {
    const saveConnection = vi.fn(async () => undefined);
    const discoverTailnetServers = vi.fn(async () => ({
      status: "ok" as const,
      backendState: "Running",
      magicDnsEnabled: true,
      scannedPeers: 2,
      servers: [
        {
          baseUrl: "https://nas.example.ts.net",
          hostName: "nas",
          dnsName: "nas.example.ts.net",
          scheme: "https" as const,
          version: "1.1.2",
          authRequired: true,
          gatewayRunning: true,
        },
      ],
    }));
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: {
        saveConnection,
        discoverTailnetServers,
        listAvatarPacks: async () => ({ packs: [], directory: "avatars" }),
      },
    });
    render(
      <SettingsModal
        settings={settings}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.queryByRole("region", { name: "Tailnet 서버 자동 감지" })).toBeNull();
    expect(discoverTailnetServers).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("combobox", { name: "연결 모드" }), { target: { value: "remote" } });
    fireEvent.click(screen.getByRole("button", { name: "Tailnet에서 찾기" }));

    const item = await screen.findByRole("button", { name: /nas.*https:\/\/nas\.example\.ts\.net/ });
    expect(discoverTailnetServers).toHaveBeenCalledWith({ extraPorts: [] });
    expect(saveConnection).not.toHaveBeenCalled();

    fireEvent.click(item);
    expect(screen.getByLabelText("Hermes 주소")).toHaveProperty("value", "https://nas.example.ts.net");
    expect(item.getAttribute("aria-pressed")).toBe("true");
    expect(saveConnection).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "저장하고 연결" }));
    await waitFor(() => expect(saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: "https://nas.example.ts.net", mode: "remote" }),
      undefined,
    ));
  });

  it("validates extra ports, scans on Enter instead of submitting, and passes ports to IPC", async () => {
    const saveConnection = vi.fn(async () => undefined);
    const discoverTailnetServers = vi.fn(async () => ({
      status: "ok" as const,
      backendState: "Running",
      magicDnsEnabled: true,
      scannedPeers: 1,
      servers: [],
    }));
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: {
        saveConnection,
        discoverTailnetServers,
        listAvatarPacks: async () => ({ packs: [], directory: "avatars" }),
      },
    });
    render(
      <SettingsModal
        settings={{ ...settings, connection: { ...settings.connection, mode: "remote" } }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    const extraPorts = screen.getByLabelText("추가 포트 (선택)");
    fireEvent.change(extraPorts, { target: { value: "99999" } });
    fireEvent.click(screen.getByRole("button", { name: "Tailnet에서 찾기" }));
    expect((await screen.findByRole("alert")).textContent).toContain("1~65535");
    expect(discoverTailnetServers).not.toHaveBeenCalled();

    fireEvent.change(extraPorts, { target: { value: "8443, 10000" } });
    fireEvent.keyDown(extraPorts, { key: "Enter" });
    await waitFor(() => expect(discoverTailnetServers).toHaveBeenCalledWith({ extraPorts: [8443, 10000] }));
    expect(saveConnection).not.toHaveBeenCalled();
    expect(await screen.findByText(/온라인 Tailnet 기기 1대를 확인했지만/)).toBeTruthy();
  });

  it("shows status guidance for not-installed and not-running Tailscale states", async () => {
    const discoverTailnetServers = vi.fn()
      .mockResolvedValueOnce({ status: "not-installed", scannedPeers: 0, servers: [] })
      .mockResolvedValueOnce({ status: "not-running", backendState: "Stopped", scannedPeers: 0, servers: [] });
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: {
        discoverTailnetServers,
        listAvatarPacks: async () => ({ packs: [], directory: "avatars" }),
      },
    });
    render(
      <SettingsModal
        settings={{ ...settings, connection: { ...settings.connection, mode: "remote" } }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Tailnet에서 찾기" }));
    expect(await screen.findByText(/Tailscale이 설치되어 있지 않거나/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Tailnet에서 찾기" }));
    expect(await screen.findByText(/Tailscale에 연결되어 있지 않아요 \(Stopped\)/)).toBeTruthy();
  });

  it("ignores stale tailnet discovery responses after switching back to local or rescanning", async () => {
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    let resolveThird!: (value: unknown) => void;
    const discoverTailnetServers = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveThird = resolve; }));
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: {
        discoverTailnetServers,
        listAvatarPacks: async () => ({ packs: [], directory: "avatars" }),
      },
    });
    render(
      <SettingsModal
        settings={{ ...settings, connection: { ...settings.connection, mode: "remote" } }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    const modeSelect = screen.getByRole("combobox", { name: "연결 모드" });
    fireEvent.click(screen.getByRole("button", { name: "Tailnet에서 찾기" }));
    fireEvent.change(modeSelect, { target: { value: "local-attach" } });
    resolveFirst({
      status: "ok",
      scannedPeers: 1,
      servers: [{ baseUrl: "https://stale.example.ts.net", hostName: "stale", scheme: "https", authRequired: true }],
    });
    await Promise.resolve();
    fireEvent.change(modeSelect, { target: { value: "remote" } });
    expect(screen.queryByText(/stale\.example\.ts\.net/)).toBeNull();

    // Start a second scan, cancel it via mode toggle, then start a third scan before the second resolves.
    fireEvent.click(screen.getByRole("button", { name: "Tailnet에서 찾기" }));
    fireEvent.change(modeSelect, { target: { value: "local-attach" } });
    fireEvent.change(modeSelect, { target: { value: "remote" } });
    fireEvent.click(screen.getByRole("button", { name: "Tailnet에서 찾기" }));
    resolveSecond({
      status: "ok",
      scannedPeers: 1,
      servers: [{ baseUrl: "https://old.example.ts.net", hostName: "old", scheme: "https", authRequired: true }],
    });
    await Promise.resolve();
    expect(screen.queryByText(/old\.example\.ts\.net/)).toBeNull();

    resolveThird({
      status: "ok",
      scannedPeers: 1,
      servers: [{ baseUrl: "https://fresh.example.ts.net", hostName: "fresh", scheme: "https", authRequired: true }],
    });
    expect(await screen.findByText(/https:\/\/fresh\.example\.ts\.net/)).toBeTruthy();
  });
});
