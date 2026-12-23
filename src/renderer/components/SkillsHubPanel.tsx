import { useEffect, useRef, useState } from "react";
import type {
  ConnectionSummary,
  McpActionStatus,
  SkillHubItem,
  SkillHubPreview,
  SkillHubScan,
  SkillHubSearchResult,
  SkillHubSources,
} from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";

const TRUST_LABELS: Record<string, string> = {
  builtin: "기본 제공",
  trusted: "신뢰 출처",
  community: "커뮤니티",
};

const POLICY_LABELS: Record<string, string> = {
  allow: "설치 정책 통과",
  ask: "설치 시 확인 필요",
  block: "설치 정책 차단",
};

/**
 * Skills Hub 패널. 출처 조회·검색·미리보기·검사는 읽기 동작이고,
 * 설치·제거·업데이트는 명시적 버튼으로만 서버에 백그라운드 action을 접수한다.
 * action의 종료는 공식 status 조회로 확인한 뒤 목록을 다시 조회한다.
 */
export function SkillsHubPanel({ target, disabled }: {
  target: Pick<ConnectionSummary, "baseUrl" | "profileId">;
  disabled: boolean;
}) {
  const [sources, setSources] = useState<SkillHubSources>();
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<SkillHubSearchResult>();
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [preview, setPreview] = useState<{ id: string; data?: SkillHubPreview; loading: boolean }>();
  const [scan, setScan] = useState<{ id: string; data?: SkillHubScan; loading: boolean }>();
  const [mutating, setMutating] = useState<string>();
  const [confirming, setConfirming] = useState<string>();
  const mounted = useRef(true);
  const epoch = useRef(0);
  const requestId = useRef(0);
  const activeSourcesId = useRef<number | undefined>(undefined);
  const activeSearchId = useRef<number | undefined>(undefined);
  const activePreviewId = useRef<number | undefined>(undefined);
  const activeScanId = useRef<number | undefined>(undefined);
  const activeMutateId = useRef<number | undefined>(undefined);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    ++epoch.current;
    activeSourcesId.current = undefined;
    activeSearchId.current = undefined;
    activePreviewId.current = undefined;
    activeScanId.current = undefined;
    activeMutateId.current = undefined;
    setSources(undefined);
    setSearch(undefined);
    setPreview(undefined);
    setScan(undefined);
    setMutating(undefined);
    setConfirming(undefined);
    setError(undefined);
    setNotice(undefined);
    setLoading(false);
    setSearching(false);
    void loadSources();
  }, [target.baseUrl, target.profileId]);

  const busy = () => activeSourcesId.current !== undefined || activeSearchId.current !== undefined
    || activePreviewId.current !== undefined || activeScanId.current !== undefined
    || activeMutateId.current !== undefined;

  async function loadSources() {
    if (busy()) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeSourcesId.current = id;
    setLoading(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await window.agentClient.listSkillHubSources(target);
      if (mounted.current && requestEpoch === epoch.current) setSources(result);
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) setError(toErrorMessage(reason));
    } finally {
      if (activeSourcesId.current === id) activeSourcesId.current = undefined;
      if (mounted.current && requestEpoch === epoch.current) setLoading(false);
    }
  }

  async function runSearch() {
    const q = query.trim();
    if (!q || busy()) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeSearchId.current = id;
    setSearching(true);
    setError(undefined);
    setNotice(undefined);
    setPreview(undefined);
    setScan(undefined);
    try {
      const result = await window.agentClient.searchSkillHub(q, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setSearch(result);
      if (result.timedOut.length > 0) {
        setNotice(`일부 출처가 시간 안에 응답하지 않았어요: ${result.timedOut.join(", ")}`);
      }
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) setError(toErrorMessage(reason));
    } finally {
      if (activeSearchId.current === id) activeSearchId.current = undefined;
      if (mounted.current && requestEpoch === epoch.current) setSearching(false);
    }
  }

  /** 미리보기는 설치 없이 SKILL.md와 파일 목록만 읽는다. */
  async function showPreview(item: SkillHubItem) {
    if (preview?.id === item.identifier && preview.data) { setPreview(undefined); return; }
    if (busy()) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activePreviewId.current = id;
    setPreview({ id: item.identifier, loading: true });
    setError(undefined);
    setNotice(undefined);
    try {
      const data = await window.agentClient.previewSkillHub(item.identifier, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setPreview({ id: item.identifier, data, loading: false });
    } catch (reason) {
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setPreview(undefined);
      setError(toErrorMessage(reason));
    } finally {
      if (activePreviewId.current === id) activePreviewId.current = undefined;
    }
  }

  /** 검사는 설치용 스캔 파이프라인을 실행하지만 설치하지 않으므로 관리 잠금 중에도 허용한다. */
  async function runScan(item: SkillHubItem) {
    if (scan?.id === item.identifier && scan.data) { setScan(undefined); return; }
    if (busy()) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeScanId.current = id;
    setScan({ id: item.identifier, loading: true });
    setError(undefined);
    setNotice(undefined);
    try {
      const data = await window.agentClient.scanSkillHub(item.identifier, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setScan({ id: item.identifier, data, loading: false });
    } catch (reason) {
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setScan(undefined);
      setError(toErrorMessage(reason));
    } finally {
      if (activeScanId.current === id) activeScanId.current = undefined;
    }
  }

  /**
   * action 종료를 폴링한다. 반환값이 없으면 대상이 바뀌었거나 언마운트 —
   * 호출부는 아무 상태도 바꾸지 않는다.
   */
  async function pollAction(action: string, requestEpoch: number): Promise<McpActionStatus | undefined> {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (!(mounted.current && requestEpoch === epoch.current)) return undefined;
      const status = await window.agentClient.getSkillHubActionStatus(action, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return undefined;
      if (!status.running) return status;
    }
  }

  /**
   * 설치·제거·업데이트의 공통 흐름: 접수 → action 종료 폴링 → 출처 재조회.
   * 종료 코드 0은 프로세스 종료일 뿐 실제 적용 성공이 아니므로 재조회 결과를
   * 기준으로 안내한다.
   */
  async function runMutation(label: string, verb: string, start: () => Promise<{ action: string }>) {
    if (disabled || busy()) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeMutateId.current = id;
    setMutating(label);
    setError(undefined);
    setNotice(undefined);
    try {
      const { action } = await start();
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setMutating(`${label} — 작업 진행 중`);
      const status = await pollAction(action, requestEpoch);
      if (status === undefined) return;
      let reload = "";
      try {
        const result = await window.agentClient.listSkillHubSources(target);
        if (!(mounted.current && requestEpoch === epoch.current)) return;
        setSources(result);
        reload = " 출처와 설치 표시를 다시 조회했어요.";
      } catch {
        reload = " 다만 재조회에 실패했어요. 설치됨 표시는 다음 조회로 확인해 주세요.";
      }
      if (status.exitCode === 0) {
        setNotice(`${label} ${verb} 작업이 종료됐어요(종료 코드 0).${reload} 실제 설치·제거 반영은 재조회한 목록으로 확인해 주세요.`);
      } else if (status.exitCode === null) {
        setError(`${label} ${verb} 작업의 종료 상태를 확인하지 못했어요(작업이 사라졌거나 결과가 없어요).${reload}`);
      } else {
        setError(`${label} ${verb} 작업이 실패로 끝났어요(종료 코드 ${status.exitCode}).${reload} 서버 작업 로그에서 원인을 확인해 주세요.`);
      }
    } catch (reason) {
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      // 접수 실패로 보여도 서버가 작업을 시작했을 수 있다 — 출처를 다시 조회해 상태를 맞춘다.
      let reload = "";
      try {
        const result = await window.agentClient.listSkillHubSources(target);
        if (!(mounted.current && requestEpoch === epoch.current)) return;
        setSources(result);
        reload = " 설치됨 여부는 재조회한 목록으로 확인해 주세요.";
      } catch { /* 재조회 실패는 주 오류에 누적하지 않는다 */ }
      setError(`${toErrorMessage(reason)}${reload}`);
    } finally {
      if (activeMutateId.current === id) activeMutateId.current = undefined;
      if (mounted.current && requestEpoch === epoch.current) {
        setMutating(undefined);
        setConfirming(undefined);
      }
    }
  }

  const installItem = (item: SkillHubItem) =>
    runMutation(item.name, "설치", () => window.agentClient.installSkillHub(item.identifier, target));
  const uninstallItem = (item: SkillHubItem, installedName: string) =>
    runMutation(item.name, "제거", () => window.agentClient.uninstallSkillHub(installedName, target));
  const updateAll = () =>
    runMutation("설치된 Hub 스킬", "업데이트", () => window.agentClient.updateSkillsHub(target));

  const readsDisabled = loading || searching || mutating !== undefined
    || preview?.loading === true || scan?.loading === true;
  const controlsDisabled = disabled || readsDisabled;
  const installed = new Map<string, string | undefined>();
  for (const ref of [...(sources?.installed ?? []), ...(search?.installed ?? [])]) {
    installed.set(ref.identifier, ref.name);
  }
  const items = search ? search.results : (sources?.featured ?? []);

  function renderItem(item: SkillHubItem) {
    const installedName = installed.get(item.identifier);
    const isInstalled = installed.has(item.identifier);
    return <div key={item.identifier} className="mcp-server-row">
      <div className="mcp-server-head">
        <span>{item.name}{isInstalled ? " · 설치됨" : ""}</span>
      </div>
      {item.description ? <p className="muted">{item.description}</p> : null}
      <p className="muted">
        출처 {item.source || "알 수 없음"} · 신뢰 {TRUST_LABELS[item.trustLevel] ?? item.trustLevel}
        {item.repo ? ` · repo ${item.repo}` : ""}
        {item.tags.length > 0 ? ` · ${item.tags.join(", ")}` : ""}
      </p>
      <div className="button-row">
        <button className="quiet-button" type="button" disabled={readsDisabled}
          onClick={() => void showPreview(item)}>
          {preview?.id === item.identifier && preview.loading
            ? "미리보기 불러오는 중…"
            : preview?.id === item.identifier && preview.data ? "미리보기 닫기" : "미리보기"}
        </button>
        <button className="quiet-button" type="button" disabled={readsDisabled}
          onClick={() => void runScan(item)}>
          {scan?.id === item.identifier && scan.loading
            ? "검사 중…"
            : scan?.id === item.identifier && scan.data ? "검사 닫기" : "검사"}
        </button>
        {isInstalled
          ? (installedName
            ? <button className="quiet-button" type="button" disabled={controlsDisabled}
                onClick={() => setConfirming(item.identifier)}>
                제거
              </button>
            : null)
          : <button className="quiet-button" type="button" disabled={controlsDisabled}
              onClick={() => void installItem(item)}>
              {mutating === item.name ? "설치 접수 중…" : "설치"}
            </button>}
      </div>
      {confirming === item.identifier ? <div className="button-row" role="group"
        aria-label={`${item.name} 제거 확인`}>
        <p className="muted">이 Hub 스킬을 프로필에서 제거해요. 설치된 파일이 지워져요.</p>
        <button className="quiet-button danger" type="button" disabled={controlsDisabled}
          onClick={() => void uninstallItem(item, installedName!)}>
          {mutating === item.name ? "제거 접수 중…" : "제거 확인"}
        </button>
        <button className="quiet-button" type="button" disabled={controlsDisabled}
          onClick={() => setConfirming(undefined)}>
          취소
        </button>
      </div> : null}
      {preview?.id === item.identifier && preview.data ? <div className="skill-content" role="region"
        aria-label={`${item.name} 미리보기`}>
        <p className="muted">설치 없이 읽은 SKILL.md예요. 파일 {preview.data.files.length}개.</p>
        {preview.data.files.length > 0 ? <p className="muted">{preview.data.files.join(", ")}</p> : null}
        {preview.data.skillMd
          ? <pre className="skill-content-body">{preview.data.skillMd}</pre>
          : <p className="muted">SKILL.md 본문이 없어요.</p>}
      </div> : null}
      {scan?.id === item.identifier && scan.data ? <div className="skill-content" role="region"
        aria-label={`${item.name} 검사 결과`}>
        <p className="muted" role="status">
          결과 {scan.data.verdict || "알 수 없음"} · {POLICY_LABELS[scan.data.policy] ?? scan.data.policy}
          {scan.data.policyReason ? ` — ${scan.data.policyReason}` : ""}
        </p>
        {scan.data.summary ? <p className="muted">{scan.data.summary}</p> : null}
        {Object.keys(scan.data.severityCounts).length > 0 ? <p className="muted">
          심각도: {Object.entries(scan.data.severityCounts).map(([k, v]) => `${k} ${v}`).join(" · ")}
        </p> : null}
        {scan.data.findings.length > 0
          ? <ul className="muted">
              {scan.data.findings.map((f, i) => <li key={i}>
                [{f.severity}] {f.description}{f.file ? ` (${f.file}${f.line ? `:${f.line}` : ""})` : ""}
              </li>)}
            </ul>
          : <p className="muted">보고된 발견 항목이 없어요.</p>}
        <p className="muted">검사 결과는 서버 정책 평가일 뿐 절대적 안전 보장이 아니에요. 설치 여부는 별도 작업이에요.</p>
      </div> : null}
    </div>;
  }

  return <section className="skills-hub-panel" aria-label="Skills Hub">
    <h3>Skills Hub</h3>
    <p className="muted">서버에 연결된 스킬 출처를 조회하고 검색·미리보기·검사해요.
      검사 결과는 참고용 평가예요. 설치·제거·업데이트는 명시적 버튼으로만 서버에 백그라운드
      작업을 접수하고, 종료 후 목록을 다시 조회해요. 종료 코드 0도 실제 적용 성공을
      보장하지 않아요.</p>
    <div className="button-row">
      <button className="quiet-button" type="button" disabled={readsDisabled}
        onClick={() => void loadSources()}>
        {loading ? "Hub 불러오는 중…" : "Hub 출처 불러오기"}
      </button>
      {sources && sources.installed.length > 0 ? <button className="quiet-button" type="button"
        disabled={controlsDisabled} onClick={() => void updateAll()}>
        {mutating === "설치된 Hub 스킬" ? "업데이트 접수 중…" : "설치된 Hub 스킬 업데이트"}
      </button> : null}
    </div>
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    {notice ? <p className="muted" role="status">{notice}</p> : null}
    {sources ? <>
      <p className="muted" role="status">
        출처 {sources.sources.map((s) => `${s.label}${s.rateLimited ? "(요청 제한)" : ""}${s.available === false ? "(미사용)" : ""}`).join(" · ")}
        {sources.indexAvailable ? " · 중앙 인덱스 사용 가능" : ""}
      </p>
      <div className="button-row">
        <input type="text" value={query} disabled={readsDisabled}
          placeholder="스킬 검색어" aria-label="Skills Hub 검색어"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") void runSearch(); }} />
        <button className="quiet-button" type="button" disabled={readsDisabled || !query.trim()}
          onClick={() => void runSearch()}>
          {searching ? "검색 중…" : "검색"}
        </button>
        {search ? <button className="quiet-button" type="button" disabled={controlsDisabled}
          onClick={() => { setSearch(undefined); setPreview(undefined); setScan(undefined); }}>
          검색 결과 지우기
        </button> : null}
      </div>
      {search ? <p className="muted" role="status">
        검색 결과 {search.results.length}개
        {Object.keys(search.sourceCounts).length > 0
          ? ` · 출처별 ${Object.entries(search.sourceCounts).map(([k, v]) => `${k} ${v}`).join(", ")}` : ""}
      </p> : null}
      {items.length === 0 && (search || sources.featured.length === 0) ? <p className="muted" role="status">
        {search ? "검색 결과가 없어요." : "추천 항목이 없어요. 검색으로 찾아 주세요."}</p> : null}
      <div className="mcp-servers-list">
        {items.map(renderItem)}
      </div>
    </> : null}
  </section>;
}
