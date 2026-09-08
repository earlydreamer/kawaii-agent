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
  const [togglingName, setTogglingName] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const mounted = useRef(true);
  const epoch = useRef(0);
  const requestId = useRef(0);
  const activeLoadId = useRef<number | undefined>(undefined);
  const activeToggleId = useRef<number | undefined>(undefined);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    ++epoch.current;
    activeLoadId.current = undefined;
    activeToggleId.current = undefined;
    setToolsets(undefined);
    setError(undefined);
    setNotice(undefined);
    setLoading(false);
    setTogglingName(undefined);
  }, [target.baseUrl, target.profileId]);

  async function load({ clear = true } = {}): Promise<string | undefined> {
    if (activeLoadId.current !== undefined) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeLoadId.current = id;
    setLoading(true);
    setError(undefined);
    setNotice(undefined);
    if (clear) setToolsets(undefined);
    try {
      const result = await window.agentClient.getToolsets(target);
      if (mounted.current && requestEpoch === epoch.current) setToolsets(result);
    } catch (reason) {
      const message = toErrorMessage(reason);
      if (mounted.current && requestEpoch === epoch.current) setError(message);
      return message;
    } finally {
      if (activeLoadId.current === id) activeLoadId.current = undefined;
      if (mounted.current && requestEpoch === epoch.current) setLoading(false);
    }
  }

  async function toggle(toolset: ToolsetSummary, enabled: boolean) {
    if (disabled || activeLoadId.current !== undefined || activeToggleId.current !== undefined) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeToggleId.current = id;
    setTogglingName(toolset.name);
    setError(undefined);
    setNotice(undefined);
    let actionError: string | undefined;
    let result: Awaited<ReturnType<typeof window.agentClient.setToolsetEnabled>> | undefined;
    try {
      result = await window.agentClient.setToolsetEnabled(toolset.name, enabled, target);
    } catch (reason) {
      actionError = toErrorMessage(reason);
    }
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    const reloadError = await load({ clear: false });
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    if (actionError) {
      setError(`${actionError}${reloadError ? ` 서버 상태도 다시 조회하지 못했어. ${reloadError}` : ""}`);
    } else if (!reloadError) {
      setNotice(result?.postSetupStarted
        ? `도구를 ${enabled ? "켰" : "껐"}고 서버가 추가 설치 작업(${result.postSetupStarted})을 시작했어. 설치 완료와 현재 실행 반영은 아직 확인하지 않았어.`
        : `도구를 ${enabled ? "켰" : "껐"}고 서버에서 같은 프로필의 구성을 다시 확인했어.`);
    }
    if (activeToggleId.current === id) activeToggleId.current = undefined;
    if (mounted.current && requestEpoch === epoch.current) setTogglingName(undefined);
  }

  return <section className="toolsets-panel" aria-label="도구 구성">
    <h3>도구 구성</h3>
    <p className="muted">{target.profileId ? `${target.profileId} 프로필` : "서버 기본 프로필"}의 설정을 조회해요.
      활성화·필수 설정 여부는 실제 실행 성공이나 현재 대화에 제공된 도구 목록을 보장하지 않아요. 도구를 켜면 서버가 추가 설치 작업을 시작할 수 있고, 응답에 시작 여부를 표시해요.</p>
    <button className="quiet-button" type="button" disabled={disabled || loading || togglingName !== undefined} onClick={() => void load()}>
      {loading ? "도구 구성 불러오는 중…" : "도구 구성 불러오기"}
    </button>
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    {notice ? <p className="muted" role="status">{notice}</p> : null}
    {toolsets?.length === 0 ? <p className="muted" role="status">서버가 반환한 도구 묶음이 없어.</p> : null}
    {toolsets && toolsets.length > 0 ? <>
      <p className="muted" role="status">도구 묶음 {toolsets.length}개 · 펼치면 포함된 도구를 볼 수 있어요.</p>
      <div className="toolsets-list">
        {toolsets.map((toolset) => <details key={toolset.name} className="toolset-row">
          <summary>
            <span>{toolset.label || toolset.name} · {toolset.enabled ? "설정 켜짐" : "설정 꺼짐"}
              {` · ${toolset.configured ? "필수 설정 충족" : "설정 필요"}`}</span>
            <label className="toolset-toggle" onClick={(event) => event.stopPropagation()}>
              <input type="checkbox" checked={toolset.enabled} disabled={disabled || togglingName !== undefined}
                aria-label={`${toolset.label || toolset.name} 도구 묶음 사용`}
                onChange={(event) => void toggle(toolset, event.target.checked)} />
              {togglingName === toolset.name ? "변경 중…" : toolset.enabled ? "끄기" : "켜기"}
            </label>
          </summary>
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
