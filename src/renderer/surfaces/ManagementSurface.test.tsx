/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectionSummary, StoredSettings } from "../../shared/protocol";
import { ManagementSurface } from "./ManagementSurface";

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

const connection = {
  state: "connected",
  baseUrl: settings.connection.baseUrl,
  profileId: "current",
} as ConnectionSummary;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "agentClient");
  window.localStorage.clear();
});

function selectArea(label: string) {
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "관리 메뉴" })).getByRole("button", { name: label }),
  );
}

describe("ManagementSurface window chrome", () => {
  it("shows the navigation with the selected area heading and asks the main process to close the window", () => {
    const closeCurrentWindow = vi.fn();
    const getProfiles = vi.fn().mockResolvedValue(["current"]);
    Object.defineProperty(window, "agentClient", { configurable: true, value: { closeCurrentWindow, getProfiles } });
    render(<ManagementSurface connection={connection} settings={settings} />);

    const nav = screen.getByRole("navigation", { name: "관리 메뉴" });
    expect(within(nav).getByRole("button", { name: "프로필" })).toHaveProperty("ariaCurrent", "true");
    expect(screen.getByRole("heading", { name: "프로필" })).toBeTruthy();
    fireEvent.click(within(nav).getByRole("button", { name: "닫기" }));
    expect(closeCurrentWindow).toHaveBeenCalledOnce();
  });

  it("switches the detail panel through the navigation and remembers the last area on remount", async () => {
    const getToolsets = vi.fn().mockResolvedValue([]);
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getToolsets } });
    const { unmount } = render(<ManagementSurface connection={connection} settings={settings} />);

    selectArea("도구");
    expect(screen.getByRole("heading", { name: "도구" })).toBeTruthy();
    await waitFor(() => expect(getToolsets).toHaveBeenCalledOnce());
    expect(screen.queryByLabelText("서버 프로필 선택")).toBeNull();

    selectArea("프로필 스킬");
    expect(screen.getByRole("heading", { name: "프로필 스킬" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Web 도구 묶음 사용" })).toBeNull();

    unmount();
    render(<ManagementSurface connection={connection} settings={settings} />);
    const nav = screen.getByRole("navigation", { name: "관리 메뉴" });
    expect(within(nav).getByRole("button", { name: "프로필 스킬" })).toHaveProperty("ariaCurrent", "true");
    expect(screen.getByRole("heading", { name: "프로필 스킬" })).toBeTruthy();
  });

  it("keeps a visited panel mounted so leaving and returning does not re-query or lose state", async () => {
    const row = { name: "web", label: "Web", description: "Search", enabled: true, configured: false, tools: ["web_search"], platform: "cli" };
    const getToolsets = vi.fn().mockResolvedValue([row]);
    const getProfiles = vi.fn().mockResolvedValue(["current"]);
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getToolsets, getProfiles } });
    render(<ManagementSurface connection={connection} settings={settings} />);

    selectArea("도구");
    await screen.findByText("Web · 설정 켜짐 · 설정 필요");
    expect(getToolsets).toHaveBeenCalledTimes(1);

    // 다른 영역으로 이동하면 패널은 숨겨지지만 언마운트되지 않는다.
    selectArea("프로필");
    const toolsetsDetail = screen.getByText("Web · 설정 켜짐 · 설정 필요").closest(".management-area-detail")!;
    expect(toolsetsDetail.hasAttribute("hidden")).toBe(true);
    expect(screen.queryByRole("checkbox", { name: "Web 도구 묶음 사용" })).toBeNull();

    // 돌아와도 같은 패널 상태가 유지되고 다시 조회하지 않는다.
    selectArea("도구");
    expect(screen.getByText("Web · 설정 켜짐 · 설정 필요")).toBeTruthy();
    expect(getToolsets).toHaveBeenCalledTimes(1);
  });

  it("auto-loads the selected area without calling mutations", async () => {
    const getEnvVars = vi.fn().mockResolvedValue([]);
    const revealEnvVar = vi.fn();
    const setEnvVar = vi.fn();
    const deleteEnvVar = vi.fn();
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getEnvVars, revealEnvVar, setEnvVar, deleteEnvVar },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);

    selectArea("키 · 환경 변수");
    await waitFor(() => expect(getEnvVars).toHaveBeenCalledTimes(1));
    expect(revealEnvVar).not.toHaveBeenCalled();
    expect(setEnvVar).not.toHaveBeenCalled();
    expect(deleteEnvVar).not.toHaveBeenCalled();
  });

  it("shows connection placeholders instead of panels while disconnected", () => {
    render(<ManagementSurface connection={{ state: "disconnected" } } settings={settings} />);

    expect(screen.getByText(/서버에 연결하면 프로필 목록을 불러올 수 있어/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "서버 프로필 목록 불러오기" })).toBeNull();

    selectArea("도구");
    expect(screen.getByText(/도구 구성은 서버에 연결한 뒤 조회할 수 있어/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "도구 구성 불러오기" })).toBeNull();

    selectArea("MCP 서버");
    expect(screen.getByText(/MCP 서버는 서버에 연결한 뒤 조회할 수 있어/)).toBeTruthy();
  });
});

describe("ManagementSurface profile", () => {
  it("lists server profiles on explicit click and applies the selection through save and connect", async () => {
    const getProfiles = vi.fn().mockResolvedValue(["current", "other"]);
    const saveConnection = vi.fn().mockResolvedValue(undefined);
    const connect = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getProfiles, saveConnection, connect },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);

    expect(getProfiles).toHaveBeenCalledTimes(1);
    fireEvent.change(await screen.findByLabelText("서버 프로필 선택"), { target: { value: "other" } });
    expect(getProfiles).toHaveBeenCalledWith(connection);
    expect(saveConnection).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "other 프로필로 전환" }));
    await waitFor(() => expect(saveConnection).toHaveBeenCalledWith(
      {
        baseUrl: settings.connection.baseUrl,
        mode: "local-attach",
        routing: "pinned",
        profileId: "other",
        closeBehavior: "tray",
      },
      undefined,
    ));
    expect(connect).toHaveBeenCalledOnce();
  });

  it("surfaces apply failures, keeps the pending selection, and supports retry", async () => {
    const getProfiles = vi.fn().mockResolvedValue(["current", "other"]);
    const saveConnection = vi.fn()
      .mockRejectedValueOnce(new Error("실행 중에는 프로필을 바꿀 수 없어."))
      .mockResolvedValueOnce(undefined);
    const connect = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getProfiles, saveConnection, connect },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    fireEvent.change(await screen.findByLabelText("서버 프로필 선택"), { target: { value: "other" } });
    fireEvent.click(screen.getByRole("button", { name: "other 프로필로 전환" }));

    expect((await screen.findByRole("alert")).textContent).toContain("프로필을 바꿀 수 없어");
    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "other 프로필로 전환" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "other 프로필로 전환" }));
    await waitFor(() => expect(connect).toHaveBeenCalledOnce());
  });

  it("clears the pending selection when the connection target changes", async () => {
    const getProfiles = vi.fn().mockResolvedValue(["current", "other"]);
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfiles } });
    const { rerender } = render(<ManagementSurface connection={connection} settings={settings} />);
    fireEvent.change(await screen.findByLabelText("서버 프로필 선택"), { target: { value: "other" } });
    expect(screen.getByRole("button", { name: "other 프로필로 전환" })).toBeTruthy();

    rerender(<ManagementSurface connection={{ ...connection, profileId: "other" }} settings={settings} />);
    expect(screen.queryByRole("button", { name: /프로필로 전환/ })).toBeNull();
  });

  it("disables profile switching while a run is active", async () => {
    const getProfiles = vi.fn().mockResolvedValue(["current", "other"]);
    const saveConnection = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfiles, saveConnection } });
    const { rerender } = render(<ManagementSurface connection={connection} settings={settings} />);
    fireEvent.change(await screen.findByLabelText("서버 프로필 선택"), { target: { value: "other" } });
    expect(screen.getByRole("button", { name: "other 프로필로 전환" })).toBeTruthy();

    rerender(<ManagementSurface connection={connection} settings={settings} busy />);
    expect(screen.getByText(/실행이 끝난 뒤 프로필을 바꿀 수 있어/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "other 프로필로 전환" })).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("서버 프로필 선택")).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "other 프로필로 전환" }));
    expect(saveConnection).not.toHaveBeenCalled();
  });

  it("creates a profile, refreshes the list and selects it without switching", async () => {
    const getProfiles = vi.fn().mockResolvedValue(["current", "other"]);
    const createProfile = vi.fn().mockResolvedValue({ ok: true, name: "new-prof", modelSet: false, mcpWritten: 0, skillsDisabled: 0, hubInstalls: [] });
    const saveConnection = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getProfiles, createProfile, saveConnection },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    await screen.findByLabelText("서버 프로필 선택");

    fireEvent.click(screen.getByRole("button", { name: "새 프로필 만들기" }));
    // 복제 시 자격증명 고지는 복제 원본을 골랐을 때만 나타난다 — 다른 카드의 .env 언급과 구분한다.
    expect(screen.queryByText(/복제하면/)).toBeNull();
    fireEvent.change(screen.getByLabelText("새 프로필 이름"), { target: { value: "new-prof" } });
    fireEvent.change(screen.getByLabelText("복제 원본 프로필"), { target: { value: "other" } });
    expect(screen.getByText(/복제하면/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "복제해서 만들기" }));

    await waitFor(() => expect(createProfile).toHaveBeenCalledWith("new-prof", { cloneFrom: "other" }, connection));
    expect(saveConnection).not.toHaveBeenCalled();
    await screen.findByText(/new-prof.*프로필을 만들었어/);
    expect(screen.getByRole("button", { name: "new-prof 프로필로 전환" })).toBeTruthy();
  });

  it("keeps the form input when profile creation fails", async () => {
    const getProfiles = vi.fn().mockResolvedValue(["current"]);
    const createProfile = vi.fn().mockRejectedValue(new Error("이름이 이미 있어"));
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getProfiles, createProfile },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    await screen.findByLabelText("서버 프로필 선택");

    fireEvent.click(screen.getByRole("button", { name: "새 프로필 만들기" }));
    fireEvent.change(screen.getByLabelText("새 프로필 이름"), { target: { value: "dup" } });
    fireEvent.change(screen.getByLabelText("새 프로필 설명"), { target: { value: "keep me" } });
    fireEvent.click(screen.getByRole("button", { name: "프로필 만들기" }));

    await screen.findByText("이름이 이미 있어");
    expect((screen.getByLabelText("새 프로필 이름") as HTMLInputElement).value).toBe("dup");
    expect((screen.getByLabelText("새 프로필 설명") as HTMLInputElement).value).toBe("keep me");
    expect(screen.queryByRole("button", { name: /프로필로 전환/ })).toBeNull();
  });

  it("guards default and the active profile, renames another and preserves the pending selection", async () => {
    const getProfiles = vi.fn().mockResolvedValue(["default", "current", "other"]);
    const renameProfile = vi.fn().mockResolvedValue({ ok: true, name: "renamed" });
    const deleteProfile = vi.fn();
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getProfiles, renameProfile, deleteProfile },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    await screen.findByLabelText("서버 프로필 선택");

    // default·연결 중 프로필엔 변경·삭제 버튼이 없고, other에만 있다
    expect(screen.getAllByRole("button", { name: "이름 변경" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "삭제" })).toHaveLength(1);
    expect(screen.getByText("· 기본")).toBeTruthy();
    expect(screen.getByText("· 연결 중")).toBeTruthy();

    // 대기 선택이 other일 때 이름 변경 → 새 이름으로 선택이 옮겨진다
    fireEvent.change(screen.getByLabelText("서버 프로필 선택"), { target: { value: "other" } });
    fireEvent.click(screen.getByRole("button", { name: "이름 변경" }));
    fireEvent.change(screen.getByLabelText("other 새 이름"), { target: { value: "renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "변경 확인" }));

    await waitFor(() => expect(renameProfile).toHaveBeenCalledWith("other", "renamed", connection));
    await screen.findByText(/renamed.*이름을 바꿨어/);
    expect(screen.getByRole("button", { name: "renamed 프로필로 전환" })).toBeTruthy();
  });

  it("requires confirmation before delete and clears a pending selection to the deleted profile", async () => {
    const getProfiles = vi.fn().mockResolvedValue(["current", "other"]);
    const deleteProfile = vi.fn().mockResolvedValue({ ok: true });
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getProfiles, deleteProfile },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    await screen.findByLabelText("서버 프로필 선택");
    fireEvent.change(screen.getByLabelText("서버 프로필 선택"), { target: { value: "other" } });
    expect(screen.getByRole("button", { name: "other 프로필로 전환" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    expect(screen.getByText(/영구 삭제돼요/)).toBeTruthy();
    expect(deleteProfile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "삭제 확인" }));
    await waitFor(() => expect(deleteProfile).toHaveBeenCalledWith("other", connection));
    await screen.findByText(/other.*영구 삭제했어/);
    expect(screen.queryByRole("button", { name: /프로필로 전환/ })).toBeNull();
  });

  it("keeps the rename draft when the server rejects it", async () => {
    const getProfiles = vi.fn().mockResolvedValue(["current", "other"]);
    const renameProfile = vi.fn().mockRejectedValue(new Error("이미 있는 이름이야"));
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getProfiles, renameProfile },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    await screen.findByLabelText("서버 프로필 선택");

    fireEvent.click(screen.getByRole("button", { name: "이름 변경" }));
    fireEvent.change(screen.getByLabelText("other 새 이름"), { target: { value: "taken" } });
    fireEvent.click(screen.getByRole("button", { name: "변경 확인" }));

    await screen.findByText("이미 있는 이름이야");
    expect((screen.getByLabelText("other 새 이름") as HTMLInputElement).value).toBe("taken");
  });
});

