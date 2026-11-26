import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ApprovalChoice } from "../../shared/protocol";
import { actionKey, type ActionReference, type PendingAction } from "../../shared/surface-state";
import { approvalLabel } from "../lib/format";
import type { ApprovalTarget } from "../../shared/approval-target";

const DEFERRED_CHOICES: ReadonlyArray<{ choice: ApprovalChoice; description: string }> = [
  { choice: "session", description: "같은 종류 명령은 이 세션에서 다시 묻지 않아" },
  { choice: "always", description: "프로필 설정에 저장돼 재시작 뒤에도 유지돼" },
];
// 폴더·사이트 카드에서 once는 샌드박스를 끌 때까지, always는 규칙 저장이다(공식 v0.23.4 계약).
const TARGET_DEFERRED_CHOICES: ReadonlyArray<{ choice: ApprovalChoice; description: string }> = [
  { choice: "session", description: "이 세션에서는 다시 묻지 않아" },
  { choice: "always", description: "규칙으로 저장돼 샌드박스를 다시 켜도 유지돼" },
];

/**
 * 승인·질문 요청의 공통 본문. 조치 창(ActionSurface)과 대화 도킹 카드(DockedAction)가
 * 같은 선택 위계와 응답 경로(resolveApproval·resolveClarify)를 공유한다.
 */
export function ActionCard({
  action,
  onResolve,
  onClarify,
}: {
  action?: PendingAction;
  onResolve: (choice: ApprovalChoice, action: ActionReference) => Promise<void>;
  onClarify: (action: ActionReference, answers: Record<string, string>) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const [menuOpen, setMenuOpen] = useState(false);
  const key = action ? actionKey(action) : undefined;
  const current = useRef(key);
  current.current = key;
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const menuItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  useEffect(() => { setAnswers({}); setError(undefined); setBusy(false); setMenuOpen(false); }, [key]);
  useEffect(() => () => { current.current = undefined; }, []);
  useEffect(() => { if (menuOpen) menuItemRefs.current[0]?.focus(); }, [menuOpen]);
  const disabled = busy || Boolean(action?.submission);
  const isClarify = action?.kind === "clarify";
  const menuChoices = (action?.target ? TARGET_DEFERRED_CHOICES : DEFERRED_CHOICES)
    .filter(({ choice }) => action?.choices.includes(choice));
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
      {error && <p role="alert">{error}</p>}
      {action?.submission === "uncertain" && <p role="status">응답 접수 여부가 불확실해. 다시 연결해서 현재 요청을 확인해줘. 자동으로 재전송하지 않았어.</p>}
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
      {action?.target ? <ApprovalTargetView target={action.target} />
        : <pre>{action?.command || "세부 명령은 Hermes가 제공하지 않았어."}</pre>}
      <div className="action-buttons">
        {action?.choices.includes("deny") ? (
          <button
            className="quiet-button"
            disabled={disabled || !action}
            onClick={() => action && void respond(() => onResolve("deny", action))}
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
              disabled={disabled || !action}
              onClick={() => setMenuOpen((value) => !value)}
            >
              <span className="action-menu-label">다른 선택</span>
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <path d="M2 3.5l3 3 3-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            {menuOpen ? (
              <div className="action-menu" role="menu" aria-label="다른 선택">
                {menuChoices.map(({ choice, description }, index) => (
                  <button
                    key={choice}
                    ref={(node) => { menuItemRefs.current[index] = node; }}
                    type="button"
                    role="menuitem"
                    disabled={disabled || !action}
                    onClick={() => {
                      setMenuOpen(false);
                      if (action) void respond(() => onResolve(choice, action));
                    }}
                  >
                    <span>{approvalLabel(choice)}{choice === "always" ? "…" : ""}</span>
                    <small>{description}</small>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {action?.choices.includes("once") ? (
          <button
            className="primary-button"
            disabled={disabled || !action}
            onClick={() => action && void respond(() => onResolve("once", action))}
            title={action?.target ? "샌드박스를 끌 때까지 허용해" : undefined}
          >
            {action?.target ? "허용" : approvalLabel("once")}
          </button>
        ) : null}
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
