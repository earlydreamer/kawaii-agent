import type { ActivityItem } from "../types";

export const TOOL_LABELS: Record<string, string> = {
  terminal: "터미널",
  shell: "터미널",
  bash: "터미널",
  read_file: "파일 읽기",
  write_file: "파일 쓰기",
  edit_file: "파일 수정",
  list_dir: "파일 목록",
  web_search: "웹 검색",
  web_fetch: "웹 페이지",
  clarify: "질문",
};

const CLARIFY_OUTCOME_LABELS: Record<string, string> = {
  timed_out: "시간 초과",
  cancelled: "건너뜀",
  undelivered: "전달 안 됨",
};

/** clarify 도구 결과 `{responses, outcome}`에서 답하지 않고 끝난 이유. 답했거나 읽을 수 없으면 없음. */
export function clarifyOutcomeLabel(result: unknown): string | undefined {
  let row = result;
  if (typeof row === "string") {
    try { row = JSON.parse(row); } catch { return undefined; }
  }
  const outcome = row && typeof row === "object" ? (row as { outcome?: unknown }).outcome : undefined;
  return typeof outcome === "string" ? CLARIFY_OUTCOME_LABELS[outcome] : undefined;
}

export function toolLabel(tool: string): string {
  return TOOL_LABELS[tool] ?? tool;
}

export function formatRunSeconds(seconds: number): string {
  return seconds < 10 ? `${seconds.toFixed(1)}초` : `${Math.round(seconds)}초`;
}

export interface CallRow {
  id: string;
  tool: string;
  detail?: string;
  duration?: number;
  error?: boolean;
  running: boolean;
  args?: unknown;
  result?: unknown;
  sessionId?: string;
  /** 묶음 정렬·제목에 쓰는 대표 시각(라이브 startedAt/completedAt, 저장 기록 recordedAt). */
  at?: number;
  /** 이 호출을 이룬 원본 항목들(시작·완료 쌍). 상세 패널은 여기서 인자·결과를 읽는다. */
  items: ActivityItem[];
}

/** started/completed 한 쌍(`…:start`/`…:complete`)을 하나의 호출로 묶는다. */
export function groupCalls(items: ActivityItem[]): CallRow[] {
  const calls = new Map<string, CallRow>();
  for (const item of items) {
    const base = item.id.replace(/:start$|:complete$/, "");
    const row = calls.get(base) ?? { id: base, tool: item.tool, running: false, items: [] };
    row.items.push(item);
    row.sessionId = item.sessionId ?? row.sessionId;
    const at = item.kind === "started" ? item.startedAt : item.completedAt ?? item.recordedAt;
    if (at !== undefined && (row.at === undefined || at > row.at)) row.at = at;
    if (item.kind === "started") {
      row.tool = item.tool;
      row.detail = item.detail ?? row.detail;
      if (item.args !== undefined) row.args = item.args;
      row.running = true;
    } else {
      row.tool = row.tool === "작업" ? item.tool : row.tool;
      row.detail = row.detail ?? item.detail;
      if (item.args !== undefined) row.args = item.args;
      row.duration = item.duration;
      row.error = item.error;
      if (item.result !== undefined) row.result = item.result;
      row.running = false;
    }
    calls.set(base, row);
  }
  return [...calls.values()];
}

/**
 * 묶음의 총 소요 시간. 진행 중이면 첫 시작부터 지금까지의 벽시계,
 * 완료됐으면 게이트웨이 보고 duration 합과 벽시계 span 중 큰 값을 쓴다
 * (재생된 이벤트는 타임스탬프가 한 시각에 몰려 span이 0이 될 수 있다).
 */
export function runTotalSeconds(items: ActivityItem[], calls: CallRow[], live: boolean, now: number): number | undefined {
  // 저장 기록에는 startedAt/completedAt이 없으므로 기록 시각(recordedAt)을 대체 시각으로 쓴다.
  const startAt = (item: ActivityItem) => item.startedAt ?? item.recordedAt;
  const endAt = (item: ActivityItem) => item.completedAt ?? item.recordedAt;
  const minStart = items.reduce<number | undefined>(
    (min, item) => {
      const at = item.kind === "started" ? startAt(item) : undefined;
      return at !== undefined && (min === undefined || at < min) ? at : min;
    },
    undefined,
  );
  const maxEnd = items.reduce<number | undefined>(
    (max, item) => {
      const at = item.kind === "completed" ? endAt(item) : undefined;
      return at !== undefined && (max === undefined || at > max) ? at : max;
    },
    undefined,
  );
  const durations = calls.map((call) => call.duration).filter((value): value is number => value !== undefined);
  const durationSum = durations.length ? durations.reduce((sum, value) => sum + value, 0) : undefined;
  if (live && minStart !== undefined) return Math.max(0, (now - minStart) / 1000);
  const span = minStart !== undefined && maxEnd !== undefined ? Math.max(0, (maxEnd - minStart) / 1000) : undefined;
  return durationSum === undefined ? span : span === undefined ? durationSum : Math.max(durationSum, span);
}
