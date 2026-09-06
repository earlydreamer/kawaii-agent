import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ActivityLogStore, filterActivitiesBySession, parseActivityLog } from "./activity-log";

describe("parseActivityLog", () => {
  it("skips truncated lines without throwing", () => {
    expect(parseActivityLog(
      `${JSON.stringify({ id: "a1", kind: "completed", tool: "terminal", recordedAt: 1 })}\n{"id":"broken`,
    )).toEqual([
      { id: "a1", kind: "completed", tool: "terminal", error: false, recordedAt: 1 },
    ]);
  });
});

describe("filterActivitiesBySession", () => {
  it("keeps only the requested session", () => {
    expect(filterActivitiesBySession([
      { id: "1", kind: "completed", tool: "a", recordedAt: 1, sessionId: "sess-1" },
      { id: "2", kind: "completed", tool: "b", recordedAt: 2, sessionId: "sess-2" },
      { id: "3", kind: "completed", tool: "unassigned", recordedAt: 3 },
    ], "sess-1").map((item) => item.id)).toEqual(["1"]);
  });
});

describe("ActivityLogStore", () => {
  it("appends jsonl and reads it back after restart", async () => {
    const directory = await mkdtemp(join(tmpdir(), "activity-log-"));
    const store = new ActivityLogStore(join(directory, "activity.jsonl"));
    await store.append({
      id: "run-1-0",
      kind: "completed",
      tool: "terminal",
      sessionId: "sess-1",
      recordedAt: 10,
      error: false,
    });
    await writeFile(join(directory, "activity.jsonl"), `${(await store.readAll()).map((row) => JSON.stringify(row)).join("\n")}\n{"partial`, "utf8");
    await expect(store.readAll()).resolves.toEqual([
      {
        id: "run-1-0",
        kind: "completed",
        tool: "terminal",
        sessionId: "sess-1",
        recordedAt: 10,
        error: false,
      },
    ]);
  });
});
