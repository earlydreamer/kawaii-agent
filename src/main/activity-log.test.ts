import { appendFile, mkdtemp, open, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVITY_FIELD_MAX_BYTES,
  ACTIVITY_MAX_RECORDS,
  ACTIVITY_READ_ERROR_MESSAGE,
  ACTIVITY_TAIL_BYTES,
  ActivityLogReadError,
  ActivityLogStore,
  activityConnectionLabel,
  buildActivityRecord,
  capActivityValue,
  parseRecentActivities,
} from "./activity-log";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, open: vi.fn(actual.open), appendFile: vi.fn(actual.appendFile) };
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function tempLog(content?: string | Buffer): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "activity-log-"));
  const path = join(directory, "activity.jsonl");
  if (content !== undefined) await writeFile(path, content);
  return path;
}

function row(id: string, extra: Record<string, unknown> = {}): string {
  return `${JSON.stringify({ id, kind: "completed", tool: "terminal", recordedAt: 1, ...extra })}\n`;
}

/** 줄바꿈까지 포함해 정확히 `bytes` 바이트인 JSONL 한 줄 */
function exactLine(id: string, bytes: number): string {
  const base = JSON.stringify({ id, kind: "completed", tool: "t", recordedAt: 1, detail: "" });
  const line = `${JSON.stringify({ id, kind: "completed", tool: "t", recordedAt: 1, detail: "x".repeat(bytes - 1 - base.length) })}\n`;
  expect(Buffer.byteLength(line)).toBe(bytes);
  return line;
}

/** FileHandle.read가 실제로 읽은 바이트 합계를 센다. */
async function spyOnFileReads() {
  const probe = await tempLog("");
  const handle = await open(probe, "r");
  const prototype = Object.getPrototypeOf(handle) as { read: (...args: unknown[]) => Promise<{ bytesRead: number }> };
  await handle.close();
  const spy = vi.spyOn(prototype, "read");
  return async () => (await Promise.all(spy.mock.results.map((result) => result.value as Promise<{ bytesRead: number }>)))
    .reduce((total, result) => total + result.bytesRead, 0);
}

describe("activityConnectionLabel", () => {
  it("names local targets by profile and remote targets by host and profile only", () => {
    expect(activityConnectionLabel({ baseUrl: "http://127.0.0.1:45123", profileId: "default", localTargetId: "hash" })).toBe("로컬 · default");
    expect(activityConnectionLabel({ baseUrl: "", profileId: "work", localTargetId: "hash" })).toBe("로컬 · work");
    expect(activityConnectionLabel({ baseUrl: "https://nas.example:8642/hermes", profileId: "alice" })).toBe("nas.example:8642 · alice");
    expect(activityConnectionLabel({ baseUrl: "https://nas.example" })).toBe("nas.example");
    expect(activityConnectionLabel({ baseUrl: "not a url", profileId: "alice" })).toBe("원격 · alice");
  });
});

describe("capActivityValue", () => {
  it("keeps values within the limit untouched", () => {
    const value = { command: "ls", nested: [1, 2] };
    expect(capActivityValue(value)).toBe(value);
    expect(capActivityValue(undefined)).toBeUndefined();
    expect(capActivityValue("짧은 결과")).toBe("짧은 결과");
  });

  /** 저장 문자열이 기록 줄에서 차지하는 JSON 텍스트 크기 */
  const storedBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

  it("stores an oversized value as a JSON preview whose stored text, marker included, fits the limit", () => {
    const value = { output: "a".repeat(ACTIVITY_FIELD_MAX_BYTES) };
    const text = JSON.stringify(value);
    const capped = capActivityValue(value) as string;
    expect(typeof capped).toBe("string");
    const [kept, marker] = capped.split("…");
    expect(storedBytes(capped)).toBeLessThanOrEqual(ACTIVITY_FIELD_MAX_BYTES);
    expect(storedBytes(capped)).toBeGreaterThan(ACTIVITY_FIELD_MAX_BYTES - 8);
    expect(text.startsWith(kept)).toBe(true);
    expect(marker).toBe(`(이후 ${text.length - kept.length}자 생략)`);
  });

  it("cuts oversized strings on a character boundary without broken characters", () => {
    for (const value of ["가".repeat(20_000), "😀".repeat(20_000)]) {
      const capped = capActivityValue(value) as string;
      const kept = capped.slice(0, capped.lastIndexOf("…"));
      expect(storedBytes(capped)).toBeLessThanOrEqual(ACTIVITY_FIELD_MAX_BYTES);
      expect(storedBytes(capped)).toBeGreaterThan(ACTIVITY_FIELD_MAX_BYTES - 8);
      expect(kept).not.toContain("�");
      expect(kept).not.toMatch(/[\uD800-\uDBFF]$/);
      expect(value.startsWith(kept)).toBe(true);
      expect(capped.endsWith(`…(이후 ${value.length - kept.length}자 생략)`)).toBe(true);
    }
  });

  it("counts JSON escaping toward the limit", () => {
    for (const value of ["\"".repeat(20_000), "\u0001".repeat(10_000), "a".repeat(ACTIVITY_FIELD_MAX_BYTES - 1)]) {
      expect(Buffer.byteLength(value)).toBeLessThan(ACTIVITY_FIELD_MAX_BYTES);
      const capped = capActivityValue(value) as string;
      expect(capped).not.toBe(value);
      expect(capped).toMatch(/…\(이후 \d+자 생략\)$/);
      expect(storedBytes(capped)).toBeLessThanOrEqual(ACTIVITY_FIELD_MAX_BYTES);
    }
    const fits = "a".repeat(ACTIVITY_FIELD_MAX_BYTES - 2);
    expect(capActivityValue(fits)).toBe(fits);
  });
});

