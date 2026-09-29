import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ActivityLogSnapshot } from "../../shared/activity-log";
import type { ConnectionSummary, CronJobRunList, CronJobSummary, SessionPin } from "../../shared/protocol";
import type { SessionListItem } from "../../shared/session-list";
import { groupTelegramSessions, sessionSourceLabel, splitSessionsByArea, type TelegramRoomGroup, type TelegramThreadGroup } from "../../shared/session-groups";
import { activityLogNotices, formatActivityValue, storedConnectionText } from "./ActivitySurface";
import { toErrorMessage } from "../lib/format";

/**
 * 세션 탐색 표면. 서버 세션 목록을 출처별로 나눠 트리로 보여주고, 읽기 탐색은
 * resume·switch를 호출하지 않는다 — 세션 전환은 행의 "이어가기" 버튼 하나로만
 * 일어난다. 아래쪽에는 이 앱이 로컬에 저장한 도구 기록을 이전 기기 기록으로 둔다.
 */
export function HistorySurface({ connection }: {
  connection: ConnectionSummary;
}) {
  const connected = connection.state === "connected";
  const target = useMemo(() => ({ baseUrl: connection.baseUrl, profileId: connection.profileId }),
    [connection.baseUrl, connection.profileId]);
  const sessions = useMemo(() => connection.sessions ?? [], [connection.sessions]);
  const pins = connection.pinnedSessions ?? [];
  const pinnedIds = useMemo(() => new Set(pins.map((pin) => pin.id)), [pins]);
  const [actionError, setActionError] = useState<string>();
  const [busyId, setBusyId] = useState<string>();
  const [actionBusyId, setActionBusyId] = useState<string>();

  const areas = useMemo(() => splitSessionsByArea(sessions), [sessions]);
  // 고정된 세션은 고정 섹션에만 두고 원래 영역에서 뺀다 — 같은 행이 두 곳에 보이지 않게.
  const telegramBots = useMemo(
    () => groupTelegramSessions(areas.telegram.filter((session) => !pinnedIds.has(session.id))),
    [areas.telegram, pinnedIds]);
  const unpinned = useMemo(() => ({
    conversations: areas.conversations.filter((session) => !pinnedIds.has(session.id)),
    api: areas.api.filter((session) => !pinnedIds.has(session.id)),
    other: [...areas.messaging, ...areas.other].filter((session) => !pinnedIds.has(session.id)),
  }), [areas, pinnedIds]);

  async function openSession(sessionId: string) {
    setActionError(undefined);
    setBusyId(sessionId);
    try { await window.agentClient.openStoredSession(sessionId, target); }
    catch (error) { setActionError(toErrorMessage(error)); }
    finally { setBusyId(undefined); }
  }

  async function togglePin(sessionId: string, pinned: boolean, meta?: { title?: string; preview?: string }) {
    setActionError(undefined);
    setActionBusyId(sessionId);
    try { await window.agentClient.setSessionPinned(sessionId, !pinned, target, meta); }
    catch (error) { setActionError(toErrorMessage(error)); }
    finally { setActionBusyId(undefined); }
  }

  function sessionRow(session: SessionListItem, options: { pinned?: boolean; showSource?: boolean } = {}) {
    const pinned = options.pinned ?? pinnedIds.has(session.id);
    return (
      <SessionRow
        key={session.id}
        id={session.id}
        title={session.title || session.preview || "제목 없는 대화"}
        preview={session.title ? session.preview : undefined}
        time={session.lastActive ?? session.startedAt}
        current={session.id === connection.sessionId}
        pinned={pinned}
        badges={sessionBadges(session)}
        sourceLabel={options.showSource ? sessionSourceLabel(session.source) : undefined}
        busy={busyId === session.id || actionBusyId === session.id}
        onOpen={() => void openSession(session.id)}
        onPin={() => void togglePin(session.id, pinned, { title: session.title ?? undefined, preview: session.preview })}
      />
    );
  }

  function pinRow(pin: SessionPin) {
    // 목록에 있는 고정 세션은 최신 시각·런타임 배지를 그 행에서 이어받는다.
    const match = sessions.find((session) => session.id === pin.id);
    return (
      <SessionRow
        key={pin.id}
        id={pin.id}
        title={pin.title || pin.preview || "제목 없는 대화"}
        preview={pin.title ? pin.preview : undefined}
        time={match?.lastActive ?? match?.startedAt}
        current={pin.id === connection.sessionId}
        pinned
        missing={pin.missing}
        badges={match ? sessionBadges(match) : []}
        busy={busyId === pin.id || actionBusyId === pin.id}
        onOpen={() => void openSession(pin.id)}
        onPin={() => void togglePin(pin.id, true)}
      />
    );
  }

  return (
    <main className="auxiliary-surface history-surface">
      <header className="auxiliary-header drag-region">
        <div><p className="eyebrow">SESSION BROWSER</p><h1>대화 찾아보기</h1></div>
        <button className="quiet-button no-drag" onClick={() => void window.agentClient.closeCurrentWindow()}>닫기</button>
      </header>
      {!connected ? (
        <p className="history-note">연결된 서버가 없어 서버 대화 목록은 표시하지 못해. 아래의 이전 기기 기록만 볼 수 있어.</p>
      ) : null}
      {actionError ? <p role="alert" className="history-note">{actionError}</p> : null}
      {connected ? (
        <>
          {connection.sessionListError ? <p role="alert" className="history-note">{connection.sessionListError}</p> : null}
          {pins.length ? (
            <section className="browser-section" aria-label="고정한 대화">
              <h2 className="browser-heading">고정한 대화</h2>
              <ul className="browser-list">{pins.map((pin) => pinRow(pin))}</ul>
            </section>
          ) : null}
          {unpinned.conversations.length ? (
            <section className="browser-section" aria-label="내 대화">
              <h2 className="browser-heading">내 대화</h2>
              <ul className="browser-list">{unpinned.conversations.map((session) => sessionRow(session))}</ul>
            </section>
          ) : null}
          {telegramBots.length ? (
            <section className="browser-section" aria-label="Telegram 대화">
              <h2 className="browser-heading">Telegram</h2>
              {telegramBots.map((bot) => (
                <TelegramBotSection
                  key={bot.transportProfile ?? "__unknown__"}
                  bot={bot}
                  flat={telegramBots.length === 1 && !bot.transportProfile}
                  renderSession={(session) => sessionRow(session)}
                />
              ))}
            </section>
          ) : null}
          {unpinned.api.length ? (
            <section className="browser-section" aria-label="API 요청">
              <h2 className="browser-heading">API 요청</h2>
              <ul className="browser-list">{unpinned.api.map((session) => sessionRow(session, { showSource: true }))}</ul>
            </section>
          ) : null}
          {unpinned.other.length ? (
            <section className="browser-section" aria-label="다른 출처의 대화">
              <h2 className="browser-heading">기타 출처</h2>
              <ul className="browser-list">{unpinned.other.map((session) => sessionRow(session, { showSource: true }))}</ul>
            </section>
          ) : null}
          <CronSection target={target} connected={connected} excludeIds={pinnedIds}
            orphanRuns={areas.cron.filter((session) => !pinnedIds.has(session.id))}
            renderOrphan={(session) => sessionRow(session)}
            renderRun={(run) => (
              <SessionRow
                key={run.id}
                id={run.id}
                title={run.title || run.preview || "제목 없는 실행"}
                preview={run.title ? run.preview : undefined}
                time={(run.endedAt ?? run.startedAt) * 1000}
                current={run.id === connection.sessionId}
                pinned={pinnedIds.has(run.id)}
                badges={run.isActive ? ["실행 중"] : []}
                busy={busyId === run.id || actionBusyId === run.id}
                onOpen={() => void openSession(run.id)}
                onPin={() => void togglePin(run.id, pinnedIds.has(run.id), { title: run.title, preview: run.preview })}
              />
            )} />
        </>
      ) : null}
      <LocalActivitySection />
    </main>
  );
}

