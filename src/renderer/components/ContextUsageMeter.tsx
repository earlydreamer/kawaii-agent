import type { SessionUsage } from "../../shared/session-usage";
import { formatTokenCount } from "../../shared/session-usage";

export function ContextUsageMeter({ usage }: { usage?: SessionUsage }) {
  if (!usage) {
    return <p className="context-meter-caption">사용량 확인 전</p>;
  }

  const percent = usage.context ? Math.max(0, Math.min(100, usage.context.percent)) : 0;
  const level = percent >= 90 ? "error" : percent >= 70 ? "warn" : "ok";

  return (
    <div className="context-meter">
      {usage.context ? <>
        <div className="context-meter-track" role="meter" aria-label="현재 컨텍스트 점유율"
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <span className="context-meter-fill" data-level={level} style={{ width: `${percent}%` }} />
        </div>
        <p className="context-meter-caption">컨텍스트 {formatTokenCount(usage.context.used)} / {formatTokenCount(usage.context.max)} ({Math.round(percent)}%)</p>
      </> : <p className="context-meter-caption">컨텍스트 점유량을 확인하지 못했어요</p>}
      <p className="context-meter-caption">
        누적 {usage.total === undefined ? "미확인" : formatTokenCount(usage.total)} · 입력 {usage.input === undefined ? "미확인" : formatTokenCount(usage.input)} / 출력 {usage.output === undefined ? "미확인" : formatTokenCount(usage.output)}
      </p>
    </div>
  );
}
