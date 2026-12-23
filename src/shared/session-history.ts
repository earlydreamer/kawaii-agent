import type { StoredActivity } from "./activity-log";
import { sessionDisplayText } from "./session-display";

/**
 * `GET /api/sessions/{id}/timeline` 한 행 — 서버에 남은 사용자 요청의 목차 항목.
 * `rowId`는 그 요청 메시지의 행 번호로 `messages/around`의 기준점이다.
 * `at`은 서버 timestamp(epoch 초, 소수 가능)를 ms로 정규화한 값이다.
 */
export interface SessionTimelineEntry {
  rowId: number;
  preview: string;
  at?: number;
}

/**
 * timeline 한 페이지. `nextCursor`는 다음 페이지를 요청할 때 `after_row_id`로
 * 돌려주는 값으로, 마지막으로 돌려받은 entry의 rowId다 — 첫 행 ID와 혼용하지 않는다.
 * `supported:false`는 이 서버가 요청 목차 endpoint를 제공하지 않음을 뜻한다.
 */
export interface SessionTimelinePage {
  sessionId: string;
  supported: boolean;
  entries: SessionTimelineEntry[];
  total?: number;
  hasMore: boolean;
  nextCursor?: number;
}

/** `messages/around`·`messages`에서 정규화한 한 메시지 — renderer에 필요한 표시 필드만 남긴다. */
export interface SessionHistoryMessage {
  id: number;
  role: string;
  /** `internal_notification`·`hidden` 등 서버 표시 구분. 없으면 실제 대화 행이다. */
  displayKind?: string;
  toolName?: string;
  toolCallId?: string;
  /** assistant의 호출 요청. tool 결과 메시지와 `tool_call_id`/`call_id`로 대응한다. */
  toolCalls?: { callId?: string; name?: string }[];
  /** call_id별 서버 제공 표시 이름(tool_call_labels). */
  toolCallLabels?: Record<string, string>;
  text: string;
  at?: number;
  finishReason?: string;
  /** 명시적 오류 표지가 있을 때만 true — 내용 추측으로 매기지 않는다. */
  error?: boolean;
  interrupted?: boolean;
}

/** 요청 한 건의 수행 과정에 표시하는 도구 호출 한 건. */
export interface SessionRequestStep {
  callId?: string;
  name: string;
  label?: string;
  at?: number;
  /** 결과 본문 앞부분 — 원문은 이어서 열어보는 상세에만 둔다. */
  excerpt?: string;
  error?: boolean;
}

/**
 * 요청의 결과 상태. 서버가 작업 성공을 직접 보고하지 않으므로
 * 최종 답변 유무와 범위 확인으로만 보수적으로 판정한다.
 * - `answered`: 범위가 확인됐고 assistant 답변 텍스트가 있다
 * - `partial`: 답변 텍스트는 있지만 범위 끝을 확인하지 못했다(조회 한도)
 * - `no-answer`: 범위는 확인됐는데 답변 텍스트가 없다 — 끊겼거나 답 없이 끝났을 수 있다
 * - `unconfirmed`: 답변도 범위 끝도 확인하지 못했다
 * - `error`: 명시적 오류 표지가 범위 안 메시지에 있다
 * - `interrupted`: 명시적 중단 표지가 있다
 */
export type SessionRequestStatus = "answered" | "partial" | "no-answer" | "unconfirmed" | "error" | "interrupted";

export interface SessionRequestDetail {
  /** 서버가 해석한 실제 세션 ID(압축 계보 해석으로 요청 ID와 다를 수 있다). */
  sessionId: string;
  rowId: number;
  /** 요청 메시지 본문 — 표시용으로 잘린다. */
  requestText: string;
  requestAt?: number;
  answerExcerpt?: string;
  status: SessionRequestStatus;
  steps: SessionRequestStep[];
  /** 범위 안 assistant 텍스트 메시지 수(답변 발췌 포함). */
  assistantNotes: number;
  /** 다음 요청 행이나 실제 사용자 메시지로 이 요청의 범위 끝을 확인했다. */
  scopeConfirmed: boolean;
  /** 조회 한도에 닿아 범위 끝을 확인하지 못했다 — 결과를 더 읽으면 이어질 수 있다. */
  truncated: boolean;
}

/** timeline 미지원 서버의 폴백 `messages` 조회에서 쓰는 표시용 한 행. */
export interface SessionMessageItem {
  id: number;
  role: string;
  displayKind?: string;
  toolName?: string;
  text: string;
  at?: number;
}