function sessionBadges(session: SessionListItem): string[] {
  const badges: string[] = [];
  if (session.pendingAction) badges.push("승인·질의 대기");
  if (session.running) badges.push("실행 중");
  if (session.uncertain) badges.push("상태 불확실");
  if (session.externalActive) badges.push("다른 곳에서 실행 중");
  if (session.hidden) badges.push("숨김");
  if (session.archived) badges.push("보관됨");
  return badges;
}

const CHAT_TYPE_LABELS: Record<string, string> = {
  private: "개인 대화",
  group: "그룹",
  supergroup: "그룹",
  channel: "채널",
};

/** 텔레그램 봇 그룹. 봇이 하나뿐이고 transport_profile이 없으면 봇 단계를 생략한다. */
function TelegramBotSection({ bot, flat, renderSession }: {
  bot: ReturnType<typeof groupTelegramSessions>[number];
  flat: boolean;
  renderSession: (session: SessionListItem) => ReactNode;
}) {
  const rooms = bot.rooms.map((room) => <TelegramRoomSection key={room.chatId ?? "__none__"} room={room} renderSession={renderSession} />);
  if (flat) return <>{rooms}</>;
  return (
    <details className="browser-group" open>
      <summary>
        <span className="browser-group-title">{bot.transportProfile ?? "봇 미확인"}</span>
        <span className="browser-group-count">{bot.rooms.length}개 방</span>
      </summary>
      <div className="browser-nested">{rooms}</div>
    </details>
  );
}

