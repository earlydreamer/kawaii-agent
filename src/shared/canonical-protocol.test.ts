import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCanonicalCreateParams, buildCanonicalResumeParams, buildCanonicalSubmitParams, CanonicalFenceStore,
  classifyCanonicalAdmission, createWireId, isUnnamedCanonicalTargetPrompt, normalizeCanonicalPrompt, parseCanonicalRefusal, synthesizeSnapshotPrompts, wireModeFromReady } from "./canonical-protocol";
import { escapeMultilineWireText, parseApprovalJobs } from "./approval-target";

afterEach(() => vi.unstubAllGlobals());

describe("canonical protocol", () => {
  it("requires an explicit authority flag", () => {
    expect(wireModeFromReady({ session_authority: true })).toBe("canonical");
    for (const value of [null, {}, { session_authority: "true" }, { session_authority: 1 }]) expect(wireModeFromReady(value)).toBe("legacy");
  });
  it("generates v4 identifiers on both fallback paths", () => {
    const regex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(255));
    vi.stubGlobal("crypto", { getRandomValues });
    expect(createWireId()).toMatch(regex);
    expect(getRandomValues).toHaveBeenCalledOnce();
    vi.stubGlobal("crypto", undefined);
    expect(createWireId()).toMatch(regex);
    vi.stubGlobal("crypto", { randomUUID: () => "native" });
    expect(createWireId()).toBe("native");
  });
  it("builds closed create, resume and submit shapes", () => {
    const legacy = { source: "desktop", close_on_disconnect: true, idempotency_key: "old", cols: 80, room_plumbing: true, lazy: true };
    const create = buildCanonicalCreateParams({ ...legacy, request_id: "r", reasoning_effort: "high", fast: true, profile: "", cwd: "/tmp" });
    expect(create).toEqual({ request_id: "r", source: "gui", reasoning: "high", service_tier: "priority", cwd: "/tmp" });
    expect(buildCanonicalCreateParams({ fast: false, service_tier: "flex", profile: "p" })).toMatchObject({ service_tier: "flex", profile: "p" });
    expect(buildCanonicalCreateParams({ fast: false })).toMatchObject({ service_tier: "normal" });
    expect(buildCanonicalCreateParams({}).request_id).toEqual(expect.any(String));
    expect(buildCanonicalResumeParams({ ...legacy, session_id: "s", profile: "" })).toEqual({ session_id: "s", source: "gui" });
    expect(buildCanonicalResumeParams({ session_id: "s", profile: "p" })).toMatchObject({ profile: "p" });
    expect(buildCanonicalSubmitParams({ ...legacy, session_id: "s", text: "t", submission_id: "i", profile: "", attachments: [] }))
      .toEqual({ session_id: "s", text: "t", submission_id: "i" });
    const rejectedSurface = buildCanonicalSubmitParams({ session_id: "s", text: "t", surface: "gui", profile: "p", attachments: [{ path: "x", mime: "image/png", extra: true } as { path: string; mime: string }] });
    expect(rejectedSurface).toMatchObject({ profile: "p", submission_id: expect.any(String), attachments: [{ path: "x", mime: "image/png" }] });
    expect(rejectedSurface).not.toHaveProperty("surface");
    expect(buildCanonicalSubmitParams({ session_id: "s", text: "t", surface: "hud" })).toMatchObject({ surface: "hud" });
    expect(buildCanonicalSubmitParams({ session_id: "s", text: "t", surface: "desktop" })).toMatchObject({ surface: "desktop" });
  });
  it("classifies admission without treating unknown as success", () => {
    expect(["started", "queued", "unknown", "terminal", "other", null].map(classifyCanonicalAdmission)).toEqual(["accepted", "queued", "unknown", "terminal", "unknown", "unknown"]);
  });
  it("normalizes live and snapshot prompts and rejects malformed input", () => {
    const approval = { kind: "approval", prompt_id: "a", execution_generation: 2, command: "ls", description: "run", choices: ["once", "deny", "always"] };
    const clarify = { kind: "clarify", prompt_id: "c", execution_generation: 2, question: "Which?", choices: ["one"], multi_select: false };
    expect(normalizeCanonicalPrompt("approval", "s", approval)).toMatchObject({ prompt_id: "a", execution_generation: 2, params: { request_id: "a", allow_permanent: true } });
    expect(normalizeCanonicalPrompt("clarify", "s", clarify)).toMatchObject({ params: { questions: [{ qid: "c", question: "Which?" }] } });
    expect(synthesizeSnapshotPrompts("s", { prompts: [approval, clarify, null, { ...approval, prompt_id: "" }] })).toEqual([
      normalizeCanonicalPrompt("approval", "s", approval), normalizeCanonicalPrompt("clarify", "s", clarify)]);
    for (const bad of [null, {}, { ...approval, execution_generation: NaN }, { ...approval, choices: [1] }, { ...approval, kind: "clarify" }])
      expect(normalizeCanonicalPrompt("approval", "s", bad)).toBeUndefined();
    expect(normalizeCanonicalPrompt("clarify", "s", { ...clarify, question: "" })).toBeUndefined();
    expect(normalizeCanonicalPrompt("approval", "s", { ...approval, kind: "access", path: "" })).toBeUndefined();
    expect(normalizeCanonicalPrompt("approval", "s", { ...approval, kind: "access", path: "/tmp" })).toBeDefined();
    expect(normalizeCanonicalPrompt("approval", "s", { ...approval, approval_kind: "access", path: "" })).toBeUndefined();
    expect(normalizeCanonicalPrompt("approval", "s", { ...approval, approval_kind: "network", host: "example.com" }))
      .toMatchObject({ params: { kind: "network", host: "example.com" } });
    const schedulePrompt = normalizeCanonicalPrompt("approval", "s", {
      ...approval,
      command: "",
      approval_kind: "schedule",
      description: "예약 작업 2개\r\n확인\u202e 필요",
      jobs: [{ index: 1, name: " 아침 요약 ", summary: "매일 09:00\u200b" }, { index: 2, name: "주간 보고", summary: "금요일 17:00" }],
      why: "  auto-suggest\u200b  ",
      optional: true,
    })!;
    expect(schedulePrompt).toMatchObject({
      params: {
        kind: "schedule",
        description: "예약 작업 2개\r\n확인\u202e 필요",
        jobs: [{ index: 1, name: " 아침 요약 ", summary: "매일 09:00\u200b" }, { index: 2, name: "주간 보고", summary: "금요일 17:00" }],
        why: "  auto-suggest\u200b  ",
        optional: true,
      },
    });
    expect(parseApprovalJobs(schedulePrompt.params.jobs)).toEqual([
      { index: 1, name: "아침 요약", summary: "매일 09:00\\u200b" },
      { index: 2, name: "주간 보고", summary: "금요일 17:00" },
    ]);
    expect(escapeMultilineWireText(schedulePrompt.params.description)).toBe("예약 작업 2개\n확인\\u202e 필요");
    expect(escapeMultilineWireText(schedulePrompt.params.why)).toBe("auto-suggest\\u200b");
    expect(normalizeCanonicalPrompt("approval", "s", { ...approval, kind: "schedule_edit", description: "시간 변경" }))
      .toMatchObject({ params: { kind: "schedule_edit", description: "시간 변경" } });
    expect(normalizeCanonicalPrompt("approval", "s", {
      ...approval,
      command: "paid_video",
      approval_kind: "spend",
      description: "5초 영상 생성 · 예상 $0.40",
      choices: ["once", "deny"],
    })).toMatchObject({
      params: { kind: "spend", command: "paid_video", description: "5초 영상 생성 · 예상 $0.40", choices: ["once", "deny"], allow_permanent: false },
    });
    expect(normalizeCanonicalPrompt("approval", "s", {
      ...approval,
      command: "paid_video",
      kind: "spend",
      description: "5초 영상 생성 · 예상 $0.40",
      choices: ["once", "deny"],
    })).toMatchObject({
      params: { kind: "spend", command: "paid_video", description: "5초 영상 생성 · 예상 $0.40", choices: ["once", "deny"], allow_permanent: false },
    });
    expect(normalizeCanonicalPrompt("clarify", "s", {
      ...clarify, created_at: 100, deadline_at: 160, remaining_s: 42.5, restored: true,
    })).toMatchObject({ createdAt: 100, deadlineAt: 160, remainingS: 42.5, restored: true });
    const badMeta = normalizeCanonicalPrompt("clarify", "s", {
      ...clarify, created_at: NaN, deadline_at: Infinity, remaining_s: "10", restored: "yes",
    })!;
    expect(badMeta).not.toHaveProperty("createdAt");
    expect(badMeta).not.toHaveProperty("deadlineAt");
    expect(badMeta).not.toHaveProperty("remainingS");
    expect(badMeta).not.toHaveProperty("restored");
    expect(synthesizeSnapshotPrompts("s", { prompts: "bad" })).toEqual([]);
    const boundary = {
      host: "device",
      availability: "verified",
      mounts: { scope: "listed", source: "configured", paths: ["/work"] },
      network: { policy: "off", source: "verified" },
    };
    const effect = { action: "send", recipients: ["ops@example.com"], reversible: null };
    expect(normalizeCanonicalPrompt("approval", "s", {
      ...approval,
      runs_on: "user device",
      boundary,
      effect,
      jobs: [{ index: 0, name: "broken" }],
    })).toMatchObject({
      params: {
        runs_on: "user device",
        boundary,
        effect,
        jobs: [{ index: 0, name: "broken" }],
      },
    });
    expect(isUnnamedCanonicalTargetPrompt("approval", { prompt_id: "p-1", approval_kind: "access" })).toBe(true);
    expect(isUnnamedCanonicalTargetPrompt("approval", { prompt_id: "p-2", approval_kind: "network", host: "  " })).toBe(true);
    expect(isUnnamedCanonicalTargetPrompt("approval", { prompt_id: "p-3", approval_kind: "access", path: "/work" })).toBe(false);
    expect(isUnnamedCanonicalTargetPrompt("approval", { prompt_id: "p-4", approval_kind: "command" })).toBe(false);
    expect(isUnnamedCanonicalTargetPrompt("clarify", { prompt_id: "p-5", approval_kind: "access" })).toBe(false);
  });
  it("extracts only known structured refusal fields", () => {
    expect(parseCanonicalRefusal(4001, { reason: "revision_conflict", revision: 3, execution_generation: 5, confirm: "token", message: "secret" }))
      .toEqual({ reason: "revision_conflict", revision: 3, executionGeneration: 5, confirm: "token" });
    expect(parseCanonicalRefusal(4001, { reason: "invalid_params", revision: Infinity, execution_generation: 1.5, confirm: 1 })).toEqual({ reason: "invalid_params" });
    expect(parseCanonicalRefusal(4001, { reason: "provider_reauth_required", field: " anthropic ", detail: " expired token " }))
      .toEqual({ reason: "provider_reauth_required", field: "anthropic", detail: "expired token" });
    expect(parseCanonicalRefusal(4001, { reason: "model_resolution_failed", field: "   ", detail: 123 }))
      .toEqual({ reason: "model_resolution_failed" });
    expect(parseCanonicalRefusal(4001, { reason: "stale_epoch" })).toEqual({ reason: "stale_epoch" });
    expect(parseCanonicalRefusal(4001, { reason: "stale_revision" })).toBeUndefined();
    expect(parseCanonicalRefusal(4002, { reason: "session_busy" })).toBeUndefined();
    expect(parseCanonicalRefusal(4001, null)).toBeUndefined();
  });
  it("keeps session fences monotonic and clears connection state only", () => {
    const store = new CanonicalFenceStore();
    store.adopt(undefined, "s", { revision: 4, executionGeneration: 7, subscriptionId: "sub" });
    store.adopt("", "s", { revision: 2, executionGeneration: 8 });
    store.adopt("default", "s", { revision: NaN, executionGeneration: 1.5 });
    store.adopt("other", "s", { revision: 1, subscriptionId: "other" });
    expect(store.get(undefined, "s")).toEqual({ revision: 4, executionGeneration: 8, subscriptionId: "sub" });
    expect(store.isStaleGeneration(undefined, "s", 7)).toBe(true);
    expect(store.isStaleGeneration(undefined, "s", 8)).toBe(false);
    expect(store.isStaleGeneration(undefined, "s", NaN)).toBe(false);
    store.clearConnectionState();
    expect(store.get(undefined, "s")).toEqual({ revision: 4, executionGeneration: 8 });
    expect(store.get("other", "s")).toEqual({ revision: 1 });
    store.deleteSession(undefined, "s");
    expect(store.get("default", "s")).toBeUndefined();
    expect(store.get("other", "s")).toEqual({ revision: 1 });
    store.clear();
    expect(store.get("other", "s")).toBeUndefined();
  });
});
