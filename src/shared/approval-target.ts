/**
 * 승인 요청 종류(`command`·`access`·`network`·`schedule`·`schedule_edit`).
 * 공식 v1.1.2 `ApprovalKind`와 `gateway/session_pending_controls.py`를 따른다.
 */
export type ApprovalKind = "command" | "access" | "network" | "schedule" | "schedule_edit";

/** 배치 예약 승인 카드(`schedule`)의 개별 작업 항목. `index`는 1-based 정수다. */
export interface ApprovalJob {
  index: number;
  name: string;
  summary: string;
}

/**
 * 승인 요청이 명령이 아니라 폴더(`access`)나 사이트(`network`)를 묻는 경우의 대상.
 * 공식 v0.23.4 `ApprovalRequestParams.kind`와 Desktop `store/prompts.ts`의 `approvalKindFields`를 따른다.
 * `kind`가 없거나 알 수 없는 값이면 명령 카드로 읽는다.
 */
export type ApprovalTarget =
  | { kind: "access"; path: string; access?: "read" | "read_write"; risk?: string }
  | { kind: "network"; host: string; label?: string; risk?: string };

const APPROVAL_KINDS = new Set<ApprovalKind>(["command", "access", "network", "schedule", "schedule_edit"]);

export function parseApprovalKind(value: unknown): ApprovalKind | undefined {
  return typeof value === "string" && APPROVAL_KINDS.has(value as ApprovalKind)
    ? (value as ApprovalKind)
    : undefined;
}

// 그려지지 않거나 줄을 끝내거나 주변 글자 순서를 바꾸는 코드 포인트. 공식 Desktop처럼 escape로 보여 준다.
const HIDDEN_CHARS = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}⠀]/gu;
// Preserve normal newlines, tabs, and emoji joiner/presentation code points while escaping hidden BiDi/control chars.
const HIDDEN_CHARS_KEEP_NEWLINE = /(?![\n\t\u200d\ufe0f])[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}⠀]/gu;
// U+0020이 아닌 공백류와 U+2423은 이름 안에서 escape로 보여, 공백만 다른 두 이름이 같아 보이지 않게 한다.
const LOOKALIKE_SPACES = /(?! )[\p{Zs}␣]/gu;

function escapeHiddenChar(char: string): string {
  const code = char.codePointAt(0) ?? 0;
  const hex = code.toString(16);
  return code < 0x100 ? `\\x${hex.padStart(2, "0")}` : code < 0x10000 ? `\\u${hex.padStart(4, "0")}` : `\\U${hex.padStart(8, "0")}`;
}

/** 보낸 쪽의 설명 문장: 앞뒤 공백을 자르고 숨은 문자를 보이게 한다. */
function wireText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().replace(HIDDEN_CHARS, escapeHiddenChar) : undefined;
}

/** Escape hidden characters in multiline descriptions while preserving normal newlines. */
export function escapeMultilineWireText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  return normalized ? normalized.replace(HIDDEN_CHARS_KEEP_NEWLINE, escapeHiddenChar) : undefined;
}

/** 폴더·사이트·라벨 이름: 자르지 않고, 양끝 공백은 "␣"로 보여 준다. 공백뿐인 이름은 이름이 아니다. */
function nameText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim()
    ? value.replace(HIDDEN_CHARS, escapeHiddenChar).replace(LOOKALIKE_SPACES, escapeHiddenChar)
      .replace(/^ +| +$/g, (spaces) => "␣".repeat(spaces.length))
    : undefined;
}

function isTargetKind(kind: unknown): kind is "access" | "network" {
  return kind === "access" || kind === "network";
}

/**
 * Validate and extract raw batched schedule jobs without display escaping.
 * Used during protocol normalization so downstream consumers apply display escaping once.
 */
export function parseRawApprovalJobs(value: unknown): ApprovalJob[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<number>();
  const jobs: ApprovalJob[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const item = row as Record<string, unknown>;
    if (typeof item.index !== "number" || !Number.isSafeInteger(item.index) || item.index <= 0 || seen.has(item.index)) continue;
    seen.add(item.index);
    const name = typeof item.name === "string" ? item.name : "";
    const summary = typeof item.summary === "string" ? item.summary : "";
    jobs.push({ index: item.index, name, summary });
  }
  return jobs.length > 0 ? jobs : undefined;
}

/** Parse batched schedule jobs for display (matches official Desktop `scheduleJobs` using `wireText`). */
export function parseApprovalJobs(value: unknown): ApprovalJob[] | undefined {
  const raw = parseRawApprovalJobs(value);
  if (!raw) return undefined;
  return raw.map((job) => ({
    index: job.index,
    name: wireText(job.name) ?? "",
    summary: wireText(job.summary) ?? "",
  }));
}

/**
 * Validate and normalize `include` for batched schedule approval cards.
 * Official v1.1.2 refuses allow without `include` on cards with `jobs` and refuses `include` on cards without `jobs`.
 */
export function normalizeApprovalInclude(
  jobs: readonly ApprovalJob[] | undefined,
  choice: string,
  include?: readonly number[],
): number[] | undefined {
  if (!jobs || jobs.length === 0 || choice === "deny") return undefined;
  if (!Array.isArray(include) || include.length === 0) {
    throw new Error("등록할 예약 작업을 하나 이상 선택해주세요.");
  }
  const allowed = new Set(jobs.map((job) => job.index));
  const picked = new Set<number>();
  for (const value of include) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || !allowed.has(value)) {
      throw new Error("선택한 예약 작업 번호가 올바르지 않아요.");
    }
    picked.add(value);
  }
  return [...picked].sort((a, b) => a - b);
}

export function approvalTarget(payload: Record<string, unknown>): ApprovalTarget | undefined {
  if (!isTargetKind(payload.kind)) return undefined;
  const risk = wireText(payload.risk);
  if (payload.kind === "access") {
    const path = nameText(payload.path);
    if (!path) return undefined;
    const access = payload.access === "read" || payload.access === "read_write" ? payload.access : undefined;
    return { kind: "access", path, ...(access ? { access } : {}), ...(risk ? { risk } : {}) };
  }
  const host = nameText(payload.host);
  if (!host) return undefined;
  const label = nameText(payload.label);
  return { kind: "network", host, ...(label ? { label } : {}), ...(risk ? { risk } : {}) };
}

/** 폴더·사이트 요청인데 대상을 밝히지 않은 경우. 공식 계약상 카드 없이 오류로 거절한다. */
export function approvalNamesNothing(payload: Record<string, unknown>): boolean {
  return isTargetKind(payload.kind) && !approvalTarget(payload);
}
