import { useEffect, useMemo, useState } from "react";
import type { ActivityItem } from "../types";

const TOOL_LABELS: Record<string, string> = {
  terminal: "터미널",
  shell: "터미널",
  bash: "터미널",
  read_file: "파일 읽기",
  write_file: "파일 쓰기",
  edit_file: "파일 수정",
  list_dir: "파일 목록",
  web_search: "웹 검색",
  web_fetch: "웹 페이지",
};

function toolLabel(tool: string): string {
  return TOOL_LABELS[tool] ?? tool;
}

function formatRunSeconds(seconds: number): string {
  return seconds < 10 ? `${seconds.toFixed(1)}초` : `${Math.round(seconds)}초`;
}

interface CallRow {
  id: string;
  tool: string;
  detail?: string;
  duration?: number;
  error?: boolean;
  running: boolean;
}

/** started/completed 한 쌍(`…:start`/`…:complete`)을 하나의 호출로 묶는다. */
function groupCalls(items: ActivityItem[]): CallRow[] {
  const calls = new Map<string, CallRow>();
  for (const item of items) {
    const base = item.id.replace(/:start$|:complete$/, "");
    const row = calls.get(base) ?? { id: base, tool: item.tool, running: false };
    if (item.kind === "started") {
      row.tool = item.tool;
      row.detail = item.detail ?? row.detail;
      row.running = true;
    } else {
      row.tool = row.tool === "작업" ? item.tool : row.tool;
      row.duration = item.duration;
      row.error = item.error;
      row.running = false;
    }
    calls.set(base, row);
  }
  return [...calls.values()];
}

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

  const minStart = items.reduce<number | undefined>(
    (min, item) => item.kind === "started" && item.startedAt !== undefined && (min === undefined || item.startedAt < min)
      ? item.startedAt : min,
    undefined,
  );
  const maxEnd = items.reduce<number | undefined>(
    (max, item) => item.kind === "completed" && item.completedAt !== undefined && (max === undefined || item.completedAt > max)
      ? item.completedAt : max,
    undefined,
  );
  const durations = calls.map((call) => call.duration).filter((value): value is number => value !== undefined);
  const durationSum = durations.length ? durations.reduce((sum, value) => sum + value, 0) : undefined;
  // 재생된 이벤트는 startedAt/completedAt이 한 시각에 몰려 벽시계 span이 0이 되므로
  // 완료된 실행은 게이트웨이가 보고한 duration 합과 벽시계 span 중 큰 값을 쓴다.
  let totalSeconds: number | undefined;
  if (live && minStart !== undefined) {
    totalSeconds = Math.max(0, (now - minStart) / 1000);
  } else {
    const span = minStart !== undefined && maxEnd !== undefined ? Math.max(0, (maxEnd - minStart) / 1000) : undefined;
    totalSeconds = durationSum === undefined ? span : span === undefined ? durationSum : Math.max(durationSum, span);
  }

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
        {calls.map((call) => (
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
              {call.running ? "실행 중" : call.duration !== undefined ? `${call.error ? "실패 · " : ""}${formatRunSeconds(call.duration)}` : call.error ? "실패" : ""}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
