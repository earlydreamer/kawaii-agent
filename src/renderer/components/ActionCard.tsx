import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { ApprovalChoice } from "../../shared/protocol";
import type { ApprovalSelectionState } from "../../shared/ipc";
import { actionKey, type ActionReference, type PendingAction } from "../../shared/surface-state";
import { approvalLabel } from "../lib/format";
import {
  applyServerScheduleSelection,
  clearScheduleSelection,
  getScheduleSelectionsSnapshot,
  readScheduleSelection,
  readScheduleSelectionEntry,
  setScheduleSelection,
  subscribeScheduleSelections,
} from "../lib/schedule-selection";
import type { ApprovalTarget } from "../../shared/approval-target";

interface DeferredChoiceItem {
  choice: ApprovalChoice;
  label?: string;
  description: string;
}

const DEFERRED_CHOICES: ReadonlyArray<DeferredChoiceItem> = [
  { choice: "session", description: "같은 종류 명령은 이 세션에서 다시 묻지 않아요" },
  { choice: "always", description: "프로필 설정에 저장해 재시작 뒤에도 유지해요" },
];
// 폴더·사이트 카드에서 once는 샌드박스를 끌 때까지, always는 규칙 저장이다(공식 v0.23.4 계약).
const TARGET_DEFERRED_CHOICES: ReadonlyArray<DeferredChoiceItem> = [
  { choice: "session", description: "이 세션에서는 다시 묻지 않아요" },
  { choice: "always", description: "규칙으로 저장해 샌드박스를 다시 켜도 유지해요" },
];
// 예약 카드의 session·always는 앞으로 Hermes가 제안하는 새 예약 생성 승인을 생략한다(공식 v1.1.2 계약).
const SCHEDULE_DEFERRED_CHOICES: ReadonlyArray<DeferredChoiceItem> = [
  { choice: "session", label: "이 대화 동안 허용", description: "이 대화에서는 Hermes가 제안하는 새 예약 작업을 다시 묻지 않고 저장해요" },
  { choice: "always", label: "새 예약 항상 허용…", description: "나에게만 알리는 새 예약은 묻지 않고 저장해요. 외부 게시와 기존 예약 변경은 계속 물어요." },
];
const SCHEDULE_ALWAYS_TITLE = "새 예약 작업을 항상 허용할까요?";
const SCHEDULE_ALWAYS_DESCRIPTION = "Hermes가 제안하는 작업 중 나에게만 메시지를 보내는 새 예약은 앞으로 묻지 않고 저장해요. 다른 곳으로 게시하는 작업과 기존 예약 변경은 계속 물어요. 다시 확인을 받으려면 config.yaml의 command_allowlist에서 cron_create를 제거하세요.";

/**
 * 승인·질문 요청의 공통 본문. 조치 창(ActionSurface)과 대화 도킹 카드(DockedAction)가
 * 같은 선택 위계와 응답 경로(resolveApproval·resolveClarify)를 공유한다.
 */
