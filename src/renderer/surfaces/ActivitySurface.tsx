import { useEffect, useMemo, useRef, useState } from "react";
import type { ConnectionSummary } from "../../shared/protocol";
import { connectionStateLabel, serverProfileSuffix } from "../lib/format";
import { formatRunSeconds, groupCalls, runTotalSeconds, toolLabel, type CallRow } from "../lib/activity-groups";
import type { ActivityItem, ActivityLogStatus } from "../types";
import type { GatewayNotice, SessionProgress } from "../../shared/session-progress";
import { GatewayProgress } from "../components/GatewayProgress";

type FilterMode = "current" | "all" | "failed";

const FILTERS: ReadonlyArray<{ mode: FilterMode; label: string }> = [
  { mode: "current", label: "현재 세션" },
  { mode: "all", label: "모든 세션" },
  { mode: "failed", label: "실패만" },
];

/** 완료 행에 바로 보이는 첫 줄. detail이 없으면 인자의 명령·경로·질의, 그래도 없으면 결과 첫 줄을 쓴다. */
function callDetailText(call: CallRow): string {
  const detail = call.detail?.split("\n")[0]?.trim();
  if (detail) return detail;
  if (call.args !== null && typeof call.args === "object") {
    const args = call.args as Record<string, unknown>;
    for (const key of ["command", "path", "filePath", "file", "url", "query", "q"]) {
      const value = args[key];
      if (typeof value === "string" && value.trim()) return value.split("\n")[0].trim();
    }
  }
  if (typeof call.result === "string" && call.result.trim()) return call.result.split("\n")[0].trim();
  return toolLabel(call.tool);
}

interface ActivityGroup {
  key: string;
  items: ActivityItem[];
  calls: CallRow[];
  /** 묶음 제목의 시작 시각(가장 이른 활동 시각). */
  at?: number;
  /** 정렬용 최신 시각. */
  lastAt?: number;
  running: boolean;
  failed: boolean;
}

/** 실행 단위 묶음. runId 없는 이전 기록은 하나의 묶음으로 모은다. */
function buildGroups(items: ActivityItem[]): ActivityGroup[] {
  const byRun = new Map<string, ActivityItem[]>();
  const legacy: ActivityItem[] = [];
  for (const item of items) {
    if (!item.runId) {
      legacy.push(item);
      continue;
    }
    const list = byRun.get(item.runId) ?? [];
    list.push(item);
    byRun.set(item.runId, list);
  }
  const itemAt = (item: ActivityItem) => item.startedAt ?? item.recordedAt ?? item.completedAt;
  const make = (key: string, groupItems: ActivityItem[]): ActivityGroup => {
    const calls = groupCalls(groupItems);
    const times = groupItems.map(itemAt).filter((value): value is number => value !== undefined);
    return {
      key,
      items: groupItems,
      calls,
      at: times.length ? Math.min(...times) : undefined,
      lastAt: times.length ? Math.max(...times) : undefined,
      running: calls.some((call) => call.running),
      failed: calls.some((call) => call.error),
    };
  };
  const groups = [...byRun.entries()].map(([runId, groupItems]) => make(runId, groupItems));
  if (legacy.length) groups.push(make("__legacy__", legacy));
  return groups.sort((left, right) => (right.lastAt ?? 0) - (left.lastAt ?? 0));
}

function formatGroupTime(at: number | undefined): string | undefined {
  if (at === undefined) return undefined;
  const date = new Date(at);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return sameDay
    ? date.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
}



