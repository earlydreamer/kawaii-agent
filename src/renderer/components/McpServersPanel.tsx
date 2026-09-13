import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary, McpProbeResult, McpServerList, McpServerSummary } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";

const TRANSPORT_LABELS: Record<string, string> = { http: "HTTP", stdio: "로컬 프로세스", unknown: "확인 불가" };

/**
 * `include`가 `exclude`보다 우선하고 항목은 이름 또는 fnmatch glob이다. 이 필터는 서버가
 * 노출하는 도구에만 적용되고, 리소스·프롬프트 유틸리티 도구는 `tools.resources`·
 * `tools.prompts`를 따로 따르므로 "이것만 쓴다"고 단정하지 않는다.
 *
 * 패턴은 `JSON.stringify`로 감싼다. 빈 문자열 패턴은 어떤 도구도 맞추지 못하는데 그냥
 * 이으면 화면에서 사라져 필터가 비어 보이고, 따옴표를 직접 붙이면 패턴 안의 따옴표가
 * 구분자와 섞인다.
 */
function toolFilterLabel(filter: McpServerSummary["toolFilter"]): string {
  if (!filter?.include && !filter?.exclude) return "도구 이름 필터가 없어.";
  const patterns = (names: string[]) => names.map((name) => JSON.stringify(name)).join(", ");
  const notes = [
    filter.include && filter.exclude ? "exclude는 include가 있어 서버가 무시해" : undefined,
    filter.coerced ? "문자열이 아닌 항목은 앱이 텍스트로 바꿔 보여줘. 서버 표기와 다를 수 있어" : undefined,
  ].filter(Boolean);
  const head = filter.include
    ? `도구 이름 필터 · 지정한 이름·패턴 ${filter.include.length}개로 제한: ${patterns(filter.include)}`
    : `도구 이름 필터 · 제외한 이름·패턴 ${filter.exclude!.length}개: ${patterns(filter.exclude!)}`;
  return notes.length > 0 ? `${head} · ${notes.join(" · ")}` : head;
}

/**
 * 테스트는 서버가 실제로 붙어 본 결과다. 실패 사유는 renderer로 오지 않으므로 고정 문구만 쓴다.
 * 성공해도 그 도구가 현재 대화에 주입됐다는 뜻은 아니다.
 */
function probeLabel(outcome: McpProbeResult | string | undefined, auth?: string) {
  if (outcome === undefined) return null;
  if (typeof outcome === "string") return <p className="error-text" role="alert">{outcome}</p>;
  if (!outcome.ok) {
    return <p className="error-text" role="alert">연결 테스트가 성공으로 확인되지 않았어. MCP 서버 설정을 확인해줘.
      {auth === "oauth" ? " OAuth 인증이 필요하거나 만료됐을 수 있어. 인증 상태도 확인해줘." : ""}</p>;
  }
  const extra = [outcome.prompts > 0 ? `프롬프트 ${outcome.prompts}개` : undefined,
    outcome.resources > 0 ? `리소스 ${outcome.resources}개` : undefined].filter(Boolean).join(" · ");
  return <p className="muted" role="status">
    테스트에서 이름을 확인한 도구 항목 {outcome.tools.length}개{extra ? ` · ${extra}` : ""}.
    {outcome.tools.length > 0 ? ` ${outcome.tools.slice(0, 20).map((tool) => tool.name.slice(0, 120)).join(", ")}` : ""}
    {outcome.tools.length > 20 ? ` · 나머지 ${outcome.tools.length - 20}개 생략` : ""}
    {" 도구 이름 필터 적용 전 응답이며, 현재 대화에서 사용할 도구 목록과는 달라. 이름은 최대 20개·각 120자까지 표시해."}
  </p>;
}

