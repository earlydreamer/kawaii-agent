import { beforeEach, describe, expect, it, vi } from "vitest";

const fsMock = vi.hoisted(() => ({
  mkdir: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  rename: vi.fn(),
  rm: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => "C:\\temp\\agent-chat-settings-test" },
}));

vi.mock("node:fs/promises", () => fsMock);

import { defaultSettings, normalizeSettings, SettingsStore } from "./settings";

it("preserves only cron provenance for scoped selected sessions and pins, never a writable verdict", () => {
  const result = normalizeSettings({ connection: { ...defaultSettings.connection, routing: "pinned", sessionId: "opaque", sessionSource: "cron" },
    pinnedSessions: { scope: [{ id: "opaque", source: "cron", pinnedAt: 1 }] } });
  expect(result.settings.connection.sessionSource).toBe("cron");
  expect(result.settings.pinnedSessions?.scope[0]).toEqual({ id: "opaque", source: "cron", pinnedAt: 1 });
  const invalid = normalizeSettings({ connection: { ...defaultSettings.connection, routing: "pinned", sessionSource: "cron" },
    pinnedSessions: { scope: [{ id: "normal", source: "other" as never, pinnedAt: 1 }] } });
  expect(invalid.settings.connection.sessionSource).toBeUndefined();
  expect(invalid.settings.pinnedSessions?.scope[0].source).toBeUndefined();
});

const connection = {
  baseUrl: "http://127.0.0.1:9122",
  mode: "local-attach" as const,
  routing: "follow-active" as const,
};

beforeEach(() => {
  fsMock.mkdir.mockReset().mockResolvedValue(undefined);
  fsMock.readFile.mockReset();
  fsMock.writeFile.mockReset().mockResolvedValue(undefined);
  fsMock.rename.mockReset().mockResolvedValue(undefined);
  fsMock.rm.mockReset().mockResolvedValue(undefined);
});

describe("close behavior settings", () => {
  it("retains a valid local session target marker without changing old settings or credentials", () => {
    const old = { ...structuredClone(defaultSettings), connection: { ...connection, sessionId: "stored", sessionProfileId: "default" } };
    expect(normalizeSettings(old).settings).toEqual(old);
    const current = { ...old, connection: { ...old.connection, sessionTargetId: "a".repeat(64) } };
    expect(normalizeSettings(current).settings).toEqual(current);
    expect(normalizeSettings({ ...current, connection: { ...current.connection, sessionTargetId: "invalid" } }).settings).toEqual(old);
  });

  it("preserves an old remote address without labelling it Gateway and retains an explicit Gateway marker", () => {
    const old = { ...structuredClone(defaultSettings), connection: { ...connection, mode: "remote" as const, routing: "pinned" as const,
      baseUrl: "https://old-api.example", sessionId: "old-session" } };
    const normalized = normalizeSettings(old);
    expect(normalized.settings).toEqual(old);
    expect(normalized.settings.connection.transport).toBeUndefined();
    expect(normalizeSettings({ ...old, connection: { ...old.connection, transport: "gateway" } }).settings.connection.transport).toBe("gateway");
  });
  it("defaults new settings to tray", () => {
    expect(defaultSettings.closeBehavior).toBe("tray");
  });

  it("migrates a missing close behavior to tray", () => {
    const normalized = normalizeSettings({
      connection: {
        ...connection,
        sessionId: "session-1",
        sessionProfileId: "charlotte",
        sessionBaseUrl: "http://127.0.0.1:9122",
      },
    });

    expect(normalized.settings.closeBehavior).toBe("tray");
    expect(normalized.settings.connection).toMatchObject({
      sessionId: "session-1",
      sessionProfileId: "charlotte",
      sessionBaseUrl: "http://127.0.0.1:9122",
    });
    expect(normalized.migrated).toBe(true);
  });

  it("preserves both valid close behaviors", () => {
    const bounds = {
      windowBounds: defaultSettings.windowBounds,
      activityWindowBounds: defaultSettings.activityWindowBounds,
      petWindowBounds: defaultSettings.petWindowBounds,
    };
    const tray = normalizeSettings({ connection, closeBehavior: "tray", ...bounds });
    const quit = normalizeSettings({ connection, closeBehavior: "quit", ...bounds });

    expect(tray).toMatchObject({ settings: { closeBehavior: "tray" }, migrated: false });
    expect(quit).toMatchObject({ settings: { closeBehavior: "quit" }, migrated: false });
  });

  it("normalizes an invalid saved value to tray", () => {
    const normalized = normalizeSettings({
      connection,
      closeBehavior: "background" as never,
    });

    expect(normalized.settings.closeBehavior).toBe("tray");
    expect(normalized.migrated).toBe(true);
  });

  it("keeps loaded settings when the migration rewrite fails", async () => {
    fsMock.readFile.mockResolvedValue(JSON.stringify({
      connection: {
        ...connection,
        mode: "remote",
        routing: "pinned",
        sessionId: "session-preserved",
      },
      alwaysOnTop: false,
      clickThrough: true,
      characterState: "working",
    }));
    fsMock.writeFile.mockRejectedValue(new Error("disk full"));

    const loaded = await new SettingsStore().load();

    expect(loaded).toMatchObject({
      closeBehavior: "tray",
      alwaysOnTop: false,
      clickThrough: true,
      characterState: "working",
      connection: { mode: "remote", sessionId: "session-preserved" },
    });
  });
});

