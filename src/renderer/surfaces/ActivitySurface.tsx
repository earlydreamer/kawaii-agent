import { useMemo, useState } from "react";
import type { ConnectionSummary } from "../../shared/protocol";
import { serverProfileSuffix } from "../lib/format";
import type { ActivityItem } from "../types";

export function ActivitySurface({
  activities,
  connection,
}: {
  activities: ActivityItem[];
  connection: ConnectionSummary;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const [sessionFilter, setSessionFilter] = useState(connection.sessionId ?? "");
  const sessionOptions = useMemo(() => {
    const titles = new Map<string, string>();
    for (const session of connection.sessions ?? []) {
      if (!titles.get(session.id)) titles.set(session.id, session.title?.trim() ?? "");
    }
    for (const activity of activities) {
      if (activity.sessionId && !titles.has(activity.sessionId)) titles.set(activity.sessionId, "");
    }
    if (sessionFilter && !titles.has(sessionFilter)) titles.set(sessionFilter, "");
    return [...titles].map(([id, title]) => ({ id, title: title || id }));
  }, [connection.sessions, activities, sessionFilter]);
  const visible = useMemo(
    () => sessionFilter
      ? activities.filter((activity) => activity.sessionId === sessionFilter)
      : activities,
    [activities, sessionFilter],
  );
  const selected = visible.find((activity) => activity.id === selectedId);

  return (
    <main className="auxiliary-surface">
      <header className="auxiliary-header drag-region">
        <div>
          <p className="eyebrow">ACTIVITY</p>
          <h1>작업 활동</h1>
        </div>
        <button
          className="quiet-button no-drag"
          onClick={() => void window.agentClient.closeCurrentWindow()}
        >
          닫기
        </button>
      </header>
      <p className="connection-line">
        {connection.state} · {(connection.profileId ?? "profile 확인 중") + serverProfileSuffix(connection.profileId, connection.serverProfile)} ·{" "}
        {connection.executionHost ?? "server"}
      </p>
      <label className="activity-filter">
        세션
        <select
          aria-label="세션 필터"
          value={sessionFilter}
          onChange={(event) => setSessionFilter(event.target.value)}
        >
          <option value="">전체</option>
          {sessionOptions.map((session) => (
            <option key={session.id} value={session.id}>
              {session.title}
            </option>
          ))}
        </select>
      </label>
      <button className="quiet-button history-link" onClick={() => void window.agentClient.showHistoryWindow()}>
        세션 히스토리 열기
      </button>
      <section className="activity-list" aria-label="활동 목록">
        {visible.length === 0 ? <p className="empty-state">아직 받은 작업 활동이 없어.</p> : null}
        {visible.map((activity) => {
          const selectedRow = activity.id === selectedId;
          return (
            <button
              type="button"
              className={`activity-row activity-${activity.kind}${activity.error ? " activity-error" : ""}${selectedRow ? " activity-selected" : ""}`}
              key={activity.id}
              aria-pressed={selectedRow}
              onClick={() => setSelectedId(selectedRow ? undefined : activity.id)}
            >
              <span className="activity-mark">
                {activity.error ? "✕" : activity.kind === "started" ? "●" : "✓"}
              </span>
              <div>
                <strong>{activity.tool}</strong>
                <p>{activity.kind === "started" ? activity.detail ?? "실행 중" : activity.error ? "실패" : "완료"}</p>
              </div>
              {activity.duration !== undefined ? (
                <time>{activity.duration.toFixed(1)}s</time>
              ) : activity.kind === "started" ? (
                <time>진행 중</time>
              ) : null}
            </button>
          );
        })}
      </section>
      {selected ? (
        <section className="activity-detail" aria-label="활동 상세">
          <h2>{selected.tool}</h2>
          <p>
            {selected.kind === "started"
              ? "실행 중"
              : selected.error
                ? "실패"
                : "완료"}
            {selected.duration !== undefined ? ` · ${selected.duration.toFixed(1)}s` : ""}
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
            <p className="muted">상세 필드가 없는 이벤트야.</p>
          ) : null}
        </section>
      ) : null}
    </main>
  );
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