export function McpServersPanel({ target, disabled }: {
  target: Pick<ConnectionSummary, "baseUrl" | "profileId">;
  disabled: boolean;
}) {
  const [list, setList] = useState<McpServerList>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [togglingName, setTogglingName] = useState<string>();
  const [testingName, setTestingName] = useState<string>();
  const [probes, setProbes] = useState<Record<string, McpProbeResult | string>>({});
  const [notice, setNotice] = useState<string>();
  const mounted = useRef(true);
  const epoch = useRef(0);
  const requestId = useRef(0);
  const activeLoadId = useRef<number | undefined>(undefined);
  const activeToggleId = useRef<number | undefined>(undefined);
  const activeTestId = useRef<number | undefined>(undefined);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    ++epoch.current;
    activeLoadId.current = undefined;
    activeToggleId.current = undefined;
    activeTestId.current = undefined;
    setList(undefined);
    setError(undefined);
    setNotice(undefined);
    setLoading(false);
    setTogglingName(undefined);
    setTestingName(undefined);
    setProbes({});
  }, [target.baseUrl, target.profileId]);

  async function load({ clear = true } = {}): Promise<string | undefined> {
    if (activeLoadId.current !== undefined || activeTestId.current !== undefined) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeLoadId.current = id;
    setLoading(true);
    setError(undefined);
    setNotice(undefined);
    setProbes({});
    if (clear) setList(undefined);
    try {
      const result = await window.agentClient.getMcpServers(target);
      if (mounted.current && requestEpoch === epoch.current) setList(result);
    } catch (reason) {
      const message = toErrorMessage(reason);
      if (mounted.current && requestEpoch === epoch.current) setError(message);
      return message;
    } finally {
      if (activeLoadId.current === id) activeLoadId.current = undefined;
      if (mounted.current && requestEpoch === epoch.current) setLoading(false);
    }
  }

  async function toggle(server: McpServerSummary, enabled: boolean) {
    if (disabled || activeLoadId.current !== undefined || activeToggleId.current !== undefined || activeTestId.current !== undefined) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeToggleId.current = id;
    setTogglingName(server.name);
    setProbes({});
    setError(undefined);
    setNotice(undefined);
    let actionError: string | undefined;
    try {
      await window.agentClient.setMcpServerEnabled(server.name, enabled, target);
    } catch (reason) {
      actionError = toErrorMessage(reason);
    }
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    const reloadError = await load({ clear: false });
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    if (actionError) {
      setError(`${actionError}${reloadError ? ` 서버 상태도 다시 조회하지 못했어. ${reloadError}` : ""}`);
    } else if (!reloadError) {
      setNotice(`MCP 서버 ${enabled ? "켜기" : "끄기"} 요청이 저장됐고 같은 프로필을 다시 조회했어. 표시된 상태는 Gateway가 보고한 값이야. 에이전트의 실제 적용 여부는 확인하지 않았어.`);
    }
    if (activeToggleId.current === id) activeToggleId.current = undefined;
    if (mounted.current && requestEpoch === epoch.current) setTogglingName(undefined);
  }

  async function runTest(server: McpServerSummary) {
    if (disabled || activeLoadId.current !== undefined || activeToggleId.current !== undefined
      || activeTestId.current !== undefined) return;
    const id = ++requestId.current;
    activeTestId.current = id;
    const requestEpoch = epoch.current;
    setTestingName(server.name);
    setProbes((previous) => {
      const next = { ...previous };
      delete next[server.name];
      return next;
    });
    setError(undefined);
    setNotice(undefined);
    let outcome: McpProbeResult | string;
    try {
      outcome = await window.agentClient.testMcpServer(server.name, target);
    } catch (reason) {
      outcome = toErrorMessage(reason);
    }
    if (activeTestId.current === id) activeTestId.current = undefined;
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    setProbes((previous) => ({ ...previous, [server.name]: outcome }));
    setTestingName(undefined);
  }

  return <section className="mcp-servers-panel" aria-label="MCP 서버">
    <h3>MCP 서버</h3>
    <p className="muted">{target.profileId ? `${target.profileId} 프로필` : "서버 기본 프로필"}에 등록된 MCP 서버의 사용 설정을 조회해요.
      켜짐·꺼짐은 Gateway가 보고한 값이며, 에이전트가 실제로 사용하는 상태와 다를 수 있어요. 변경은 다음 세션·Gateway부터 적용 대상이지만 실제 적용 여부를 확인한 것은 아니에요.
      주소·실행 명령·환경변수 같은 연결 설정값은 표시하지 않아요.
      도구 이름 필터는 서버가 노출하는 도구에만 적용되고, 리소스·프롬프트 유틸리티 도구는 별도 설정을 따라요.</p>
    <button className="quiet-button" type="button" disabled={disabled || loading || togglingName !== undefined || testingName !== undefined} onClick={() => void load()}>
      {loading ? "MCP 서버 불러오는 중…" : "MCP 서버 불러오기"}
    </button>
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    {notice ? <p className="muted" role="status">{notice}</p> : null}
    {list?.servers.length === 0 ? <p className="muted" role="status">
      {list.skipped > 0
        ? `표시할 수 있는 MCP 서버가 없어. 이름·상태를 읽지 못한 항목 ${list.skipped}개는 건너뛰었어.`
        : "등록된 MCP 서버가 없어."}</p> : null}
    {list && list.servers.length > 0 ? <>
      <p className="muted" role="status">MCP 서버 {list.servers.length}개 · 켜짐 {list.servers.filter((server) => server.enabled).length}개
        {list.skipped > 0 ? ` · 이름·상태를 읽지 못한 항목 ${list.skipped}개는 건너뛰었어.` : ""}</p>
      <div className="mcp-servers-list">
        {list.servers.map((server) => <div key={server.name} className="mcp-server-row">
          <div className="mcp-server-head">
            <span>{server.name} · {server.enabled ? "켜짐" : "꺼짐"}</span>
            <label className="toolset-toggle">
              <input type="checkbox" checked={server.enabled} disabled={disabled || loading || togglingName !== undefined || testingName !== undefined}
                aria-label={`${server.name} MCP 서버 사용`}
                onChange={(event) => void toggle(server, event.target.checked)} />
              {togglingName === server.name ? "변경 중…" : server.enabled ? "끄기" : "켜기"}
            </label>
          </div>
          <p className="muted">
            {TRANSPORT_LABELS[server.transport] ?? server.transport}
            {server.auth ? ` · 인증 ${server.auth}` : ""}
          </p>
          <p className="muted">{toolFilterLabel(server.toolFilter)}</p>
          <button className="quiet-button" type="button"
            disabled={disabled || loading || togglingName !== undefined || testingName !== undefined}
            onClick={() => void runTest(server)}>
            {testingName === server.name ? "연결 테스트 중… 최대 1분" : "연결 테스트"}
          </button>
          {probeLabel(Object.hasOwn(probes, server.name) ? probes[server.name] : undefined, server.auth)}
        </div>)}
      </div>
    </> : null}
  </section>;
}