describe("buildActivityRecord", () => {
  const connection = { scope: "local-target-hash", label: "로컬 · default" };

  it("stores the connection scope, label and the event's own session", () => {
    expect(buildActivityRecord({ type: "activity.started", runId: "run", id: "run:1:start", tool: "terminal",
      preview: "ls", args: { command: "ls" }, sessionId: "sess-1" }, connection, 10)).toEqual({
      id: "run:1:start", kind: "started", tool: "terminal", detail: "ls", error: false, args: { command: "ls" },
      sessionId: "sess-1", runId: "run", connectionScope: "local-target-hash", connectionLabel: "로컬 · default", recordedAt: 10,
    });
    expect(buildActivityRecord({ type: "activity.completed", runId: "run", id: "run:1:complete", tool: "terminal",
      duration: 0.4, error: true, result: { exit: 1 }, sessionId: "sess-1" }, connection, 11)).toMatchObject({
      kind: "completed", error: true, duration: 0.4, result: { exit: 1 }, sessionId: "sess-1", connectionScope: "local-target-hash",
    });
  });

  it("does not invent a session or connection that the event did not carry", () => {
    const record = buildActivityRecord({ type: "activity.completed", runId: "run", id: "x", error: false }, undefined, 12);
    expect(record.sessionId).toBeUndefined();
    expect(record.connectionScope).toBeUndefined();
    expect(record.connectionLabel).toBeUndefined();
    expect(JSON.parse(JSON.stringify(record))).toEqual({ id: "x", kind: "completed", tool: "작업", error: false, runId: "run", recordedAt: 12 });
  });

  it("caps oversized args and result of new records without touching the live event", () => {
    const args = { content: "b".repeat(ACTIVITY_FIELD_MAX_BYTES * 2) };
    const started = buildActivityRecord({ type: "activity.started", runId: "run", id: "s", args }, connection, 1);
    expect(started.args).toMatch(/…\(이후 \d+자 생략\)$/);
    expect(args.content).toHaveLength(ACTIVITY_FIELD_MAX_BYTES * 2);
    const completed = buildActivityRecord({ type: "activity.completed", runId: "run", id: "c", error: false,
      result: "c".repeat(ACTIVITY_FIELD_MAX_BYTES + 1) }, connection, 1);
    expect(completed.result).toMatch(/^c+…\(이후 \d+자 생략\)$/);
    expect(Buffer.byteLength(JSON.stringify(completed.result))).toBeLessThanOrEqual(ACTIVITY_FIELD_MAX_BYTES);
  });
});

