import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ActivityLogSnapshot } from "../../shared/activity-log";
import type { ConnectionSummary, CronJobRunList, CronJobSummary, SessionPin } from "../../shared/protocol";
import type { SessionMessagePage, SessionRequestDetail, SessionRequestStatus, SessionTimelinePage } from "../../shared/session-history";
import { groupStoredActivities } from "../../shared/session-history";
import { isResumableCronRun, isSyntheticCronOutput } from "../../shared/cron-run";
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
  // 작업 이력 패널은 한 번에 하나만 연다 — 행 위치가 밀리며 여러 조회가 경쟁하지 않게.
  const [historyId, setHistoryId] = useState<string>();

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

  function historyPanel(sessionId: string): ReactNode {
    return historyId === sessionId ? <SessionHistoryPanel sessionId={sessionId} target={target} /> : undefined;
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
        historyOpen={historyId === session.id}
        onToggleHistory={() => setHistoryId((value) => value === session.id ? undefined : session.id)}
        onOpen={() => void openSession(session.id)}
        onPin={() => void togglePin(session.id, pinned, { title: session.title ?? undefined, preview: session.preview })}
      >{historyPanel(session.id)}</SessionRow>
    );
  }

  function pinRow(pin: SessionPin) {
    // 목록에 있는 고정 세션은 최신 시각·런타임 배지를 그 행에서 이어받는다.
    const match = sessions.find((session) => session.id === pin.id);
    const output = isSyntheticCronOutput(pin.id, match?.source);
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
        historyOpen={historyId === pin.id}
        onToggleHistory={pin.missing || output ? undefined
          : () => setHistoryId((value) => value === pin.id ? undefined : pin.id)}
        onOpen={output ? undefined : () => void openSession(pin.id)}
        onPin={() => void togglePin(pin.id, true)}
      >{output ? <p className="history-note">예약 실행 출력이에요. 자동 실행의 출력 미리보기에서 확인해주세요.</p> : pin.missing ? undefined : historyPanel(pin.id)}</SessionRow>
    );
  }

  return (
    <main className="auxiliary-surface history-surface">
      <header className="auxiliary-header drag-region">
        <h1>대화 찾아보기</h1>
        <button className="quiet-button no-drag" onClick={() => void window.agentClient.closeCurrentWindow()}>닫기</button>
      </header>
      <div className="history-body">
      {!connected ? (
        <p className="history-note">연결된 서버가 없어 서버 대화 목록은 표시할 수 없어요. 아래의 이전 기기 기록만 볼 수 있어요.</p>
      ) : null}
      {actionError ? <p role="alert" className="error-banner">{actionError}</p> : null}
      {connected ? (
        <>
          {connection.sessionListLoading ? <p className="history-note" role="status">대화 목록을 불러오는 중…</p> : null}
          {connection.sessionListError ? <p role="alert" className="error-banner">{connection.sessionListError}</p> : null}
          {!connection.sessionListLoading && !connection.sessionListError
            && !pins.length && !unpinned.conversations.length && !telegramBots.length
            && !unpinned.api.length && !unpinned.other.length && !areas.cron.length ? (
              <p className="history-note" role="status">서버에 표시할 대화가 아직 없어요.</p>
            ) : null}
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
            renderRun={(run) => isSyntheticCronOutput(run.id, run.source) ? (
              <li key={run.id} className="browser-row">
                <div className="browser-row-main">
                  <strong>{run.title || "예약 실행 출력"}</strong>
                  <span className="browser-row-meta"><span className="browser-chip">출력 미리보기 · 읽기 전용</span>
                    <time>{formatTime((run.lastActive ?? run.startedAt) * 1000)}</time></span>
                  <p>{run.preview || "출력 미리보기가 없어요."}</p>
                </div>
              </li>
            ) : (
              <SessionRow
                key={run.id}
                id={run.id}
                title={run.title || run.preview || "제목 없는 실행"}
                preview={run.title ? run.preview : undefined}
                time={(run.endedAt ?? run.startedAt) * 1000}
                current={run.id === connection.sessionId}
                pinned={pinnedIds.has(run.id)}
                badges={run.schedulerOwned === true ? ["스케줄러 실행 중"] : !isResumableCronRun(run) ? ["읽기 전용"] : []}
                busy={busyId === run.id || actionBusyId === run.id}
                historyOpen={historyId === run.id}
                onToggleHistory={() => setHistoryId((value) => value === run.id ? undefined : run.id)}
                onOpen={isResumableCronRun(run) ? () => void openSession(run.id) : undefined}
                onPin={() => void togglePin(run.id, pinnedIds.has(run.id), { title: run.title, preview: run.preview })}
              >{historyPanel(run.id)}</SessionRow>
            )} />
        </>
      ) : null}
      <LocalActivitySection />
      </div>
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
  const needsAttention = bot.rooms.some((room) => room.threads.some((thread) =>
    thread.sessions.some((session) => session.pendingAction || session.running || session.uncertain)));
  const rooms = bot.rooms.map((room) => <TelegramRoomSection key={room.chatId ?? "__none__"} room={room} renderSession={renderSession} />);
  if (flat) return <>{rooms}</>;
  return (
    <details className="browser-group" open>
      <summary>
        <span className="browser-group-title">{bot.transportProfile ?? "봇 미확인"}</span>
        {needsAttention ? <span className="browser-chip attention">확인 필요</span> : null}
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
  // 잡에서 확인한 실행은 그 잡 아래에만 표시한다. 일반 orphan 행의 이어가기가
  // 같은 실행의 읽기 전용 판정을 가리지 않게 한다.
  const mappedRunIds = new Set(Object.values(runs).flatMap(state => state.list?.runs.map(run => run.id) ?? []));
  const unmappedRuns = orphanRuns.filter(run => !mappedRunIds.has(run.id));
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
        <p className="error-banner" role="alert">예약 작업 목록을 불러오지 못했어요. {error}</p>
        <OrphanRuns runs={unmappedRuns} render={renderOrphan} />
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
              {job.lastStatus ? <span className="browser-chip">{CRON_STATUS_LABELS[job.lastStatus] ?? job.lastStatus}</span> : null}
              {job.nextRunAt ? <span className="browser-group-count">다음 {formatTime(Date.parse(job.nextRunAt))}</span> : null}
            </summary>
            <div className="browser-nested">
              {state?.loading ? <p className="history-note">실행 이력을 불러오는 중…</p> : null}
              {state?.error ? <p className="error-banner" role="alert">실행 이력을 불러오지 못했어요. {state.error}</p> : null}
              {state?.list ? (
                state.list.runs.filter((run) => !excludeIds?.has(run.id)).length ? (
                  <ul className="browser-list">{state.list.runs.filter((run) => !excludeIds?.has(run.id)).map((run) => renderRun(run))}</ul>
                ) : (
                  <p className="history-note">서버가 반환한 실행 이력이 없어요.</p>
                )
              ) : null}
            </div>
          </details>
        );
      })}
      <OrphanRuns runs={unmappedRuns} render={renderOrphan} />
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

