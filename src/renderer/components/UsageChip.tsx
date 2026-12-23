import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary } from "../../shared/protocol";
import { formatTokenCount } from "../../shared/session-usage";
import { AccountUsagePanel } from "./AccountUsagePanel";
import { usePopoverDismiss } from "../lib/usePopoverDismiss";

const RING_RADIUS = 9;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

export function UsageChip({ connection }: { connection: ConnectionSummary }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  usePopoverDismiss({
    open,
    onClose: () => setOpen(false),
    containerRef,
    popoverRef,
    id: "usage-chip",
  });
  const usage = connection.usage;
  const percent = usage?.context ? Math.max(0, Math.min(100, Math.round(usage.context.percent))) : undefined;
  const level = percent === undefined ? "ok" : percent >= 90 ? "error" : percent >= 70 ? "warn" : "ok";

  useEffect(() => {
    if (open) popoverRef.current?.focus();
  }, [open]);

  if (connection.state !== "connected" || !usage) return null;

  return (
    <div ref={containerRef} className="menu-wrap" onKeyDown={(event) => {
      if (!open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }}>
      <button
        ref={triggerRef}
        type="button"
        className="usage-chip"
        data-level={level}
        aria-label={percent === undefined
          ? "컨텍스트 사용량, 자세히 보기"
          : `컨텍스트 사용량 ${percent}%, 자세히 보기`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle className="usage-ring-track" cx="12" cy="12" r={RING_RADIUS} fill="none" />
          <circle
            className="usage-ring-value"
            cx="12"
            cy="12"
            r={RING_RADIUS}
            fill="none"
            strokeDasharray={`${percent === undefined ? 0 : (RING_LENGTH * percent) / 100} ${RING_LENGTH}`}
          />
        </svg>
        {percent === undefined ? "–" : `${percent}%`}
      </button>
      {open ? (
        <div
          ref={popoverRef}
          className="popover usage-popover"
          role="dialog"
          aria-label="사용량"
          tabIndex={-1}
        >
          <div className="usage-kv">
            <span>이 세션 컨텍스트</span>
            <b>{usage.context
              ? `${formatTokenCount(usage.context.used)} / ${formatTokenCount(usage.context.max)}`
              : "미확인"}</b>
          </div>
          <div
            className="usage-meter"
            role="meter"
            aria-label="세션 컨텍스트 사용량"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent ?? 0}
          >
            <i
              data-level={level}
              style={{ width: `${percent ?? 0}%` }}
            />
          </div>
          <div className="usage-kv">
            <span>누적 입력 · 출력</span>
            <b>{usage.input === undefined && usage.output === undefined
              ? "미확인"
              : `${usage.input === undefined ? "미확인" : formatTokenCount(usage.input)} · ${usage.output === undefined ? "미확인" : formatTokenCount(usage.output)}`}</b>
          </div>
          <div className="menu-sep" role="separator" />
          <AccountUsagePanel connection={connection} />
        </div>
      ) : null}
    </div>
  );
}
