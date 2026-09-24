import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary } from "../../shared/protocol";
import { getHermesFeatureSupport, UNKNOWN_HERMES_FEATURE_HINT, UNSUPPORTED_HERMES_FEATURE_HINT } from "../../shared/protocol";
import { encodeModelChoice } from "../../shared/model-options";
import { toErrorMessage } from "../lib/format";

export function ModelSelector({ connection, busy = false }: { connection: ConnectionSummary; busy?: boolean }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [refreshing, setRefreshing] = useState(false);
  const pending = useRef(false);
  const epoch = useRef(0);
  useEffect(() => { ++epoch.current; setError(undefined); setRefreshing(false); }, [connection.baseUrl, connection.profileId, connection.sessionId, connection.generation]);
  const catalog = connection.modelOptions;
  const model = connection.model ?? catalog?.model;
  const current = model && catalog?.provider ? encodeModelChoice({ id: model, provider: catalog.provider }) : "";
  const rows = catalog?.models ?? [];
  const available = connection.state === "connected" && connection.capabilities?.features?.model_options === true;
  const support = getHermesFeatureSupport(connection.capabilities, "model_options");
  return <div className="model-selector">
    <label>실행 모델
      <select aria-label="실행 모델" value={current} disabled={!available || busy || saving || rows.length === 0}
        title={busy ? "실행이 끝난 뒤 모델을 바꿀 수 있어요." : "현재 세션에 바로 적용돼요."}
        onChange={async (event) => {
          if (pending.current) return;
          pending.current = true;
          const requestEpoch = epoch.current;
          setSaving(true); setError(undefined);
          try { await window.agentClient.selectModel(event.target.value, {
            sessionId: connection.sessionId, baseUrl: connection.baseUrl, profileId: connection.profileId,
          }); }
          catch (reason) { if (requestEpoch === epoch.current) setError(toErrorMessage(reason)); }
          finally { pending.current = false; setSaving(false); }
        }}>
        {!current || !rows.some((row) => encodeModelChoice(row) === current)
          ? <option value={current}>{model ?? (available ? "표시할 모델 후보가 없어요." : "모델 목록을 사용할 수 없어요.")}</option> : null}
        {rows.map((row) => <option key={encodeModelChoice(row)} value={encodeModelChoice(row)}>{row.id} ({row.provider})</option>)}
      </select>
    </label>
    {connection.state === "connected" && support !== "unsupported" ? <button type="button" className="quiet-button"
      disabled={refreshing || saving} onClick={async () => {
        const requestEpoch = epoch.current;
        setRefreshing(true); setError(undefined);
        try { await window.agentClient.refreshModels(connection); }
        catch (reason) { if (requestEpoch === epoch.current) setError(toErrorMessage(reason)); }
        finally { if (requestEpoch === epoch.current) setRefreshing(false); }
      }}>{refreshing ? "모델 목록 불러오는 중…" : "모델 목록 새로고침"}</button> : null}
    {support !== "supported" ? <span role="status">{support === "unsupported" ? UNSUPPORTED_HERMES_FEATURE_HINT : UNKNOWN_HERMES_FEATURE_HINT}</span> : null}
    {saving ? <span role="status">모델 변경 중…</span> : null}
    {connection.modelOptionsError ? <p role="alert" className="error-banner">{connection.modelOptionsError}</p> : null}
    {error ? <p role="alert" className="error-banner">{error}</p> : null}
  </div>;
}
