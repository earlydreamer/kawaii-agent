/**
 * 앱이 연결 중에 받은 도구 활동을 로컬 JSONL에 남긴 한 건.
 * 서버의 대화 이력이나 전체 실행 기록이 아니다.
 */
export interface StoredActivity {
  id: string;
  kind: "started" | "completed";
  tool: string;
  detail?: string;
  error?: boolean;
  duration?: number;
  args?: unknown;
  result?: unknown;
  /** 이벤트가 가진 세션 ID. 없으면 비워 두고 현재 선택 세션으로 추정하지 않는다. */
  sessionId?: string;
  /** 이벤트가 속한 실행 ID. 없으면 비워 둔다. */
  runId?: string;
  /** 기록 당시 R3 연결 범위. 없으면 범위를 남기기 전의 이전 기록(연결 미분류)이다. */
  connectionScope?: string;
  /** 기록 당시 연결의 표시 이름(로컬 · 프로필, 원격 호스트 · 프로필) */
  connectionLabel?: string;
  recordedAt?: number;
}

/** `activity:list` 결과 — 파일 끝의 제한된 범위에서 읽은 최근 기록과 읽기·저장 상태 */
export interface ActivityLogSnapshot {
  /** 오래된 것부터 최신순으로 정렬한 최근 기록 */
  activities: StoredActivity[];
  /** 읽은 범위 안에서 해석하지 못해 건너뛴 줄 수 */
  skippedLines: number;
  /** 읽기 범위나 기록 수 상한 때문에 더 오래된 기록이 목록에서 빠졌을 수 있다 */
  truncated: boolean;
  /** 이번 실행에서 마지막으로 활동 저장에 실패한 시각(ms). 경로나 원문 오류는 담지 않는다. */
  lastWriteFailureAt?: number;
}
