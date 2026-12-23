import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary } from "../../shared/protocol";
import { isHermesFeatureEnabled } from "../../shared/protocol";
import { SESSION_LIST_MAX, SESSION_LIST_STEP } from "../../shared/session-list";
import { CapabilityGate } from "./CapabilityGate";
import { usePopoverDismiss } from "../lib/usePopoverDismiss";

export function SessionPill({ connection, busy = false }: { connection: ConnectionSummary; busy?: boolean }) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string>();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const titleRef = useRef<HTMLInputElement>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  usePopoverDismiss({
    open,
    onClose: () => setOpen(false),
    containerRef,
    popoverRef: menuRef,
    id: "session-pill",
  });
  const scope = `${connection.state}\n${connection.baseUrl}\n${connection.profileId}`;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const selection = `${scope}\n${connection.sessionId}`;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const sessions = connection.sessions ?? [];
  const pins = connection.pinnedSessions ?? [];
  const pinnedIds = new Set(pins.map((pin) => pin.id));
  // 출처가 담긴 목록에서는 반복 실행을 대화와 나눠 아래로 내린다. 키보드 이동은 하나의 배열로 유지한다.
  const conversations = sessions.filter((session) => session.source !== "cron" && !pinnedIds.has(session.id));
  const runs = sessions.filter((session) => session.source === "cron" && !pinnedIds.has(session.id));
  const grouped = runs.length > 0 && conversations.length > 0;
  // 고정 영역은 사용자가 고정한 순서로 앞에 두고, 목록 밖 항목도 서버 재개로 열 수 있다.
  const ordered: Array<{ id: string; session?: (typeof sessions)[number]; pin?: (typeof pins)[number] }> = [
    ...pins.map((pin) => ({ id: pin.id, session: sessions.find((session) => session.id === pin.id), pin })),
    ...conversations.map((session) => ({ id: session.id, session })),
    ...runs.map((session) => ({ id: session.id, session })),
  ];
  const pinCount = pins.length;
  const currentSession = sessions.find((session) => session.id === connection.sessionId);
  const currentPin = pins.find((pin) => pin.id === connection.sessionId);
  const current = currentSession ?? currentPin;
  const parent = sessions.find((session) => session.id === currentSession?.parentSessionId);
  const canFork = isHermesFeatureEnabled(connection.capabilities, "session_fork");

  useEffect(() => { setOpen(false); setError(undefined); }, [scope]);
  useEffect(() => { if (!open) { setEditing(false); setConfirmingDelete(false); } }, [open]);
  useEffect(() => { setEditing(false); setConfirmingDelete(false); setError(undefined); }, [selection]);
  useEffect(() => { if (editing) { titleRef.current?.focus(); titleRef.current?.select(); } }, [editing]);
  useEffect(() => { if (confirmingDelete) cancelDeleteRef.current?.focus(); }, [confirmingDelete]);
  useEffect(() => {
    if (!open || editing) return;
    const selected = Math.max(0, ordered.findIndex((session) => session.id === connection.sessionId));
    setActiveIndex(selected);
    optionRefs.current[selected]?.focus();
  }, [open, editing, connection.sessions, connection.pinnedSessions, connection.sessionId]);

  async function act(action: () => Promise<void>, close = false, errorFollowsScope = false) {
    if (switching) return;
    setSwitching(true); setError(undefined);
    try {
      await action();
      if (scopeRef.current === scope && close) { setOpen(false); triggerRef.current?.focus(); }
    } catch (reason) {
      if (errorFollowsScope ? scopeRef.current === scope : selectionRef.current === selection) setError(reason instanceof Error ? reason.message : "세션 요청을 처리하지 못했어요.");
    } finally { setSwitching(false); }
  }

  if (connection.state !== "connected") return null;
  const label = switching ? "전환 중…" : current?.title?.trim() || current?.preview?.trim() || current?.id || (connection.sessionId ? "현재 대화" : "새 대화");
  const origin = currentSession?.parentSessionId ? parent?.title?.trim() || parent?.id || currentSession.parentSessionId : undefined;
  return (
    <div ref={containerRef} className="session-pill no-drag" onKeyDown={(event) => {
      if (!open) return;
      if (event.key === "Escape") {
        if (confirmingDelete) { event.preventDefault(); if (!switching) setConfirmingDelete(false); return; }
        if (editing) { event.preventDefault(); if (!switching) setEditing(false); return; }
        event.preventDefault(); setOpen(false); triggerRef.current?.focus(); return;
      }
      if (!ordered.length || switching || !optionRefs.current.includes(event.target as HTMLButtonElement)) return;
      let next = activeIndex;
      if (event.key === "ArrowDown") next = (activeIndex + 1) % ordered.length;
      else if (event.key === "ArrowUp") next = (activeIndex - 1 + ordered.length) % ordered.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = ordered.length - 1;
      else return;
      event.preventDefault(); setActiveIndex(next); optionRefs.current[next]?.focus();
    }}>
      <button ref={triggerRef} type="button" className="session-pill-trigger" aria-haspopup="listbox"
        aria-expanded={open} aria-busy={switching || undefined} onClick={() => setOpen((value) => !value)}>
        <span className="session-pill-trigger-label">{label}</span>
        <svg className="session-pill-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M3 4.5l3 3 3-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {origin ? <p className="session-pill-origin">원본: {origin}</p> : null}
      {open ? <div ref={menuRef} className="session-pill-menu">
        <button type="button" disabled={connection.sessionListLoading || switching}
          onClick={() => void act(() => window.agentClient.refreshSessions())}>세션 새로고침</button>
        <label className="session-pill-check"><input type="checkbox" checked={connection.sessionListIncludesHidden ?? false}
          disabled={switching || connection.sessionListLoading}
          onChange={(event) => { const checked = event.target.checked; void act(() => window.agentClient.refreshSessions(checked)); }} />숨긴 세션 포함</label>
        {connection.sessionListIncludesHidden ? <p>숨긴 세션도 함께 보여요. 선택한 뒤 목록에 복원할 수 있어요.</p> : null}
        {connection.sessionListLoading ? <p role="status">세션 목록을 불러오는 중…</p> : null}
        {!sessions.length && !connection.sessionListLoading && !connection.sessionListError
          ? <p>저장된 대화가 없어요. 메시지를 보내면 목록에 나타나요.</p> : null}
        <ul role="listbox" aria-label="세션">
          {ordered.map((row, index) => <li key={row.id}>
            {pinCount > 0 && index === 0 ? <p className="session-group-label">고정한 대화</p> : null}
            {grouped && index === pinCount ? <p className="session-group-label">대화</p> : null}
            {grouped && index === pinCount + conversations.length ? <p className="session-group-label">자동 실행</p> : null}
            <button ref={(node) => { optionRefs.current[index] = node; }} type="button" role="option"
              aria-current={row.id === connection.sessionId ? "true" : undefined}
              aria-selected={row.id === connection.sessionId} tabIndex={index === activeIndex ? 0 : -1}
              disabled={switching} onFocus={() => setActiveIndex(index)}
              onClick={() => void act(() => row.session
                ? window.agentClient.switchSession(row.id, connection)
                : window.agentClient.openStoredSession(row.id, connection), true)}>
              <span>{row.session?.title?.trim() || row.pin?.title?.trim() || row.session?.preview?.trim() || row.pin?.preview?.trim() || row.id}</span>
              {(row.session?.title?.trim() || row.pin?.title?.trim()) && (row.session?.preview?.trim() || row.pin?.preview?.trim())
                ? <small>{row.session?.preview ?? row.pin?.preview}</small> : null}
              {row.pin ? <small className="session-badge">
                <svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                  <path d="M6 1l1.55 3.14L11 4.64 8.5 7.08l.59 3.44L6 8.9 2.91 10.52 3.5 7.08 1 4.64l3.45-.5L6 1z" />
                </svg>
                고정됨
              </small> : null}
              {row.pin?.missing ? <small className="session-badge">서버에서 확인 안 됨</small> : null}
              {row.session?.running ? <small className="session-badge" aria-label="실행 중">
                <svg width="8" height="8" viewBox="0 0 8 8" fill="currentColor" aria-hidden="true">
                  <circle cx="4" cy="4" r="3" />
                </svg>
                실행 중
              </small> : null}
              {row.session?.pendingAction ? <small className="session-badge">확인 필요</small> : null}
              {row.session?.uncertain ? <small className="session-badge">상태 확인 필요</small> : null}
              {row.session?.externalActive ? <small className="session-badge">이 프로세스 외 활성</small> : null}
            </button>
          </li>)}
        </ul>
        {/* 목록이 찼는지와 앱·서버 상한만 사실대로 알린다. 서버 상한에 닿으면 더 불러오기로 해소되지 않는다. */}
        {/* REST 경로의 sessionListLimit은 출처 슬라이스별 한도라 병합 목록의 총량이 아니다.
            표시 개수는 실제 행 수로, 상한 문구는 슬라이스별 한도임을 밝힌다. */}
        {connection.sessionListMayHaveMore ? connection.sessionListServerCapped
          ? <p>{`이 서버는 출처별로 최근 활동순 최대 ${connection.sessionListLimit}개씩까지만 보여줘요. 그보다 오래된 세션이 있어도 이 목록에서는 열 수 없어요.`}</p>
          : (connection.sessionListLimit ?? 0) < SESSION_LIST_MAX ? <>
            <p>{`최근 활동순 ${sessions.length}개를 보여주고 있어요.`}</p>
            <button type="button" disabled={switching || connection.sessionListLoading}
              onClick={() => void act(() => window.agentClient.loadMoreSessions(connection))}>더 불러오기</button>
          </> : <p>{`최근 활동순으로 최대 ${connection.sessionListLimit}개까지만 보여줘요. 그보다 오래된 세션이 있어도 이 목록에서는 열 수 없어요.`}</p>
          : (connection.sessionListLimit ?? 0) > SESSION_LIST_STEP
            ? <p>{`서버가 돌려준 세션 ${sessions.length}개를 모두 보여주고 있어요.`}</p> : null}
        {connection.activeSessionsUnsupported
          ? <p>이 서버에서는 다른 활성 세션을 확인할 수 없어요.</p> : null}
        <button type="button" disabled={switching} onClick={() => {
          setOpen(false);
          void window.agentClient.showHistoryWindow();
        }}>대화 찾아보기</button>
        <button type="button" disabled={switching || !connection.sessionId}
          onClick={() => void act(() => window.agentClient.setSessionPinned(connection.sessionId!, !pinnedIds.has(connection.sessionId!), connection), false, true)}>
          {connection.sessionId && pinnedIds.has(connection.sessionId) ? "현재 세션 고정 해제" : "현재 세션 고정"}
        </button>
        <CapabilityGate enabled={canFork}>
          <button type="button" disabled={switching} onClick={() => void act(() => window.agentClient.forkSession(connection), true)}>이 세션 포크</button>
        </CapabilityGate>
        {editing ? <form className="session-title-form" onSubmit={(event) => {
          event.preventDefault();
          if (!title.trim() || title.trim().length > 120) return;
          void act(async () => {
            await window.agentClient.renameSession(title.trim(), connection);
            if (selectionRef.current === selection) setEditing(false);
          });
        }}>
          <label htmlFor="session-title">세션 이름</label>
          <input ref={titleRef} id="session-title" value={title} maxLength={120} disabled={switching}
            onChange={(event) => setTitle(event.target.value)} />
          <div className="button-row">
            <button type="submit" className="primary-button" disabled={switching || connection.sessionReadOnly || !title.trim()}>{switching ? "저장 중…" : "저장"}</button>
            <button type="button" className="quiet-button" disabled={switching} onClick={() => setEditing(false)}>취소</button>
          </div>
        </form> : <button type="button" disabled={switching || connection.sessionReadOnly || !current} onClick={() => {
          setTitle(current?.title ?? ""); setError(undefined); setEditing(true);
        }}>세션 이름 변경</button>}
        <button type="button" disabled={switching || connection.sessionReadOnly || !current}
          onClick={() => void act(() => window.agentClient.setSessionHidden(true, connection), true, true)}>현재 세션 숨기기</button>
        {connection.sessionListIncludesHidden ? <button type="button" disabled={switching || connection.sessionReadOnly || !current}
          onClick={() => void act(() => window.agentClient.setSessionHidden(false, connection))}>목록에 복원</button> : null}
        {confirmingDelete ? <div className="session-pill-delete-confirm" role="alertdialog" aria-label="세션 영구 삭제 확인">
          <p>“{current?.title?.trim() || current?.preview?.trim() || current?.id}” 세션을 영구 삭제할까요? 대화 기록과 관련 파일은 Hermes가 삭제하며 되돌릴 수 없어요.</p>
          <div className="button-row">
            <button type="button" className="quiet-button danger" disabled={switching || busy || connection.sessionReadOnly || !current} onClick={() => void act(async () => {
              await window.agentClient.deleteSession(connection); setConfirmingDelete(false);
            }, true, true)}>영구 삭제 확인</button>
            <button ref={cancelDeleteRef} type="button" className="quiet-button" disabled={switching} onClick={() => setConfirmingDelete(false)}>삭제 취소</button>
          </div>
        </div> : <button type="button" disabled={switching || busy || connection.sessionReadOnly || !current} onClick={() => {
          setEditing(false); setError(undefined); setConfirmingDelete(true);
        }}>현재 세션 영구 삭제</button>}
        {busy ? <p>실행이 끝난 뒤 세션을 삭제할 수 있어요.</p> : null}
        {error || connection.sessionListError ? <p className="session-pill-error" role="alert">{error || connection.sessionListError}</p> : null}
      </div> : null}
    </div>
  );
}
