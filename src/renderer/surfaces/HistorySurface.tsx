import { useEffect, useMemo, useState } from "react";
import type { ActivityLogSnapshot } from "../../shared/activity-log";
import { activityLogNotices, formatActivityValue, storedConnectionText } from "./ActivitySurface";

export function HistorySurface() {
  // 한 번도 읽지 못했으면 undefined — 읽기 실패를 빈 기록처럼 보이지 않게 구분한다.
  const [snapshot, setSnapshot] = useState<ActivityLogSnapshot>();
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [sessionFilter, setSessionFilter] = useState("");
  const records = useMemo(() => snapshot?.activities ?? [], [snapshot]);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    setError(false);
    void window.agentClient.getActivityLog().then((value) => {
      if (mounted) setSnapshot(value);
    }).catch(() => {
      if (mounted) setError(true);
    }).finally(() => {
      if (mounted) setLoading(false);
    });
    return () => { mounted = false; };
  }, [revision]);

  const sessions = useMemo(() => {
    const ids = new Set(records.flatMap((record) => record.sessionId ? [record.sessionId] : []));
    if (sessionFilter) ids.add(sessionFilter);
    return [...ids];
  }, [records, sessionFilter]);
  const timeline = useMemo(() => records
    .map((record, index) => ({ record, index, date: recordedDate(record.recordedAt) }))
    .filter(({ record }) => !sessionFilter || record.sessionId === sessionFilter)
    .sort((left, right) => (right.date?.getTime() ?? 0) - (left.date?.getTime() ?? 0)),
  [records, sessionFilter]);

  return (
    <main className="auxiliary-surface history-surface">
      <header className="auxiliary-header drag-region">
        <div><p className="eyebrow">SESSION HISTORY</p><h1>세션 히스토리</h1></div>
        <button className="quiet-button no-drag" onClick={() => void window.agentClient.closeCurrentWindow()}>닫기</button>
      </header>
      <p className="connection-line">이 앱에 저장된 활동 기록 · 최신순</p>
      <p className="history-note">이 앱이 연결 중에 받은 도구 활동만 모은 기록이야. 서버의 대화 이력이나 전체 실행 기록이 아니야.</p>
      <div className="history-toolbar">
        <label className="activity-filter">
          세션
          <select aria-label="히스토리 세션 필터" value={sessionFilter} onChange={(event) => setSessionFilter(event.target.value)}>
            <option value="">전체 세션</option>
            {sessions.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        </label>
        <button className="quiet-button" disabled={loading} onClick={() => { setLoading(true); setRevision((value) => value + 1); }}>
          {loading ? "불러오는 중…" : "새로고침"}
        </button>
      </div>
      {error ? <p role="alert">저장된 활동 기록을 읽지 못했어. 파일 권한이나 디스크 상태를 확인한 뒤 새로고침해 줘.</p> : null}
      {activityLogNotices(snapshot).map((notice) => <p className="history-note" key={notice}>{notice}</p>)}
      <p className="history-count" role="status">{loading ? "저장된 활동을 읽고 있어." : snapshot ? `${timeline.length}개 활동 기록` : ""}</p>
      <section className="activity-list history-timeline" aria-label="세션 활동 타임라인" aria-busy={loading}>
        {!loading && !error && timeline.length === 0 ? <p className="empty-state">{sessionFilter ? "이 세션에 저장된 활동이 없어." : "아직 저장된 활동이 없어."}</p> : null}
        {timeline.map(({ record, index, date }) => (
          <details className={`history-entry activity-${record.kind}${record.error ? " activity-error" : ""}`} key={`${revision}-${index}`}>
            <summary>
              <span className="activity-mark" aria-hidden="true">{record.error ? "✕" : record.kind === "started" ? "●" : "✓"}</span>
              <span className="history-entry-content">
                <time dateTime={date?.toISOString()}>{date ? date.toLocaleString("ko-KR") : "기록 시각 미확인"}</time>
                <strong>{record.tool}</strong>
                <span className="history-session">{record.sessionId || "세션 미확인"}</span>
                <span>{storedConnectionText(record)}</span>
                <span>{record.kind === "started" ? "시작 기록" : record.error ? "실패 기록" : "완료 기록"}
                  {typeof record.duration === "number" && Number.isFinite(record.duration) ? ` · ${record.duration.toFixed(1)}s` : ""}
                </span>
              </span>
            </summary>
            <div className="activity-detail">
              {record.detail ? <p>{record.detail}</p> : null}
              {record.args !== undefined ? <><h3>인자</h3><pre>{formatActivityValue(record.args)}</pre></> : null}
              {record.result !== undefined ? <><h3>결과</h3><pre>{formatActivityValue(record.result)}</pre></> : null}
              {!record.detail && record.args === undefined && record.result === undefined ? <p className="muted">상세 필드가 없는 기록이야.</p> : null}
            </div>
          </details>
        ))}
      </section>
    </main>
  );
}

function recordedDate(value?: number): Date | undefined {
  if (value === undefined || value <= 0) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : undefined;
}
