import { beforeEach, describe, expect, it, vi } from "vitest";

const fsMock = vi.hoisted(() => ({
  mkdir: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => "C:\\temp\\agent-chat-settings-test" },
}));

vi.mock("node:fs/promises", () => fsMock);

import { defaultSettings, normalizeSettings, SettingsStore } from "./settings";

const connection = {
  baseUrl: "http://127.0.0.1:9122",
  mode: "local-attach" as const,
  routing: "follow-active" as const,
};

beforeEach(() => {
  fsMock.mkdir.mockReset().mockResolvedValue(undefined);
  fsMock.readFile.mockReset();
  fsMock.writeFile.mockReset().mockResolvedValue(undefined);
});

describe("close behavior settings", () => {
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
    const tray = normalizeSettings({ connection, closeBehavior: "tray" });
    const quit = normalizeSettings({ connection, closeBehavior: "quit" });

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
