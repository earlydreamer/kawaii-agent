import { useEffect, useMemo, useState } from "react";
import type { ActivityItem } from "../types";
import { clarifyOutcomeLabel, formatRunSeconds, groupCalls, runTotalSeconds, toolLabel } from "../lib/activity-groups";

/**
 * 같은 실행(runId)의 도구 호출을 한 줄로 요약한다. 사용자 메시지 바로 아래에 붙고,
 * 진행 중에는 지난 시간을, 끝나면 걸린 시간을 보여 준다. 펼치면 호출별 첫 줄·시간·실패를 본다.
 */
export function RunSummary({ items, live }: { items: ActivityItem[]; live: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);

  const calls = useMemo(() => groupCalls(items), [items]);
  const toolCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const call of calls) {
      const label = toolLabel(call.tool);
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return [...counts.entries()];
  }, [calls]);

  const totalSeconds = runTotalSeconds(items, calls, live, now);

  const toolSummary = live
    ? toolCounts.map(([label]) => label).join(", ")
    : toolCounts.map(([label, count]) => `${label} ${count}`).join(", ");

  return (
    <details className="run-steps">
      <summary>
        {live ? (
          <span className="run-spinner" aria-hidden="true" />
        ) : (
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="run-icon-ok">
            <path d="M3 8.5l3.2 3L13 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        <span className="run-sum">{live ? `작업 ${calls.length}개 진행 중` : `작업 ${calls.length}개`}{toolSummary ? ` · ${toolSummary}` : ""}</span>
        {totalSeconds !== undefined ? <span className="run-total" aria-live="off">{formatRunSeconds(totalSeconds)}</span> : null}
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true" className="run-chev">
          <path d="M2 3.5l3 3 3-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      <ul>
        {calls.map((call) => {
          const outcome = call.tool === "clarify" ? clarifyOutcomeLabel(call.result) : undefined;
          return (
            <li key={call.id}>
              {call.running ? (
                <span className="run-spinner" aria-hidden="true" />
              ) : call.error ? (
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true" className="run-icon-bad">
                  <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              ) : (
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="run-icon-ok">
                  <path d="M3 8.5l3.2 3L13 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
              <code>{call.detail?.split("\n")[0]?.trim() || toolLabel(call.tool)}</code>
              <span className="run-time">
                {call.running ? "실행 중" : `${outcome ? `${outcome} · ` : ""}${call.duration !== undefined ? `${call.error ? "실패 · " : ""}${formatRunSeconds(call.duration)}` : call.error ? "실패" : ""}`}
              </span>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
