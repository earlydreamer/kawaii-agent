import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary, ToolsetSummary } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";

export function ToolsetsPanel({ target, disabled }: {
  target: Pick<ConnectionSummary, "baseUrl" | "profileId">;
  disabled: boolean;
}) {
  const [toolsets, setToolsets] = useState<ToolsetSummary[]>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const mounted = useRef(true), pending = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  async function load() {
    if (pending.current) return;
    pending.current = true;
    setLoading(true);
    setError(undefined);
    setToolsets(undefined);
    try {
      const result = await window.agentClient.getToolsets(target);
      if (mounted.current) setToolsets(result);
    } catch (reason) {
      if (mounted.current) setError(toErrorMessage(reason));
    } finally {
      pending.current = false;
      if (mounted.current) setLoading(false);
    }
  }

  return <section className="toolsets-panel" aria-label="도구 구성">
    <h3>도구 구성</h3>
    <p className="muted">{target.profileId ? `${target.profileId} 프로필` : "서버 기본 프로필"}의 설정을 조회해요.
      활성화·필수 설정 여부는 실제 실행 성공이나 현재 대화에 제공된 도구 목록을 보장하지 않아요.</p>
    <button className="quiet-button" type="button" disabled={disabled || loading} onClick={() => void load()}>
      {loading ? "도구 구성 불러오는 중…" : "도구 구성 불러오기"}
    </button>
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    {toolsets?.length === 0 ? <p className="muted" role="status">서버가 반환한 도구 묶음이 없어.</p> : null}
    {toolsets && toolsets.length > 0 ? <>
      <p className="muted" role="status">도구 묶음 {toolsets.length}개 · 펼치면 포함된 도구를 볼 수 있어요.</p>
      <div className="toolsets-list">
        {toolsets.map((toolset) => <details key={toolset.name} className="toolset-row">
          <summary>{toolset.label || toolset.name} · {toolset.enabled ? "설정 켜짐" : "설정 꺼짐"}
            {` · ${toolset.configured ? "필수 설정 충족" : "설정 필요"}`}</summary>
          <p className="muted">{toolset.name}{toolset.platform ? ` · 플랫폼: ${toolset.platform}` : ""}</p>
          <p>{toolset.description}</p>
          {toolset.tools.length > 0 ? <ul aria-label={`${toolset.name} 도구 이름`}>
            {toolset.tools.map((tool) => <li key={tool}><code>{tool}</code></li>)}
          </ul> : <p className="muted">포함된 도구 이름이 없어.</p>}
        </details>)}
      </div>
    </> : null}
  </section>;
}
