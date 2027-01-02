import { useEffect, useRef, useState } from "react";
import type { ApprovalChoice } from "../../shared/protocol";
import type { ApprovalSelectionState } from "../../shared/ipc";
import { actionKey, type ActionReference, type PendingAction } from "../../shared/surface-state";
import { ActionCard } from "./ActionCard";
import { approvalCopy } from "../lib/format";

/**
 * 현재 세션의 승인·질문을 컴포저 위에 고정하는 도킹 카드.
 * 선택 위계와 응답 경로는 조치 창과 같다(legacy#303 계약).
 */
export function DockedAction({
  action,
  onResolve,
  onToggleJob,
  onClarify,
}: {
  action: PendingAction;
  onResolve: (choice: ApprovalChoice, action: ActionReference, include?: number[]) => Promise<void>;
  onToggleJob?: (action: ActionReference, jobIndex: number, selected: boolean) => Promise<ApprovalSelectionState | void> | ApprovalSelectionState | void;
  onClarify: (action: ActionReference, answers: Record<string, string>) => Promise<void>;
}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const key = actionKey(action);
  useEffect(() => {
    if (copyTimer.current) { clearTimeout(copyTimer.current); copyTimer.current = undefined; }
    setCopyState("idle");
  }, [key]);
  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);
  const isClarify = action.kind === "clarify";
  const isDescriptionApproval = action.approvalKind === "schedule" || action.approvalKind === "schedule_edit" || action.approvalKind === "spend";
  const copy = approvalCopy(action.target, action.approvalKind);

  async function copyCommand() {
    if (!action.command) return;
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
    <section className="docked-action" role="group" aria-label={isClarify ? "질문 응답 요청" : copy.group}>
      <div className="docked-action-head">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="docked-action-icon">
          <path d="M8 2.2 15 13.6H1L8 2.2Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M8 6.4v3.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="8" cy="11.6" r="0.9" fill="currentColor" />
        </svg>
        <b>{isClarify ? "질문에 답해주세요" : copy.docked}</b>
        {!isClarify && !action.target && !isDescriptionApproval && action.command ? (
          <button
            type="button"
            className="icon-button docked-action-copy"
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
      </div>
      <ActionCard action={action} onResolve={onResolve} onToggleJob={onToggleJob} onClarify={onClarify} />
    </section>
  );
}
