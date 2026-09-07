import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => "C:\\temp\\agent-chat-test" },
  safeStorage: {
    isEncryptionAvailable: () => false,
    decryptString: () => "",
    encryptString: () => Buffer.alloc(0),
  },
}));

import { AgentController } from "./controller";
import { defaultSettings } from "./settings";

afterEach(() => {
  vi.useRealTimers();
});

describe("AgentController quit lifecycle", () => {
  it("cancels local timers and active observation state", async () => {
    vi.useFakeTimers();
    const controller = new AgentController(() => undefined);
    const abortController = new AbortController();
    let timerFired = false;
    const internals = controller as unknown as {
      retryTimer?: ReturnType<typeof setTimeout>;
      retryAttempts: number;
      activeRunAbortController?: AbortController;
      activeRun?: { runId: string; sessionId: string };
      client?: object;
      capabilities?: object;
    };
    internals.retryTimer = setTimeout(() => { timerFired = true; }, 1000);
    internals.retryAttempts = 2;
    internals.activeRunAbortController = abortController;
    internals.activeRun = { runId: "run-1", sessionId: "session-1" };
    internals.client = {};
    internals.capabilities = {};

    await controller.prepareForQuit();
    vi.runAllTimers();

    expect(timerFired).toBe(false);
    expect(abortController.signal.aborted).toBe(true);
    expect(controller.getActiveRunId()).toBeUndefined();
    expect(internals.retryTimer).toBeUndefined();
    expect(internals.retryAttempts).toBe(0);
    expect(internals.client).toBeUndefined();
    expect(internals.capabilities).toBeUndefined();
  });

  it("saves a close-policy-only change during an active run", async () => {
    const broadcast = vi.fn();
    const controller = new AgentController(broadcast);
    const save = vi.fn(async () => undefined);
    const internals = controller as unknown as {
      settingsStore: { save: typeof save };
      activeRun?: { runId: string; sessionId: string };
    };
    internals.settingsStore = { save };
    internals.activeRun = { runId: "run-1", sessionId: "session-1" };

    await controller.saveConnection({
      ...defaultSettings.connection,
      lockCurrentSessionModel: false,
      closeBehavior: "quit",
    });

    expect(controller.getSettings().closeBehavior).toBe("quit");
    expect(controller.getActiveRunId()).toBe("run-1");
    expect(save).toHaveBeenCalledOnce();
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({
      type: "connection.changed",
    }));
  });

  it("does not partially save close policy with an active connection change", async () => {
    const controller = new AgentController(() => undefined);
    const save = vi.fn(async () => undefined);
    const internals = controller as unknown as {
      settingsStore: { save: typeof save };
      activeRun?: { runId: string; sessionId: string };
    };
    internals.settingsStore = { save };
    internals.activeRun = { runId: "run-1", sessionId: "session-1" };

    await expect(controller.saveConnection({
      ...defaultSettings.connection,
      baseUrl: "http://127.0.0.1:9999",
      closeBehavior: "quit",
    })).rejects.toThrow("실행 중에는 연결 프로필이나 모델을 바꿀 수 없어.");

    expect(controller.getSettings().closeBehavior).toBe("tray");
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps the current close policy when persistence fails", async () => {
    const controller = new AgentController(() => undefined);
    const save = vi.fn(async () => { throw new Error("disk full"); });
    const internals = controller as unknown as {
      settingsStore: { save: typeof save };
      activeRun?: { runId: string; sessionId: string };
    };
    internals.settingsStore = { save };
    internals.activeRun = { runId: "run-1", sessionId: "session-1" };

    await expect(controller.saveConnection({
      ...defaultSettings.connection,
      closeBehavior: "quit",
    })).rejects.toThrow("disk full");

    expect(controller.getSettings().closeBehavior).toBe("tray");
    expect(controller.getActiveRunId()).toBe("run-1");
  });

  it("refreshes skills after a follow-active profile changes", async () => {
    const oldClient = { request: vi.fn(async () => ({ skills: { "/old": {} }, pairs: [] })) };
    const newClient = { request: vi.fn(async () => ({ skills: { "/new": {} }, pairs: [] })) };
    const oldConnection = { baseUrl: "http://127.0.0.1:8642", profileId: "old" };
    const newConnection = { baseUrl: "http://127.0.0.1:9122", profileId: "new" };
    const controller = new AgentController(() => undefined);
    const resolveLocalProfile = vi.fn(() => ({ name: "new", source: "active-profile" }));
    const internals = controller as unknown as {
      gateway?: { request: typeof newClient.request | typeof oldClient.request };
      conversation?: object;
      capabilities?: { features: { skills_api: boolean } };
      summary: { state: "connected" };
      resolvedConnection?: typeof oldConnection;
      profileResolver: { resolveLocalProfile: typeof resolveLocalProfile };
    };
    internals.gateway = oldClient;
    internals.conversation = {};
    internals.capabilities = { features: { skills_api: true } };
    internals.summary = { state: "connected" };
    internals.resolvedConnection = oldConnection;
    internals.profileResolver = { resolveLocalProfile };
    vi.spyOn(controller, "connect").mockImplementation(async () => {
      internals.gateway = newClient;
      internals.resolvedConnection = newConnection;
    });

    await expect(controller.listSkills()).resolves.toEqual([{ name: "new" }]);
    expect(resolveLocalProfile).toHaveBeenCalledWith(expect.objectContaining({ routing: "follow-active" }));
    expect(controller.connect).toHaveBeenCalledOnce();
    expect(oldClient.request).not.toHaveBeenCalled();
    expect(newClient.request).toHaveBeenCalledExactlyOnceWith("commands.catalog", undefined);
  });

  it("keeps both window roles in the latest settings snapshot", async () => {
    const controller = new AgentController(() => undefined);
    const saveWindowBounds = vi.fn(async (_role: string, _bounds: object) => undefined);
    const internals = controller as unknown as {
      settingsStore: { saveWindowBounds: typeof saveWindowBounds };
    };
    internals.settingsStore = { saveWindowBounds };

    await Promise.all([
      controller.persistWindowState("character", {
        x: 10, y: 20, width: 480, height: 660, displayId: 1,
      }),
      controller.persistWindowState("activity", {
        x: 600, y: 40, width: 580, height: 710, displayId: 2,
      }),
    ]);

    expect(saveWindowBounds).toHaveBeenCalledTimes(2);
    expect(controller.getSettings()).toMatchObject({
      windowBounds: { x: 10, y: 20, width: 480, height: 660, displayId: 1 },
      activityWindowBounds: { x: 600, y: 40, width: 580, height: 710, displayId: 2 },
    });
  });
});
