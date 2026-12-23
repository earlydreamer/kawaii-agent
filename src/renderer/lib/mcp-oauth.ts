import type { McpOAuthFlowSummary } from "../../shared/protocol";

/**
 * 공식 Desktop `completeMcpDesktopOAuth`와 같은 흐름: 시작 → 승인 URL을 시스템
 * 브라우저로 열기 → 1초 간격 상태 조회 → approved/error/expired까지.
 * `cancelled()`가 true가 되면 서버 측 흐름도 취소 요청하고(놔두면 서버당 진행
 * 슬롯이 콜백 타임아웃까지 점유돼 재시도가 409로 막힌다) `McpOAuthCancelled`로
 * 끝낸다. 취소 요청 실패는 무시한다 — 흐름은 서버 측 타임아웃으로도 끝난다.
 */
export class McpOAuthCancelled extends Error {
  constructor() {
    super("OAuth cancelled by user");
    this.name = "McpOAuthCancelled";
  }
}

export interface McpOAuthDriverDeps {
  start: () => Promise<McpOAuthFlowSummary>;
  status: (flowId: string) => Promise<McpOAuthFlowSummary>;
  cancel: (flowId: string) => Promise<unknown>;
  openExternal: (url: string) => Promise<unknown>;
  cancelled: () => boolean;
  sleep?: (milliseconds: number) => Promise<void>;
  maxPollFailures?: number;
}

const defaultSleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

export async function runMcpOAuthFlow({
  start, status, cancel, openExternal, cancelled,
  sleep = defaultSleep, maxPollFailures = 3,
}: McpOAuthDriverDeps): Promise<McpOAuthFlowSummary> {
  const started = await start();
  if (started.status === "error") throw new Error(started.error || "OAuth 인증을 시작하지 못했어요.");
  if (started.status === "expired") throw new Error(started.error || "OAuth 인증 흐름이 만료됐어요.");
  if (!started.authorizationUrl) throw new Error("서버가 인증 주소를 돌려주지 않았어요.");
  await openExternal(started.authorizationUrl);

  let pollFailures = 0;
  for (;;) {
    if (cancelled()) {
      await cancel(started.flowId).catch(() => {});
      throw new McpOAuthCancelled();
    }
    let current: McpOAuthFlowSummary;
    try {
      current = await status(started.flowId);
      pollFailures = 0;
    } catch (error) {
      pollFailures += 1;
      if (pollFailures >= maxPollFailures) throw error;
      await sleep(1000);
      continue;
    }
    if (current.status === "approved") return current;
    if (current.status === "error") throw new Error(current.error || "OAuth 인증이 완료되지 않았어요.");
    if (current.status === "expired") throw new Error(current.error || "OAuth 인증 흐름이 만료됐어요. 다시 시도해주세요.");
    await sleep(1000);
  }
}