function TelegramRoomSection({ room, renderSession }: {
  room: TelegramRoomGroup;
  renderSession: (session: SessionListItem) => ReactNode;
}) {
  const count = room.threads.reduce((total, thread) => total + thread.sessions.length, 0);
  const needsAttention = room.threads.some((thread) => thread.sessions.some((session) => session.pendingAction || session.running || session.uncertain));
  const label = room.label || room.chatId || "방 미확인";
  const typeLabel = room.chatType ? CHAT_TYPE_LABELS[room.chatType] ?? room.chatType : undefined;
  // 토픽이 하나뿐이고 thread_id가 없으면 방 아래에 대화를 바로 나열한다.
  const flat = room.threads.length === 1 && !room.threads[0].threadId;
  return (
    <details className="browser-group">
      <summary>
        <span className="browser-group-title">{label}</span>
        {typeLabel ? <span className="browser-chip">{typeLabel}</span> : null}
        {needsAttention ? <span className="browser-chip attention">확인 필요</span> : null}
        <span className="browser-group-count">{count}개</span>
      </summary>
      {flat ? (
        <ul className="browser-list browser-nested">{room.threads[0].sessions.map((session) => renderSession(session))}</ul>
      ) : (
        <div className="browser-nested">
          {room.threads.map((thread) => <TelegramThreadSection key={thread.key || "__direct__"} thread={thread} renderSession={renderSession} />)}
        </div>
      )}
    </details>
  );
}

function TelegramThreadSection({ thread, renderSession }: {
  thread: TelegramThreadGroup;
  renderSession: (session: SessionListItem) => ReactNode;
}) {
  const needsAttention = thread.sessions.some((session) => session.pendingAction || session.running || session.uncertain);
  const label = thread.threadId ? (thread.label ? `토픽: ${thread.label}` : "토픽") : "토픽 없음";
  return (
    <details className="browser-group">
      <summary>
        <span className="browser-group-title">{label}</span>
        {needsAttention ? <span className="browser-chip attention">확인 필요</span> : null}
        <span className="browser-group-count">{thread.sessions.length}개</span>
      </summary>
      <ul className="browser-list browser-nested">{thread.sessions.map((session) => renderSession(session))}</ul>
    </details>
  );
}

type RunsState = { loading?: boolean; error?: string; list?: CronJobRunList };

/** 예약 작업은 잡당 한 줄, 실행 이력은 펼칠 때만 조회한다. */
function CronSection({ target, connected, excludeIds, orphanRuns, renderOrphan, renderRun }: {
  target: { baseUrl?: string; profileId?: string };
  connected: boolean;
  /** 고정 등 다른 섹션에 이미 보이는 실행 id — 여기선 제외해 중복 표시를 막는다. */
  excludeIds?: Set<string>;
  /** 잡 매핑 없이 세션 목록에 남은 cron 실행 — 삭제된 잡의 실행도 접근 가능하게 접어 둔다. */
  orphanRuns: SessionListItem[];
  renderOrphan: (session: SessionListItem) => ReactNode;
  renderRun: (run: CronJobRunList["runs"][number]) => ReactNode;
}) {
  const [jobs, setJobs] = useState<CronJobSummary[]>();
  const [error, setError] = useState<string>();
  const [runs, setRuns] = useState<Record<string, RunsState>>({});
  const epoch = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    epoch.current += 1;
    setJobs(undefined);
    setError(undefined);
    setRuns({});
    if (!connected || !target.profileId) return;
    const requestEpoch = epoch.current;
    void window.agentClient.getCronJobs(target).then((result) => {
      if (mounted.current && requestEpoch === epoch.current) setJobs(result);
    }).catch((reason) => {
      if (mounted.current && requestEpoch === epoch.current) setError(toErrorMessage(reason));
    });
  }, [connected, target.baseUrl, target.profileId]);

  async function loadRuns(jobId: string) {
    const requestEpoch = epoch.current;
    setRuns((prev) => ({ ...prev, [jobId]: { ...prev[jobId], loading: true, error: undefined } }));
    try {
      const result = await window.agentClient.getCronJobRuns(jobId, target);
      if (mounted.current && requestEpoch === epoch.current) setRuns((prev) => ({ ...prev, [jobId]: { list: result } }));
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) setRuns((prev) => ({ ...prev, [jobId]: { error: toErrorMessage(reason) } }));
    }
  }

  if (error) {
    return (
      <section className="browser-section" aria-label="자동 실행">
        <h2 className="browser-heading">자동 실행</h2>
        <p className="history-note" role="alert">예약 작업 목록을 불러오지 못했어. {error}</p>
        <OrphanRuns runs={orphanRuns} render={renderOrphan} />
      </section>
    );
  }
  if (!jobs?.length && !orphanRuns.length) return null;
  return (
    <section className="browser-section" aria-label="자동 실행">
      <h2 className="browser-heading">자동 실행</h2>
      {(jobs ?? []).map((job) => {
        const state = runs[job.id];
        return (
          <details className="browser-group" key={job.id} onToggle={(event) => {
            if (event.currentTarget.open && !runs[job.id]?.list && !runs[job.id]?.loading) void loadRuns(job.id);
          }}>
            <summary>
              <span className="browser-group-title">{job.name}</span>
              {job.lastStatus ? <span className="browser-chip">{job.lastStatus}</span> : null}
              {job.nextRunAt ? <span className="browser-group-count">다음 {formatTime(Date.parse(job.nextRunAt))}</span> : null}
            </summary>
            <div className="browser-nested">
              {state?.loading ? <p className="history-note">실행 이력을 불러오는 중…</p> : null}
              {state?.error ? <p className="history-note" role="alert">실행 이력을 불러오지 못했어. {state.error}</p> : null}
              {state?.list ? (
                state.list.runs.filter((run) => !excludeIds?.has(run.id)).length ? (
                  <ul className="browser-list">{state.list.runs.filter((run) => !excludeIds?.has(run.id)).map((run) => renderRun(run))}</ul>
                ) : (
                  <p className="history-note">대화로 남은 실행이 없어.</p>
                )
              ) : null}
            </div>
          </details>
        );
      })}
      <OrphanRuns runs={orphanRuns} render={renderOrphan} />
    </section>
  );
}