describe("ManagementSurface toolsets", () => {
  const row = { name: "web", label: "Web", description: "Search", enabled: true, configured: false, tools: ["web_search"], platform: "cli" };

  it("loads tool configuration explicitly and clears it when the connection target changes", async () => {
    const getToolsets = vi.fn().mockResolvedValue([row]);
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getToolsets } });
    const { rerender } = render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("도구");
    expect(getToolsets).toHaveBeenCalledTimes(1);
    await screen.findByText("Web · 설정 켜짐 · 설정 필요");
    expect(screen.getByText(/실제 실행 성공/)).toBeTruthy();
    expect(screen.getByText("web_search")).toBeTruthy();
    expect(getToolsets).toHaveBeenCalledWith(connection);

    // 대상이 바뀌면 이전 목록은 버리고 새 대상을 자동으로 다시 조회한다.
    rerender(<ManagementSurface connection={{ ...connection, profileId: "other" }} settings={settings} />);
    await screen.findByText("web_search");
    await waitFor(() => expect(getToolsets).toHaveBeenCalledTimes(2));
    expect(getToolsets).toHaveBeenLastCalledWith({ ...connection, profileId: "other" });
    rerender(<ManagementSurface connection={{ ...connection, baseUrl: "http://127.0.0.1:33333" }} settings={settings} />);
    await screen.findByText("web_search");
    await waitFor(() => expect(getToolsets).toHaveBeenCalledTimes(3));
  });

  it("toggles one toolset, prevents duplicate clicks, and reloads the same profile before confirming", async () => {
    const getToolsets = vi.fn().mockResolvedValueOnce([row]).mockResolvedValueOnce([{ ...row, enabled: false }]);
    let finish!: (value: unknown) => void;
    const setToolsetEnabled = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getToolsets, setToolsetEnabled } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("도구");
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
    const getToolsets = vi.fn().mockResolvedValue([row]);
    const setToolsetEnabled = vi.fn().mockRejectedValue(new Error("변경 권한이 없어"));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getToolsets, setToolsetEnabled } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("도구");
    await screen.findByRole("checkbox", { name: "Web 도구 묶음 사용" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Web 도구 묶음 사용" }));
    expect((await screen.findByRole("alert")).textContent).toContain("변경 권한이 없어");
    expect(screen.getByRole("checkbox", { name: "Web 도구 묶음 사용" })).toHaveProperty("checked", true);
    expect(getToolsets).toHaveBeenCalledTimes(2);
  });

  it("discards a late toolset response after target changes and supports retry after error or empty results", async () => {
    let finish!: (value: unknown) => void;
    const getToolsets = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockRejectedValueOnce(new Error("도구 구성 조회 실패")).mockResolvedValueOnce([]);
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getToolsets } });
    const { rerender } = render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("도구");
    expect(screen.getByRole("button", { name: "도구 구성 불러오는 중…" })).toHaveProperty("disabled", true);
    rerender(<ManagementSurface connection={{ ...connection, state: "disconnected" }} settings={settings} />);
    finish([{ name: "stale", label: "Stale", description: "", configured: true, enabled: true, tools: [] }]);
    rerender(<ManagementSurface connection={{ ...connection, baseUrl: "http://127.0.0.1:33333" }} settings={settings} />);
    expect(screen.queryByText(/Stale/)).toBeNull();
    // 재연결된 패널이 자동으로 다시 조회하고 실패를 표시한다.
    expect((await screen.findByRole("alert")).textContent).toContain("도구 구성 조회 실패");
    fireEvent.click(screen.getByRole("button", { name: "도구 구성 불러오기" }));
    await screen.findByText("서버가 반환한 도구 묶음이 없어요.");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("ManagementSurface toolset detail settings", () => {
  const row = { name: "image_gen", label: "Image", description: "Generate", enabled: true, configured: false, tools: ["image_gen"], platform: "cli" };
  const config = {
    name: "image_gen", hasCategory: true, activeProvider: "fal",
    providers: [
      { name: "fal", badge: "", tag: "", isActive: true, status: "ready", requiresNousAuth: false,
        envVars: [{ key: "FAL_KEY", prompt: "FAL API 키", isSet: true }], postSetup: "fal-install" },
      { name: "local", badge: "", tag: "", isActive: false, status: "needs_setup", requiresNousAuth: false,
        envVars: [{ key: "LOCAL_KEY", prompt: "로컬 키", isSet: false }] },
    ],
  };
  const catalog = {
    name: "image_gen", hasModels: true, provider: "fal", plugin: "fal",
    models: [{ id: "fal/fast", display: "Fast", speed: "fast", strengths: "cheap", price: "$" },
      { id: "fal/pro", display: "Pro", speed: "slow", strengths: "detail", price: "$$" }],
    current: "fal/fast", default: "fal/fast",
  };

  function mockApi(overrides: Record<string, unknown> = {}) {
    const api = {
      getToolsets: vi.fn().mockResolvedValue([row]),
      getToolsetConfig: vi.fn().mockResolvedValue(config),
      getToolsetModels: vi.fn().mockResolvedValue(catalog),
      selectToolsetProvider: vi.fn().mockResolvedValue({ ok: true, name: "image_gen", provider: "local" }),
      selectToolsetModel: vi.fn().mockResolvedValue({ ok: true, name: "image_gen", model: "fal/pro", plugin: "fal" }),
      runToolsetPostSetup: vi.fn().mockResolvedValue({ ok: true, name: "tools-post-setup", key: "fal-install", pid: 7 }),
      getToolsetActionStatus: vi.fn().mockResolvedValue({ name: "tools-post-setup", running: false, exitCode: 0 }),
      ...overrides,
    };
    Object.defineProperty(window, "agentClient", { configurable: true, value: api });
    return api;
  }

  async function openDetail() {
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("도구");
    await screen.findByText("Image · 설정 켜짐 · 설정 필요");
    fireEvent.click(screen.getByRole("button", { name: "상세 설정" }));
    await screen.findByText("fal");
  }

  it("shows provider rows, env is_set only, secret notice, and the model catalog", async () => {
    const api = mockApi();
    await openDetail();
    expect(api.getToolsetConfig).toHaveBeenCalledWith("image_gen", connection);
    expect(api.getToolsetModels).toHaveBeenCalledWith("image_gen", undefined, connection);
    expect(screen.getByText("사용 중")).toBeTruthy();
    expect(screen.getByText(/needs_setup/)).toBeTruthy();
    expect(screen.getByText(/저장됨/)).toBeTruthy();
    expect(screen.getByText(/미설정/)).toBeTruthy();
    expect(screen.getByText(/키를 저장하면 서버 `.env`에 기록돼요/)).toBeTruthy();
    expect(screen.queryByDisplayValue("FAL")).toBeNull();
    const select = screen.getByRole("combobox", { name: "image_gen 모델" });
    expect(select).toHaveProperty("value", "fal/fast");
    expect(screen.getByText(/Fast · 현재 · 기본/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "설치 후처리 실행" })).toBeTruthy();
  });

  it("selects a provider, refreshes, and surfaces needs_nous_auth", async () => {
    const api = mockApi({
      selectToolsetProvider: vi.fn().mockResolvedValue({ ok: true, name: "image_gen", provider: "local", needsNousAuth: true, feature: "image" }),
    });
    await openDetail();
    fireEvent.click(screen.getByRole("button", { name: "이 provider로 변경" }));
    await screen.findByText(/Nous Portal 로그인이 필요해/);
    expect(api.selectToolsetProvider).toHaveBeenCalledWith("image_gen", "local", undefined, connection);
    await waitFor(() => expect(api.getToolsetConfig).toHaveBeenCalledTimes(2));
  });

  it("selects a model and reloads the catalog", async () => {
    const api = mockApi();
    await openDetail();
    fireEvent.change(screen.getByRole("combobox", { name: "image_gen 모델" }), { target: { value: "fal/pro" } });
    await screen.findByText(/모델을 'fal\/pro'로 기록했어/);
    expect(api.selectToolsetModel).toHaveBeenCalledWith("image_gen", "fal/pro", "fal", connection);
    await waitFor(() => expect(api.getToolsetModels).toHaveBeenCalledTimes(2));
  });

  it("keeps a provider-select failure visible without clearing the config", async () => {
    const api = mockApi({ selectToolsetProvider: vi.fn().mockRejectedValue(new Error("서버가 provider 선택을 거부했어.")) });
    await openDetail();
    fireEvent.click(screen.getByRole("button", { name: "이 provider로 변경" }));
    expect((await screen.findByRole("alert")).textContent).toContain("거부");
    expect(screen.getByText("fal")).toBeTruthy();
  });

  it("runs post-setup explicitly, polls the action, and reports the exit code", async () => {
    const api = mockApi({
      getToolsetActionStatus: vi.fn()
        .mockResolvedValueOnce({ name: "tools-post-setup", running: true, exitCode: null })
        .mockResolvedValue({ name: "tools-post-setup", running: false, exitCode: 1 }),
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("도구");
    await screen.findByText("Image · 설정 켜짐 · 설정 필요");
    fireEvent.click(screen.getByRole("button", { name: "상세 설정" }));
    await screen.findByText("fal");
    fireEvent.click(screen.getByRole("button", { name: "설치 후처리 실행" }));
    await screen.findByText(/설치 후처리\(fal-install\)를 시작했어요/);
    expect(api.runToolsetPostSetup).toHaveBeenCalledWith("image_gen", "fal-install", connection);
    await screen.findByText(/실패했어요\(종료 코드 1\)/, undefined, { timeout: 8000 });
    expect(api.getToolsetActionStatus).toHaveBeenCalled();
  }, 15000);
});

describe("ManagementSurface profile skills", () => {
  const skill = { name: "web-search", description: "검색 스킬", enabled: true, category: "research", provenance: "hub" };

  it("loads skills explicitly and clears them when the connection target changes", async () => {
    const getProfileSkills = vi.fn().mockResolvedValue({ skills: [skill], skipped: 1 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfileSkills } });
    const { rerender } = render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("프로필 스킬");
    expect(getProfileSkills).toHaveBeenCalledTimes(1);
    await screen.findByText("web-search · 켜짐");
    expect(screen.getByText("research · 허브 설치")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "스킬 설정" })).getByText(/켜짐·꺼짐은 Gateway가 보고한 값이며, 에이전트가 실제로 사용하는 상태와 다를 수 있어요\./)).toBeTruthy();
    expect(screen.getByText(/스킬 1개 · 켜짐 1개 · 이름·상태를 읽지 못한 항목 1개는 건너뛰었어요\./)).toBeTruthy();
    expect(getProfileSkills).toHaveBeenCalledWith(connection);

    // 대상이 바뀌면 이전 목록은 버리고 새 대상을 자동으로 다시 조회한다.
    rerender(<ManagementSurface connection={{ ...connection, profileId: "other" }} settings={settings} />);
    await screen.findByText("web-search · 켜짐");
    await waitFor(() => expect(getProfileSkills).toHaveBeenCalledTimes(2));
    rerender(<ManagementSurface connection={{ ...connection, baseUrl: "http://127.0.0.1:33333" }} settings={settings} />);
    await screen.findByText("web-search · 켜짐");
    await waitFor(() => expect(getProfileSkills).toHaveBeenCalledTimes(3));
  });

  it("toggles one skill, prevents duplicate clicks, and reloads the same profile before confirming", async () => {
    const getProfileSkills = vi.fn().mockResolvedValueOnce({ skills: [skill], skipped: 0 })
      .mockResolvedValueOnce({ skills: [{ ...skill, enabled: false }], skipped: 0 });
    let finish!: (value: unknown) => void;
    const setProfileSkillEnabled = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfileSkills, setProfileSkillEnabled } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("프로필 스킬");
    await screen.findByText("web-search · 켜짐");

    const toggle = screen.getByRole("checkbox", { name: "web-search 스킬 사용" });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(setProfileSkillEnabled).toHaveBeenCalledOnce();
    expect(toggle).toHaveProperty("disabled", true);
    finish({ ok: true, name: "web-search", enabled: false });

    await waitFor(() => expect(getProfileSkills).toHaveBeenCalledTimes(2));
    await screen.findByText(/스킬 끄기 요청을 저장하고 같은 프로필을 다시 조회했어요\. 표시된 상태는 Gateway가 보고한 값이에요\. 에이전트의 실제 적용 여부는 확인하지 않았어요\./);
    expect(toggle).toHaveProperty("checked", false);
    expect(setProfileSkillEnabled).toHaveBeenCalledWith("web-search", false, connection);
  });

  it("keeps the server-confirmed state visible after a failed toggle and retries through reload", async () => {
    const getProfileSkills = vi.fn().mockResolvedValue({ skills: [skill], skipped: 0 });
    const setProfileSkillEnabled = vi.fn().mockRejectedValue(new Error("변경할 권한이 없어"));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfileSkills, setProfileSkillEnabled } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("프로필 스킬");
    await screen.findByRole("checkbox", { name: "web-search 스킬 사용" });
    fireEvent.click(screen.getByRole("checkbox", { name: "web-search 스킬 사용" }));
    expect((await screen.findByRole("alert")).textContent).toContain("변경할 권한이 없어");
    expect(screen.getByRole("checkbox", { name: "web-search 스킬 사용" })).toHaveProperty("checked", true);
    expect(getProfileSkills).toHaveBeenCalledTimes(2);
  });

  it("discards a late skill response after target changes and supports retry after error or empty results", async () => {
    let finish!: (value: unknown) => void;
    const getProfileSkills = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockRejectedValueOnce(new Error("스킬 설정 조회 실패")).mockResolvedValueOnce({ skills: [], skipped: 2 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfileSkills } });
    const { rerender } = render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("프로필 스킬");
    expect(screen.getByRole("button", { name: "스킬 설정 불러오는 중…" })).toHaveProperty("disabled", true);
    rerender(<ManagementSurface connection={{ ...connection, state: "disconnected" }} settings={settings} />);
    finish({ skills: [{ name: "stale-skill", description: "", enabled: true }], skipped: 0 });
    rerender(<ManagementSurface connection={{ ...connection, baseUrl: "http://127.0.0.1:33333" }} settings={settings} />);
    expect(screen.queryByText(/stale-skill/)).toBeNull();
    expect((await screen.findByRole("alert")).textContent).toContain("스킬 설정 조회 실패");
    fireEvent.click(screen.getByRole("button", { name: "스킬 설정 불러오기" }));
    await screen.findByText("표시할 수 있는 스킬이 없어요. 이름·상태를 읽지 못한 항목 2개는 건너뛰었어요.");
    expect(screen.queryByText("서버가 반환한 스킬이 없어요.")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the SKILL.md body as read-only data and closes it on second click or target change", async () => {
    const getProfileSkills = vi.fn().mockResolvedValue({ skills: [skill], skipped: 0 });
    const getSkillContent = vi.fn().mockResolvedValue({
      name: "web-search", content: "---\nname: web-search\n---\n# 본문 <b>태그</b>", path: "/srv/skills/web-search/SKILL.md",
    });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfileSkills, getSkillContent } });
    const { rerender } = render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("프로필 스킬");
    await screen.findByText("web-search · 켜짐");
    expect(getSkillContent).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "본문 보기" }));
    const region = await screen.findByRole("region", { name: "web-search SKILL.md 본문" });
    expect(getSkillContent).toHaveBeenCalledWith("web-search", connection);
    // 본문은 텍스트로만 렌더링한다 — 마크업이 DOM으로 해석되지 않는다.
    expect(region.querySelector("b")).toBeNull();
    expect(region.textContent).toContain("# 본문 <b>태그</b>");
    expect(region.textContent).toContain("/srv/skills/web-search/SKILL.md");

    fireEvent.click(screen.getByRole("button", { name: "본문 닫기" }));
    expect(screen.queryByRole("region", { name: "web-search SKILL.md 본문" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "본문 보기" }));
    await screen.findByRole("region", { name: "web-search SKILL.md 본문" });
    rerender(<ManagementSurface connection={{ ...connection, profileId: "other" }} settings={settings} />);
    expect(screen.queryByRole("region", { name: "web-search SKILL.md 본문" })).toBeNull();
    // 패널은 새 대상으로 자동 재조회되지만 열려 있던 본문은 다시 열리지 않는다.
    await screen.findByText("web-search · 켜짐");
    expect(screen.queryByRole("region", { name: "web-search SKILL.md 본문" })).toBeNull();
  });

  it("surfaces a sanitized error when the body read fails and does not keep stale content", async () => {
    const getProfileSkills = vi.fn().mockResolvedValue({ skills: [skill], skipped: 0 });
    const getSkillContent = vi.fn().mockRejectedValue(new Error("이 스킬이나 SKILL.md 파일을 서버에서 찾지 못했어. 목록을 다시 불러와줘."));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfileSkills, getSkillContent } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("프로필 스킬");
    await screen.findByText("web-search · 켜짐");
    fireEvent.click(screen.getByRole("button", { name: "본문 보기" }));
    expect((await screen.findByRole("alert")).textContent).toContain("찾지 못했어");
    expect(screen.queryByRole("region", { name: "web-search SKILL.md 본문" })).toBeNull();
  });

  it("creates a skill through the form, keeps input on failure, and reloads after success", async () => {
    const getProfileSkills = vi.fn().mockResolvedValue({ skills: [skill], skipped: 0 });
    const createProfileSkill = vi.fn()
      .mockRejectedValueOnce(new Error("서버가 스킬 생성을 거부했어."))
      .mockResolvedValueOnce({ ok: true, name: "my-skill", message: "Skill 'my-skill' created.", path: "custom/my-skill" });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfileSkills, createProfileSkill } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("프로필 스킬");

    fireEvent.click(screen.getByRole("button", { name: "새 스킬 만들기" }));
    const form = screen.getByRole("region", { name: "새 스킬 만들기" });
    fireEvent.change(within(form).getByLabelText("새 스킬 이름"), { target: { value: "my-skill" } });
    fireEvent.change(within(form).getByLabelText("새 스킬 본문"), { target: { value: "---\nname: my-skill\n---\nbody" } });
    fireEvent.click(within(form).getByRole("button", { name: "스킬 만들기" }));
    expect((await screen.findByRole("alert")).textContent).toContain("거부했어");
    // 실패 시 입력이 보존된다.
    expect(within(form).getByLabelText("새 스킬 이름")).toHaveProperty("value", "my-skill");

    fireEvent.click(within(form).getByRole("button", { name: "스킬 만들기" }));
    await screen.findByText(/Skill 'my-skill' created\./);
    await waitFor(() => expect(screen.queryByRole("region", { name: "새 스킬 만들기" })).toBeNull());
    expect(createProfileSkill).toHaveBeenLastCalledWith("my-skill", "---\nname: my-skill\n---\nbody", undefined, connection);
    // 영역 진입 조회 + 실패·성공 각각 서버 상태를 다시 조회한다.
    await waitFor(() => expect(getProfileSkills).toHaveBeenCalledTimes(3));
  });

  it("edits an existing skill body, keeps the draft on failure, and warns on non-agent provenance", async () => {
    const getProfileSkills = vi.fn().mockResolvedValue({ skills: [skill], skipped: 0 });
    const getSkillContent = vi.fn().mockResolvedValue({
      name: "web-search", content: "---\nname: web-search\n---\nold", path: "/srv/skills/web-search/SKILL.md",
    });
    const updateProfileSkillContent = vi.fn()
      .mockRejectedValueOnce(new Error("서버가 스킬 편집을 거부했어."))
      .mockResolvedValueOnce({ ok: true, name: "web-search", message: "Skill 'web-search' updated (full rewrite)." });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfileSkills, getSkillContent, updateProfileSkillContent } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("프로필 스킬");
    await screen.findByText("web-search · 켜짐");

    fireEvent.click(screen.getByRole("button", { name: "편집" }));
    const editor = await screen.findByRole("region", { name: "web-search SKILL.md 편집" });
    expect(getSkillContent).toHaveBeenCalledWith("web-search", connection);
    // hub provenance 경고가 보인다.
    expect(editor.textContent).toContain("허브 설치 스킬이에요");
    const textarea = within(editor).getByLabelText("web-search SKILL.md 편집 본문");
    expect(textarea).toHaveProperty("value", "---\nname: web-search\n---\nold");

    fireEvent.change(textarea, { target: { value: "---\nname: web-search\n---\nnew" } });
    fireEvent.click(within(editor).getByRole("button", { name: "저장" }));
    expect((await screen.findByRole("alert")).textContent).toContain("거부했어");
    // 실패 시 draft가 보존된다.
    expect(within(editor).getByLabelText("web-search SKILL.md 편집 본문")).toHaveProperty("value", "---\nname: web-search\n---\nnew");

    fireEvent.click(within(editor).getByRole("button", { name: "저장" }));
    await screen.findByText(/Skill 'web-search' updated/);
    await waitFor(() => expect(screen.queryByRole("region", { name: "web-search SKILL.md 편집" })).toBeNull());
    expect(updateProfileSkillContent).toHaveBeenLastCalledWith("web-search", "---\nname: web-search\n---\nnew", connection);
    // 초기 조회 + 실패 후 재조회 + 성공 후 재조회.
    await waitFor(() => expect(getProfileSkills).toHaveBeenCalledTimes(3));
  });

  it("deletes an agent skill only after confirm, hides delete for hub/bundled, and reports archive", async () => {
    const agentSkill = { name: "my-skill", description: "직접 작성", enabled: true, provenance: "agent" };
    const getProfileSkills = vi.fn().mockResolvedValue({ skills: [skill, agentSkill], skipped: 0 });
    const deleteProfileSkill = vi.fn().mockResolvedValue({ ok: true, name: "my-skill", message: "archived 'my-skill'" });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfileSkills, deleteProfileSkill } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("프로필 스킬");
    await screen.findByText("my-skill · 켜짐");

    // hub 스킬에는 삭제 버튼이 없고 agent 스킬에만 있다.
    const skillsRegion = screen.getByRole("region", { name: "스킬 설정" });
    expect(within(skillsRegion).getAllByRole("button", { name: "삭제" })).toHaveLength(1);

    fireEvent.click(within(skillsRegion).getByRole("button", { name: "삭제" }));
    expect(deleteProfileSkill).not.toHaveBeenCalled();
    expect(screen.getByText(/아카이브돼요/)).toBeTruthy();
    fireEvent.click(within(skillsRegion).getByRole("button", { name: "삭제 확인" }));
    await screen.findByText(/영구 삭제가 아니라 아카이브예요/);
    expect(deleteProfileSkill).toHaveBeenCalledWith("my-skill", connection);
    await waitFor(() => expect(getProfileSkills).toHaveBeenCalledTimes(2));
  });

  it("distinguishes duplicate skill paths, disables revoked toggles, and blocks ambiguous deletes", async () => {
    const dupAlpha = { name: "dup-skill", description: "첫 번째", enabled: true, provenance: "agent", path: "/skills/alpha/dup-skill" };
    const dupBeta = { name: "dup-skill", description: "두 번째", enabled: false, provenance: "agent", path: "/skills/beta/dup-skill" };
    const revokedSkill = { name: "revoked-skill", description: "차단됨", enabled: false, provenance: "hub", revoked: "security advisory" };
    const slashSkill = { name: "group/slash-skill", description: "슬래시 이름", enabled: true, provenance: "agent", path: "/skills/group/slash-skill" };
    const getProfileSkills = vi.fn().mockResolvedValue({ skills: [dupAlpha, dupBeta, revokedSkill, slashSkill], skipped: 0 });
    const setProfileSkillEnabled = vi.fn().mockResolvedValue({ ok: true, name: "dup-skill", enabled: true });
    const getSkillContent = vi.fn().mockResolvedValue({ name: "dup-skill", content: "# beta", path: "/skills/beta/dup-skill/SKILL.md" });
    const updateProfileSkillContent = vi.fn().mockResolvedValue({ ok: true, name: "dup-skill", message: "updated", path: "/skills/beta/dup-skill" });
    const deleteProfileSkill = vi.fn();
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getProfileSkills, setProfileSkillEnabled, getSkillContent, updateProfileSkillContent, deleteProfileSkill },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("프로필 스킬");
    await screen.findByText(/\/skills\/alpha\/dup-skill/);
    expect(screen.getByText(/\/skills\/beta\/dup-skill/)).toBeTruthy();

    const revokedToggle = screen.getByRole("checkbox", { name: "revoked-skill 스킬 사용" });
    expect(revokedToggle).toHaveProperty("disabled", true);
    expect(screen.getByText("철회된 스킬이에요: security advisory")).toBeTruthy();

    const dupToggles = screen.getAllByRole("checkbox", { name: "dup-skill 스킬 사용" });
    fireEvent.click(dupToggles[1]);
    await waitFor(() => expect(setProfileSkillEnabled).toHaveBeenCalledWith("dup-skill", true, connection, "/skills/beta/dup-skill"));

    const skillsRegion = screen.getByRole("region", { name: "스킬 설정" });
    const deleteButtons = within(skillsRegion).getAllByRole("button", { name: "삭제" });
    expect(deleteButtons).toHaveLength(3);
    for (const button of deleteButtons) expect(button).toHaveProperty("disabled", true);
    expect(screen.getAllByText("같은 이름의 스킬이 여러 폴더에 있어 아카이브 삭제를 지원하지 않아요.")).toHaveLength(3);
    expect(deleteProfileSkill).not.toHaveBeenCalled();

    const viewButtons = within(skillsRegion).getAllByRole("button", { name: "본문 보기" });
    fireEvent.click(viewButtons[1]);
    await screen.findByText("# beta");
    expect(getSkillContent).toHaveBeenCalledWith("dup-skill", connection, "/skills/beta/dup-skill");

    const editButtons = within(skillsRegion).getAllByRole("button", { name: "편집" });
    fireEvent.click(editButtons[1]);
    const editor = await screen.findByRole("region", { name: "dup-skill SKILL.md 편집" });
    expect(getSkillContent).toHaveBeenLastCalledWith("dup-skill", connection, "/skills/beta/dup-skill");
    fireEvent.change(within(editor).getByLabelText("dup-skill SKILL.md 편집 본문"), { target: { value: "# beta updated" } });
    fireEvent.click(within(editor).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(updateProfileSkillContent).toHaveBeenCalledWith("dup-skill", "# beta updated", connection, "/skills/beta/dup-skill"));
  });
});