describe("parseRecentActivities", () => {
  it("counts unreadable lines, ignores blank lines and keeps file order", () => {
    const text = [row("a"), "{\"id\":\"broken\n", "\n", "not json\n", "{\"id\":1,\"kind\":\"completed\",\"tool\":\"x\"}\n", row("b"), "{\"partial"].join("");
    expect(parseRecentActivities(text, { hasOlder: false })).toEqual({
      activities: [
        expect.objectContaining({ id: "a" }),
        expect.objectContaining({ id: "b" }),
      ],
      skippedLines: 4,
      truncated: false,
    });
  });

  it("returns only the newest records up to the cap and reports older ones", () => {
    const text = Array.from({ length: 5 }, (_, index) => row(`r${index}`)).join("");
    expect(parseRecentActivities(text, { hasOlder: false, maxRecords: 3 })).toMatchObject({
      activities: [{ id: "r2" }, { id: "r3" }, { id: "r4" }], truncated: true,
    });
    expect(parseRecentActivities(text, { hasOlder: false, maxRecords: 5 }).truncated).toBe(false);
    expect(parseRecentActivities(text, { hasOlder: true, maxRecords: 5 }).truncated).toBe(true);
  });

  it("filters by session before applying the cap and never includes unassigned records", () => {
    const text = [
      row("s1-old", { sessionId: "s1" }), row("s2", { sessionId: "s2" }), row("legacy"),
      row("s1-mid", { sessionId: "s1" }), row("s1-new", { sessionId: "s1" }), row("s2-new", { sessionId: "s2" }),
    ].join("");
    expect(parseRecentActivities(text, { hasOlder: false, sessionId: "s1", maxRecords: 2 })).toMatchObject({
      activities: [{ id: "s1-mid" }, { id: "s1-new" }], truncated: true,
    });
    const all = parseRecentActivities(text, { hasOlder: false, sessionId: "s1" });
    expect(all.activities.map((activity) => activity.id)).toEqual(["s1-old", "s1-mid", "s1-new"]);
    expect(all.truncated).toBe(false);
  });

  it("keeps records without scope unclassified instead of borrowing any connection", () => {
    const text = row("legacy", { sessionId: "old" }) + row("scoped", { sessionId: "new", connectionScope: "scope-1", connectionLabel: "로컬 · default" });
    const [legacy, scoped] = parseRecentActivities(text, { hasOlder: false }).activities;
    expect(legacy).toMatchObject({ id: "legacy", sessionId: "old" });
    expect(legacy.connectionScope).toBeUndefined();
    expect(legacy.connectionLabel).toBeUndefined();
    expect(scoped).toMatchObject({ connectionScope: "scope-1", connectionLabel: "로컬 · default" });
  });
});

