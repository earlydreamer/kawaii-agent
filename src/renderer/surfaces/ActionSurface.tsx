import { useState } from "react";
import type { ApprovalChoice } from "../../shared/protocol";
import type { PendingAction } from "../types";
import { approvalLabel } from "../lib/format";

export function ActionSurface({
  action,
  onResolve,
}: {
  action?: PendingAction;
  onResolve: (choice: ApprovalChoice) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  async function resolve(choice: ApprovalChoice) {
    setBusy(true);
    try {
      await onResolve(choice);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="action-surface">
      <header className="action-header drag-region">
        <div>
          <p className="eyebrow">ACTION REQUIRED</p>
          <h1>허용 여부를 선택해줘</h1>
        </div>
        <button
          className="quiet-button no-drag"
          onClick={() => void window.agentClient.closeCurrentWindow()}
        >
          닫기
        </button>
      </header>
      <p className="action-copy">Hermes가 다음 작업을 진행하려면 확인이 필요해.</p>
      <pre>{action?.command ?? "세부 명령은 Hermes가 제공하지 않았어."}</pre>
      <div className="action-buttons">
        {(action?.choices ?? ["once", "session", "always", "deny"]).map((choice) => (
          <button
            className={choice === "deny" ? "danger-button" : "primary-button"}
            key={choice}
            disabled={busy}
            onClick={() => void resolve(choice)}
          >
            {approvalLabel(choice)}
          </button>
        ))}
      </div>
    </main>
  );
}