export interface SessionMessagePage {
  sessionId: string;
  messages: SessionMessageItem[];
  total?: number;
  hasMore: boolean;
}

export const SESSION_TIMELINE_PAGE_SIZE = 20;
export const SESSION_REQUEST_DETAIL_LIMIT = 60;
export const SESSION_MESSAGES_PAGE_SIZE = 60;

const REQUEST_TEXT_MAX = 600;
const ANSWER_EXCERPT_MAX = 240;
const STEP_EXCERPT_MAX = 160;

/** 표시용으로 자른다 — JSON 이스케이프를 거치지 않는 표시 텍스트이므로 글자 수 기준이다. */
function clip(text: string, max: number): string {
  const value = text.replace(/\s+/g, " ").trim();
  if (value.length <= max) return value;
  let end = max;
  const code = value.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${value.slice(0, end)}…`;
}

function optString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/** 서버 timestamp는 epoch 초(소수 가능) — ms로 정규화하고 이상 값은 생략한다. */
function epochSecondsToMs(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.round(value * 1000);
}

/** 메시지 content를 표시 텍스트로 — 문자열이 기본, 배열이면 text 조각을 잇는다. */
function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const row = part as Record<string, unknown>;
          if (typeof row.text === "string") return row.text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/** 서버가 명시한 중단 표지로 인정하는 display_kind·finish_reason 값. */
const INTERRUPT_MARKERS = new Set(["interrupted", "stopped", "cancelled", "canceled", "aborted"]);

/** 서버가 명시한 오류 표지만 인정한다 — 결과 내용을 추측해 오류로 매기지 않는다. */
function messageError(row: Record<string, unknown>): boolean {
  if (row.is_error === true || row.error === true) return true;
  if (optString(row.finish_reason) === "error") return true;
  if (optString(row.display_kind) === "error") return true;
  const meta = row.display_metadata;
  if (meta && typeof meta === "object") {
    const m = meta as Record<string, unknown>;
    if (m.error || m.error_message) return true;
  }
  // tool 결과 본문의 명시적 오류 필드(MCP is_error / error 문자열)만 본다.
  if (row.role === "tool" && typeof row.content === "string") {
    try {
      const parsed: unknown = JSON.parse(row.content);
      if (parsed && typeof parsed === "object") {
        const p = parsed as Record<string, unknown>;
        if (p.is_error === true) return true;
        if (typeof p.error === "string" && p.error.trim()) return true;
      }
    } catch { /* JSON이 아닌 결과는 오류 표지 없음으로 둔다 */ }
  }
  return false;
}

/** 서버가 명시한 중단 표지만 인정한다. */
function messageInterrupted(row: Record<string, unknown>): boolean {
  const kind = optString(row.display_kind);
  if (kind && INTERRUPT_MARKERS.has(kind)) return true;
  const reason = optString(row.finish_reason);
  if (reason && INTERRUPT_MARKERS.has(reason)) return true;
  const meta = row.display_metadata;
  if (meta && typeof meta === "object") {
    const m = meta as Record<string, unknown>;
    if (m.interrupted === true || m.cancelled === true || m.canceled === true) return true;
  }
  return false;
}

function normalizeMessage(row: unknown): SessionHistoryMessage | undefined {
  if (!row || typeof row !== "object") return undefined;
  const m = row as Record<string, unknown>;
  if (typeof m.id !== "number" || !Number.isFinite(m.id)) return undefined;
  const role = optString(m.role) ?? "";
  const toolCalls = Array.isArray(m.tool_calls)
    ? (m.tool_calls as unknown[]).flatMap((call) => {
        if (!call || typeof call !== "object") return [];
        const c = call as Record<string, unknown>;
        const fn = c.function && typeof c.function === "object" ? c.function as Record<string, unknown> : undefined;
        const name = optString(fn?.name) ?? optString(c.name);
        const callId = optString(c.call_id) ?? optString(c.id);
        return name || callId ? [{ callId, name }] : [];
      })
    : undefined;
  const labels = m.tool_call_labels && typeof m.tool_call_labels === "object"
    ? Object.fromEntries(Object.entries(m.tool_call_labels as Record<string, unknown>).flatMap(([key, value]) => {
        const text = value && typeof value === "object" ? optString((value as Record<string, unknown>).text) : undefined;
        return text ? [[key, text]] : [];
      }))
    : undefined;
  return {
    id: m.id,
    role,
    displayKind: optString(m.display_kind),
    toolName: optString(m.tool_name),
    toolCallId: optString(m.tool_call_id),
    toolCalls: toolCalls?.length ? toolCalls : undefined,
    toolCallLabels: labels && Object.keys(labels).length ? labels : undefined,
    text: messageText(m.content ?? m.display_content),
    at: epochSecondsToMs(m.timestamp),
    finishReason: optString(m.finish_reason),
    error: messageError(m) || undefined,
    interrupted: messageInterrupted(m) || undefined,
  };
}

function parseMessageRows(value: unknown): SessionHistoryMessage[] {
  if (!value || typeof value !== "object") throw new Error("메시지 응답 형식을 확인하지 못했어요.");
  const body = value as Record<string, unknown>;
  if (!Array.isArray(body.messages)) throw new Error("메시지 응답 형식을 확인하지 못했어요.");
  return (body.messages as unknown[]).flatMap((row) => {
    const parsed = normalizeMessage(row);
    return parsed ? [parsed] : [];
  });
}

/** 전체 대화 이력용이다. 관리 화면의 300자 미리보기와 달리 표시 본문을 자르지 않는다. */
export function parseSessionTranscriptRows(value: unknown): SessionHistoryMessage[] {
  if (!value || typeof value !== "object" || !Array.isArray((value as Record<string, unknown>).messages)) {
    throw new Error("메시지 응답 형식을 확인하지 못했어요.");
  }
  const rows = (value as { messages: unknown[] }).messages;
  const seen = new Set<number>();
  const result: SessionHistoryMessage[] = [];
  for (const raw of rows) {
    const message = normalizeMessage(raw);
    if (!message || !Number.isSafeInteger(message.id) || message.id <= 0 || seen.has(message.id)) {
      throw new Error("메시지 행의 식별자를 확인하지 못했어요.");
    }
    seen.add(message.id);
    const row = raw as Record<string, unknown>;
    if (row.display_content !== undefined) message.text = messageText(row.display_content);
    const display = sessionDisplayText(message.role, message.text, message.displayKind, row.display_metadata);
    if (display === null) {
      // 같은 row_id의 예전 표시도 지울 수 있게 본문 없는 표지만 남긴다.
      result.push({ id: message.id, role: message.role, text: "", displayKind: "hidden" });
      continue;
    }
    message.text = display;
    result.push(message);
  }
  return result;
}

/** `GET /api/sessions/{id}/timeline` 응답을 정규화한다. 형식이 다르면 throw. */
export function parseTimelineResponse(value: unknown, sessionId: string): SessionTimelinePage {
  if (!value || typeof value !== "object") throw new Error("요청 목차 응답 형식을 확인하지 못했어요.");
  const body = value as Record<string, unknown>;
  if (!Array.isArray(body.entries)) throw new Error("요청 목차 응답 형식을 확인하지 못했어요.");
  const pagination = body.pagination && typeof body.pagination === "object"
    ? body.pagination as Record<string, unknown>
    : {};
  const entries = (body.entries as unknown[]).flatMap((row): SessionTimelineEntry[] => {
    if (!row || typeof row !== "object") return [];
    const entry = row as Record<string, unknown>;
    if (typeof entry.row_id !== "number" || !Number.isFinite(entry.row_id)) return [];
    return [{
      rowId: entry.row_id,
      preview: typeof entry.preview === "string" ? entry.preview : "",
      at: epochSecondsToMs(entry.timestamp),
    }];
  });
  const nextCursor = typeof pagination.next_cursor === "number" && Number.isFinite(pagination.next_cursor)
    ? pagination.next_cursor
    : undefined;
  return {
    sessionId: optString(body.session_id) ?? sessionId,
    supported: true,
    entries,
    total: typeof pagination.total === "number" && Number.isFinite(pagination.total) ? pagination.total : undefined,
    // next_cursor가 없으면 더 불러올 방법이 없으므로 hasMore와 함께 닫는다.
    hasMore: pagination.has_more === true && nextCursor !== undefined,
    nextCursor,
  };
}

/**
 * `messages/around` 응답에서 요청 한 건의 수행 과정을 만든다.
 * 범위 끝은 `nextRowId`(목차의 다음 요청 행)나 범위 안에 나타난 다음 실제 사용자
 * 메시지(`role=user`·displayKind 없음) 중 먼저 오는 쪽이다. 둘 다 없고 응답이
 * 조회 한도를 다 썼으면(`hasNewer`) 범위 미확정이다 — 끝을 성공으로 읽지 않는다.
 */
export function buildRequestDetail(args: {
  sessionId: string;
  rowId: number;
  messages: SessionHistoryMessage[];
  nextRowId?: number;
  hasNewer: boolean;
}): SessionRequestDetail {
  const { sessionId, rowId, messages, nextRowId, hasNewer } = args;
  const scoped = messages.filter((message) => message.id >= rowId);
  const requestMessage = scoped.find((message) => message.id === rowId);

  // 범위 끝 후보: 목차의 다음 요청 행, 응답 안의 다음 실제 사용자 메시지.
  let boundary = nextRowId !== undefined && nextRowId > rowId ? nextRowId : undefined;
  const nextUserMessage = scoped.find((message) =>
    message.id > rowId && message.role === "user" && !message.displayKind);
  if (nextUserMessage && (boundary === undefined || nextUserMessage.id < boundary)) {
    boundary = nextUserMessage.id;
  }
  const inScope = boundary === undefined ? scoped : scoped.filter((message) => message.id < boundary);

  const labels = new Map<string, string>();
  for (const message of inScope) {
    for (const [callId, text] of Object.entries(message.toolCallLabels ?? {})) {
      if (!labels.has(callId)) labels.set(callId, text);
    }
  }

  const steps: SessionRequestStep[] = [];
  let answer: string | undefined;
  let assistantNotes = 0;
  let sawError = false;
  let sawInterrupted = false;
  for (const message of inScope) {
    // 정규화 시점의 플래그를 우선 보고, 표시 구분 값 자체도 표지로 인정한다.
    if (message.error || message.displayKind === "error" || message.finishReason === "error") sawError = true;
    if (message.interrupted || (message.displayKind && INTERRUPT_MARKERS.has(message.displayKind))
      || (message.finishReason && INTERRUPT_MARKERS.has(message.finishReason))) sawInterrupted = true;
    if (message.role === "assistant") {
      const text = message.text.trim();
      if (text && !message.displayKind) {
        assistantNotes += 1;
        answer = text;
      }
    } else if (message.role === "tool") {
      steps.push({
        callId: message.toolCallId,
        name: message.toolName ?? "도구",
        label: message.toolCallId ? labels.get(message.toolCallId) : undefined,
        at: message.at,
        excerpt: message.text ? clip(message.text, STEP_EXCERPT_MAX) : undefined,
        error: message.error,
      });
    }
  }

  // 범위 확정은 경계를 응답 안에서 실제로 봤거나 저장된 transcript 끝까지
  // 읽었을 때뿐이다. 다음 요청 행 번호를 목차에서 알아도 조회 창이 거기까지
  // 닿지 않았으면 범위 미확정 — 중간 답변을 완료로 읽지 않는다.
  const boundarySeen = boundary !== undefined && scoped.some((message) => message.id >= boundary);
  const truncated = !boundarySeen && hasNewer;
  const scopeConfirmed = boundarySeen || !hasNewer;
  let status: SessionRequestStatus;
  if (sawError) status = "error";
  else if (sawInterrupted) status = "interrupted";
  else if (answer !== undefined) status = scopeConfirmed ? "answered" : "partial";
  else if (boundary !== undefined && scopeConfirmed) status = "no-answer";
  else status = "unconfirmed";

  return {
    sessionId,
    rowId,
    requestText: clip(requestMessage?.text ?? "", REQUEST_TEXT_MAX),
    requestAt: requestMessage?.at,
    answerExcerpt: answer ? clip(answer, ANSWER_EXCERPT_MAX) : undefined,
    status,
    steps,
    assistantNotes,
    scopeConfirmed,
    truncated,
  };
}

/** `messages/around` 응답 본문을 정규화해 상세 계산에 넘긴다. */
export function parseMessagesAround(value: unknown, sessionId: string): {
  sessionId: string;
  messages: SessionHistoryMessage[];
  hasNewer: boolean;
  returned: number;
  limit?: number;
} {
  const body = value && typeof value === "object" ? value as Record<string, unknown> : undefined;
  const pagination = body?.pagination && typeof body.pagination === "object"
    ? body.pagination as Record<string, unknown>
    : {};
  const messages = parseMessageRows(value);
  const returned = typeof pagination.returned === "number" && Number.isFinite(pagination.returned)
    ? pagination.returned
    : messages.length;
  const limit = typeof pagination.limit === "number" && Number.isFinite(pagination.limit)
    ? pagination.limit
    : undefined;
  // has_newer가 없으면 반환 수가 한도에 닿았는지로 더 있는지를 추정한다.
  const hasNewer = pagination.has_newer === true
    || (pagination.has_newer === undefined && limit !== undefined && returned >= limit);
  return {
    sessionId: optString(body?.session_id) ?? sessionId,
    messages,
    hasNewer,
    returned,
    limit,
  };
}

/** `GET /api/sessions/{id}/messages` 폴백 응답을 표시용 행으로 정규화한다. */
export function parseSessionMessagesPage(value: unknown, sessionId: string): SessionMessagePage {
  const messages = parseMessageRows(value).map((message): SessionMessageItem => ({
    id: message.id,
    role: message.role,
    displayKind: message.displayKind,
    toolName: message.toolName,
    text: clip(message.text, 300),
    at: message.at,
  }));
  const body = value as Record<string, unknown>;
  const pagination = body.pagination && typeof body.pagination === "object"
    ? body.pagination as Record<string, unknown>
    : {};
  // 이 endpoint의 pagination에는 total이 없다 — 한도를 다 채운 응답만 "더 있을 수 있다"로 본다.
  const returned = typeof pagination.returned === "number" && Number.isFinite(pagination.returned)
    ? pagination.returned
    : messages.length;
  const limit = typeof pagination.limit === "number" && Number.isFinite(pagination.limit)
    ? pagination.limit
    : undefined;
  return {
    sessionId: optString(body.session_id) ?? sessionId,
    messages,
    hasMore: limit !== undefined && returned >= limit,
  };
}

/** 이전 기기 기록 한 호출 — 같은 이벤트 id의 시작·완료 기록을 한 건으로 합친다. */
export interface StoredActivityCall {
  /** 시작 기록의 이벤트 id. 시작 기록이 없으면 완료 기록의 id다. */
  id: string;
  tool: string;
  sessionId?: string;
  runId?: string;
  connectionScope?: string;
  connectionLabel?: string;
  startedAt?: number;
  completedAt?: number;
  detail?: string;
  duration?: number;
  error?: boolean;
  args?: unknown;
  result?: unknown;
  /** 시작 기록만 남아 완료를 확인할 수 없다 — 실행 중으로 표시하지 않는다. */
  openEnded: boolean;
  /** 이 호출을 구성한 원본 기록 수(시작+완료 합치기 확인용). */
  recordCount: number;
}

/** producer가 쓰는 호출 이벤트 접미사 — `${runId}:${callId}:start|complete`. */
const ACTIVITY_EVENT_SUFFIX = /:(?:start|complete)$/;

/**
 * 로컬 activity 기록을 호출 단위로 합친다. producer는 한 호출의 시작·완료를
 * `${runId}:${callId}:start`·`:complete`로 기록하므로 접미사를 제외한 호출 키가
 * 같을 때만 결합하고, 키가 없거나 어긋나면 각각 독립 호출로 남긴다 —
 * 시간 근접성으로 임의 결합하지 않는다. 반환은 최근 기록이 위에 오는 순서다.
 */
export function groupStoredActivities(records: StoredActivity[]): StoredActivityCall[] {
  const groups = new Map<string, StoredActivity[]>();
  for (const record of records) {
    const key = record.id.replace(ACTIVITY_EVENT_SUFFIX, "");
    const list = groups.get(key) ?? [];
    list.push(record);
    groups.set(key, list);
  }
  const calls: StoredActivityCall[] = [];
  for (const [, rows] of groups) {
    const started = rows.filter((row) => row.kind === "started");
    const completed = rows.filter((row) => row.kind === "completed");
    const base = started[0] ?? completed[0] ?? rows[0];
    const done = completed[completed.length - 1];
    calls.push({
      id: base.id,
      tool: base.tool,
      sessionId: base.sessionId,
      runId: base.runId,
      connectionScope: base.connectionScope,
      connectionLabel: base.connectionLabel,
      startedAt: started[0]?.recordedAt,
      completedAt: done?.recordedAt,
      detail: base.detail ?? done?.detail,
      duration: done?.duration,
      error: done?.error,
      args: base.args ?? done?.args,
      result: done?.result,
      openEnded: started.length > 0 && completed.length === 0,
      recordCount: rows.length,
    });
  }
  const key = (call: StoredActivityCall) => {
    const at = call.completedAt ?? call.startedAt ?? 0;
    // 표시와 같은 기준 — Date 범위를 넘는 값은 "기록 시각 미확인"으로 뒤에 둔다.
    return at > 0 && Number.isFinite(new Date(at).getTime()) ? at : 0;
  };
  return calls.sort((left, right) => key(right) - key(left));
}