export function ActivitySurface({
  activities,
  connection,
  activityLog,
  progress,
  notices,
  onRefreshProgress,
}: {
  activities: ActivityItem[];
  connection: ConnectionSummary;
  activityLog?: ActivityLogStatus;
  progress?: SessionProgress;
  notices?: GatewayNotice[];
  onRefreshProgress?: () => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const [filter, setFilter] = useState<FilterMode>("current");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 현재 세션이 없으면(연결 전) '현재 세션' 칩은 비우기보다 전체를 보여 준다.
  const effectiveFilter = filter === "current" && !connection.sessionId ? "all" : filter;

  const sessionTitles = useMemo(() => {
    const titles = new Map<string, string>();
    for (const session of connection.sessions ?? []) {
      const title = session.title?.trim();
      if (!titles.get(session.id)) titles.set(session.id, title || session.id);
    }
    return titles;
  }, [connection.sessions]);

  const filtered = useMemo(() => effectiveFilter === "current"
    ? activities.filter((activity) => activity.sessionId === connection.sessionId)
    : activities, [activities, effectiveFilter, connection.sessionId]);

  const groups = useMemo(() => {
    const built = buildGroups(filtered);
    if (effectiveFilter !== "failed") return built;
    // 실패만: 호출 단위로 걸러 빈 묶음은 버린다.
    return built
      .map((group) => ({ ...group, calls: group.calls.filter((call) => call.error) }))
      .filter((group) => group.calls.length > 0);
  }, [filtered, effectiveFilter]);

  const running = groups.some((group) => group.running);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const selected = useMemo(
    () => groups.flatMap((group) => group.calls).find((call) => call.id === selectedId),
    [groups, selectedId],
  );
  useEffect(() => {
    if (copyTimer.current) { clearTimeout(copyTimer.current); copyTimer.current = undefined; }
    setCopyState("idle");
  }, [selectedId]);
  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);

  async function copyResult(call: CallRow) {
    if (call.result === undefined) return;
    if (copyTimer.current) clearTimeout(copyTimer.current);
    try {
      await navigator.clipboard.writeText(formatActivityValue(call.result));
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
    copyTimer.current = setTimeout(() => setCopyState("idle"), 2000);
  }

  return (
    <main className="auxiliary-surface">
      <header className="auxiliary-header drag-region">
        <div>
          <h1>작업 활동</h1>
          <p className="auxiliary-sub">이 앱이 연결된 동안 받은 작업 활동이에요. 서버의 전체 기록은 아니에요.</p>
        </div>
        <button
          className="quiet-button no-drag"
          onClick={() => void window.agentClient.closeCurrentWindow()}
        >
          닫기
        </button>
      </header>
      <div className="activity-context">
        <p className="connection-line">
          {connectionStateLabel(connection.state)} ·{" "}
          {(connection.profileId ?? "profile 확인 중") + serverProfileSuffix(connection.profileId, connection.serverProfile)}
          {connection.executionHost ? ` · ${connection.executionHost}` : ""}
        </p>
        <button type="button" className="activity-chip" onClick={() => void window.agentClient.showHistoryWindow()}>
          대화 찾아보기
        </button>
      </div>
      <div className="activity-chips" role="group" aria-label="활동 필터">
        {FILTERS.map(({ mode, label }) => (
          <button
            key={mode}
            type="button"
            className="activity-chip"
            aria-pressed={effectiveFilter === mode}
            disabled={mode === "current" && !connection.sessionId}
            onClick={() => setFilter(mode)}
          >
            {label}
          </button>
        ))}
      </div>
      {activityLog?.failed ? <p className="history-note" role="alert">저장된 활동 기록을 읽지 못했어요. 지금 받은 활동만 보여드릴게요.</p> : null}
      {activityLogNotices(activityLog).map((notice) => <p className="history-note" key={notice}>{notice}</p>)}
      <GatewayProgress progress={progress} notices={notices} onRefresh={onRefreshProgress} />
      <section className="activity-list" aria-label="활동 목록">
        {groups.length === 0 && !activityLog?.failed ? (
          <p className="empty-state">{effectiveFilter === "failed" ? "실패한 활동이 없어요." : "아직 받은 작업 활동이 없어요."}</p>
        ) : null}
        {groups.map((group) => {
          const time = formatGroupTime(group.at);
          const firstItem = group.items.find((item) => item.sessionId);
          const sessionTitle = firstItem?.sessionId ? sessionTitles.get(firstItem.sessionId) ?? firstItem.sessionId : undefined;
          const status = group.running ? "진행 중" : group.failed ? "실패 포함" : "완료";
          const total = runTotalSeconds(group.items, group.calls, group.running, now);
          const single = group.key !== "__legacy__" && group.calls.length === 1;
          return (
            <section className={`activity-group${single ? " activity-single" : ""}`} key={group.key} role="group" aria-label={group.key === "__legacy__" ? "이전 기록" : `실행 · ${[sessionTitle, time].filter(Boolean).join(" · ")}`}>
              {!single ? <h2 className="activity-group-head">
                {group.running ? (
                  <span className="run-spinner" aria-hidden="true" />
                ) : group.failed ? (
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true" className="run-icon-bad">
                    <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                  </svg>
                ) : (
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="run-icon-ok">
                    <path d="M3 8.5l3.2 3L13 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
                <span className="activity-group-title" title={sessionTitle}>
                  {group.key === "__legacy__" ? "이전 기록" : sessionTitle ?? "작업 묶음"}
                </span>
                <small>{group.key === "__legacy__" ? status : `작업 ${group.calls.length}개 · ${status}`}
                  {total !== undefined ? ` · ${formatRunSeconds(total)}` : ""}{time ? ` · ${time}` : ""}</small>
              </h2> : null}
              {group.calls.map((call) => {
                const selectedRow = call.id === selectedId;
                const storedItem = call.items.find((item) => item.stored);
                const recordedConnection = storedItem ? storedConnectionText(storedItem) : undefined;
                return (
                  <button
                    type="button"
                    className={`activity-row${call.running ? " activity-started" : ""}${call.error ? " activity-error" : ""}${selectedRow ? " activity-selected" : ""}`}
                    key={call.id}
                    aria-pressed={selectedRow}
                    onClick={() => setSelectedId(selectedRow ? undefined : call.id)}
                  >
                    <span className="activity-mark" aria-hidden="true">
                      {call.running ? (
                        <span className="run-spinner" />
                      ) : call.error ? (
                        <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                          <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                        </svg>
                      ) : (
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                          <path d="M3 8.5l3.2 3L13 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      )}
                    </span>
                    <span className="activity-name">
                      <strong>{toolLabel(call.tool)}</strong>
                      <code title={callDetailText(call)}>{callDetailText(call)}{recordedConnection ? ` · ${recordedConnection}` : ""}</code>
                      {single && effectiveFilter !== "current" && sessionTitle ? <small title={sessionTitle}>{sessionTitle}</small> : null}
                    </span>
                    <span className="activity-row-meta">
                      <b>{call.running ? "진행 중" : call.error ? "실패" : "완료"}</b>
                      <small>{single && total !== undefined ? formatRunSeconds(total) : call.duration !== undefined ? formatRunSeconds(call.duration) : ""}
                        {single && time ? ` · ${time}` : ""}</small>
                    </span>
                  </button>
                );
              })}
            </section>
          );
        })}
      </section>
      {selected ? (
        <section className="activity-detail" aria-label="활동 상세">
          <h2>{callDetailText(selected)}</h2>
          <p>
            {selected.running ? "실행 중" : selected.error ? "실패" : "완료"}
            {selected.duration !== undefined ? ` · ${formatRunSeconds(selected.duration)}` : ""}
          </p>
          {selected.detail ? <p>{selected.detail}</p> : null}
          {selected.args !== undefined ? (
            <>
              <h3>인자</h3>
              <pre>{formatActivityValue(selected.args)}</pre>
            </>
          ) : null}
          {selected.result !== undefined ? (
            <>
              <h3>결과</h3>
              <pre>{formatActivityValue(selected.result)}</pre>
            </>
          ) : null}
          {selected.args === undefined && selected.result === undefined && !selected.detail ? (
            <p className="muted">자세한 내용이 없는 활동이에요.</p>
          ) : null}
          {selected.result !== undefined ? (
            <button type="button" className="quiet-button activity-copy" onClick={() => void copyResult(selected)}>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                {copyState === "copied" ? (
                  <path d="M3 8.5l3.2 3L13 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                ) : (
                  <>
                    <rect x="5.5" y="5.5" width="8" height="9" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
                    <path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2" stroke="currentColor" strokeWidth="1.4" />
                  </>
                )}
              </svg>
              {copyState === "copied" ? "복사했어요" : copyState === "failed" ? "복사하지 못했어요" : "결과 복사"}
            </button>
          ) : null}
        </section>
      ) : null}
    </main>
  );
}

/** 저장 기록의 연결 표시. 범위가 없는 이전 기록은 현재 연결로 추정하지 않는다. */
export function storedConnectionText(record: { connectionScope?: string; connectionLabel?: string }): string {
  return record.connectionScope ? record.connectionLabel || "연결 이름 미확인" : "이전 기록(연결 미분류)";
}

/** 저장 기록의 읽기 범위·손상 줄·저장 실패를 사용자 안내 문장으로 바꾼다. */
export function activityLogNotices(status?: ActivityLogStatus): string[] {
  const notices: string[] = [];
  if (status?.truncated) notices.push("최근 기록만 불러왔어요. 더 오래된 기록은 파일에 그대로 남아 있어요.");
  if (status?.skippedLines) notices.push(`손상된 기록 ${status.skippedLines}줄은 건너뛰었어요.`);
  if (status?.lastWriteFailureAt !== undefined) {
    notices.push(`활동 기록 저장에 실패한 적이 있어요(마지막 ${new Date(status.lastWriteFailureAt).toLocaleString("ko-KR")}). 일부 기록이 빠졌을 수 있어요.`);
  }
  return notices;
}

export function formatActivityValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