describe("ActivityLogStore", () => {
  it("appends jsonl and reads it back after restart without modifying the file", async () => {
    const path = await tempLog();
    const store = new ActivityLogStore(path);
    await store.append({ id: "run-1-0", kind: "completed", tool: "terminal", sessionId: "sess-1", recordedAt: 10, error: false,
      connectionScope: "scope-1", connectionLabel: "로컬 · default" });
    await appendFile(path, "{\"partial");
    const before = await readFile(path);
    await expect(new ActivityLogStore(path).readRecent()).resolves.toEqual({
      activities: [expect.objectContaining({ id: "run-1-0", sessionId: "sess-1", recordedAt: 10,
        connectionScope: "scope-1", connectionLabel: "로컬 · default" })],
      skippedLines: 1,
      truncated: false,
    });
    expect((await readFile(path)).equals(before)).toBe(true);
  });

  it("treats a missing file as an empty history", async () => {
    await expect(new ActivityLogStore(await tempLog()).readRecent()).resolves.toEqual({ activities: [], skippedLines: 0, truncated: false });
  });

  it("reads only the tail window of a large file and returns at most the record cap", async () => {
    const lines = Array.from({ length: 30_000 }, (_, index) => row(`r${index}`, { sessionId: index % 2 ? "odd" : "even", result: "r".repeat(120) }));
    const content = Buffer.from(lines.join(""));
    expect(content.length).toBeGreaterThan(ACTIVITY_TAIL_BYTES + 1);
    const path = await tempLog(content);
    const bytesRead = await spyOnFileReads();

    const snapshot = await new ActivityLogStore(path).readRecent();

    expect(await bytesRead()).toBeLessThanOrEqual(ACTIVITY_TAIL_BYTES + 1);
    expect(snapshot.activities).toHaveLength(ACTIVITY_MAX_RECORDS);
    expect(snapshot.activities[0].id).toBe(`r${30_000 - ACTIVITY_MAX_RECORDS}`);
    expect(snapshot.activities.at(-1)?.id).toBe("r29999");
    expect(snapshot).toMatchObject({ skippedLines: 0, truncated: true });
    expect((await readFile(path)).equals(content)).toBe(true);

    const odd = await new ActivityLogStore(path).readRecent("odd");
    expect(odd.activities).toHaveLength(ACTIVITY_MAX_RECORDS);
    expect(odd.activities.every((activity) => activity.sessionId === "odd")).toBe(true);
    expect(odd.activities.at(-1)?.id).toBe("r29999");
    expect(odd.truncated).toBe(true);
  });

  it("keeps a complete first line when the window starts exactly on a line boundary", async () => {
    const window = Array.from({ length: 512 }, (_, index) => exactLine(`w${index}`, 8192)).join("");
    expect(Buffer.byteLength(window)).toBe(ACTIVITY_TAIL_BYTES);
    const snapshot = await new ActivityLogStore(await tempLog(exactLine("head", 100) + window)).readRecent();
    expect(snapshot.activities).toHaveLength(512);
    expect(snapshot.activities[0].id).toBe("w0");
    expect(snapshot).toMatchObject({ skippedLines: 0, truncated: true });
  });

  it("treats a file one byte over the window as truncated and drops the line crossing the boundary", async () => {
    const rest = Array.from({ length: 511 }, (_, index) => exactLine(`w${index}`, 8192)).join("");
    const content = exactLine("head", 8193) + rest;
    expect(Buffer.byteLength(content)).toBe(ACTIVITY_TAIL_BYTES + 1);
    const snapshot = await new ActivityLogStore(await tempLog(content)).readRecent();
    expect(snapshot.activities).toHaveLength(511);
    expect(snapshot.activities[0].id).toBe("w0");
    expect(snapshot).toMatchObject({ skippedLines: 0, truncated: true });

    const exact = Array.from({ length: 512 }, (_, index) => exactLine(`w${index}`, 8192)).join("");
    await expect(new ActivityLogStore(await tempLog(exact)).readRecent()).resolves.toMatchObject({
      activities: expect.arrayContaining([expect.objectContaining({ id: "w0" })]), skippedLines: 0, truncated: false,
    });
  });

  it("drops a partial first line of the window without counting it as corrupt", async () => {
    const rest = Array.from({ length: 511 }, (_, index) => exactLine(`w${index}`, 8192)).join("");
    const content = exactLine("head", 100) + exactLine("cut", 8192 + 50) + rest;
    const snapshot = await new ActivityLogStore(await tempLog(content)).readRecent();
    expect(snapshot.activities).toHaveLength(511);
    expect(snapshot.activities.some((activity) => activity.id === "cut")).toBe(false);
    expect(snapshot).toMatchObject({ skippedLines: 0, truncated: true });

    const huge = `${JSON.stringify({ id: "huge", kind: "completed", tool: "t", detail: "h".repeat(ACTIVITY_TAIL_BYTES + 10) })}\n${row("after")}`;
    await expect(new ActivityLogStore(await tempLog(huge)).readRecent()).resolves.toMatchObject({
      activities: [{ id: "after" }], skippedLines: 0, truncated: true,
    });
  });

  it("rejects permission failures with a fixed message instead of an empty history", async () => {
    const path = await tempLog(row("a"));
    vi.mocked(open).mockRejectedValueOnce(Object.assign(new Error(`EACCES: permission denied, open '${path}'`), { code: "EACCES" }));
    const failure = await new ActivityLogStore(path).readRecent().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ActivityLogReadError);
    expect((failure as Error).message).toBe(ACTIVITY_READ_ERROR_MESSAGE);
    expect((failure as Error).message).not.toContain(path);
    expect((failure as Error).message).not.toContain("EACCES");
  });

  it("rejects IO failures while reading and closes the file", async () => {
    const close = vi.fn(async () => undefined);
    vi.mocked(open).mockResolvedValueOnce({
      stat: async () => ({ size: 10 }),
      read: async () => { throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" }); },
      close,
    } as unknown as Awaited<ReturnType<typeof open>>);
    await expect(new ActivityLogStore(await tempLog()).readRecent()).rejects.toThrow(ActivityLogReadError);
    expect(close).toHaveBeenCalledOnce();
  });

  it("remembers the last write failure time and reports it with later reads", async () => {
    const path = await tempLog();
    const store = new ActivityLogStore(path);
    vi.mocked(appendFile).mockRejectedValueOnce(Object.assign(new Error(`ENOSPC: no space left on device, write '${path}'`), { code: "ENOSPC" }));
    const before = Date.now();
    await expect(store.append({ id: "lost", kind: "started", tool: "t", recordedAt: 1 })).rejects.toThrow();
    const after = Date.now();

    const missing = await store.readRecent();
    expect(missing.activities).toEqual([]);
    expect(missing.lastWriteFailureAt).toBeGreaterThanOrEqual(before);
    expect(missing.lastWriteFailureAt).toBeLessThanOrEqual(after);

    await store.append({ id: "saved", kind: "started", tool: "t", recordedAt: 2 });
    const later = await store.readRecent();
    expect(later.activities.map((activity) => activity.id)).toEqual(["saved"]);
    expect(later.lastWriteFailureAt).toBe(missing.lastWriteFailureAt);
    expect(JSON.stringify(later)).not.toContain(path);
  });
});