describe("ManagementSurface skills hub", () => {
  const hubItem = {
    name: "pdf", description: "PDF 도구", source: "official",
    identifier: "official:pdf", trustLevel: "builtin", repo: "o/r", tags: ["doc"],
  };
  const hubSources = {
    sources: [
      { id: "hermes-index", label: "Hermes Index", searchable: false },
      { id: "github", label: "GitHub", searchable: true, rateLimited: true },
    ],
    indexAvailable: true, featured: [hubItem], installed: [],
  };

  it("loads sources and featured items only on click, marks installs, and offers no install action", async () => {
    const listSkillHubSources = vi.fn().mockResolvedValue({ ...hubSources, installed: [{ identifier: "official:pdf", name: "pdf" }] });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { listSkillHubSources } });
    const { rerender } = render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("Skills Hub");
    expect(listSkillHubSources).toHaveBeenCalledTimes(1);
    await screen.findByText("pdf · 설치됨");
    expect(listSkillHubSources).toHaveBeenCalledWith(connection);
    expect(screen.getByText(/Hermes Index · GitHub\(요청 제한\) · 중앙 인덱스 사용 가능/)).toBeTruthy();
    expect(screen.getByText("출처 official · 신뢰 기본 제공 · repo o/r · doc")).toBeTruthy();
    // 읽기·검사·제거(설치됨 행) 액션만 있고 토글은 없다.
    expect(screen.getByRole("button", { name: "미리보기" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "검사" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "제거" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "설치" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();

    // 대상이 바뀌면 이전 목록은 버리고 새 대상을 자동으로 다시 조회한다.
    rerender(<ManagementSurface connection={{ ...connection, profileId: "other" }} settings={settings} />);
    await screen.findByText("pdf · 설치됨");
    await waitFor(() => expect(listSkillHubSources).toHaveBeenCalledTimes(2));
  });

  it("searches explicitly, shows counts and timed-out sources, and clears results", async () => {
    const listSkillHubSources = vi.fn().mockResolvedValue(hubSources);
    const searchSkillHub = vi.fn().mockResolvedValue({
      results: [{ ...hubItem, identifier: "hub:n8n", name: "n8n", trustLevel: "community" }],
      sourceCounts: { github: 1 }, timedOut: ["skills-sh"], installed: [],
    });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { listSkillHubSources, searchSkillHub } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("Skills Hub");
    await screen.findByText("pdf");

    fireEvent.change(screen.getByLabelText("Skills Hub 검색어"), { target: { value: "n8n" } });
    fireEvent.click(screen.getByRole("button", { name: "검색" }));
    await screen.findByText("n8n");
    expect(searchSkillHub).toHaveBeenCalledWith("n8n", connection);
    expect(screen.queryByText("pdf")).toBeNull();
    expect(screen.getByText(/검색 결과 1개 · 출처별 github 1/)).toBeTruthy();
    expect(screen.getByText(/일부 출처가 시간 안에 응답하지 않았어요: skills-sh/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "검색 결과 지우기" }));
    await screen.findByText("pdf");
    expect(screen.queryByText("n8n")).toBeNull();
  });

  it("previews SKILL.md as read-only text with the file manifest and no markup execution", async () => {
    const listSkillHubSources = vi.fn().mockResolvedValue(hubSources);
    const previewSkillHub = vi.fn().mockResolvedValue({
      ...hubItem, skillMd: "---\nname: pdf\n---\n# 본문 <b>태그</b>", files: ["SKILL.md", "ref.py"],
    });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { listSkillHubSources, previewSkillHub } });
    const { rerender } = render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("Skills Hub");
    await screen.findByText("pdf");
    expect(previewSkillHub).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "미리보기" }));
    const region = await screen.findByRole("region", { name: "pdf 미리보기" });
    expect(previewSkillHub).toHaveBeenCalledWith("official:pdf", connection);
    expect(region.textContent).toContain("설치 없이 읽은 SKILL.md");
    expect(region.textContent).toContain("SKILL.md, ref.py");
    expect(region.querySelector("b")).toBeNull();
    expect(region.textContent).toContain("# 본문 <b>태그</b>");

    fireEvent.click(screen.getByRole("button", { name: "미리보기 닫기" }));
    expect(screen.queryByRole("region", { name: "pdf 미리보기" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "미리보기" }));
    await screen.findByRole("region", { name: "pdf 미리보기" });
    rerender(<ManagementSurface connection={{ ...connection, profileId: "other" }} settings={settings} />);
    expect(screen.queryByRole("region", { name: "pdf 미리보기" })).toBeNull();
  });

  it("scans without installing and labels the verdict as advisory, never absolute safety", async () => {
    const listSkillHubSources = vi.fn().mockResolvedValue(hubSources);
    const scanSkillHub = vi.fn().mockResolvedValue({
      name: "pdf", identifier: "official:pdf", source: "official", trustLevel: "builtin",
      verdict: "flagged", summary: "의심 패턴 1건", policy: "ask", policyReason: "검토 필요",
      findings: [{ severity: "medium", category: "exec", file: "run.py", line: 12, description: "외부 명령 실행" }],
      severityCounts: { medium: 1 },
    });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { listSkillHubSources, scanSkillHub } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("Skills Hub");
    await screen.findByText("pdf");
    expect(scanSkillHub).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "검사" }));
    const region = await screen.findByRole("region", { name: "pdf 검사 결과" });
    expect(scanSkillHub).toHaveBeenCalledWith("official:pdf", connection);
    expect(region.textContent).toContain("결과 flagged · 설치 시 확인 필요 — 검토 필요");
    expect(region.textContent).toContain("심각도: medium 1");
    expect(region.textContent).toContain("[medium] 외부 명령 실행 (run.py:12)");
    expect(region.textContent).toContain("절대적 안전 보장이 아니에요");
    expect(region.textContent).not.toContain("안전해");
  });

  it("blocks a duplicate search while one is in flight and drops the stale response after a target change", async () => {
    const listSkillHubSources = vi.fn().mockResolvedValue(hubSources);
    let finish!: (value: unknown) => void;
    const searchSkillHub = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { listSkillHubSources, searchSkillHub } });
    const { rerender } = render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("Skills Hub");
    await screen.findByText("pdf");

    fireEvent.change(screen.getByLabelText("Skills Hub 검색어"), { target: { value: "first" } });
    fireEvent.click(screen.getByRole("button", { name: "검색" }));
    expect(screen.getByRole("button", { name: "검색 중…" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "검색 중…" }));
    expect(searchSkillHub).toHaveBeenCalledTimes(1);

    // 프로필 전환 뒤 도착한 결과는 폐기하고 새 대상 목록으로 자동 재조회한다.
    rerender(<ManagementSurface connection={{ ...connection, profileId: "other" }} settings={settings} />);
    finish({ results: [{ ...hubItem, name: "stale-result", identifier: "hub:stale" }], sourceCounts: {}, timedOut: [], installed: [] });
    await waitFor(() => expect(screen.queryByText("stale-result")).toBeNull());
    await screen.findByText("pdf");
    await waitFor(() => expect(listSkillHubSources).toHaveBeenCalledTimes(2));
  });

  it("surfaces a sanitized error when the hub read fails and retries cleanly", async () => {
    const listSkillHubSources = vi.fn().mockRejectedValueOnce(new Error("이 서버는 Skills Hub 조회를 지원하지 않아."))
      .mockResolvedValueOnce({ sources: [], indexAvailable: false, featured: [], installed: [] });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { listSkillHubSources } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("Skills Hub");
    // 영역 진입 조회가 실패를 표시하고, 수동 재조회로 회복한다.
    expect((await screen.findByRole("alert")).textContent).toContain("지원하지 않아");
    fireEvent.click(screen.getByRole("button", { name: "Hub 출처 불러오기" }));
    await screen.findByText(/추천 항목이 없어요/);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("installs an item as a background action, polls to exit, and reloads sources before reporting", async () => {
    const listSkillHubSources = vi.fn().mockResolvedValueOnce(hubSources)
      .mockResolvedValueOnce({ ...hubSources, installed: [{ identifier: "official:pdf", name: "pdf" }] });
    const installSkillHub = vi.fn().mockResolvedValue({ action: "skills-install-pdf-abcd1234" });
    const getSkillHubActionStatus = vi.fn()
      .mockResolvedValueOnce({ name: "skills-install-pdf-abcd1234", running: true, exitCode: null })
      .mockResolvedValueOnce({ name: "skills-install-pdf-abcd1234", running: false, exitCode: 0 });
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { listSkillHubSources, installSkillHub, getSkillHubActionStatus },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("Skills Hub");
    await screen.findByText("pdf");

    fireEvent.click(screen.getByRole("button", { name: "설치" }));
    expect(installSkillHub).toHaveBeenCalledWith("official:pdf", connection);
    await waitFor(() => expect(getSkillHubActionStatus).toHaveBeenCalledTimes(2), { timeout: 5000 });
    expect(getSkillHubActionStatus).toHaveBeenCalledWith("skills-install-pdf-abcd1234", connection);
    await screen.findByText(/pdf 설치 작업이 끝났어요\(종료 코드 0\)/);
    await screen.findByText("pdf · 설치됨");
    expect(listSkillHubSources).toHaveBeenCalledTimes(2);
  });

  it("requires confirmation before uninstall and reports a non-zero action exit distinctly", async () => {
    const installedSources = { ...hubSources, installed: [{ identifier: "official:pdf", name: "pdf" }] };
    const listSkillHubSources = vi.fn().mockResolvedValue(installedSources);
    const uninstallSkillHub = vi.fn().mockResolvedValue({ action: "skills-uninstall-pdf-abcd1234" });
    const getSkillHubActionStatus = vi.fn()
      .mockResolvedValue({ name: "skills-uninstall-pdf-abcd1234", running: false, exitCode: 1 });
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { listSkillHubSources, uninstallSkillHub, getSkillHubActionStatus },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("Skills Hub");
    await screen.findByText("pdf · 설치됨");

    fireEvent.click(screen.getByRole("button", { name: "제거" }));
    expect(screen.getByRole("group", { name: "pdf 제거 확인" })).toBeTruthy();
    expect(uninstallSkillHub).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(screen.queryByRole("group", { name: "pdf 제거 확인" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "제거" }));
    fireEvent.click(screen.getByRole("button", { name: "제거 확인" }));
    await waitFor(() => expect(uninstallSkillHub).toHaveBeenCalledWith("pdf", connection));
    await waitFor(() => expect(screen.getByText(/제거 작업이 실패했어요\(종료 코드 1\)/)).toBeTruthy(), { timeout: 5000 });
  });

  it("updates installed hub skills via the shared skills-update action", async () => {
    const installedSources = { ...hubSources, installed: [{ identifier: "official:pdf", name: "pdf" }] };
    const listSkillHubSources = vi.fn().mockResolvedValue(installedSources);
    const updateSkillsHub = vi.fn().mockResolvedValue({ action: "skills-update" });
    const getSkillHubActionStatus = vi.fn()
      .mockResolvedValue({ name: "skills-update", running: false, exitCode: 0 });
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { listSkillHubSources, updateSkillsHub, getSkillHubActionStatus },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("Skills Hub");
    await screen.findByText("pdf · 설치됨");

    fireEvent.click(screen.getByRole("button", { name: "설치된 Hub 스킬 업데이트" }));
    await waitFor(() => expect(updateSkillsHub).toHaveBeenCalledWith(connection));
    await waitFor(() => expect(screen.getByText(/업데이트 작업이 끝났어요\(종료 코드 0\)/)).toBeTruthy(), { timeout: 5000 });
    expect(getSkillHubActionStatus).toHaveBeenCalledWith("skills-update", connection);
  });
});

