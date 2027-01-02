import { useEffect, useRef, useState } from "react";
import type { ApprovalChoice, ConnectionSummary } from "../../shared/protocol";
import type { ApprovalSelectionState } from "../../shared/ipc";
import { actionKey, type ActionReference } from "../../shared/surface-state";
import type { PendingAction } from "../types";
import { ActionCard } from "../components/ActionCard";
import { approvalCopy } from "../lib/format";

export function ActionSurface({
  action,
  connection,
  onResolve,
  onToggleJob,
  onClarify,
}: {
  action?: PendingAction;
  connection?: ConnectionSummary;
  onResolve: (choice: ApprovalChoice, action: ActionReference, include?: number[]) => Promise<void>;
  onToggleJob?: (action: ActionReference, jobIndex: number, selected: boolean) => Promise<ApprovalSelectionState | void> | ApprovalSelectionState | void;
  onClarify: (action: ActionReference, answers: Record<string, string>) => Promise<void>;
}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const key = action ? actionKey(action) : undefined;
  useEffect(() => {
    if (copyTimer.current) { clearTimeout(copyTimer.current); copyTimer.current = undefined; }
    setCopyState("idle");
  }, [key]);
  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);
  const actionSession = action?.sessionId
    ? connection?.sessions?.find((session) => session.id === action.sessionId)?.title?.trim() || action.sessionId
    : undefined;
  const isClarify = action?.kind === "clarify";
  const isDescriptionApproval = action?.approvalKind === "schedule" || action?.approvalKind === "schedule_edit" || action?.approvalKind === "spend";
  const copy = approvalCopy(action?.target, action?.approvalKind);

  async function copyCommand() {
    if (!action?.command) return;
    if (copyTimer.current) clearTimeout(copyTimer.current);
    try {
      await navigator.clipboard.writeText(action.command);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
    copyTimer.current = setTimeout(() => setCopyState("idle"), 2000);
  }

  return (
    <main className="action-surface">
      <header className="action-header drag-region">
        <div className="action-header-text">
          <h1>{isClarify ? "질문에 답해주세요" : copy.title}</h1>
          <p>{isClarify
            ? (actionSession ? `'${actionSession}' 세션의 질문` : "Hermes의 질문")
            : (actionSession ? `'${actionSession}' 세션의 ${copy.subject}` : `Hermes의 ${copy.subject}`)}</p>
        </div>
        {!isClarify && !action?.target && !isDescriptionApproval && action?.command ? (
          <button
            type="button"
            className="icon-button no-drag"
            onClick={() => void copyCommand()}
            aria-label={copyState === "copied" ? "복사됨" : copyState === "failed" ? "복사 실패" : "명령 복사"}
            title={copyState === "failed" ? "복사 실패" : "명령 복사"}
          >
            {copyState === "copied" ? (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M3 8.5l3.2 3L13 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect x="5.5" y="5.5" width="8" height="9" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
                <path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2" stroke="currentColor" strokeWidth="1.4" />
              </svg>
            )}
          </button>
        ) : null}
        <button
          type="button"
          className="icon-button close-button no-drag"
          aria-label="나중에 보기"
          title="창만 닫아요(요청은 남아 있어요)"
          onClick={() => void window.agentClient.closeCurrentWindow()}
        >
          <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <ActionCard action={action} onResolve={onResolve} onToggleJob={onToggleJob} onClarify={onClarify} />
    </main>
  );
}
