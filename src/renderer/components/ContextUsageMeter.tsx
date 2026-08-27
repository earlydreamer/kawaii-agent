import type { SessionUsage } from "../../shared/session-usage";
import { formatTokenCount } from "../../shared/session-usage";

export function ContextUsageMeter({ usage }: { usage?: SessionUsage }) {
  if (!usage) {
    return <p className="context-meter-caption">사용량 없음</p>;
  }

  return (
    <p className="context-meter-caption">
      사용 {formatTokenCount(usage.total)} · in {formatTokenCount(usage.input)} / out {formatTokenCount(usage.output)}
    </p>
  );
}