describe("window bounds settings", () => {
  it("adds independent defaults to settings that predate activity bounds", () => {
    const normalized = normalizeSettings({
      connection,
      closeBehavior: "tray",
      windowBounds: { x: 20, y: 30, width: 500, height: 650, displayId: 1 },
    });

    expect(normalized.settings.windowBounds).toEqual({
      x: 20,
      y: 30,
      width: 500,
      height: 650,
      displayId: 1,
    });
    expect(normalized.settings.activityWindowBounds).toEqual({ width: 560, height: 700 });
    expect(normalized.migrated).toBe(true);
  });

  it("falls back only the invalid window while preserving the other", () => {
    const normalized = normalizeSettings({
      connection,
      closeBehavior: "tray",
      windowBounds: { x: "outside", y: null, width: -1, height: 0, displayId: "missing" } as never,
      activityWindowBounds: { x: 100, y: 120, width: 600, height: 720, displayId: 2 },
    });

    expect(normalized.settings.windowBounds).toEqual({ width: 460, height: 640 });
    expect(normalized.settings.activityWindowBounds).toEqual({
      x: 100,
      y: 120,
      width: 600,
      height: 720,
      displayId: 2,
    });
    expect(normalized.migrated).toBe(true);
  });

  it("adds companion defaults to settings that predate the pet window", () => {
    const normalized = normalizeSettings({ connection, closeBehavior: "tray" });

    expect(normalized.settings.companionDetached).toBe(false);
    expect(normalized.settings.petWindowBounds).toEqual({ width: 180, height: 220 });
    expect(normalized.migrated).toBe(true);
  });

  it("keeps a valid saved pet position and detached flag", () => {
    const normalized = normalizeSettings({
      connection,
      closeBehavior: "tray",
      windowBounds: defaultSettings.windowBounds,
      activityWindowBounds: defaultSettings.activityWindowBounds,
      companionDetached: true,
      petWindowBounds: { x: 900, y: 700, width: 180, height: 220, displayId: 1 },
    });

    expect(normalized.settings.companionDetached).toBe(true);
    expect(normalized.settings.petWindowBounds).toEqual({
      x: 900, y: 700, width: 180, height: 220, displayId: 1,
    });
    expect(normalized.migrated).toBe(false);
  });
});

describe("SettingsStore write lifecycle", () => {
  it("serializes every settings write and flushes the pending queue", async () => {
    let releaseFirst!: () => void;
    fsMock.writeFile
      .mockImplementationOnce(() => new Promise<void>((resolve) => { releaseFirst = resolve; }))
      .mockResolvedValueOnce(undefined);
    const store = new SettingsStore();

    const first = store.save({ ...structuredClone(defaultSettings), alwaysOnTop: false });
    await vi.waitFor(() => expect(fsMock.writeFile).toHaveBeenCalledOnce());
    const second = store.save({ ...structuredClone(defaultSettings), clickThrough: true });
    let flushed = false;
    const flush = store.flush().then(() => { flushed = true; });
    await Promise.resolve();

    expect(fsMock.writeFile).toHaveBeenCalledOnce();
    expect(flushed).toBe(false);

    releaseFirst();
    await Promise.all([first, second, flush]);
    expect(fsMock.writeFile).toHaveBeenCalledTimes(2);
    expect(flushed).toBe(true);
  });

  it("merges bounds into the last persisted snapshot instead of transient edits", async () => {
    const store = new SettingsStore();
    const settings = structuredClone(defaultSettings);
    settings.connection.baseUrl = "http://127.0.0.1:9122";
    await store.save(settings);

    settings.connection.baseUrl = "http://pending.invalid";
    await store.saveWindowBounds("character", {
      x: 300,
      y: 200,
      width: 500,
      height: 680,
      displayId: 1,
    });

    const writes = fsMock.writeFile.mock.calls as unknown as Array<[string, string, string]>;
    const persisted = JSON.parse(writes[1][1]);
    expect(persisted.connection.baseUrl).toBe("http://127.0.0.1:9122");
    expect(persisted.windowBounds).toEqual({
      x: 300,
      y: 200,
      width: 500,
      height: 680,
      displayId: 1,
    });
  });

  it("persists pet bounds under their own key", async () => {
    const store = new SettingsStore();
    await store.save(structuredClone(defaultSettings));

    await store.saveWindowBounds("pet", { x: 800, y: 620, width: 180, height: 220, displayId: 1 });

    const writes = fsMock.writeFile.mock.calls as unknown as Array<[string, string, string]>;
    const persisted = JSON.parse(writes.at(-1)![1]);
    expect(persisted.petWindowBounds).toEqual({
      x: 800, y: 620, width: 180, height: 220, displayId: 1,
    });
  });
});
