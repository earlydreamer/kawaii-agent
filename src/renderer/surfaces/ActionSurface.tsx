import { useEffect, useState } from "react";
import type { ApprovalChoice, ConnectionSummary } from "../../shared/protocol";
import type { PendingAction } from "../types";
import { approvalLabel } from "../lib/format";

export function ActionSurface({
  action,
  connection,
  onResolve,
  onClarify,
}: {
  action?: PendingAction;
  connection?: ConnectionSummary;
  onResolve: (choice: ApprovalChoice, requestId: string) => Promise<void>;
  onClarify: (requestId: string, answers: Record<string, string>) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  useEffect(() => { setAnswers({}); setError(undefined); }, [action?.actionId]);
  const actionSession = action?.sessionId
    ? connection?.sessions?.find((session) => session.id === action.sessionId)?.title?.trim() || action.sessionId
    : undefined;
  async function respond(send: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await send();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="action-surface">
      <header className="action-header drag-region">
        <div>
          <p className="eyebrow">ACTION REQUIRED</p>
          <h1>{action?.kind === "clarify" ? "질문에 답해줘" : "허용 여부를 선택해줘"}</h1>
        </div>
        <button
          className="quiet-button no-drag"
          onClick={() => void window.agentClient.closeCurrentWindow()}
        >
          닫기
        </button>
      </header>
      <p className="action-copy">Hermes가 다음 작업을 진행하려면 확인이 필요해.</p>
      {actionSession ? <p className="action-copy">대상 세션: {actionSession}</p> : null}
      {error && <p role="alert">{error}</p>}
      {action?.kind === "clarify" ? <form className="clarify-form" onSubmit={(event) => {
        event.preventDefault();
        void respond(() => onClarify(action.actionId, answers));
      }}>
        {action.questions?.map((question) => <fieldset key={question.id} disabled={busy}>
          <legend>{question.question}</legend>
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
        </fieldset>)}
        <button className="primary-button" type="submit" disabled={busy}>답변 보내기</button>
      </form> : <>
      <pre>{action?.command ?? "세부 명령은 Hermes가 제공하지 않았어."}</pre>
      <div className="action-buttons">
        {(action?.choices ?? []).map((choice) => (
          <button
            className={choice === "deny" ? "danger-button" : "primary-button"}
            key={choice}
            disabled={busy || !action}
            onClick={() => action && void respond(() => onResolve(choice, action.actionId))}
          >
            {approvalLabel(choice)}
          </button>
        ))}
      </div>
      </>}
    </main>
  );
}
