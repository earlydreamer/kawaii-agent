import { app } from "electron";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CloseBehavior, ConnectionProfile, StoredSettings } from "../shared/protocol";

const SETTINGS_FILE = "settings.json";
const LEGACY_LOCAL_URL = "http://127.0.0.1:8642";
export const DEFAULT_CHARLOTTE_URL = "http://127.0.0.1:9122";

export const defaultSettings: StoredSettings = {
  connection: {
    baseUrl: DEFAULT_CHARLOTTE_URL,
    mode: "local-attach",
    routing: "follow-active",
  },
  closeBehavior: "tray",
  alwaysOnTop: true,
  clickThrough: false,
  characterState: "idle",
  lockCurrentSessionModel: false,
  windowBounds: {
    width: 460,
    height: 640,
  },
};

export class SettingsStore {
  private readonly filePath: string;

  constructor() {
    this.filePath = join(app.getPath("userData"), SETTINGS_FILE);
  }

  async load(): Promise<StoredSettings> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as PartialStoredSettings;
      const normalized = normalizeSettings(parsed);
      if (normalized.migrated) {
        try {
          await this.save(normalized.settings);
        } catch {
          // Keep using the successfully loaded settings when a migration rewrite fails.
        }
      }
      return normalized.settings;
    } catch {
      return structuredClone(defaultSettings);
    }
  }

  async save(settings: StoredSettings): Promise<void> {
    const directory = app.getPath("userData");
    await mkdir(directory, { recursive: true });
    await writeFile(this.filePath, JSON.stringify(settings, null, 2), "utf8");
  }
}

type PartialStoredSettings = Partial<Omit<StoredSettings, "connection">> & {
  connection?: Partial<ConnectionProfile>;
};

export function normalizeSettings(value: PartialStoredSettings): {
  settings: StoredSettings;
  migrated: boolean;
} {
  const rawConnection = value.connection ?? {};
  const mode = rawConnection.mode === "remote" ? "remote" : "local-attach";
  const rawBaseUrl = typeof rawConnection.baseUrl === "string" && rawConnection.baseUrl.trim()
    ? rawConnection.baseUrl.trim()
    : defaultSettings.connection.baseUrl;
  const legacyLocalDefault = mode === "local-attach" && isSameUrl(rawBaseUrl, LEGACY_LOCAL_URL);
  const routing = rawConnection.routing === "pinned"
    ? "pinned"
    : rawConnection.routing === "follow-active"
      ? "follow-active"
      : legacyLocalDefault
        ? "follow-active"
        : mode === "local-attach"
          ? "pinned"
          : "pinned";
  const connectionMigrated = legacyLocalDefault || rawConnection.routing === undefined;
  const closeBehavior = normalizeCloseBehavior(value.closeBehavior);
  const migrated = connectionMigrated || value.closeBehavior !== closeBehavior;

  const connection: ConnectionProfile = {
    baseUrl: legacyLocalDefault ? DEFAULT_CHARLOTTE_URL : rawBaseUrl,
    mode,
    routing,
    ...(typeof rawConnection.profileId === "string" && rawConnection.profileId.trim()
      ? { profileId: rawConnection.profileId.trim() }
      : {}),
    ...(connectionMigrated
      ? {}
      : {
          ...(typeof rawConnection.sessionId === "string" && rawConnection.sessionId
            ? { sessionId: rawConnection.sessionId }
            : {}),
          ...(typeof rawConnection.sessionProfileId === "string" && rawConnection.sessionProfileId
            ? { sessionProfileId: rawConnection.sessionProfileId }
            : {}),
          ...(typeof rawConnection.sessionBaseUrl === "string" && rawConnection.sessionBaseUrl
            ? { sessionBaseUrl: rawConnection.sessionBaseUrl }
            : {}),
        }),
  };

  return {
    settings: {
      ...structuredClone(defaultSettings),
      ...value,
      connection,
      closeBehavior,
      windowBounds: value.windowBounds
        ? { ...defaultSettings.windowBounds, ...value.windowBounds }
        : structuredClone(defaultSettings.windowBounds),
      preferredRunModel: typeof value.preferredRunModel === "string" && value.preferredRunModel.trim()
        ? value.preferredRunModel.trim()
        : undefined,
      preferredRunProvider: typeof value.preferredRunProvider === "string" && value.preferredRunProvider.trim()
        ? value.preferredRunProvider.trim()
        : undefined,
      lockCurrentSessionModel: value.lockCurrentSessionModel === true,
      sessionModelLock: isSessionModelLock(value.sessionModelLock) ? value.sessionModelLock : undefined,
    },
    migrated,
  };
}

export function normalizeCloseBehavior(value: unknown): CloseBehavior {
  return value === "quit" ? "quit" : "tray";
}

function isSameUrl(left: string, right: string): boolean {
  return left.replace(/\/$/, "").toLowerCase() === right.replace(/\/$/, "").toLowerCase();
}

function isSessionModelLock(value: unknown): value is {
  sessionId: string;
  model: string;
  provider: string;
} {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record.sessionId === "string" && Boolean(record.sessionId)
    && typeof record.model === "string" && Boolean(record.model)
    && typeof record.provider === "string" && Boolean(record.provider);
}