/** 세션 목록에만 남은 cron 실행 — 어느 잡의 실행인지 서버 응답이 말해주지 않으면 접어 둔다. */
function OrphanRuns({ runs, render }: { runs: SessionListItem[]; render: (session: SessionListItem) => ReactNode }) {
  if (!runs.length) return null;
  return (
    <details className="browser-group">
      <summary>
        <span className="browser-group-title">최근 실행 세션</span>
        <span className="browser-group-count">{runs.length}개</span>
      </summary>
      <ul className="browser-list browser-nested">{runs.map((session) => render(session))}</ul>
    </details>
  );
}

function SessionRow({ id, title, preview, time, current, pinned, missing, badges, sourceLabel, busy, onOpen, onPin }: {
  id: string;
  title: string;
  preview?: string;
  time?: number;
  current: boolean;
  pinned: boolean;
  missing?: boolean;
  badges: string[];
  sourceLabel?: string;
  busy: boolean;
  onOpen: () => void;
  onPin: () => void;
}) {
  return (
    <li className={`browser-row${current ? " current" : ""}`}>
      <div className="browser-row-main">
        <strong>{title}</strong>
        {preview && preview !== title ? <small>{preview}</small> : null}
        <span className="browser-row-meta">
          {current ? <span className="browser-chip current">현재</span> : null}
          {missing ? <span className="browser-chip attention">서버에서 확인 안 됨</span> : null}
          {sourceLabel ? <span className="browser-chip">{sourceLabel}</span> : null}
          {badges.filter((badge) => badge !== "서버에서 확인 안 됨").map((badge) => (
            <span key={badge} className="browser-chip">{badge}</span>
          ))}
          {time ? <time>{formatTime(time)}</time> : null}
        </span>
      </div>
      <div className="browser-row-actions">
        <button className="quiet-button" disabled={busy} onClick={onPin} aria-label={pinned ? `${title} 고정 해제` : `${title} 고정`}>
          {pinned ? "고정 해제" : "고정"}
        </button>
        <button className="quiet-button" disabled={busy || current} onClick={onOpen} aria-label={`${title} 이어가기`}>
          {busy ? "여는 중…" : current ? "현재 대화" : "이어가기"}
        </button>
      </div>
    </li>
  );
}

/** 이 앱이 저장한 도구 활동 기록 — 서버 대화 이력과 구분해 맨 아래에 둔다. */
function LocalActivitySection() {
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

  const filterSessions = useMemo(() => {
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
    <section className="browser-section" aria-label="이전 기기 기록">
      <h2 className="browser-heading">이전 기기 기록</h2>
      <p className="history-note">이 앱이 연결 중에 받은 도구 활동만 모은 기록이야. 서버의 대화 이력이나 전체 실행 기록이 아니야.</p>
      <div className="history-toolbar">
        <label className="activity-filter">
          세션
          <select aria-label="히스토리 세션 필터" value={sessionFilter} onChange={(event) => setSessionFilter(event.target.value)}>
            <option value="">전체 세션</option>
            {filterSessions.map((id) => <option key={id} value={id}>{id}</option>)}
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
    </section>
  );
}

function formatTime(at: number | undefined): string | undefined {
  if (at === undefined || !Number.isFinite(at) || at <= 0) return undefined;
  const date = new Date(at);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return sameDay
    ? date.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function recordedDate(value?: number): Date | undefined {
  if (value === undefined || value <= 0) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : undefined;
}