function SessionRow({ id, title, preview, time, current, pinned, missing, badges, sourceLabel, busy, historyOpen, onToggleHistory, onOpen, onPin, children }: {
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
  historyOpen?: boolean;
  onToggleHistory?: () => void;
  onOpen?: () => void;
  onPin: () => void;
  children?: ReactNode;
}) {
  return (
    <li className={`browser-row${current ? " current" : ""}`}>
      <div className="browser-row-line">
        <div className="browser-row-main">
          <strong title={title}>{title}</strong>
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
          {onToggleHistory ? (
            <button className="quiet-button" onClick={onToggleHistory}
              aria-expanded={historyOpen === true} aria-label={`${title} 작업 이력`}>
              {historyOpen ? "이력 닫기" : "작업 이력"}
            </button>
          ) : null}
          <button className="quiet-button" disabled={busy} onClick={onPin} aria-label={pinned ? `${title} 고정 해제` : `${title} 고정`}>
            {pinned ? "고정 해제" : "고정"}
          </button>
          {onOpen ? <button className="quiet-button" disabled={busy || current} onClick={onOpen} aria-label={`${title} 이어가기`}>
            {busy ? "여는 중…" : current ? "현재 대화" : "이어가기"}
          </button> : null}
        </div>
      </div>
      {children}
    </li>
  );
}

