import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface StoredActivity {
  id: string;
  kind: "started" | "completed";
  tool: string;
  detail?: string;
  error?: boolean;
  duration?: number;
  args?: unknown;
  result?: unknown;
  sessionId?: string;
  recordedAt: number;
}

export function parseActivityLog(raw: string): StoredActivity[] {
  const activities: StoredActivity[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    try {
      const parsed = JSON.parse(line) as Partial<StoredActivity>;
      if (typeof parsed.id !== "string" || typeof parsed.tool !== "string") {
        continue;
      }
      if (parsed.kind !== "started" && parsed.kind !== "completed") {
        continue;
      }
      activities.push({
        id: parsed.id,
        kind: parsed.kind,
        tool: parsed.tool,
        detail: typeof parsed.detail === "string" ? parsed.detail : undefined,
        error: parsed.error === true,
        duration: typeof parsed.duration === "number" ? parsed.duration : undefined,
        args: parsed.args,
        result: parsed.result,
        sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : undefined,
        recordedAt: typeof parsed.recordedAt === "number" ? parsed.recordedAt : 0,
      });
    } catch {
      // Truncated or corrupt JSONL lines are skipped so the app can still open.
    }
  }
  return activities;
}

export function filterActivitiesBySession(
  activities: StoredActivity[],
  sessionId?: string,
): StoredActivity[] {
  if (!sessionId) {
    return activities;
  }
  return activities.filter((activity) => activity.sessionId === sessionId);
}

export class ActivityLogStore {
  constructor(private readonly filePath: string) {}

  async append(activity: StoredActivity): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    await appendFile(this.filePath, `${JSON.stringify(activity)}\n`, "utf8");
  }

  async readAll(): Promise<StoredActivity[]> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      return parseActivityLog(raw);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      return [];
    }
  }
}
