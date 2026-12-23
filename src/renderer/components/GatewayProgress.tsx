import { useEffect, useState } from "react";
import type { GatewayNotice, SessionProgress } from "../../shared/session-progress";
import { MarkdownMessage } from "./MarkdownMessage";

const statusLabel: Record<string, string> = {
  completed: "완료", failed: "실패", interrupted: "중단", timeout: "시간 초과", error: "오류",
  cancelled: "중단", canceled: "중단", queued: "대기", running: "진행 중",
};
const NO_NOTICES: GatewayNotice[] = [];

/** main의 현재 투영만 표시한다. 자식 제어·재시도·자체 성공 판정은 제공하지 않는다. */
export function GatewayProgress({ progress, notices = NO_NOTICES, onRefresh }: {
  progress?: SessionProgress;
  notices?: GatewayNotice[];
  onRefresh?: () => Promise<void>;
}) {
  const [now, setNow] = useState(Date.now);
  const allNotices = [...notices.map(notice => ({ ...notice, scope: "server" })),
    ...(progress?.notices ?? []).map(notice => ({ ...notice, scope: "session" }))];
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function expire() {
      const current = Date.now();
      setNow(current);
      const expiry = allNotices.map(notice => notice.expiresAt).filter((at): at is number => at !== undefined && at > current);
      if (expiry.length) timer = setTimeout(expire, Math.min(2_147_483_647, Math.max(1, Math.min(...expiry) - current)));
    }
    expire();
    return () => clearTimeout(timer);
  }, [progress?.notices, notices]);
  useEffect(() => { void onRefresh?.().catch(() => undefined); }, [onRefresh]);
  const visible = allNotices.filter(notice => notice.expiresAt === undefined || notice.expiresAt > now);
  if (!progress?.compression && !progress?.status && !progress?.subagents.length && !progress?.untrackedSubagent && !progress?.subagentError && !visible.length) return null;
  return <section className="gateway-progress" aria-label="Hermes 진행 상태">
    {progress?.compression ? <p role={progress.compression.phase === "failed" || progress.compression.phase === "unknown" || progress.compression.phase === "aborted" ? "alert" : "status"}
      className="compression-result" data-compression-phase={progress.compression.phase}>{progress.compression.text}</p> : null}
    {progress?.status ? <p role="status" data-status-kind={progress.status.kind}>
      {progress.status.text || ({ compacting: "자동 압축 중…", compressing: "수동 압축 중…" }[progress.status.kind] ?? progress.status.kind)}
    </p> : null}
    {visible.map(notice => <p key={`${notice.scope}:${notice.id}`} role={notice.level === "error" || notice.level === "warn" ? "alert" : "status"}
      data-notice-key={notice.id} data-notice-scope={notice.scope}>{notice.scope === "server" ? "서버 알림 · " : ""}{notice.text}</p>)}
    {progress?.subagents.length ? <details className="subagent-progress">
      <summary>하위 작업 {progress.subagents.length}개 · 공식 상태 보고</summary>
      <ul>{progress.subagents.map(child => <li key={child.id} data-subagent-id={child.id}>
        <details><summary>{child.goal} · {child.status ? statusLabel[child.status] ?? child.status : child.terminal ? "종료 보고 · 결과 미확인" : "상태 미확인"}</summary>
          {child.parentId ? <p>부모: {child.parentId}</p> : null}
          {child.delegationId ? <p>위임: {child.delegationId}</p> : null}
          {child.parentEnded && !child.terminal ? <p>부모 턴이 끝났어요. 하위 작업의 마지막 보고이며 종료 여부는 별도로 확인해야 해요.</p> : null}
          {child.tool ? <p>최근 도구: {child.tool}</p> : null}
          {child.toolCount !== undefined ? <p>보고된 도구 호출 {child.toolCount}개</p> : null}
          {child.duration !== undefined ? <p>보고된 소요 시간 {child.duration}초</p> : null}
          {child.summary || child.text ? <MarkdownMessage text={child.summary || child.text || ""} /> : null}
          {child.thinking ? <details><summary>하위 작업 추론</summary><MarkdownMessage text={child.thinking} /></details> : null}
        </details>
      </li>)}</ul>
    </details> : null}
    {progress?.untrackedSubagent ? <p>{progress.untrackedSubagent}</p> : null}
    {progress?.subagentError ? <p role="status">{progress.subagentError}</p> : null}
    {onRefresh ? <button type="button" className="quiet-button" onClick={() => void onRefresh().catch(() => undefined)}>하위 작업 상태 새로고침</button> : null}
  </section>;
}