const CRON_STATUS_LABELS: Record<string, string> = {
  ok: "성공",
  error: "실패",
  blocked_config: "설정 차단",
};

const REQUEST_STATUS_LABELS: Record<SessionRequestStatus, string> = {
  answered: "응답 있음",
  partial: "답변 일부 · 범위 미확인",
  "no-answer": "응답 확인 안 됨",
  unconfirmed: "상태 미확인",
  error: "오류 확인",
  interrupted: "중단 확인",
};

/**
 * 한 세션의 요청 단위 작업 이력. 목차는 과거→최근 순으로 쌓고 요청을 골랐을 때만
 * 상세를 조회한다 — 목록 전체의 transcript를 앞세워 불러오지 않는다.
 */
function SessionHistoryPanel({ sessionId, target }: {
  sessionId: string;
  target: { baseUrl?: string; profileId?: string };
}) {
  const [page, setPage] = useState<{ loading?: boolean; error?: string; timeline?: SessionTimelinePage }>({});
  const [detail, setDetail] = useState<{ rowId: number; loading?: boolean; error?: string; value?: SessionRequestDetail }>();
  const [fallback, setFallback] = useState<{ loading?: boolean; error?: string; value?: SessionMessagePage }>();
  const epoch = useRef(0);
  // 요청 선택은 건수와 무관하게 마지막 선택만 반영한다 — 응답 순서가 뒤집혀도
  // 먼저 끝난 조회가 나중 선택을 덮지 않게 선택별 토큰을 둔다.
  const detailToken = useRef(0);
  const mounted = useRef(true);
  const entriesRef = useRef<SessionTimelinePage["entries"]>([]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    epoch.current += 1;
    entriesRef.current = [];
    setPage({ loading: true });
    setDetail(undefined);
    setFallback(undefined);
    const requestEpoch = epoch.current;
    void window.agentClient.getSessionTimeline(sessionId, undefined, target).then((result) => {
      if (!mounted.current || requestEpoch !== epoch.current) return;
      entriesRef.current = result.entries;
      setPage({ timeline: result });
    }).catch((reason) => {
      if (mounted.current && requestEpoch === epoch.current) setPage({ error: toErrorMessage(reason) });
    });
  }, [sessionId, target.baseUrl, target.profileId]);

  async function loadMore() {
    const timeline = page.timeline;
    if (!timeline?.hasMore || timeline.nextCursor === undefined) return;
    const requestEpoch = epoch.current;
    setPage((prev) => ({ ...prev, loading: true, error: undefined }));
    try {
      const next = await window.agentClient.getSessionTimeline(sessionId, timeline.nextCursor, target);
      if (!mounted.current || requestEpoch !== epoch.current) return;
      const seen = new Set(entriesRef.current.map((entry) => entry.rowId));
      const merged = [...entriesRef.current, ...next.entries.filter((entry) => !seen.has(entry.rowId))];
      entriesRef.current = merged;
      setPage({ timeline: { ...next, entries: merged } });
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) {
        setPage((prev) => ({ ...prev, loading: false, error: toErrorMessage(reason) }));
      }
    }
  }

  async function selectRequest(rowId: number) {
    const entries = entriesRef.current;
    const index = entries.findIndex((entry) => entry.rowId === rowId);
    const nextRowId = index >= 0 ? entries[index + 1]?.rowId : undefined;
    const requestEpoch = epoch.current;
    const token = ++detailToken.current;
    setDetail({ rowId, loading: true });
    try {
      const value = await window.agentClient.getSessionRequestDetail(sessionId, rowId, nextRowId, target);
      if (mounted.current && requestEpoch === epoch.current && detailToken.current === token) setDetail({ rowId, value });
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current && detailToken.current === token) setDetail({ rowId, error: toErrorMessage(reason) });
    }
  }

  async function loadMessages() {
    const requestEpoch = epoch.current;
    setFallback({ loading: true });
    try {
      const value = await window.agentClient.getSessionMessages(sessionId, target);
      if (mounted.current && requestEpoch === epoch.current) setFallback({ value });
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) setFallback({ error: toErrorMessage(reason) });
    }
  }

  const timeline = page.timeline;
  return (
    <div className="request-history" aria-label="요청 단위 작업 이력" aria-busy={page.loading === true}>
      {page.error ? <p className="error-banner" role="alert">{page.error}</p> : null}
      {page.loading && !timeline ? <p className="history-note">요청 목차를 불러오는 중…</p> : null}
      {timeline && !timeline.supported ? (
        <>
          <p className="history-note">이 서버는 요청 목차를 지원하지 않아요. 저장된 대화 메시지를 대신 읽을 수 있어요.</p>
          <button className="quiet-button" disabled={fallback?.loading} onClick={() => void loadMessages()}>
            {fallback?.loading ? "불러오는 중…" : fallback?.value ? "메시지 다시 읽기" : "저장된 메시지 읽기"}
          </button>
          {fallback?.error ? <p className="error-banner" role="alert">{fallback.error}</p> : null}
          {fallback?.value ? (
            <ul className="request-list">
              {fallback.value.messages.map((message) => (
                <li key={message.id} className="request-row-message">
                  <span className="browser-chip">{message.displayKind ? `${message.role} · ${message.displayKind}` : message.toolName ? `${message.role} · ${message.toolName}` : message.role}</span>
                  <span>{message.text || "(내용 없음)"}</span>
                  {message.at ? <time>{formatTime(message.at)}</time> : null}
                </li>
              ))}
              {fallback.value.hasMore ? <li className="history-note">최근 일부만 표시해요. 더 오래된 메시지가 서버에 남아 있을 수 있어요.</li> : null}
            </ul>
          ) : null}
        </>
      ) : null}
      {timeline?.supported ? (
        <>
          {timeline.entries.length === 0 ? <p className="history-note">서버에 남은 요청 기록이 없어요.</p> : null}
          <ul className="request-list">
            {timeline.entries.map((entry) => (
              <li key={entry.rowId}>
                <button
                  className={`request-row${detail?.rowId === entry.rowId ? " current" : ""}`}
                  onClick={() => void selectRequest(entry.rowId)}
                  aria-expanded={detail?.rowId === entry.rowId}
                >
                  <time>{entry.at ? formatTime(entry.at) : "시각 미확인"}</time>
                  <span className="request-preview">{entry.preview || "(미리보기 없음)"}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="history-note" role="status">
            요청 {timeline.entries.length}건 표시 중{timeline.total !== undefined ? ` · 서버 전체 ${timeline.total}건` : ""}
          </p>
          {timeline.hasMore ? (
            <button className="quiet-button" disabled={page.loading} onClick={() => void loadMore()}>
              {page.loading ? "불러오는 중…" : "다음 요청 불러오기"}
            </button>
          ) : null}
          {detail?.loading ? <p className="history-note">요청 내용을 불러오는 중…</p> : null}
          {detail?.error ? <p className="error-banner" role="alert">{detail.error}</p> : null}
          {detail?.value ? <RequestDetailView detail={detail.value} /> : null}
        </>
      ) : null}
    </div>
  );
}

/** 선택한 요청 한 건의 답변 발췌와 수행 과정. 상태는 서버가 확인한 범위까지만 표시한다. */
function RequestDetailView({ detail }: { detail: SessionRequestDetail }) {
  return (
    <div className="request-detail">
      <p className="request-detail-text">{detail.requestText || "(요청 본문 없음)"}</p>
      <span className="browser-row-meta">
        <span className={`browser-chip${detail.status === "error" || detail.status === "interrupted" ? " attention" : ""}`}>
          {REQUEST_STATUS_LABELS[detail.status]}
        </span>
        {detail.requestAt ? <time>{formatTime(detail.requestAt)}</time> : null}
      </span>
      {detail.answerExcerpt ? (
        <blockquote className="request-answer">답변 발췌: {detail.answerExcerpt}</blockquote>
      ) : (
        <p className="history-note">확인된 답변 텍스트가 없어요.</p>
      )}
      {detail.steps.length ? (
        <ul className="request-steps" aria-label="수행 과정">
          {detail.steps.map((step, index) => (
            <li key={`${step.callId ?? index}`}>
              <span className="browser-chip">{step.name}</span>
              {step.at ? <time>{formatTime(step.at)}</time> : null}
              {step.error ? <span className="browser-chip attention">오류</span> : null}
              {step.label ? <small>{step.label}</small> : null}
              {step.excerpt ? (
                <details className="request-step-detail">
                  <summary>결과 보기</summary>
                  <pre>{step.excerpt}</pre>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="history-note">
        수행 과정: 도구 호출 {detail.steps.length}회 · 답변 메모 {detail.assistantNotes}개
        {detail.truncated ? " · 조회 범위가 잘려 이 요청이 더 이어졌을 수 있어요" : ""}
        {!detail.scopeConfirmed && !detail.truncated ? " · 요청 범위 끝 미확인" : ""}
      </p>
      <details className="request-step-detail">
        <summary>기술 상세</summary>
        <p className="history-note">세션 {detail.sessionId} · 요청 행 {detail.rowId}</p>
      </details>
    </div>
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
  // 시작·완료가 같은 이벤트 id를 공유할 때만 한 호출로 합친다. 시작만 남은 기록은
  // "완료 기록 없음"으로 보고 실행 중으로 표시하지 않는다.
  const timeline = useMemo(() => groupStoredActivities(records)
    .filter((call) => !sessionFilter || call.sessionId === sessionFilter)
    .map((call) => ({ call, date: recordedDate(call.completedAt ?? call.startedAt) })),
  [records, sessionFilter]);

  return (
    <section className="browser-section" aria-label="이전 기기 기록">
      <h2 className="browser-heading">이전 기기 기록</h2>
      <p className="history-note">이 앱이 연결된 동안 받은 도구 활동만 모은 기록이에요. 서버의 대화 이력이나 전체 실행 기록은 아니에요.</p>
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
      {error ? <p className="error-banner" role="alert">저장된 활동 기록을 읽지 못했어요. 파일 권한이나 디스크 상태를 확인한 뒤 새로고침해주세요.</p> : null}
      {activityLogNotices(snapshot).map((notice) => <p className="history-note" key={notice}>{notice}</p>)}
      <p className="history-count" role="status">{loading ? "저장된 활동을 읽고 있어요." : snapshot ? `활동 이벤트 ${records.length}개 · 호출 ${timeline.length}건` : ""}</p>
      <section className="activity-list history-timeline" aria-label="세션 활동 타임라인" aria-busy={loading}>
        {!loading && !error && timeline.length === 0 ? <p className="empty-state">{sessionFilter ? "이 세션에 저장된 활동이 없어요." : "아직 저장된 활동이 없어요."}</p> : null}
        {timeline.map(({ call, date }) => (
          <details className={`history-entry activity-${call.openEnded ? "started" : "completed"}${call.error ? " activity-error" : ""}`} key={`${revision}-${call.id}`}>
            <summary>
              <span className="activity-mark" aria-hidden="true">
                {call.error ? (
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                    <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                  </svg>
                ) : call.openEnded ? (
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor">
                    <circle cx="6" cy="6" r="3" />
                  </svg>
                ) : (
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                    <path d="M3 8.5l3.2 3L13 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </span>
              <span className="history-entry-content">
                <time dateTime={date?.toISOString()}>{date ? date.toLocaleString("ko-KR") : "기록 시각 미확인"}</time>
                <strong>{call.tool}</strong>
                <span className="history-session">{call.sessionId || "세션 미확인"}</span>
                <span>{call.connectionScope ? storedConnectionText(call) : "출처 미확인"}</span>
                <span>{call.openEnded ? "완료 기록 없음" : call.error ? "실패" : "완료"}
                  {typeof call.duration === "number" && Number.isFinite(call.duration) ? ` · ${call.duration.toFixed(1)}s` : ""}
                </span>
              </span>
            </summary>
            <div className="activity-detail">
              {call.detail ? <p>{call.detail}</p> : null}
              {call.args !== undefined ? <><h3>인자</h3><pre>{formatActivityValue(call.args)}</pre></> : null}
              {call.result !== undefined ? <><h3>결과</h3><pre>{formatActivityValue(call.result)}</pre></> : null}
              {!call.detail && call.args === undefined && call.result === undefined ? <p className="muted">자세한 내용이 없는 기록이에요.</p> : null}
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
