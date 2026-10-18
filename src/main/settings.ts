import { app } from "electron";
import { mkdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  DEFAULT_ACTIVITY_WINDOW_BOUNDS,
  DEFAULT_CHARACTER_WINDOW_BOUNDS,
  DEFAULT_PET_WINDOW_BOUNDS,
  type CloseBehavior,
  type ConnectionProfile,
  type PersistedWindowRole,
  type SessionPin,
  type StoredSettings,
  type WindowBounds,
} from "../shared/protocol";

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
  windowBounds: { ...DEFAULT_CHARACTER_WINDOW_BOUNDS },
  activityWindowBounds: { ...DEFAULT_ACTIVITY_WINDOW_BOUNDS },
  companionDetached: false,
  petWindowBounds: { ...DEFAULT_PET_WINDOW_BOUNDS },
};

export class SettingsStore {
  private readonly filePath: string;
  private writeQueue = Promise.resolve();
  private persistedSettings = structuredClone(defaultSettings);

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
      this.persistedSettings = structuredClone(normalized.settings);
      return normalized.settings;
    } catch {
      const settings = structuredClone(defaultSettings);
      this.persistedSettings = structuredClone(settings);
      return settings;
    }
  }

  save(settings: StoredSettings): Promise<void> {
    const snapshot = structuredClone(settings);
    return this.enqueueWrite(() => snapshot);
  }

  saveWindowBounds(role: PersistedWindowRole, bounds: WindowBounds): Promise<void> {
    const snapshot = { ...bounds };
    return this.enqueueWrite(() => ({
      ...structuredClone(this.persistedSettings),
      ...(role === "character"
        ? { windowBounds: snapshot }
        : role === "pet"
          ? { petWindowBounds: snapshot }
          : { activityWindowBounds: snapshot }),
    }));
  }

  flush(): Promise<void> {
    return this.writeQueue;
  }

  private enqueueWrite(settings: () => StoredSettings): Promise<void> {
    const directory = app.getPath("userData");
    const save = this.writeQueue.then(async () => {
      const snapshot = settings();
      await mkdir(directory, { recursive: true });
      const temporary = `${this.filePath}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(snapshot, null, 2), "utf8");
        await rename(temporary, this.filePath);
      } finally { await rm(temporary, { force: true }).catch(() => undefined); }
      this.persistedSettings = snapshot;
    });
    this.writeQueue = save.catch(() => undefined);
    return save;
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
  const windowBounds = normalizeWindowBounds(value.windowBounds, DEFAULT_CHARACTER_WINDOW_BOUNDS);
  const activityWindowBounds = normalizeWindowBounds(
    value.activityWindowBounds,
    DEFAULT_ACTIVITY_WINDOW_BOUNDS,
  );
  const petWindowBounds = normalizeWindowBounds(value.petWindowBounds, DEFAULT_PET_WINDOW_BOUNDS);
  const pinnedSessions = normalizePinnedSessions(value.pinnedSessions);
  const migrated = connectionMigrated
    || value.closeBehavior !== closeBehavior
    || windowBounds.migrated
    || activityWindowBounds.migrated
    || petWindowBounds.migrated
    || JSON.stringify(value.pinnedSessions ?? null) !== JSON.stringify(pinnedSessions ?? null);

  const connection: ConnectionProfile = {
    baseUrl: legacyLocalDefault ? DEFAULT_CHARLOTTE_URL : rawBaseUrl,
    mode,
    routing,
    ...(rawConnection.transport === "gateway" ? { transport: "gateway" as const } : {}),
    ...(typeof rawConnection.profileId === "string" && rawConnection.profileId.trim()
      ? { profileId: rawConnection.profileId.trim() }
      : {}),
    ...(connectionMigrated
      ? {}
      : {
          ...(typeof rawConnection.sessionId === "string" && rawConnection.sessionId
            ? { sessionId: rawConnection.sessionId }
            : {}),
          ...(rawConnection.sessionId && rawConnection.sessionSource === "cron" ? { sessionSource: "cron" as const } : {}),
          ...(typeof rawConnection.sessionProfileId === "string" && rawConnection.sessionProfileId
            ? { sessionProfileId: rawConnection.sessionProfileId }
            : {}),
          ...(typeof rawConnection.sessionBaseUrl === "string" && rawConnection.sessionBaseUrl
            ? { sessionBaseUrl: rawConnection.sessionBaseUrl }
            : {}),
          ...(typeof rawConnection.sessionTargetId === "string" && /^[a-f0-9]{64}$/.test(rawConnection.sessionTargetId)
            ? { sessionTargetId: rawConnection.sessionTargetId }
            : {}),
        }),
  };

  return {
    settings: {
      ...structuredClone(defaultSettings),
      ...value,
      connection,
      closeBehavior,
      windowBounds: windowBounds.value,
      activityWindowBounds: activityWindowBounds.value,
      companionDetached: value.companionDetached === true,
      petWindowBounds: petWindowBounds.value,
      preferredRunModel: typeof value.preferredRunModel === "string" && value.preferredRunModel.trim()
        ? value.preferredRunModel.trim()
        : undefined,
      preferredRunProvider: typeof value.preferredRunProvider === "string" && value.preferredRunProvider.trim()
        ? value.preferredRunProvider.trim()
        : undefined,
      avatarPack: typeof value.avatarPack === "string" && value.avatarPack.trim()
        ? value.avatarPack.trim()
        : undefined,
      lockCurrentSessionModel: value.lockCurrentSessionModel === true,
      sessionModelLock: isSessionModelLock(value.sessionModelLock) ? value.sessionModelLock : undefined,
      pinnedSessions,
    },
    migrated,
  };
}

/** 스코프당 고정 수 상한 — 설정 파일이 비정상적으로 커지는 것을 막는다. 추가 경로도 같은 상한을 강제한다. */
export const PINNED_SESSIONS_PER_SCOPE = 50;

function normalizePinnedSessions(value: unknown): Record<string, SessionPin[]> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, SessionPin[]> = {};
  for (const [scope, list] of Object.entries(value as Record<string, unknown>)) {
    if (!scope || !Array.isArray(list)) continue;
    const pins: SessionPin[] = [];
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue;
      const id = (entry as SessionPin).id;
      if (typeof id !== "string" || !id.trim()) continue;
      const title = (entry as SessionPin).title;
      const preview = (entry as SessionPin).preview;
      const pinnedAt = (entry as SessionPin).pinnedAt;
      pins.push({
        id: id.trim(),
        ...((entry as SessionPin).source === "cron" ? { source: "cron" as const } : {}),
        ...(typeof title === "string" && title ? { title } : {}),
        ...(typeof preview === "string" && preview ? { preview } : {}),
        pinnedAt: typeof pinnedAt === "number" && Number.isFinite(pinnedAt) ? pinnedAt : 0,
        ...((entry as SessionPin).missing === true ? { missing: true as const } : {}),
      });
      if (pins.length >= PINNED_SESSIONS_PER_SCOPE) break;
    }
    if (pins.length) out[scope] = pins;
  }
  return Object.keys(out).length ? out : undefined;
}

export function normalizeCloseBehavior(value: unknown): CloseBehavior {
  return value === "quit" ? "quit" : "tray";
}

function normalizeWindowBounds(
  value: unknown,
  fallback: Pick<WindowBounds, "width" | "height">,
): { value: WindowBounds; migrated: boolean } {
  const record = typeof value === "object" && value !== null
    ? value as Record<string, unknown>
    : undefined;
  const width = positiveInteger(record?.width) ?? fallback.width;
  const height = positiveInteger(record?.height) ?? fallback.height;
  const x = integer(record?.x);
  const y = integer(record?.y);
  const displayId = integer(record?.displayId);
  return {
    value: {
      width,
      height,
      ...(x === undefined ? {} : { x }),
      ...(y === undefined ? {} : { y }),
      ...(displayId === undefined ? {} : { displayId }),
    },
    migrated: !record
      || record.width !== width
      || record.height !== height
      || (record.x !== undefined && record.x !== x)
      || (record.y !== undefined && record.y !== y)
      || (record.displayId !== undefined && record.displayId !== displayId),
  };
}

function positiveInteger(value: unknown): number | undefined {
  const normalized = integer(value);
  return normalized !== undefined && normalized > 0 ? normalized : undefined;
}

function integer(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined;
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
