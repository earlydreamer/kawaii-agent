import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary, ToolsetConfig, ToolsetModelCatalog, ToolsetProviderRow, ToolsetSummary } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";

type ProviderTarget = { provider: string; capability?: string };

export function ToolsetsPanel({ target, disabled }: {
  target: Pick<ConnectionSummary, "baseUrl" | "profileId">;
  disabled: boolean;
}) {
  const [toolsets, setToolsets] = useState<ToolsetSummary[]>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [togglingName, setTogglingName] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [configOpen, setConfigOpen] = useState<string>();
  const [configs, setConfigs] = useState<Record<string, ToolsetConfig | "loading" | "error">>({});
  const [models, setModels] = useState<Record<string, ToolsetModelCatalog | "loading" | "error">>({});
  const [configError, setConfigError] = useState<string>();
  const [mutating, setMutating] = useState(false);
  const [postSetup, setPostSetup] = useState<{ running: boolean; done?: number }>();
  const [envDrafts, setEnvDrafts] = useState<Record<string, string>>({});
  const [envSavingKey, setEnvSavingKey] = useState<string>();
  const mounted = useRef(true);
  const epoch = useRef(0);
  const requestId = useRef(0);
  const activeLoadId = useRef<number | undefined>(undefined);
  const activeToggleId = useRef<number | undefined>(undefined);
  const mutatingRef = useRef(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; if (pollTimer.current) clearTimeout(pollTimer.current); };
  }, []);
  useEffect(() => {
    ++epoch.current;
    activeLoadId.current = undefined;
    activeToggleId.current = undefined;
    mutatingRef.current = false;
    if (pollTimer.current) { clearTimeout(pollTimer.current); pollTimer.current = undefined; }
    setToolsets(undefined);
    setError(undefined);
    setNotice(undefined);
    setLoading(false);
    setTogglingName(undefined);
    setConfigOpen(undefined);
    setConfigs({});
    setModels({});
    setConfigError(undefined);
    setMutating(false);
    setPostSetup(undefined);
    setEnvDrafts({});
    setEnvSavingKey(undefined);
    void load();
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
    if (disabled || activeLoadId.current !== undefined || activeToggleId.current !== undefined || mutatingRef.current) return;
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
      setError(`${actionError}${reloadError ? ` 서버 상태도 다시 조회하지 못했어요. ${reloadError}` : ""}`);
    } else if (!reloadError) {
      setNotice(result?.postSetupStarted
        ? `도구를 ${enabled ? "켰" : "껐"}고 서버가 추가 설치 작업(${result.postSetupStarted})을 시작했어요. 설치 완료와 현재 실행 반영은 아직 확인하지 않았어요.`
        : `도구를 ${enabled ? "켰" : "껐"}고 서버에서 같은 프로필의 구성을 다시 확인했어요.`);
    }
    if (activeToggleId.current === id) activeToggleId.current = undefined;
    if (mounted.current && requestEpoch === epoch.current) setTogglingName(undefined);
  }

  async function loadDetail(name: string) {
    const requestEpoch = epoch.current;
    setConfigs((prev) => ({ ...prev, [name]: "loading" }));
    setModels((prev) => ({ ...prev, [name]: "loading" }));
    setConfigError(undefined);
    const [configResult, modelsResult] = await Promise.allSettled([
      window.agentClient.getToolsetConfig(name, target),
      window.agentClient.getToolsetModels(name, undefined, target),
    ]);
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    if (configResult.status === "fulfilled") {
      setConfigs((prev) => ({ ...prev, [name]: configResult.value }));
    } else {
      setConfigs((prev) => ({ ...prev, [name]: "error" }));
      setConfigError(toErrorMessage(configResult.reason));
    }
    if (modelsResult.status === "fulfilled") {
      setModels((prev) => ({ ...prev, [name]: modelsResult.value }));
    } else {
      setModels((prev) => ({ ...prev, [name]: "error" }));
      setConfigError(toErrorMessage(modelsResult.reason));
    }
  }

  function openConfig(name: string) {
    if (configOpen === name) { setConfigOpen(undefined); return; }
    setConfigOpen(name);
    setConfigError(undefined);
    void loadDetail(name);
  }

  async function selectProvider(toolset: string, sel: ProviderTarget) {
    if (mutatingRef.current || disabled) return;
    const requestEpoch = epoch.current;
    mutatingRef.current = true;
    setMutating(true);
    setConfigError(undefined);
    setNotice(undefined);
    try {
      const result = await window.agentClient.selectToolsetProvider(toolset, sel.provider, sel.capability, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setNotice(result.needsNousAuth
        ? `'${sel.provider}'를 기록했지만 활성화에는 Nous Portal 로그인이 필요해요. 인증 설정에서 로그인한 뒤 다시 확인해 주세요.`
        : `'${sel.provider}'${sel.capability ? ` (${sel.capability})` : ""} provider로 기록했어요.`);
      await loadDetail(toolset);
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) setConfigError(toErrorMessage(reason));
    } finally {
      mutatingRef.current = false;
      if (mounted.current) setMutating(false);
    }
  }

  async function selectModel(toolset: string, provider: string | undefined, model: string) {
    if (mutatingRef.current || disabled || !model) return;
    const requestEpoch = epoch.current;
    mutatingRef.current = true;
    setMutating(true);
    setConfigError(undefined);
    setNotice(undefined);
    try {
      const result = await window.agentClient.selectToolsetModel(toolset, model, provider, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setNotice(`모델을 '${result.model}'로 기록했어요.`);
      await loadDetail(toolset);
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) setConfigError(toErrorMessage(reason));
    } finally {
      mutatingRef.current = false;
      if (mounted.current) setMutating(false);
    }
  }

  async function runPostSetup(toolset: string, key: string) {
    if (mutatingRef.current || disabled || postSetup?.running) return;
    const requestEpoch = epoch.current;
    mutatingRef.current = true;
    setMutating(true);
    setConfigError(undefined);
    setNotice(undefined);
    try {
      await window.agentClient.runToolsetPostSetup(toolset, key, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setPostSetup({ running: true });
      setNotice(`설치 후처리(${key})를 시작했어요. 끝나는지 계속 확인할게요.`);
      pollPostSetup(requestEpoch, toolset);
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) setConfigError(toErrorMessage(reason));
    } finally {
      mutatingRef.current = false;
      if (mounted.current) setMutating(false);
    }
  }

  function pollPostSetup(requestEpoch: number, toolset: string) {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollTimer.current = setTimeout(() => {
      void (async () => {
        try {
          const status = await window.agentClient.getToolsetActionStatus(target);
          if (!(mounted.current && requestEpoch === epoch.current)) return;
          if (status.running) { pollPostSetup(requestEpoch, toolset); return; }
          setPostSetup({ running: false, done: status.exitCode ?? undefined });
          setNotice(status.exitCode === 0
            ? "설치 후처리가 끝났어요(종료 코드 0). 설정을 다시 조회할게요 — 종료 코드 0이 설치 성공을 뜻하지는 않아요."
            : status.exitCode === null || status.exitCode === undefined
              ? "설치 후처리 종료를 서버가 아직 기록하지 않았어요. 도구 설정을 다시 조회해 확인해 주세요."
              : `설치 후처리가 실패로 끝났어요(종료 코드 ${status.exitCode}). 도구 설정을 다시 조회해 주세요.`);
          await loadDetail(toolset);
        } catch {
          if (!(mounted.current && requestEpoch === epoch.current)) return;
          setPostSetup({ running: false });
          setConfigError("설치 후처리 상태를 확인하지 못했어요. 도구 설정을 다시 조회해 주세요.");
        }
      })();
    }, 1500);
  }

  async function saveEnv(toolset: string, key: string) {
    const draftKey = `${toolset}:${key}`;
    const value = envDrafts[draftKey] ?? "";
    if (mutatingRef.current || disabled || !value.trim()) return;
    const requestEpoch = epoch.current;
    mutatingRef.current = true;
    setMutating(true);
    setEnvSavingKey(draftKey);
    setConfigError(undefined);
    setNotice(undefined);
    try {
      await window.agentClient.setToolsetEnv(toolset, { [key]: value }, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setEnvDrafts((prev) => ({ ...prev, [draftKey]: "" }));
      setNotice(`'${key}'를 저장했어요. 설정을 다시 확인할게요.`);
      await loadDetail(toolset);
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) setConfigError(toErrorMessage(reason));
    } finally {
      mutatingRef.current = false;
      if (mounted.current) { setMutating(false); setEnvSavingKey(undefined); }
    }
  }

  const busy = disabled || loading || togglingName !== undefined || mutating || postSetup?.running === true;

  function renderConfig(toolset: ToolsetSummary) {
    const config = configs[toolset.name];
    const catalog = models[toolset.name];
    if (config === "loading" || catalog === "loading") return <p className="muted" role="status">도구 설정을 불러오는 중…</p>;
    if (config === "error" || !config) return null;
    const catalogData = catalog && catalog !== "error" ? catalog : undefined;
    // 같은 백엔드 키(예: managed Nous·self-hosted·직접 Firecrawl 모두 `firecrawl`)를 쓰는
    // provider 행은 capability select에서 하나로 합친다 — 백엔드 단위로 기록되기 때문이다.
    const dedupeByBackend = (rows: ToolsetProviderRow[]) => {
      const seen = new Set<string>();
      return rows.filter((p) => { if (!p.webBackend || seen.has(p.webBackend)) return false; seen.add(p.webBackend); return true; });
    };
    const searchProviders = dedupeByBackend(config.providers.filter((p) => p.webBackend && p.capabilities?.includes("search")));
    const extractProviders = dedupeByBackend(config.providers.filter((p) => p.webBackend && p.capabilities?.includes("extract")));
    // web도 행은 전부 보여준다 — 선택 버튼만 capability select에 맡기고 상태·env·post-setup은 행에 남긴다.
    const wholeProviders = config.providers;
    return <div className="toolset-config">
      {config.hasCategory === false ? <p className="muted" role="status">이 도구 묶음엔 provider 설정이 없어요.</p> : null}
      {config.providers.length > 0 ? <>
        {toolset.name === "web" && (searchProviders.length > 0 || extractProviders.length > 0) ? <>
          {(["search", "extract"] as const).map((cap) => {
            const rows = cap === "search" ? searchProviders : extractProviders;
            const active = cap === "search" ? config.activeSearchBackend : config.activeExtractBackend;
            if (rows.length === 0) return null;
            return <label key={cap} className="toolset-cap-select">
              {cap === "search" ? "검색 백엔드" : "추출 백엔드"}
              <select aria-label={`${toolset.name} ${cap} 백엔드`} value={active ?? ""}
                disabled={busy} onChange={(event) => {
                  const row = rows.find((p) => p.webBackend === event.target.value);
                  if (row) void selectProvider(toolset.name, { provider: row.name, capability: cap });
                }}>
                {active ? null : <option value="">자동 선택</option>}
                {rows.map((p) => <option key={p.webBackend} value={p.webBackend}>{p.name}{p.webBackend === active ? " · 현재" : ""}</option>)}
              </select>
            </label>;
          })}
        </> : null}
        <ul className="provider-rows">
          {wholeProviders.map((p) => <li key={p.name} className="provider-row">
            <span className="provider-row-name">{p.name}{p.badge ? ` · ${p.badge}` : ""}{p.tag ? ` · ${p.tag}` : ""}</span>
            <span className="provider-row-status muted">
              {p.isActive ? "사용 중" : p.status}{p.requiresNousAuth ? " · Nous 로그인 필요" : ""}
            </span>
            {toolset.name !== "web" || !p.webBackend ? <button className="quiet-button" type="button" disabled={busy || p.isActive}
              onClick={() => void selectProvider(toolset.name, { provider: p.name })}>
              {p.isActive ? "선택됨" : "이 provider로 변경"}
            </button> : null}
            {p.postSetup ? <button className="quiet-button" type="button" disabled={busy}
              onClick={() => void runPostSetup(toolset.name, p.postSetup!)}>
              설치 후처리 실행
            </button> : null}
            {p.envVars.length > 0 ? <ul className="env-var-list">
              {p.envVars.map((e) => {
                const draftKey = `${toolset.name}:${e.key}`;
                return <li key={e.key}>
                  <code>{e.key}</code> — {e.prompt}
                  <span className="muted"> · {e.isSet ? "저장됨" : "미설정"}{e.default ? ` · 기본값 ${e.default}` : ""}</span>
                  {e.url ? <> · <button className="link-button" type="button"
                    onClick={() => void window.agentClient.openExternal(e.url!)}>발급 페이지</button></> : null}
                  <span className="env-var-input">
                    <input type="password" autoComplete="off" aria-label={`${e.key} 값`}
                      placeholder={e.isSet ? "새 값으로 교체" : "값 입력"}
                      value={envDrafts[draftKey] ?? ""} disabled={busy}
                      onChange={(event) => setEnvDrafts((prev) => ({ ...prev, [draftKey]: event.target.value }))} />
                    <button className="quiet-button" type="button"
                      disabled={busy || !(envDrafts[draftKey] ?? "").trim()}
                      onClick={() => void saveEnv(toolset.name, e.key)}>
                      {envSavingKey === draftKey ? "저장 중…" : "저장"}
                    </button>
                  </span>
                </li>;
              })}
            </ul> : null}
          </li>)}
        </ul>
        {config.providers.some((p) => p.envVars.length > 0) ? <p className="muted" role="note">
          키를 저장하면 서버 `.env`에 기록돼요. 저장된 값 조회·삭제와 계정 로그인은 ‘인증 · 환경 키’·‘계정 로그인’ 섹션에서 다뤄요.
        </p> : null}
      </> : null}
      {catalogData?.hasModels ? <div className="toolset-models">
        <label>
          모델{catalogData.provider ? ` (${catalogData.provider})` : ""}
          <select aria-label={`${toolset.name} 모델`} value={catalogData.current ?? ""}
            disabled={busy} onChange={(event) => void selectModel(toolset.name, catalogData.provider, event.target.value)}>
            {catalogData.current ? null : <option value="">모델을 선택해 주세요</option>}
            {catalogData.models.map((m) => <option key={m.id} value={m.id}>
              {m.display}{m.id === catalogData.current ? " · 현재" : ""}{m.id === catalogData.default ? " · 기본" : ""}
              {m.speed ? ` · ${m.speed}` : ""}{m.price ? ` · ${m.price}` : ""}
            </option>)}
          </select>
        </label>
        {catalogData.models.find((m) => m.id === catalogData.current)?.strengths
          ? <p className="muted">{catalogData.models.find((m) => m.id === catalogData.current)!.strengths}</p> : null}
      </div> : null}
    </div>;
  }

  return <section className="toolsets-panel" aria-label="도구 구성">
    <h3>도구 구성</h3>
    <p className="muted">{target.profileId ? `${target.profileId} 프로필` : "서버 기본 프로필"}의 설정을 조회해요.
      활성화·필수 설정 여부는 실제 실행 성공이나 현재 대화에 제공된 도구 목록을 보장하지 않아요. 도구를 켜면 서버가 추가 설치 작업을 시작할 수 있고, 응답에 시작 여부를 표시해요.</p>
    <div className="button-row">
      <button className="quiet-button" type="button" disabled={loading || togglingName !== undefined} onClick={() => void load()}>
        {loading ? "도구 구성 불러오는 중…" : "도구 구성 불러오기"}
      </button>
    </div>
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    {notice ? <p className="muted" role="status">{notice}</p> : null}
    {toolsets?.length === 0 ? <p className="muted" role="status">서버가 반환한 도구 묶음이 없어요.</p> : null}
    {toolsets && toolsets.length > 0 ? <>
      <p className="muted" role="status">도구 묶음 {toolsets.length}개 · 펼치면 포함된 도구를 볼 수 있어요.</p>
      <div className="toolsets-list">
        {toolsets.map((toolset) => <details key={toolset.name} className="toolset-row">
          <summary>
            <svg className="toolset-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M4.5 3l3 3-3 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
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
          </ul> : <p className="muted">포함된 도구 이름이 없어요.</p>}
          <div className="button-row">
            <button className="quiet-button" type="button" disabled={loading} onClick={() => openConfig(toolset.name)}>
              {configOpen === toolset.name ? "상세 설정 닫기" : "상세 설정"}
            </button>
          </div>
          {configOpen === toolset.name ? renderConfig(toolset) : null}
          {configOpen === toolset.name && configError ? <p className="error-banner" role="alert">{configError}</p> : null}
        </details>)}
      </div>
    </> : null}
  </section>;
}
