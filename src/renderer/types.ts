export type WindowRole = "character" | "activity" | "action" | "history" | "management" | "pet";

export type { DisplayMessage as ChatMessage, PendingAction } from "../shared/surface-state";

export interface ActivityItem {
  /** Main event order when this item came from the live/ring supplement. */
  revision?: number;
  id: string;
  kind: "started" | "completed";
  tool: string;
  detail?: string;
  error?: boolean;
  duration?: number;
  startedAt?: number;
  completedAt?: number;
  /** 저장 기록의 기록 시각. 라이브 항목에는 없고 startedAt/completedAt을 쓴다. */
  recordedAt?: number;
  /** 이벤트가 속한 실행 ID. 없으면 실행 단위 요약에서 묶지 않는다. */
  runId?: string;
  args?: unknown;
  result?: unknown;
  sessionId?: string;
  /** 저장 기록에서 읽은 항목. 라이브·ring 항목에는 없다. */
  stored?: boolean;
  /** 저장 기록의 연결 범위(R3). 저장 기록인데 없으면 연결 미분류 이전 기록이다. */
  connectionScope?: string;
  /** 기록 당시 연결의 표시 이름 */
  connectionLabel?: string;
}

/** 활동 창이 읽은 저장 기록의 상태. `failed`는 읽기 실패이며 빈 기록과 다르다. */
export interface ActivityLogStatus {
  failed?: boolean;
  skippedLines?: number;
  truncated?: boolean;
  lastWriteFailureAt?: number;
}