describe("ManagementSurface MCP servers", () => {
  const server = { name: "files", transport: "stdio", enabled: true, toolFilter: { include: ["read_file", "list_*"] } };

  it("loads MCP servers explicitly and clears them when the connection target changes", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [server], skipped: 1 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers } });
    const { rerender } = render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    expect(getMcpServers).toHaveBeenCalledTimes(1);
    await screen.findByText("files · 켜짐");
    expect(within(screen.getByRole("region", { name: "MCP 서버" })).getByText(/켜짐·꺼짐은 Gateway가 보고한 값이며, 에이전트가 실제로 사용하는 상태와 다를 수 있어요\./)).toBeTruthy();
    expect(screen.getByText("로컬 프로세스")).toBeTruthy();
    expect(screen.getByText('도구 이름 필터 · 지정한 이름·패턴 2개로 제한: "read_file", "list_*"')).toBeTruthy();
    expect(screen.getByText(/MCP 서버 1개 · 켜짐 1개 · 이름·상태를 읽지 못한 항목 1개는 건너뛰었어요\./)).toBeTruthy();
    expect(getMcpServers).toHaveBeenCalledWith(connection);

    // 대상이 바뀌면 이전 목록은 버리고 새 대상을 자동으로 다시 조회한다.
    rerender(<ManagementSurface connection={{ ...connection, profileId: "other" }} settings={settings} />);
    await screen.findByText("files · 켜짐");
    await waitFor(() => expect(getMcpServers).toHaveBeenCalledTimes(2));
    rerender(<ManagementSurface connection={{ ...connection, baseUrl: "http://127.0.0.1:33333" }} settings={settings} />);
    await screen.findByText("files · 켜짐");
    await waitFor(() => expect(getMcpServers).toHaveBeenCalledTimes(3));
  });

  it("toggles one server, prevents duplicate clicks, and reloads the same profile before confirming", async () => {
    const getMcpServers = vi.fn().mockResolvedValueOnce({ servers: [server], skipped: 0 })
      .mockResolvedValueOnce({ servers: [{ ...server, enabled: false }], skipped: 0 });
    let finish!: (value: unknown) => void;
    const setMcpServerEnabled = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, setMcpServerEnabled } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("files · 켜짐");

    const toggle = screen.getByRole("checkbox", { name: "files MCP 서버 사용" });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(setMcpServerEnabled).toHaveBeenCalledOnce();
    expect(toggle).toHaveProperty("disabled", true);
    finish({ ok: true, name: "files", enabled: false });

    await waitFor(() => expect(getMcpServers).toHaveBeenCalledTimes(2));
    await screen.findByText(/MCP 서버 끄기 요청을 저장하고 같은 프로필을 다시 조회했어요\. 표시된 상태는 Gateway가 보고한 값이에요\. 에이전트의 실제 적용 여부는 확인하지 않았어요\./);
    expect(toggle).toHaveProperty("checked", false);
    expect(setMcpServerEnabled).toHaveBeenCalledWith("files", false, connection);
  });

  it("keeps the server-confirmed state visible after a failed toggle and retries through reload", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [server], skipped: 0 });
    const setMcpServerEnabled = vi.fn().mockRejectedValue(new Error("변경할 권한이 없어"));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, setMcpServerEnabled } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByRole("checkbox", { name: "files MCP 서버 사용" });
    fireEvent.click(screen.getByRole("checkbox", { name: "files MCP 서버 사용" }));
    expect((await screen.findByRole("alert")).textContent).toContain("변경할 권한이 없어");
    expect(screen.getByRole("checkbox", { name: "files MCP 서버 사용" })).toHaveProperty("checked", true);
    expect(getMcpServers).toHaveBeenCalledTimes(2);
  });

  it("discards a late response after target changes and distinguishes empty from skipped-only results", async () => {
    let finish!: (value: unknown) => void;
    const getMcpServers = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockRejectedValueOnce(new Error("MCP 서버 조회 실패"))
      .mockResolvedValueOnce({ servers: [], skipped: 0 })
      .mockResolvedValueOnce({ servers: [], skipped: 2 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers } });
    const { rerender } = render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    expect(screen.getByRole("button", { name: "MCP 서버 불러오는 중…" })).toHaveProperty("disabled", true);
    rerender(<ManagementSurface connection={{ ...connection, state: "disconnected" }} settings={settings} />);
    finish({ servers: [{ name: "stale-server", transport: "http", enabled: true }], skipped: 0 });
    rerender(<ManagementSurface connection={{ ...connection, baseUrl: "http://127.0.0.1:33333" }} settings={settings} />);
    expect(screen.queryByText(/stale-server/)).toBeNull();
    expect((await screen.findByRole("alert")).textContent).toContain("MCP 서버 조회 실패");
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByText("등록된 MCP 서버가 없어요.");
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 불러오기" }));
    await screen.findByText("표시할 수 있는 MCP 서버가 없어요. 이름·상태를 읽지 못한 항목 2개는 건너뛰었어요.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("adds a stdio server through the form, reloads the same profile, and closes the form", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [server], skipped: 0 });
    const addMcpServer = vi.fn().mockResolvedValue({ ok: true, name: "notes" });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, addMcpServer } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("files · 켜짐");
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 추가" }));

    fireEvent.change(screen.getByLabelText("이름"), { target: { value: "notes" } });
    fireEvent.change(screen.getByLabelText("전송 방식"), { target: { value: "stdio" } });
    fireEvent.change(screen.getByLabelText("실행 명령"), { target: { value: "npx" } });
    fireEvent.change(screen.getByLabelText(/인자/), { target: { value: "-y\nnotes-server" } });
    fireEvent.change(screen.getByLabelText(/환경변수/), { target: { value: "API_KEY=abc\nEMPTY=" } });
    fireEvent.click(screen.getByRole("button", { name: "서버 추가" }));

    await waitFor(() => expect(addMcpServer).toHaveBeenCalledWith(
      { name: "notes", transport: "stdio", command: "npx", args: ["-y", "notes-server"], env: { API_KEY: "abc", EMPTY: "" } },
      connection,
    ));
    await screen.findByText(/MCP 서버 추가를 저장하고 같은 프로필을 다시 조회했어요/);
    expect(screen.queryByLabelText("실행 명령")).toBeNull();
    expect(getMcpServers).toHaveBeenCalledTimes(2);
  });

  it("sends bearer_token only for header auth and keeps it out of the rendered result", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [], skipped: 0 });
    const addMcpServer = vi.fn().mockResolvedValue({ ok: true, name: "remote" });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, addMcpServer } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("등록된 MCP 서버가 없어요.");
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 추가" }));

    fireEvent.change(screen.getByLabelText("이름"), { target: { value: "remote" } });
    fireEvent.change(screen.getByLabelText("서버 주소"), { target: { value: "https://mcp.example" } });
    fireEvent.change(screen.getByLabelText("인증"), { target: { value: "header" } });
    fireEvent.change(screen.getByLabelText(/Bearer 토큰/), { target: { value: "secret-token" } });
    fireEvent.click(screen.getByRole("button", { name: "서버 추가" }));

    await waitFor(() => expect(addMcpServer).toHaveBeenCalledWith(
      { name: "remote", transport: "http", url: "https://mcp.example", auth: "header", bearerToken: "secret-token" },
      connection,
    ));
    await screen.findByText(/MCP 서버 추가를 저장하고/);
    expect(screen.queryByDisplayValue("secret-token")).toBeNull();
  });

  it("rejects invalid input locally without calling the bridge", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [], skipped: 0 });
    const addMcpServer = vi.fn();
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, addMcpServer } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("등록된 MCP 서버가 없어요.");
    fireEvent.click(screen.getByRole("button", { name: "MCP 서버 추가" }));
    fireEvent.change(screen.getByLabelText("이름"), { target: { value: "x" } });
    fireEvent.change(screen.getByLabelText("전송 방식"), { target: { value: "stdio" } });
    fireEvent.change(screen.getByLabelText("실행 명령"), { target: { value: "npx" } });
    fireEvent.change(screen.getByLabelText(/환경변수/), { target: { value: "BROKEN LINE" } });
    fireEvent.click(screen.getByRole("button", { name: "서버 추가" }));
    expect((await screen.findByRole("alert")).textContent).toContain("KEY=VALUE");
    expect(addMcpServer).not.toHaveBeenCalled();
  });

  it("requires confirmation before delete, then removes and reloads the same profile", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [server], skipped: 0 });
    const removeMcpServer = vi.fn().mockResolvedValue({ ok: true, name: "files" });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, removeMcpServer } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("files · 켜짐");

    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    expect(removeMcpServer).not.toHaveBeenCalled();
    expect(screen.getByText(/files 서버를 이 프로필 설정에서 삭제할까요/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(screen.queryByText(/삭제할까요/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    fireEvent.click(screen.getByRole("button", { name: "삭제 확인" }));
    await waitFor(() => expect(removeMcpServer).toHaveBeenCalledWith("files", connection));
    await screen.findByText(/MCP 서버 삭제를 저장하고 같은 프로필을 다시 조회했어요/);
    expect(getMcpServers).toHaveBeenCalledTimes(2);
  });

  it("keeps the list and shows the error when delete fails", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [server], skipped: 0 });
    const removeMcpServer = vi.fn().mockRejectedValue(new Error("서버가 이 MCP 서버를 찾지 못했어"));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, removeMcpServer } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("files · 켜짐");
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    fireEvent.click(screen.getByRole("button", { name: "삭제 확인" }));
    expect((await screen.findAllByRole("alert")).some((el) => el.textContent?.includes("찾지 못했어"))).toBe(true);
    expect(screen.getByText("files · 켜짐")).toBeTruthy();
    expect(getMcpServers).toHaveBeenCalledTimes(2);
  });
});

