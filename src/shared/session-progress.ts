/** v0.22.2 events.py / Desktop gateway-event/{status,tools}.ts의 표시용 투영. 제어 권한이나 transcript가 아니다. */
export interface GatewayNotice {
  id: string;
  text: string;
  level: string;
  expiresAt?: number;
}

export interface SubagentProgress {
  id: string;
  subagentId?: string;
  parentId?: string;
  childSessionId?: string;
  delegationId?: string;
  taskIndex?: number;
  goal: string;
  status?: string;
  terminal: boolean;
  text?: string;
  thinking?: string;
  summary?: string;
  tool?: string;
  toolCount?: number;
  duration?: number;
  /** 부모 턴의 종료는 자식의 성공·실패를 확정하지 않는다. */
  parentEnded?: boolean;
}

export interface SessionProgress {
  compression?: { phase: "requesting" | "pending" | "refreshing" | "completed" | "aborted" | "locked" | "settled" | "failed" | "unknown"; text: string };
  status?: { kind: string; text: string };
  subagents: SubagentProgress[];
  notices: GatewayNotice[];
  untrackedSubagent?: string;
  subagentError?: string;
}

export function compressionIsBusy(progress?: SessionProgress): boolean {
  return Boolean(progress?.compression && ["requesting", "pending", "refreshing", "unknown"].includes(progress.compression.phase));
}

export const emptySessionProgress = (): SessionProgress => ({ subagents: [], notices: [] });
/** server.py::_status_update(sid,"ready")는 v0.22.2에서 kind=status/text=ready를 낸다. */
export function isCompressionTerminalStatus(kind: string, body: string): boolean {
  return kind === "compacted" || kind === "ready" || (kind === "status" && body.trim() === "ready");
}
const text = (value: unknown) => typeof value === "string" ? value : "";
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
const terminal = new Set(["completed", "failed", "interrupted", "timeout", "error", "cancelled", "canceled"]);
export const SUBAGENT_EVENTS = new Set(["subagent.spawn_requested", "subagent.start", "subagent.progress", "subagent.thinking", "subagent.tool", "subagent.complete"]);

export function updateNotices(previous: GatewayNotice[], type: string, payload: Record<string, unknown>, id: string, now = Date.now()): GatewayNotice[] {
  const current = previous.filter(notice => notice.expiresAt === undefined || notice.expiresAt > now);
  if (type === "notification.clear") return current.filter(notice => notice.id !== text(payload.key));
  if (type !== "notification.show" || !text(payload.text).trim()) return current;
  const level = text(payload.level) || "info";
  const ttl = payload.kind === "ttl" ? number(payload.ttl_ms) : undefined;
  // Desktop agent-notices + notifications: ttl이 없으면 info/success는 5초, warn/error는 sticky.
  const duration = payload.kind === "ttl" ? (ttl !== undefined && ttl > 0 ? ttl : ["warn", "error"].includes(level) ? 0 : 5_000) : 0;
  return [...current.filter(notice => notice.id !== id), { id, text: text(payload.text), level,
    ...(duration > 0 ? { expiresAt: now + duration } : {}) }];
}

export function updateSubagents(previous: SubagentProgress[], type: string, payload: Record<string, unknown>): SubagentProgress[] {
  const id = text(payload.subagent_id);
  if (!id) return previous; // 식별자가 없는 이벤트를 서로 다른 자식의 상태로 합치지 않는다.
  const old = previous.find(child => child.id === id);
  if (old?.terminal) return previous;
  const status = text(payload.status) || (type === "subagent.spawn_requested" ? "queued" : type === "subagent.start" ? "running" : old?.status);
  const ended = type === "subagent.complete" || (status !== undefined && terminal.has(status));
  const next: SubagentProgress = {
    ...old, id, subagentId: id, goal: text(payload.goal) || old?.goal || "하위 작업",
    parentId: text(payload.parent_id) || old?.parentId,
    childSessionId: text(payload.child_session_id) || old?.childSessionId,
    delegationId: text(payload.delegation_id) || old?.delegationId,
    taskIndex: number(payload.task_index) ?? old?.taskIndex,
    // complete만 있고 status가 없거나 여전히 running이면 성공/실패를 만들어 내지 않는다.
    status: type === "subagent.complete" && (!status || !terminal.has(status)) ? undefined : status,
    terminal: ended,
    text: type === "subagent.thinking" ? old?.text : text(payload.text) || old?.text,
    thinking: type === "subagent.thinking" ? `${old?.thinking ?? ""}${text(payload.text)}` : old?.thinking,
    summary: text(payload.summary) || old?.summary,
    tool: ended ? undefined : text(payload.tool_name) || text(payload.last_tool) || old?.tool,
    toolCount: number(payload.tool_count) ?? old?.toolCount,
    duration: number(payload.duration_seconds) ?? old?.duration,
  };
  return old ? previous.map(child => child.id === id ? next : child) : [...previous, next];
}

/** 늦은 snapshot은 요청 중 바뀐 자식을 덮거나 terminal을 되살리지 못한다. */
export function reconcileSubagents(current: SubagentProgress[], before: SubagentProgress[], rows: Record<string, unknown>[]): SubagentProgress[] {
  const ids = new Set(rows.map(row => text(row.subagent_id)).filter(Boolean));
  let next = current.filter(child => child.terminal || ids.has(child.id) || child !== before.find(old => old.id === child.id));
  for (const row of rows) {
    const id = text(row.subagent_id), child = current.find(item => item.id === id);
    if (!id || child?.terminal || child !== before.find(old => old.id === id)) continue;
    next = updateSubagents(next, "snapshot", row);
  }
  return next;
}