export function ActionCard({
  action,
  onResolve,
  onToggleJob,
  onClarify,
}: {
  action?: PendingAction;
  onResolve: (choice: ApprovalChoice, action: ActionReference, include?: number[]) => Promise<void>;
  onToggleJob?: (action: ActionReference, jobIndex: number, selected: boolean) => Promise<ApprovalSelectionState | void> | ApprovalSelectionState | void;
  onClarify: (action: ActionReference, answers: Record<string, string>) => Promise<void>;
}) {
  const confirmId = useId();
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmAlways, setConfirmAlways] = useState(false);
  const [syncingSelection, setSyncingSelection] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; width: number; maxHeight: number }>();
  const localSelections = useSyncExternalStore(subscribeScheduleSelections, getScheduleSelectionsSnapshot);
  const key = action ? actionKey(action) : undefined;
  const selectionKey = action ? `${action.sessionId}\0${action.actionId}` : undefined;
  const serverSelectionKey = action?.selectedJobs ? action.selectedJobs.join(",") : undefined;
  const confirmedSelectionRef = useRef<{ key: string; jobs: number[]; version: number } | undefined>(undefined);
  const lastAppliedPropRef = useRef<string | undefined>(undefined);
  const hasRpcResultRef = useRef(false);
  const batchErrorRef = useRef<string | undefined>(undefined);
  const pendingSelectCount = useRef(0);
  const selectSeq = useRef(0);
  const current = useRef(key);
  current.current = key;
  const bodyRef = useRef<HTMLDivElement>(null);
  const buttonsRef = useRef<HTMLDivElement>(null);
  const denyButtonRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const disabled = busy || Boolean(action?.submission);
  const isClarify = action?.kind === "clarify";
  const jobs = !isClarify ? action?.jobs : undefined;
  const hasJobs = Boolean(jobs?.length);
  const activeSelectedJobs = hasJobs && action ? readScheduleSelection(action, localSelections) : [];
  const allowDisabled = disabled || syncingSelection || !action || (hasJobs && activeSelectedJobs.length === 0);
  const isScheduleCard = action?.approvalKind === "schedule" || action?.approvalKind === "schedule_edit";
  const menuChoices = (action?.target ? TARGET_DEFERRED_CHOICES : isScheduleCard ? SCHEDULE_DEFERRED_CHOICES : DEFERRED_CHOICES)
    .filter(({ choice }) => action?.choices.includes(choice));
  useEffect(() => {
    setAnswers({});
    setError(undefined);
    setBusy(false);
    setMenuOpen(false);
    setConfirmAlways(false);
    confirmedSelectionRef.current = undefined;
    lastAppliedPropRef.current = undefined;
    hasRpcResultRef.current = false;
    batchErrorRef.current = undefined;
    pendingSelectCount.current = 0;
    selectSeq.current += 1;
    setSyncingSelection(false);
  }, [key]);
  useEffect(() => {
    if (!action || !hasJobs || serverSelectionKey === undefined) {
      lastAppliedPropRef.current = undefined;
      return;
    }
    if (pendingSelectCount.current > 0) return;
    const incomingVersion = action.selectionVersion ?? 0;
    const propToken = `${selectionKey}\u0001${incomingVersion}\u0001${serverSelectionKey}`;
    const prevEntry = readScheduleSelectionEntry(action);
    if (prevEntry && incomingVersion < prevEntry.version) {
      if (prevEntry.version >= 0 && confirmedSelectionRef.current?.key !== selectionKey) {
        confirmedSelectionRef.current = { key: selectionKey!, jobs: [...prevEntry.jobs], version: prevEntry.version };
      }
      return;
    }
    const confirmed = confirmedSelectionRef.current?.key === selectionKey ? confirmedSelectionRef.current : undefined;
    if (confirmed && incomingVersion < confirmed.version) return;
    if (lastAppliedPropRef.current === propToken && prevEntry !== undefined) return;
    const sameJobs = prevEntry !== undefined
      && prevEntry.jobs.length === action.selectedJobs!.length
      && prevEntry.jobs.every((idx, pos) => idx === action.selectedJobs![pos]);
    const hadConfirmed = prevEntry !== undefined && prevEntry.version >= 0;
    applyServerScheduleSelection(action, action.selectedJobs!, incomingVersion);
    confirmedSelectionRef.current = { key: selectionKey!, jobs: [...action.selectedJobs!], version: incomingVersion };
    lastAppliedPropRef.current = propToken;
    if (hadConfirmed && !sameJobs) {
      setConfirmAlways((wasOpen) => {
        if (wasOpen) focusAfterConfirmClose();
        return false;
      });
    }
  }, [selectionKey, serverSelectionKey, action?.selectionVersion, hasJobs, syncingSelection]);
  useEffect(() => {
    if (!confirmAlways) return;
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    confirmRef.current?.focus();
  }, [confirmAlways]);
  useEffect(() => () => { current.current = undefined; }, []);
  useEffect(() => { if (menuOpen) menuItemRefs.current[0]?.focus(); }, [menuOpen]);
  useLayoutEffect(() => {
    if (!menuOpen) {
      setMenuPos(undefined);
      return;
    }
    function updatePosition() {
      const trigger = menuTriggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const pad = 12;
      const gap = 6;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(264, Math.max(180, vw - pad * 2));
      const left = Math.max(pad, Math.min(rect.right - width, vw - pad - width));
      const measuredHeight = menuRef.current?.scrollHeight || menuRef.current?.offsetHeight || 160;
      const spaceAbove = rect.top - pad - gap;
      const spaceBelow = vh - rect.bottom - pad - gap;
      const placeAbove = spaceAbove >= measuredHeight || spaceAbove >= spaceBelow;
      const available = Math.max(72, placeAbove ? spaceAbove : spaceBelow);
      const maxHeight = Math.min(Math.max(160, measuredHeight), available);
      const renderedHeight = Math.min(measuredHeight, maxHeight);
      const top = placeAbove
        ? Math.max(pad, rect.top - gap - renderedHeight)
        : Math.max(pad, Math.min(vh - pad - renderedHeight, rect.bottom + gap));
      setMenuPos({ left, top, width, maxHeight });
    }
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [menuOpen, menuChoices.length]);
  useEffect(() => {
    if (!menuOpen && !confirmAlways) return;
    function onPointerDown(event: PointerEvent) {
      if (!menuOpen) return;
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target) || menuTriggerRef.current?.contains(target)) return;
      setMenuOpen(false);
    }
    function onVisibilityChange() {
      if (document.visibilityState === "hidden") {
        setMenuOpen(false);
        setConfirmAlways(false);
      }
    }
    function onConfirmKeyDown(event: globalThis.KeyboardEvent) {
      if (!confirmAlways || event.key !== "Escape" || event.defaultPrevented) return;
      const active = document.activeElement;
      const insideCard = Boolean(active && (bodyRef.current?.contains(active) || buttonsRef.current?.contains(active)));
      const onDocumentRoot = !active || active === document.body || active === document.documentElement;
      if (!insideCard && !onDocumentRoot) return;
      event.preventDefault();
      event.stopPropagation();
      setConfirmAlways(false);
      focusAfterConfirmClose();
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("visibilitychange", onVisibilityChange);
    document.addEventListener("keydown", onConfirmKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      document.removeEventListener("keydown", onConfirmKeyDown);
    };
  }, [menuOpen, confirmAlways]);
  function focusAfterConfirmClose() {
    requestAnimationFrame(() => {
      if (menuTriggerRef.current && !menuTriggerRef.current.disabled) {
        menuTriggerRef.current.focus();
        return;
      }
      const firstCheckbox = bodyRef.current?.querySelector<HTMLInputElement>('input[type="checkbox"]:not(:disabled)');
      if (firstCheckbox) {
        firstCheckbox.focus();
        return;
      }
      if (denyButtonRef.current && !denyButtonRef.current.disabled) {
        denyButtonRef.current.focus();
      }
    });
  }

  async function respond(send: () => Promise<void>) {
    const submitted = key;
    setBusy(true);
    setError(undefined);
    try {
      await send();
    } catch (reason) {
      if (current.current === submitted) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (current.current === submitted) setBusy(false);
    }
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!menuOpen) {
      if (event.key === "ArrowDown" && event.target === menuTriggerRef.current) {
        event.preventDefault();
        setMenuOpen(true);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setMenuOpen(false);
      menuTriggerRef.current?.focus();
      return;
    }
    const items = menuItemRefs.current.filter((item): item is HTMLButtonElement => Boolean(item));
    const index = items.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    let next = index;
    if (event.key === "ArrowDown") next = (index + 1) % items.length;
    else if (event.key === "ArrowUp") next = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else return;
    event.preventDefault();
    items[next]?.focus();
  }

  return (
    <>
      {error && <p className="error-banner" role="alert">{error}</p>}
      {action?.submission === "uncertain" && <p className="muted" role="status">응답 접수 여부를 확인하지 못했어요. 다시 연결해서 현재 요청을 확인해주세요. 자동으로 재전송하지 않았어요.</p>}
      {isClarify ? <form className="clarify-form" onSubmit={(event) => {
        event.preventDefault();
        if (action) void respond(() => onClarify(action, Object.fromEntries(Object.entries(answers)
          .filter(([id]) => action.questions?.some((question) => question.id === id && question.answer === undefined)))));
      }}>
        {action.questions?.map((question) => <fieldset key={question.id} disabled={disabled}>
          <legend>{question.question}</legend>
          {question.answer !== undefined ? <p>확정된 답변: {lockedAnswer(question.answer, question.multiSelect)}</p> : <>
          {question.choices.map((choice) => <label key={choice}>
            <input type={question.multiSelect ? "checkbox" : "radio"} name={question.id}
              checked={question.multiSelect
                ? (answers[question.id] ?? "").split("\n").includes(choice)
                : answers[question.id] === choice}
              onChange={(event) => setAnswers((current) => ({ ...current, [question.id]: question.multiSelect
                ? (event.target.checked ? [...(current[question.id] ?? "").split("\n").filter(Boolean), choice]
                  : (current[question.id] ?? "").split("\n").filter((item) => item !== choice)).join("\n")
                : choice }))} />{choice}
          </label>)}
          <textarea aria-label={`${question.question} 직접 답변`} value={answers[question.id] ?? ""}
            onChange={(event) => setAnswers((current) => ({ ...current, [question.id]: event.target.value }))} />
          </>}
        </fieldset>)}
        <button className="primary-button" type="submit" disabled={disabled}>답변 보내기</button>
      </form> : <>
      <div className="approval-body" ref={bodyRef}>
        {confirmAlways ? (
          <div
            ref={confirmRef}
            className="approval-confirm"
            tabIndex={-1}
            role="alertdialog"
            aria-labelledby={`${confirmId}-title`}
            aria-describedby={`${confirmId}-desc`}
          >
            <strong id={`${confirmId}-title`}>{SCHEDULE_ALWAYS_TITLE}</strong>
            <p id={`${confirmId}-desc`}>{SCHEDULE_ALWAYS_DESCRIPTION}</p>
            {hasJobs ? (
              <p className="approval-confirm-summary">
                선택한 예약 작업 {activeSelectedJobs.length}개: {jobs!.filter((job) => activeSelectedJobs.includes(job.index)).map((job) => job.name || `작업 ${job.index}`).join(", ")}
              </p>
            ) : null}
          </div>
        ) : <>
        {action?.target ? <ApprovalTargetView target={action.target} />
          : hasJobs ? <>
            {action?.description ? <p className="approval-description">{action.description}</p> : null}
            <fieldset className="approval-jobs" disabled={disabled}>
              <legend>등록할 예약 작업</legend>
              {jobs!.map((job) => (
                <label key={job.index} className="approval-job-item">
                  <input
                    type="checkbox"
                    checked={activeSelectedJobs.includes(job.index)}
                    onChange={(event) => {
                      if (!action) return;
                      const checked = event.target.checked;
                      const currentPicked = readScheduleSelection(action);
                      const next = checked
                        ? jobs!.map((item) => item.index).filter((idx) => idx === job.index || currentPicked.includes(idx))
                        : currentPicked.filter((idx) => idx !== job.index);
                      if (pendingSelectCount.current === 0 && confirmedSelectionRef.current?.key !== selectionKey) {
                        const prevEntry = readScheduleSelectionEntry(action);
                        if (prevEntry && prevEntry.version >= 0) {
                          confirmedSelectionRef.current = { key: selectionKey!, jobs: [...prevEntry.jobs], version: prevEntry.version };
                        }
                      }
                      setScheduleSelection(action, next);
                      if (onToggleJob) {
                        const submittedKey = key;
                        const submittedSelectionKey = selectionKey!;
                        const startingBatch = pendingSelectCount.current === 0;
                        pendingSelectCount.current += 1;
                        setSyncingSelection(true);
                        if (startingBatch) {
                          batchErrorRef.current = undefined;
                          setError(undefined);
                        }
                        Promise.resolve(onToggleJob(action, job.index, checked)).then((result) => {
                          if (current.current !== submittedKey) return;
                          const hasResult = Boolean(result && Array.isArray(result.selectedJobs) && typeof result.selectionVersion === "number");
                          if (hasResult) {
                            hasRpcResultRef.current = true;
                            const prev = confirmedSelectionRef.current?.key === submittedSelectionKey ? confirmedSelectionRef.current : undefined;
                            if (!prev || result!.selectionVersion >= prev.version) {
                              confirmedSelectionRef.current = {
                                key: submittedSelectionKey,
                                jobs: [...result!.selectedJobs],
                                version: result!.selectionVersion,
                              };
                            }
                          }
                          pendingSelectCount.current = Math.max(0, pendingSelectCount.current - 1);
                          if (pendingSelectCount.current === 0) {
                            const shouldApply = hasRpcResultRef.current;
                            hasRpcResultRef.current = false;
                            const latest = confirmedSelectionRef.current?.key === submittedSelectionKey ? confirmedSelectionRef.current : undefined;
                            if (shouldApply && latest) applyServerScheduleSelection(action, latest.jobs, latest.version);
                            if (batchErrorRef.current) setError(batchErrorRef.current);
                            setSyncingSelection(false);
                          }
                        }, (reason) => {
                          if (current.current !== submittedKey) return;
                          const message = reason instanceof Error ? reason.message : String(reason);
                          batchErrorRef.current = message;
                          setError(message);
                          pendingSelectCount.current = Math.max(0, pendingSelectCount.current - 1);
                          if (pendingSelectCount.current === 0) {
                            hasRpcResultRef.current = false;
                            const fallback = confirmedSelectionRef.current?.key === submittedSelectionKey
                              ? confirmedSelectionRef.current
                              : (action.selectedJobs ? { jobs: action.selectedJobs, version: action.selectionVersion ?? 0 } : undefined);
                            if (fallback) applyServerScheduleSelection(action, fallback.jobs, fallback.version);
                            setSyncingSelection(false);
                          }
                        });
                      }
                    }}
                  />
                  <span className="approval-job-text">
                    <strong>{job.name || `작업 ${job.index}`}</strong>
                    {job.summary ? <span>{job.summary}</span> : null}
                  </span>
                </label>
              ))}
            </fieldset>
          </>
          : isScheduleCard && action?.description ? <p className="approval-description">{action.description}</p>
          : <pre>{action?.command || "세부 명령은 Hermes가 제공하지 않았어요."}</pre>}
        {action?.why ? <p className="approval-why">{action.why}</p> : null}
        {action?.optional ? <p className="approval-optional">대화를 이어서 보내면 이 제안은 닫혀요.</p> : null}
        </>}
      </div>
      <div className="action-buttons" ref={buttonsRef}>
        {confirmAlways ? (
          <>
            <button
              type="button"
              className="quiet-button"
              disabled={disabled || !action}
              onClick={() => {
                setConfirmAlways(false);
                focusAfterConfirmClose();
              }}
            >
              취소
            </button>
            <span className="action-buttons-grow" aria-hidden="true" />
            <button
              type="button"
              className="primary-button"
              disabled={allowDisabled}
              onClick={() => {
                if (!action) return;
                const latest = hasJobs ? readScheduleSelection(action) : undefined;
                if (hasJobs && (!latest || latest.length === 0)) return;
                void respond(async () => {
                  await (hasJobs ? onResolve("always", action, latest) : onResolve("always", action));
                  clearScheduleSelection(action);
                  if (current.current === key) setConfirmAlways(false);
                });
              }}
            >
              항상 허용
            </button>
          </>
        ) : (
          <>
            {action?.choices.includes("deny") ? (
              <button
                ref={denyButtonRef}
                className="quiet-button"
                disabled={disabled || !action}
                onClick={() => action && void respond(async () => {
                  await onResolve("deny", action);
                  clearScheduleSelection(action);
                })}
              >
                {approvalLabel("deny")}
              </button>
            ) : null}
            <span className="action-buttons-grow" aria-hidden="true" />
            {menuChoices.length ? (
              <div className="action-menu-wrap" onKeyDown={onMenuKeyDown}>
                <button
                  ref={menuTriggerRef}
                  type="button"
                  className="quiet-button action-menu-trigger"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  aria-label="다른 선택"
                  disabled={allowDisabled}
                  onClick={() => setMenuOpen((value) => !value)}
                >
                  <span className="action-menu-label">다른 선택</span>
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                    <path d="M2 3.5l3 3 3-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                {menuOpen ? createPortal(
                  <div
                    ref={menuRef}
                    className="action-menu"
                    role="menu"
                    aria-label="다른 선택"
                    style={menuPos ? {
                      left: `${menuPos.left}px`,
                      top: `${menuPos.top}px`,
                      width: `${menuPos.width}px`,
                      maxHeight: `${menuPos.maxHeight}px`,
                    } : { visibility: "hidden" }}
                    onKeyDown={onMenuKeyDown}
                  >
                    {menuChoices.map(({ choice, label, description }, index) => (
                      <button
                        key={choice}
                        ref={(node) => { menuItemRefs.current[index] = node; }}
                        type="button"
                        role="menuitem"
                        disabled={allowDisabled}
                        onClick={() => {
                          setMenuOpen(false);
                          if (!action) return;
                          if (isScheduleCard && choice === "always") {
                            setConfirmAlways(true);
                            return;
                          }
                          const latest = hasJobs ? readScheduleSelection(action) : undefined;
                          if (hasJobs && (!latest || latest.length === 0)) return;
                          void respond(async () => {
                            await (hasJobs ? onResolve(choice, action, latest) : onResolve(choice, action));
                            clearScheduleSelection(action);
                          });
                        }}
                      >
                        <span>{label ?? `${approvalLabel(choice)}${choice === "always" ? "…" : ""}`}</span>
                        <small>{description}</small>
                      </button>
                    ))}
                  </div>,
                  document.body,
                ) : null}
              </div>
            ) : null}
            {action?.choices.includes("once") ? (
              <button
                className="primary-button"
                disabled={allowDisabled}
                onClick={() => {
                  if (!action) return;
                  const latest = hasJobs ? readScheduleSelection(action) : undefined;
                  if (hasJobs && (!latest || latest.length === 0)) return;
                  void respond(async () => {
                    await (hasJobs ? onResolve("once", action, latest) : onResolve("once", action));
                    clearScheduleSelection(action);
                  });
                }}
                title={action?.target ? "샌드박스를 끌 때까지 허용해요" : undefined}
              >
                {action?.target || isScheduleCard ? "허용" : approvalLabel("once")}
              </button>
            ) : null}
          </>
        )}
      </div>
      </>}
    </>
  );
}

/** 폴더·사이트 승인 카드가 묻는 대상과 위험 문구. 이름은 main이 숨은 문자를 escape한 그대로 그린다. */
function ApprovalTargetView({ target }: { target: ApprovalTarget }) {
  return (
    <div className="approval-target">
      <dl>
        {target.kind === "access" ? <>
          <dt>폴더</dt><dd><code>{target.path}</code></dd>
          {target.access ? <><dt>권한</dt><dd>{target.access === "read_write" ? "읽기·쓰기" : "읽기 전용"}</dd></> : null}
        </> : <>
          <dt>사이트</dt><dd>{target.label ? <>{target.label} <code>{target.host}</code></> : <code>{target.host}</code>}</dd>
        </>}
      </dl>
      {target.risk ? <p className="approval-risk">{target.risk}</p> : null}
    </div>
  );
}

function lockedAnswer(answer: string | null, multiSelect: boolean): string {
  if (answer === null) return "건너뜀";
  if (multiSelect) {
    try {
      const choices: unknown = JSON.parse(answer);
      if (Array.isArray(choices) && choices.every((choice) => typeof choice === "string")) return choices.join(", ");
    } catch { /* Free-text multi-select answers are also valid. */ }
  }
  return answer;
}