describe("ManagementSurface MCP catalog", () => {
  const catalogEntry = {
    name: "files", description: "파일 읽기 도구", transport: "stdio", authType: "env",
    requiredEnv: [{ name: "ROOT_DIR", prompt: "기준 디렉터리", required: true }],
    command: "uvx", args: ["files-mcp"], installUrl: "https://example/repo", installRef: "v1",
    bootstrap: ["npm i"], defaultEnabled: ["read"], postInstall: "재시작 필요",
    needsInstall: false, installed: false, enabled: false,
  };

  it("loads the catalog explicitly and installs only the selected entry after required env input", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [], skipped: 0 });
    const listMcpCatalog = vi.fn().mockResolvedValue({ entries: [catalogEntry], skipped: 0 });
    const installMcpCatalogEntry = vi.fn().mockResolvedValue({ ok: true, name: "files", background: false });
    Object.defineProperty(window, "agentClient", { configurable: true,
      value: { getMcpServers, listMcpCatalog, installMcpCatalogEntry } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    expect(listMcpCatalog).not.toHaveBeenCalled();
    await screen.findByText("등록된 MCP 서버가 없어요.");
    fireEvent.click(screen.getByRole("button", { name: "카탈로그 불러오기" }));
    await screen.findByText("파일 읽기 도구");
    expect(screen.getByText(/실행: uvx files-mcp/)).toBeTruthy();
    expect(screen.getByText(/설치 소스: https:\/\/example\/repo @ v1/)).toBeTruthy();
    // 필수 env 없이 설치하면 거절하고 요청을 보내지 않는다.
    fireEvent.click(screen.getByRole("button", { name: "설치" }));
    expect((await screen.findByRole("alert")).textContent).toContain("필수 입력 1개");
    expect(installMcpCatalogEntry).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/ROOT_DIR/), { target: { value: "/srv" } });
    fireEvent.click(screen.getByRole("button", { name: "설치" }));
    await waitFor(() => expect(installMcpCatalogEntry)
      .toHaveBeenCalledWith({ name: "files", env: { ROOT_DIR: "/srv" }, enable: true }, connection));
    await screen.findByText(/카탈로그 설치를 저장했어요/);
    await waitFor(() => expect(listMcpCatalog).toHaveBeenCalledTimes(2));
    // 자동 조회 1회 + 설치 후 재조회 1회
    await waitFor(() => expect(getMcpServers).toHaveBeenCalledTimes(2));
  });

  it("tracks background install via action status until exit and re-queries", async () => {
    const bgEntry = { ...catalogEntry, name: "big", requiredEnv: [], needsInstall: true };
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [], skipped: 0 });
    const listMcpCatalog = vi.fn().mockResolvedValue({ entries: [bgEntry], skipped: 0 });
    const installMcpCatalogEntry = vi.fn().mockResolvedValue(
      { ok: true, name: "big", background: true, action: "mcp-install-big-abcd1234" });
    const getMcpActionStatus = vi.fn()
      .mockResolvedValueOnce({ name: "mcp-install-big-abcd1234", running: true, exitCode: null })
      .mockResolvedValueOnce({ name: "mcp-install-big-abcd1234", running: false, exitCode: 0 });
    Object.defineProperty(window, "agentClient", { configurable: true,
      value: { getMcpServers, listMcpCatalog, installMcpCatalogEntry, getMcpActionStatus } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("등록된 MCP 서버가 없어요.");
    fireEvent.click(screen.getByRole("button", { name: "카탈로그 불러오기" }));
    await screen.findByRole("button", { name: "설치" });
    fireEvent.click(screen.getByRole("button", { name: "설치" }));
    // 첫 폴링은 1.5초 뒤에 발생하므로 waitFor 기본 타임아웃(1초)보다 길게 잡는다.
    await waitFor(() => expect(getMcpActionStatus).toHaveBeenCalledWith("mcp-install-big-abcd1234", connection), { timeout: 4000 });
    await screen.findByText(/백그라운드 설치가 끝났어요\(종료 코드 0\)/, undefined, { timeout: 4000 });
    await waitFor(() => expect(listMcpCatalog).toHaveBeenCalledTimes(2));
  });

  it("reports a non-zero exit as failure without marking the entry installed locally", async () => {
    const bgEntry = { ...catalogEntry, name: "big", requiredEnv: [], needsInstall: true };
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [], skipped: 0 });
    const listMcpCatalog = vi.fn().mockResolvedValue({ entries: [bgEntry], skipped: 0 });
    const installMcpCatalogEntry = vi.fn().mockResolvedValue(
      { ok: true, name: "big", background: true, action: "mcp-install-big-abcd1234" });
    const getMcpActionStatus = vi.fn().mockResolvedValue(
      { name: "mcp-install-big-abcd1234", running: false, exitCode: 1 });
    Object.defineProperty(window, "agentClient", { configurable: true,
      value: { getMcpServers, listMcpCatalog, installMcpCatalogEntry, getMcpActionStatus } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("등록된 MCP 서버가 없어요.");
    fireEvent.click(screen.getByRole("button", { name: "카탈로그 불러오기" }));
    await screen.findByRole("button", { name: "설치" });
    fireEvent.click(screen.getByRole("button", { name: "설치" }));
    await screen.findByText(/백그라운드 설치가 실패했어요\(종료 코드 1\)/, undefined, { timeout: 4000 });
    expect(screen.getByRole("button", { name: "설치" })).toBeTruthy();
  });

  it("clears catalog state when the connection target changes", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [], skipped: 0 });
    const listMcpCatalog = vi.fn().mockResolvedValue({ entries: [catalogEntry], skipped: 0 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, listMcpCatalog } });
    const { rerender } = render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("등록된 MCP 서버가 없어요.");
    fireEvent.click(screen.getByRole("button", { name: "카탈로그 불러오기" }));
    await screen.findByText("파일 읽기 도구");
    rerender(<ManagementSurface connection={{ ...connection, profileId: "other" }} settings={settings} />);
    expect(screen.queryByText("파일 읽기 도구")).toBeNull();
  });

  it("shows a removal notice when the server returns an empty catalog stub", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [], skipped: 0 });
    const listMcpCatalog = vi.fn().mockResolvedValue({ entries: [], skipped: 0 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, listMcpCatalog } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("등록된 MCP 서버가 없어요.");
    fireEvent.click(screen.getByRole("button", { name: "카탈로그 불러오기" }));
    await screen.findByText(/내장 MCP 카탈로그가 없어/);
  });
});

