import { describe, expect, it } from "vitest";
import { defaultSettings, normalizeSettings } from "./settings";

const connection = {
  baseUrl: "http://127.0.0.1:9122",
  mode: "local-attach" as const,
  routing: "follow-active" as const,
};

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
});
