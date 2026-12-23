/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { derivePetStatus, droppedFilesToAttachments, PET_DONE_BUBBLE_MS } from "./pet";

const base = {
  connection: { state: "connected" as const, sessionId: "s1" },
  pendingActions: [],
  activeRuns: [],
  characterState: "idle",
};

afterEach(() => {
  Reflect.deleteProperty(window, "agentClient");
});

describe("derivePetStatus", () => {
  it("waits idle when nothing is happening", () => {
    expect(derivePetStatus(base)).toMatchObject({ status: "idle", face: "idle" });
  });

  it("prioritizes pending approvals over running work and completion", () => {
    const status = derivePetStatus({
      ...base,
      pendingActions: [
        { generation: 1, sessionId: "s2", runId: "r2", actionId: "a2", kind: "approval", choices: ["deny"] },
      ],
      activeRuns: [{ runId: "r1", sessionId: "s1" }],
      lastDoneAt: Date.now(),
    });
    expect(status).toMatchObject({ status: "awaiting", face: "awaiting-action" });
    expect(status.badge).toBeUndefined();
    expect(status.bubble?.kind).toBe("approval");
  });

  it("counts multiple pending sessions in the badge", () => {
    const status = derivePetStatus({
      ...base,
      pendingActions: [
        { generation: 1, sessionId: "s1", runId: "r1", actionId: "a1", kind: "approval", choices: [] },
        { generation: 1, sessionId: "s2", runId: "r2", actionId: "a2", kind: "approval", choices: [] },
      ],
    });
    expect(status.badge).toBe(2);
    expect(status.bubble?.text).toBe("허용 대기 2건");
  });

  it("ignores submitting actions when counting", () => {
    const status = derivePetStatus({
      ...base,
      pendingActions: [
        { generation: 1, sessionId: "s1", runId: "r1", actionId: "a1", kind: "approval", choices: [], submission: "sending" as const },
      ],
    });
    expect(status.status).toBe("idle");
  });

  it("surfaces connection errors with a reconnect bubble", () => {
    const status = derivePetStatus({
      ...base,
      connection: { state: "error", message: "끊김" },
      activeRuns: [{ runId: "r1", sessionId: "s1" }],
    });
    expect(status).toMatchObject({ status: "error", face: "connection-error" });
    expect(status.bubble?.kind).toBe("connection");
  });

  it("shows the run failure bubble over active work", () => {
    const status = derivePetStatus({
      ...base,
      characterState: "error",
      error: "something broke",
      activeRuns: [{ runId: "r1", sessionId: "s1" }],
    });
    expect(status).toMatchObject({ status: "error", face: "error" });
    expect(status.bubble?.kind).toBe("error");
  });

  it("reports working while any session runs, keeping busy faces", () => {
    expect(derivePetStatus({
      ...base,
      characterState: "speaking",
      activeRuns: [{ runId: "r1", sessionId: "s1" }],
    })).toMatchObject({ status: "working", face: "speaking" });
    expect(derivePetStatus({
      ...base,
      characterState: "idle",
      activeRuns: [{ runId: "r2", sessionId: "s2" }],
    })).toMatchObject({ status: "working", face: "working" });
  });

  it("counts multiple running sessions in the badge", () => {
    const status = derivePetStatus({
      ...base,
      activeRuns: [
        { runId: "r1", sessionId: "s1" },
        { runId: "r2", sessionId: "s2" },
        { runId: "r3", sessionId: "s3" },
      ],
    });
    expect(status).toMatchObject({ status: "working" });
    expect(status.badge).toBe(3);
  });

  it("shows the done bubble briefly after a run completes", () => {
    const done = derivePetStatus({ ...base, lastDoneAt: 1000, now: 1000 + 100 });
    expect(done).toMatchObject({ status: "done", face: "done" });
    expect(done.bubble?.kind).toBe("done");
    const settled = derivePetStatus({ ...base, lastDoneAt: 1000, now: 1000 + PET_DONE_BUBBLE_MS + 1 });
    expect(settled.status).toBe("idle");
  });
});

describe("droppedFilesToAttachments", () => {
  it("routes images to the image slot and other files to the file slot", async () => {
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getFilePath: vi.fn(() => "C:/dropped/note.txt") },
    });
    const image = new File([new Uint8Array(100)], "shot.png", { type: "image/png" });
    const file = new File([new Uint8Array(10)], "note.txt", { type: "text/plain" });

    const result = await droppedFilesToAttachments([image, file], true);

    expect(result.image?.[0]?.name).toBe("shot.png");
    expect(result.image?.[0]?.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(result.file).toMatchObject([{ name: "note.txt", path: "C:/dropped/note.txt" }]);
    expect(result.error).toBeUndefined();
  });

  it("reads remote-mode files into base64 data", async () => {
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: { getFilePath: vi.fn(() => "") },
    });
    const file = new File([new Uint8Array(10)], "note.txt", { type: "text/plain" });

    const result = await droppedFilesToAttachments([file], false);

    expect(result.file?.[0]?.dataUrl?.startsWith("data:")).toBe(true);
    expect(result.file?.[0]?.path).toBeUndefined();
  });

  it("rejects oversized images and unusable files with an error", async () => {
    const big = new File([new Uint8Array(11 * 1024 * 1024)], "big.png", { type: "image/png" });
    const empty = new File([], "empty.txt", { type: "text/plain" });

    const result = await droppedFilesToAttachments([big, empty], false);

    expect(result.image).toBeUndefined();
    expect(result.file).toBeUndefined();
    expect(result.error).toBeTruthy();
  });

  it("reports when nothing attachable was dropped", async () => {
    const result = await droppedFilesToAttachments([], false);
    expect(result.error).toBe("첨부할 수 있는 파일이 없어요.");
  });
});