describe("ManagementSurface MCP OAuth", () => {
  const oauthServer = { name: "remote", transport: "http", enabled: true };
  const headerServer = { name: "keyed", transport: "http", enabled: true, auth: "header" };
  const localServer = { name: "local", transport: "stdio", enabled: true };

  it("shows OAuth 인증 only for http servers without header auth", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({
      servers: [oauthServer, headerServer, localServer], skipped: 0,
    });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("remote · 켜짐");
    expect(screen.getAllByRole("button", { name: "OAuth 인증" })).toHaveLength(1);
  });

  it("runs start → openExternal → poll → approved and reloads the same profile", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [oauthServer], skipped: 0 });
    const startMcpOauth = vi.fn().mockResolvedValue({
      flowId: "f1", serverName: "remote", status: "authorization_required",
      authorizationUrl: "https://provider.example/auth?state=s",
    });
    const getMcpOauthFlow = vi.fn().mockResolvedValue({
      flowId: "f1", serverName: "remote", status: "approved", tools: [{ name: "read" }, { name: "write" }],
    });
    const openExternal = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getMcpServers, startMcpOauth, getMcpOauthFlow, openExternal },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("remote · 켜짐");
    fireEvent.click(screen.getByRole("button", { name: "OAuth 인증" }));

    await waitFor(() => expect(startMcpOauth).toHaveBeenCalledWith("remote", connection));
    await waitFor(() => expect(openExternal).toHaveBeenCalledWith("https://provider.example/auth?state=s"));
    await waitFor(() => expect(getMcpOauthFlow).toHaveBeenCalledWith("f1", connection));
    await screen.findByText(/remote OAuth 인증을 완료했어요\. 서버가 확인한 도구 2개/);
    expect(getMcpServers).toHaveBeenCalledTimes(2);
  });

  it("cancels the in-flight flow server-side and reports the cancel distinctly", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [oauthServer], skipped: 0 });
    const startMcpOauth = vi.fn().mockResolvedValue({
      flowId: "f2", serverName: "remote", status: "authorization_required",
      authorizationUrl: "https://provider.example/auth?state=s",
    });
    const getMcpOauthFlow = vi.fn().mockResolvedValue({
      flowId: "f2", serverName: "remote", status: "authorization_required",
    });
    const cancelMcpOauthFlow = vi.fn().mockResolvedValue({ ok: true, status: "error" });
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getMcpServers, startMcpOauth, getMcpOauthFlow, cancelMcpOauthFlow, openExternal: vi.fn() },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("remote · 켜짐");
    fireEvent.click(screen.getByRole("button", { name: "OAuth 인증" }));
    await screen.findByText(/브라우저에서 인증을 완료하면/);

    fireEvent.click(screen.getByRole("button", { name: "인증 취소" }));
    await waitFor(() => expect(cancelMcpOauthFlow).toHaveBeenCalledWith("f2", connection), { timeout: 4000 });
    await screen.findByText(/remote OAuth 인증을 취소했어요/);
  }, 8000);

  it("surfaces flow expiry and start failures as errors", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [oauthServer], skipped: 0 });
    const startMcpOauth = vi.fn().mockResolvedValue({
      flowId: "f3", serverName: "remote", status: "authorization_required",
      authorizationUrl: "https://provider.example/auth?state=s",
    });
    const getMcpOauthFlow = vi.fn().mockResolvedValue({ flowId: "f3", serverName: "remote", status: "expired", error: "만료" });
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getMcpServers, startMcpOauth, getMcpOauthFlow, openExternal: vi.fn() },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("remote · 켜짐");
    fireEvent.click(screen.getByRole("button", { name: "OAuth 인증" }));
    expect((await screen.findByRole("alert")).textContent).toContain("만료");
  });

  it("cancels the in-flight flow when the management window is hidden", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [oauthServer], skipped: 0 });
    const startMcpOauth = vi.fn().mockResolvedValue({
      flowId: "f4", serverName: "remote", status: "authorization_required",
      authorizationUrl: "https://provider.example/auth?state=s",
    });
    const getMcpOauthFlow = vi.fn().mockResolvedValue({
      flowId: "f4", serverName: "remote", status: "authorization_required",
    });
    const cancelMcpOauthFlow = vi.fn().mockResolvedValue({ ok: true, status: "error" });
    let hiddenHandler: (() => void) | undefined;
    const onManagementWindowHidden = vi.fn((handler: () => void) => {
      hiddenHandler = handler;
      return () => {};
    });
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getMcpServers, startMcpOauth, getMcpOauthFlow, cancelMcpOauthFlow, openExternal: vi.fn(), onManagementWindowHidden },
    });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("remote · 켜짐");
    fireEvent.click(screen.getByRole("button", { name: "OAuth 인증" }));
    await screen.findByText(/브라우저에서 인증을 완료하면/);

    // 창 닫기는 숨김이라 언마운트가 없다 — 통지가 진행 중 흐름을 취소해야 한다.
    act(() => hiddenHandler?.());
    await waitFor(() => expect(cancelMcpOauthFlow).toHaveBeenCalledWith("f4", connection), { timeout: 4000 });
  }, 8000);
});

