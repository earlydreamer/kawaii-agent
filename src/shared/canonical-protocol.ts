import { approvalNamesNothing, hasMalformedApprovalJobs, parseApprovalKind, parseRawApprovalJobs } from "./approval-target";

export type WireMode = "canonical" | "legacy";
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const integer = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value);
const nonempty = (value: unknown): value is string => typeof value === "string" && value.length > 0;

export function wireModeFromReady(payload: unknown): WireMode {
  return record(payload) && payload.session_authority === true ? "canonical" : "legacy";
}

export function createWireId(): string {
  const crypto = globalThis.crypto;
  if (typeof crypto?.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof crypto?.getRandomValues === "function") crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type CanonicalCreateInput = Record<string, unknown> & { request_id?: string; profile?: string };
export function buildCanonicalCreateParams(input: CanonicalCreateInput): Record<string, unknown> {
  const result: Record<string, unknown> = { request_id: input.request_id || createWireId(), source: "gui" };
  for (const key of ["cwd", "model", "provider", "toolsets", "reasoning", "title", "hidden", "follow_profile_config", "service_tier", "cwd_explicit", "project_id"]) {
    if (input[key] !== undefined) result[key] = input[key];
  }
  if (nonempty(input.reasoning_effort)) result.reasoning = input.reasoning_effort;
  if (!nonempty(result.service_tier)) delete result.service_tier;
  if (!nonempty(result.service_tier) && typeof input.fast === "boolean") result.service_tier = input.fast ? "priority" : "normal";
  if (nonempty(input.profile)) result.profile = input.profile;
  return result;
}

export interface CanonicalResumeInput { session_id: string; profile?: string }
export function buildCanonicalResumeParams(input: CanonicalResumeInput): Record<string, unknown> {
  return { session_id: input.session_id, source: "gui", ...(nonempty(input.profile) ? { profile: input.profile } : {}) };
}

const canonicalSubmitSurfaces = new Set(["desktop", "cli", "tui", "hud", "voice-live"]);
export interface CanonicalSubmitInput {
  session_id: string; text: string; submission_id?: string; surface?: string; profile?: string;
  attachments?: Array<{ path: string; mime: string }>;
}
export function buildCanonicalSubmitParams(input: CanonicalSubmitInput): Record<string, unknown> {
  return { session_id: input.session_id, text: input.text, submission_id: input.submission_id || createWireId(),
    ...(typeof input.surface === "string" && canonicalSubmitSurfaces.has(input.surface) ? { surface: input.surface } : {}),
    ...(nonempty(input.profile) ? { profile: input.profile } : {}),
    ...(input.attachments?.length ? { attachments: input.attachments.map(({ path, mime }) => ({ path, mime })) } : {}) };
}

export type CanonicalAdmission = "accepted" | "queued" | "unknown" | "terminal";
export function classifyCanonicalAdmission(status: unknown): CanonicalAdmission {
  return status === "started" ? "accepted" : status === "queued" ? "queued" : status === "terminal" ? "terminal" : "unknown";
}

export interface CanonicalPrompt {
  kind: "approval" | "clarify"; session_id: string; prompt_id: string; execution_generation: number;
  params: Record<string, unknown>;
  createdAt?: number;
  deadlineAt?: number;
  remainingS?: number;
  restored?: boolean;
}
const finiteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
export function normalizeCanonicalPrompt(kind: unknown, sessionId: string, prompt: unknown): CanonicalPrompt | undefined {
  if ((kind !== "approval" && kind !== "clarify") || !nonempty(sessionId) || !record(prompt) ||
      (prompt.kind !== undefined && prompt.kind !== kind && !(kind === "approval" && (prompt.kind === "access" || prompt.kind === "network" || prompt.kind === "schedule" || prompt.kind === "schedule_edit"))) ||
      !nonempty(prompt.prompt_id) || !integer(prompt.execution_generation)) return;
  if (prompt.choices !== undefined && (!Array.isArray(prompt.choices) || !prompt.choices.every(choice => typeof choice === "string"))) return;
  const choices = (prompt.choices ?? []) as string[];
  let params: Record<string, unknown>;
  if (kind === "approval") {
    const approvalKind = parseApprovalKind(prompt.approval_kind)
      ?? (prompt.kind !== "approval" ? parseApprovalKind(prompt.kind) : undefined);
    const kindCheck = approvalKind ? { ...prompt, kind: approvalKind } : prompt;
    if (approvalNamesNothing(kindCheck) || (prompt.command !== undefined && typeof prompt.command !== "string") ||
        (prompt.description !== undefined && typeof prompt.description !== "string") || !choices.length) return;
    const jobs = parseRawApprovalJobs(prompt.jobs);
    params = { session_id: sessionId, request_id: prompt.prompt_id, command: prompt.command, description: prompt.description,
      choices, allow_permanent: choices.includes("always"), ...(prompt.edit !== undefined ? { edit: prompt.edit } : {}) };
    for (const key of ["path", "access", "host", "label", "risk"]) if (prompt[key] !== undefined) params[key] = prompt[key];
    if (approvalKind) params.kind = approvalKind;
    if (jobs) params.jobs = jobs;
    else if (hasMalformedApprovalJobs(prompt.jobs)) params.jobs = prompt.jobs;
    if (typeof prompt.why === "string" && prompt.why.trim()) params.why = prompt.why;
    if (prompt.optional === true) params.optional = true;
    if (typeof prompt.runs_on === "string" && prompt.runs_on.trim()) params.runs_on = prompt.runs_on;
    if (record(prompt.boundary)) params.boundary = prompt.boundary;
    if (record(prompt.effect)) params.effect = prompt.effect;
  } else {
    if (prompt.questions !== undefined && (!Array.isArray(prompt.questions) || !prompt.questions.length ||
        !prompt.questions.every(question => record(question) && nonempty(question.question)))) return;
    if (prompt.questions === undefined && !nonempty(prompt.question)) return;
    params = { session_id: sessionId, ...(prompt.answers !== undefined ? { answers: prompt.answers } : {}),
      questions: prompt.questions ?? [{ qid: prompt.prompt_id, question: prompt.question, choices, multi_select: prompt.multi_select }] };
  }
  return {
    kind, session_id: sessionId, prompt_id: prompt.prompt_id, execution_generation: prompt.execution_generation, params,
    ...(finiteNumber(prompt.created_at) ? { createdAt: prompt.created_at } : {}),
    ...(finiteNumber(prompt.deadline_at) ? { deadlineAt: prompt.deadline_at } : {}),
    ...(finiteNumber(prompt.remaining_s) ? { remainingS: prompt.remaining_s } : {}),
    ...(typeof prompt.restored === "boolean" ? { restored: prompt.restored } : {}),
  };
}

/** True when a canonical approval prompt declares access/network without a target path or host. */
export function isUnnamedCanonicalTargetPrompt(kind: unknown, prompt: unknown): boolean {
  if (kind !== "approval" || !record(prompt)) return false;
  const approvalKind = parseApprovalKind(prompt.approval_kind)
    ?? (prompt.kind !== "approval" ? parseApprovalKind(prompt.kind) : undefined);
  const kindCheck = approvalKind ? { ...prompt, kind: approvalKind } : prompt;
  return approvalNamesNothing(kindCheck);
}

export function synthesizeSnapshotPrompts(sessionId: string, value: unknown): CanonicalPrompt[] {
  if (!record(value) || !Array.isArray(value.prompts)) return [];
  return value.prompts.flatMap(prompt => {
    const normalized = record(prompt) ? normalizeCanonicalPrompt(prompt.kind, sessionId, prompt) : undefined;
    return normalized ? [normalized] : [];
  });
}

const refusalReasons = ["revision_conflict", "stale_generation", "stale_epoch", "session_busy", "use_session_mutation_model", "confirmation_required",
  "provider_reauth_required", "model_resolution_failed",
  "invalid_params", "admission_conflict", "permission_denied", "not_found", "storage_unavailable", "runtime_draining", "runtime_retired", "profile_mismatch", "unknown_execution", "approval_not_pending"] as const;
export type CanonicalRefusalReason = typeof refusalReasons[number];
export interface CanonicalRefusal {
  reason: CanonicalRefusalReason;
  revision?: number;
  executionGeneration?: number;
  confirm?: string;
  detail?: string;
  field?: string;
}
export function parseCanonicalRefusal(code: unknown, errorData: unknown): CanonicalRefusal | undefined {
  if (code !== 4001 || !record(errorData) || typeof errorData.reason !== "string" || !refusalReasons.some(reason => reason === errorData.reason)) return;
  const detail = typeof errorData.detail === "string" && errorData.detail.trim().length > 0 ? errorData.detail.trim() : undefined;
  const field = typeof errorData.field === "string" && errorData.field.trim().length > 0 ? errorData.field.trim() : undefined;
  return { reason: errorData.reason as CanonicalRefusalReason,
    ...(integer(errorData.revision) ? { revision: errorData.revision } : {}),
    ...(integer(errorData.execution_generation) ? { executionGeneration: errorData.execution_generation } : {}),
    ...(typeof errorData.confirm === "string" ? { confirm: errorData.confirm } : {}),
    ...(detail !== undefined ? { detail } : {}),
    ...(field !== undefined ? { field } : {}) };
}

export interface CanonicalFence { revision?: number; executionGeneration?: number; subscriptionId?: string }
export class CanonicalFenceStore {
  private entries = new Map<string, CanonicalFence>();
  private key(profile: string | undefined, sessionId: string): string { return JSON.stringify([profile || "default", sessionId]); }
  get(profile: string | undefined, sessionId: string): CanonicalFence | undefined {
    const value = this.entries.get(this.key(profile, sessionId));
    return value ? { ...value } : undefined;
  }
  adopt(profile: string | undefined, sessionId: string, update: CanonicalFence): CanonicalFence {
    const key = this.key(profile, sessionId);
    const value = this.entries.get(key) ?? {};
    if (integer(update.revision) && (value.revision === undefined || update.revision >= value.revision)) value.revision = update.revision;
    if (integer(update.executionGeneration) && (value.executionGeneration === undefined || update.executionGeneration >= value.executionGeneration)) value.executionGeneration = update.executionGeneration;
    if (typeof update.subscriptionId === "string") value.subscriptionId = update.subscriptionId;
    this.entries.set(key, value);
    return { ...value };
  }
  isStaleGeneration(profile: string | undefined, sessionId: string, generation: unknown): boolean {
    const current = this.get(profile, sessionId)?.executionGeneration;
    return integer(generation) && current !== undefined && generation < current;
  }
  clearConnectionState(): void { for (const value of this.entries.values()) delete value.subscriptionId; }
  /** Runtime ids are unique only per server, so a different connection target starts an empty store. */
  clear(): void { this.entries.clear(); }
  deleteSession(profile: string | undefined, sessionId: string): void { this.entries.delete(this.key(profile, sessionId)); }
}
