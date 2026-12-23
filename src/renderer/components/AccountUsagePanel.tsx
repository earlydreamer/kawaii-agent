import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary } from "../../shared/protocol";

export function AccountUsagePanel({ connection }: { connection: ConnectionSummary }) {
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const epoch = useRef(0);
  useEffect(() => { ++epoch.current; setFailed(false); }, [connection.baseUrl, connection.profileId, connection.sessionId]);
  async function refresh() {
    if (pending.current) return;
    pending.current = true;
    const requestEpoch = epoch.current;
    setLoading(true); setFailed(false);
    try { await window.agentClient.refreshAccountUsage(); }
    catch { if (requestEpoch === epoch.current) setFailed(true); }
    finally { pending.current = false; setLoading(false); }
  }
  const usage = connection.accountUsage;
  return <details className="account-usage" onToggle={(event) => {
    if (event.currentTarget.open && !usage && !failed) void refresh();
  }}>
    <summary>계정 잔여량</summary>
    {loading ? <p role="status">확인 중…</p> : failed || usage?.state === "error"
      ? <p role="alert">계정 잔여량을 불러오지 못했어요.</p>
      : usage?.state === "available" ? <>
        <p>서버의 Nous 계정{usage.plan ? ` · ${usage.plan}` : ""}</p>
        <p>구독 잔여 {usage.subscriptionRemaining ?? "미확인"} · 추가 충전 {usage.topupRemaining ?? "미확인"}</p>
        {usage.renews ? <p>갱신 {usage.renews}</p> : null}
      </> : <p>이 연결에서 확인할 수 있는 계정 잔여량이 없어요.</p>}
    <p>모델 공급자의 한도와 세션 토큰 사용량은 별도예요.</p>
    <button type="button" className="quiet-button" disabled={loading || connection.state !== "connected"} onClick={() => void refresh()}>잔여량 새로고침</button>
  </details>;
}