describe("ManagementSurface MCP tool filter", () => {
  it("states the actual filter mode instead of claiming every tool is used", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [
      { name: "guarded", transport: "http", enabled: true, auth: "oauth", toolFilter: { exclude: ["delete_*"] } },
      { name: "open", transport: "http", enabled: true },
    ], skipped: 0 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("guarded · 켜짐");
    expect(screen.getByText('도구 이름 필터 · 제외한 이름·패턴 1개: "delete_*"')).toBeTruthy();
    expect(screen.getByText("HTTP · 인증 oauth")).toBeTruthy();
    expect(screen.getAllByText("도구 이름 필터가 없어요.")).toHaveLength(1);
  });
});

describe("ManagementSurface MCP filter label edge cases", () => {
  it("keeps an empty pattern visible, says exclude is ignored, and warns about coerced entries", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [
      { name: "blank", transport: "http", enabled: true, toolFilter: { include: [""] } },
      { name: "both", transport: "http", enabled: true, toolFilter: { include: ["read_*"], exclude: ["delete_all"] } },
      { name: "typed", transport: "http", enabled: true, toolFilter: { include: ["null"], coerced: true } },
      { name: "blocking", transport: "http", enabled: true, toolFilter: { include: ["123"], coerced: true } },
    ], skipped: 0 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByText("blank · 켜짐");
    expect(screen.getByText('도구 이름 필터 · 지정한 이름·패턴 1개로 제한: ""')).toBeTruthy();
    expect(screen.getByText('도구 이름 필터 · 지정한 이름·패턴 1개로 제한: "read_*" · exclude는 include가 있어 서버가 무시해요')).toBeTruthy();
    expect(screen.getByText(/"null" · 문자열이 아닌 항목은 앱이 텍스트로 바꿔 보여줘요\. 서버 표기와 다를 수 있어요/)).toBeTruthy();
    expect(screen.getByText('도구 이름 필터 · 지정한 이름·패턴 1개로 제한: "123" · 문자열이 아닌 항목은 앱이 텍스트로 바꿔 보여줘요. 서버 표기와 다를 수 있어요')).toBeTruthy();
    expect(screen.queryByText("도구 이름 필터가 없어요.")).toBeNull();
  });
});

