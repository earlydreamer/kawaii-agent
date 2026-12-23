import { appendFile, mkdir, open, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import type { HarnessEvent } from "../shared/events";
import type { ActivityLogSnapshot, StoredActivity } from "../shared/activity-log";

/** 한 번에 읽는 파일 끝 범위(바이트). 그보다 앞의 기록은 파일에 남지만 이번 목록에서 빠진다. */
export const ACTIVITY_TAIL_BYTES = 4 * 1024 * 1024;
/** 한 번에 반환하는 최대 기록 수 */
export const ACTIVITY_MAX_RECORDS = 1_000;
/** 새 기록의 `args`·`result` 각각에 남기는 텍스트 상한(UTF-8 바이트) */
export const ACTIVITY_FIELD_MAX_BYTES = 32 * 1024;
/** 읽기 실패 안내. 파일 경로나 원문 오류는 renderer·로그로 넘기지 않는다. */
export const ACTIVITY_READ_ERROR_MESSAGE = "저장된 활동 기록을 읽지 못했어요. 파일 권한이나 디스크 상태를 확인해주세요.";

export class ActivityLogReadError extends Error {
  constructor() {
    super(ACTIVITY_READ_ERROR_MESSAGE);
    this.name = "ActivityLogReadError";
  }
}

type ActivityEvent = Extract<HarnessEvent, { type: "activity.started" | "activity.completed" }>;

/** 기록 당시 연결을 사람이 읽을 이름으로 적는다. 로컬은 프로필, 원격은 호스트와 프로필만 남긴다. */
export function activityConnectionLabel(target: { baseUrl: string; profileId?: string; localTargetId?: string }): string {
  let place = "로컬";
  if (!target.localTargetId) {
    try { place = new URL(target.baseUrl).host || "원격"; } catch { place = "원격"; }
  }
  return target.profileId ? `${place} · ${target.profileId}` : place;
}

/**
 * 새 기록의 `args`·`result`를 상한 안으로 줄인다. 기록 줄에 들어갈 JSON 텍스트의 UTF-8 크기로 재고,
 * 넘치면 앞부분(문자열은 그 자체, 그 밖의 값은 JSON 텍스트)과 생략 표시를 담은 문자열을 남긴다.
 * 남기는 문자열도 생략 표시와 JSON 이스케이프까지 포함해 상한을 넘지 않는다.
 */
export function capActivityValue(value: unknown, maxBytes = ACTIVITY_FIELD_MAX_BYTES): unknown {
  if (value === undefined) return undefined;
  let text: string | undefined;
  try { text = typeof value === "string" ? value : JSON.stringify(value); } catch { return "[저장할 수 없는 값이라 생략]"; }
  if (text === undefined) return value;
  // 문자열 원문이 이미 상한을 넘으면 JSON으로 인코딩해 볼 필요가 없다.
  if (Buffer.byteLength(text, "utf8") <= maxBytes && (typeof value !== "string" || jsonBytes(value) <= maxBytes)) return value;
  const source = text;
  const preview = (length: number) => {
    // 서로게이트 쌍의 앞쪽만 남기지 않도록 자르는 위치를 한 칸 당긴다.
    const code = source.charCodeAt(length - 1);
    const end = code >= 0xd800 && code <= 0xdbff ? length - 1 : length;
    return `${source.slice(0, end)}…(이후 ${source.length - end}자 생략)`;
  };
  // 한 글자는 JSON에서 1바이트 이상이므로 남길 길이는 maxBytes를 넘지 않는다.
  let low = 0;
  let high = Math.min(source.length, maxBytes);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (jsonBytes(preview(middle)) <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return preview(low);
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/**
 * 활동 이벤트를 저장 기록으로 바꾼다. 세션은 이벤트가 가진 값만 쓰고 현재 선택 세션으로 추정하지 않는다.
 * 연결 범위도 호출자가 확인한 현재 연결일 때만 남긴다.
 */
export function buildActivityRecord(
  event: ActivityEvent,
  connection: { scope: string; label: string } | undefined,
  recordedAt: number,
): StoredActivity {
  const started = event.type === "activity.started";
  return {
    id: event.id,
    kind: started ? "started" : "completed",
    tool: event.tool ?? "작업",
    detail: started ? event.preview : undefined,
    error: started ? false : event.error,
    duration: started ? undefined : event.duration,
    args: started ? capActivityValue(event.args) : undefined,
    result: started ? undefined : capActivityValue(event.result),
    sessionId: event.sessionId,
    runId: event.runId,
    connectionScope: connection?.scope,
    connectionLabel: connection?.label,
    recordedAt,
  };
}

/** JSONL 한 줄을 기록으로 읽는다. 해석할 수 없으면 undefined다. */
function parseActivityLine(line: string): StoredActivity | undefined {
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return undefined; }
  if (!parsed || typeof parsed !== "object") return undefined;
  const row = parsed as Record<string, unknown>;
  if (typeof row.id !== "string" || typeof row.tool !== "string") return undefined;
  if (row.kind !== "started" && row.kind !== "completed") return undefined;
  return {
    id: row.id,
    kind: row.kind,
    tool: row.tool,
    detail: typeof row.detail === "string" ? row.detail : undefined,
    error: row.error === true,
    duration: typeof row.duration === "number" ? row.duration : undefined,
    args: row.args,
    result: row.result,
    sessionId: typeof row.sessionId === "string" ? row.sessionId : undefined,
    runId: typeof row.runId === "string" ? row.runId : undefined,
    connectionScope: typeof row.connectionScope === "string" ? row.connectionScope : undefined,
    connectionLabel: typeof row.connectionLabel === "string" ? row.connectionLabel : undefined,
    recordedAt: typeof row.recordedAt === "number" ? row.recordedAt : 0,
  };
}

/**
 * 읽은 범위의 텍스트에서 최신 기록부터 거꾸로 모은다. 세션 필터를 먼저 적용한 뒤 상한을 적용하고,
 * 결과는 파일 순서(오래된 것부터)로 돌려준다. `hasOlder`는 범위 앞에 파일 내용이 더 있다는 뜻이다.
 */
export function parseRecentActivities(
  text: string,
  { hasOlder, sessionId, maxRecords = ACTIVITY_MAX_RECORDS }: { hasOlder: boolean; sessionId?: string; maxRecords?: number },
): Omit<ActivityLogSnapshot, "lastWriteFailureAt"> {
  const lines = text.split("\n");
  const activities: StoredActivity[] = [];
  let skippedLines = 0;
  for (let index = lines.length - 1; index >= 0; index--) {
    if (!lines[index].trim()) continue;
    const activity = parseActivityLine(lines[index]);
    if (!activity) {
      skippedLines++;
      continue;
    }
    if (sessionId && activity.sessionId !== sessionId) continue;
    if (activities.length === maxRecords) return { activities: activities.reverse(), skippedLines, truncated: true };
    activities.push(activity);
  }
  return { activities: activities.reverse(), skippedLines, truncated: hasOlder };
}

export class ActivityLogStore {
  /** 이번 실행의 마지막 저장 실패 시각. 경로·원문 오류는 남기지 않는다. */
  private lastWriteFailureAt?: number;

  constructor(private readonly filePath: string) {}

  async append(activity: StoredActivity): Promise<void> {
    try {
      await mkdir(dirname(this.filePath), { recursive: true });
      await appendFile(this.filePath, `${JSON.stringify(activity)}\n`, "utf8");
    } catch (error) {
      this.lastWriteFailureAt = Date.now();
      throw error;
    }
  }

  /**
   * 파일 끝의 제한된 범위만 읽어 최근 기록을 돌려준다. 파일이 없으면 빈 기록이고,
   * 권한·IO 실패는 고정 문구의 ActivityLogReadError로 reject한다. 파일은 읽기 전용으로만 연다.
   */
  async readRecent(sessionId?: string): Promise<ActivityLogSnapshot> {
    let handle: FileHandle;
    try {
      handle = await open(this.filePath, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { activities: [], skippedLines: 0, truncated: false, lastWriteFailureAt: this.lastWriteFailureAt };
      }
      throw new ActivityLogReadError();
    }
    try {
      const { size } = await handle.stat();
      // 읽기 범위는 파일 끝 ACTIVITY_TAIL_BYTES다. 범위 바로 앞 1바이트를 함께 읽어
      // 범위 첫 줄이 온전한지(앞 바이트가 줄바꿈인지) 판단한다.
      const tailStart = Math.max(0, size - ACTIVITY_TAIL_BYTES);
      const readStart = Math.max(0, tailStart - 1);
      const buffer = Buffer.alloc(size - readStart);
      let filled = 0;
      while (filled < buffer.length) {
        const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, readStart + filled);
        if (!bytesRead) break;
        filled += bytesRead;
      }
      let tail = buffer.subarray(0, filled);
      if (tailStart > 0) {
        // 범위 첫 줄은 앞부분이 범위 밖에 있을 수 있다. 손상 기록으로 세지 않고 버린다.
        const newline = tail.indexOf(0x0a);
        tail = tail.subarray(newline < 0 ? tail.length : newline + 1);
      }
      return {
        ...parseRecentActivities(tail.toString("utf8"), { hasOlder: tailStart > 0, sessionId }),
        lastWriteFailureAt: this.lastWriteFailureAt,
      };
    } catch {
      throw new ActivityLogReadError();
    } finally {
      await handle.close().catch(() => undefined);
    }
  }
}