describe("ManagementSurface MCP connection test", () => {
  const server = { name: "files", transport: "stdio", enabled: true };

  it("probes on explicit click, disables MCP actions, and clears results on reload", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [server], skipped: 0 });
    let finish!: (value: unknown) => void;
    const testMcpServer = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, testMcpServer } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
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
    const { container } = render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    await screen.findByRole("button", { name: "연결 테스트" });
    fireEvent.click(screen.getByRole("button", { name: "연결 테스트" }));
    expect((await screen.findByRole("alert")).textContent).toContain("성공으로 확인되지 않았어");
    // 서버 원문(로그 출력·명령 이름)이 서버 목록 영역에 새면 안 된다.
    // 전체 문서 검사는 "카탈로그" 같은 UI 정적 문구와 충돌하므로 목록 영역으로 한정한다.
    const listArea = container.querySelector(".mcp-servers-list");
    expect(listArea?.textContent).not.toContain("로그");
    expect(listArea?.textContent).not.toContain("npx");
  });

  it("surfaces an IPC rejection without wedging the button", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers: [server], skipped: 0 });
    const testMcpServer = vi.fn().mockRejectedValue(new Error("연결 테스트를 할 권한이 없어."));
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, testMcpServer } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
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
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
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
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
    fireEvent.click(await screen.findByRole("button", { name: "연결 테스트" }));
    expect((await screen.findByRole("alert")).textContent).toContain("OAuth 인증이 필요하거나 만료됐을 수 있어");
    expect(document.body.textContent).not.toContain("붙지 못했어");
  });

  it("shows no unrequested probe for server names inherited from Object.prototype", async () => {
    const getMcpServers = vi.fn().mockResolvedValue({ servers:
      ["constructor", "toString", "__proto__"].map((name) => ({ ...server, name })), skipped: 0 });
    const testMcpServer = vi.fn().mockResolvedValue({ ok: true, tools: [], prompts: 0, resources: 0 });
    Object.defineProperty(window, "agentClient", { configurable: true, value: { getMcpServers, testMcpServer } });
    render(<ManagementSurface connection={connection} settings={settings} />);
    selectArea("MCP 서버");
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

it("uses the main-process background-run restriction but permits list reads", async () => {
  const getProfiles = vi.fn().mockResolvedValue(["current", "other"]);
  const getToolsets = vi.fn().mockResolvedValue([]);
  Object.defineProperty(window, "agentClient", { configurable: true, value: { getProfiles, getToolsets } });
  const managementBlockReason = "실행 상태를 확인한 뒤 관리 설정을 바꿔줘.";
  render(<ManagementSurface connection={{ ...connection, runningCount: 1, managementBlockReason }} settings={settings} />);
  expect(screen.getByText(new RegExp(managementBlockReason))).toBeTruthy();
  // 목록 조회는 차단 조건과 무관하게 자동으로 진행된다.
  await screen.findByLabelText("서버 프로필 선택");
  expect(getProfiles).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "서버 프로필 목록 불러오기" })).toHaveProperty("disabled", false);
  expect(screen.getByRole("button", { name: "새 프로필 만들기" })).toHaveProperty("disabled", true);

  selectArea("도구");
  await waitFor(() => expect(getToolsets).toHaveBeenCalledOnce());
  expect(screen.getByRole("button", { name: "도구 구성 불러오기" })).toHaveProperty("disabled", false);
});
