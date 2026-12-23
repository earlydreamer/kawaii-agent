import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary, McpCatalogEntry, McpCatalogList, McpProbeResult, McpServerCreateInput, McpServerList, McpServerSummary } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";
import { McpOAuthCancelled, runMcpOAuthFlow } from "../lib/mcp-oauth";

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
  if (!filter?.include && !filter?.exclude) return "도구 이름 필터가 없어요.";
  const patterns = (names: string[]) => names.map((name) => JSON.stringify(name)).join(", ");
  const notes = [
    filter.include && filter.exclude ? "exclude는 include가 있어 서버가 무시해요" : undefined,
    filter.coerced ? "문자열이 아닌 항목은 앱이 텍스트로 바꿔 보여줘요. 서버 표기와 다를 수 있어요" : undefined,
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
    return <p className="error-text" role="alert">연결 테스트가 성공으로 확인되지 않았어요. MCP 서버 설정을 확인해 주세요.
      {auth === "oauth" ? " OAuth 인증이 필요하거나 만료됐을 수 있어요. 인증 상태도 확인해 주세요." : ""}</p>;
  }
  const extra = [outcome.prompts > 0 ? `프롬프트 ${outcome.prompts}개` : undefined,
    outcome.resources > 0 ? `리소스 ${outcome.resources}개` : undefined].filter(Boolean).join(" · ");
  return <p className="muted" role="status">
    테스트에서 이름을 확인한 도구 항목 {outcome.tools.length}개{extra ? ` · ${extra}` : ""}.
    {outcome.tools.length > 0 ? ` ${outcome.tools.slice(0, 20).map((tool) => tool.name.slice(0, 120)).join(", ")}` : ""}
    {outcome.tools.length > 20 ? ` · 나머지 ${outcome.tools.length - 20}개 생략` : ""}
    {" 도구 이름 필터 적용 전 응답이며, 현재 대화에서 사용할 도구 목록과는 달라요. 이름은 최대 20개·각 120자까지 표시해요."}
  </p>;
}

/** 줄마다 `KEY=VALUE`를 env 매핑으로 바꾼다. `=` 없는 줄이 있으면 실패다. */
function parseEnvLines(text: string): Record<string, string> | undefined {
  const env: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) return undefined;
    env[line.slice(0, eq).trim()] = line.slice(eq + 1);
  }
  return env;
}

const EMPTY_FORM = {
  name: "",
  transport: "http" as "http" | "stdio",
  url: "",
  auth: "none" as "none" | "header" | "oauth",
  bearerToken: "",
  command: "",
  args: "",
  env: "",
};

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
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState<string>();
  const [mutating, setMutating] = useState<string>(); // "add" 또는 삭제 중인 서버 이름
  const [confirmDelete, setConfirmDelete] = useState<string>();
  const [authing, setAuthing] = useState<string>(); // OAuth 진행 중인 서버 이름
  const [catalog, setCatalog] = useState<McpCatalogList>();
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [installForm, setInstallForm] = useState<{ name: string; env: Record<string, string> }>();
  const [installing, setInstalling] = useState<string>(); // 설치 진행 중인 카탈로그 항목 이름
  const mounted = useRef(true);
  const epoch = useRef(0);
  const requestId = useRef(0);
  const oauthCancelRequested = useRef(false);
  const activeOauthFlowId = useRef<string | undefined>(undefined);
  const activeLoadId = useRef<number | undefined>(undefined);
  const activeToggleId = useRef<number | undefined>(undefined);
  const activeTestId = useRef<number | undefined>(undefined);
  const activeMutateId = useRef<number | undefined>(undefined);
  const activeAuthId = useRef<number | undefined>(undefined);
  const activeCatalogId = useRef<number | undefined>(undefined);
  const activeInstallId = useRef<number | undefined>(undefined);
  const busyAction = () => activeLoadId.current !== undefined || activeToggleId.current !== undefined
    || activeTestId.current !== undefined || activeMutateId.current !== undefined
    || activeAuthId.current !== undefined || activeCatalogId.current !== undefined
    || activeInstallId.current !== undefined;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // 진행 중 흐름의 폴링 루프가 다음 반복에서 서버 측 취소를 보내고 끝난다.
      oauthCancelRequested.current = true;
    };
  }, []);
  useEffect(() => window.agentClient.onManagementWindowHidden?.(() => {
    // 관리 창은 닫혀도 파괴되지 않고 숨겨지므로(언마운트 없음) 별도 통지로 정리한다.
    // 숨긴 창의 타이머는 수십 초 단위로 스로틀되므로 폴링 루프의 다음 반복을 기다리지
    // 않고 여기서 바로 취소를 보낸다. 루프가 나중에 보내는 중복 취소는 멱등이다.
    oauthCancelRequested.current = true;
    const flowId = activeOauthFlowId.current;
    if (flowId) void window.agentClient.cancelMcpOauthFlow(flowId, target).catch(() => {});
  }), [target.baseUrl, target.profileId]);
  useEffect(() => {
    ++epoch.current;
    activeLoadId.current = undefined;
    activeToggleId.current = undefined;
    activeTestId.current = undefined;
    activeMutateId.current = undefined;
    activeAuthId.current = undefined;
    activeCatalogId.current = undefined;
    activeInstallId.current = undefined;
    // 대상이 바뀌면 이전 대상의 흐름을 멈춘다. 서버 측 정리는 controller의 disconnect가 담당한다.
    oauthCancelRequested.current = true;
    activeOauthFlowId.current = undefined;
    setAuthing(undefined);
    setCatalog(undefined);
    setCatalogOpen(false);
    setCatalogLoading(false);
    setInstallForm(undefined);
    setInstalling(undefined);
    setList(undefined);
    setError(undefined);
    setNotice(undefined);
    setLoading(false);
    setTogglingName(undefined);
    setTestingName(undefined);
    setProbes({});
    setFormOpen(false);
    setForm(EMPTY_FORM);
    setFormError(undefined);
    setMutating(undefined);
    setConfirmDelete(undefined);
    void load();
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
    if (disabled || busyAction()) return;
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
      setError(`${actionError}${reloadError ? ` 서버 상태도 다시 조회하지 못했어요. ${reloadError}` : ""}`);
    } else if (!reloadError) {
      setNotice(`MCP 서버 ${enabled ? "켜기" : "끄기"} 요청이 저장됐고 같은 프로필을 다시 조회했어요. 표시된 상태는 Gateway가 보고한 값이에요. 에이전트의 실제 적용 여부는 확인하지 않았어요.`);
    }
    if (activeToggleId.current === id) activeToggleId.current = undefined;
    if (mounted.current && requestEpoch === epoch.current) setTogglingName(undefined);
  }

  async function runTest(server: McpServerSummary) {
    if (disabled || busyAction()) return;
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

  function buildCreateInput(): McpServerCreateInput {
    const input: McpServerCreateInput = {
      name: form.name.trim(),
      transport: form.transport,
    };
    if (form.transport === "http") {
      input.url = form.url.trim();
      input.auth = form.auth;
      if (form.auth === "header") input.bearerToken = form.bearerToken;
    } else {
      input.command = form.command.trim();
      const args = form.args.split("\n").map((line) => line.trim()).filter(Boolean);
      if (args.length > 0) input.args = args;
      const env = parseEnvLines(form.env);
      if (env === undefined) throw new Error("환경변수는 줄마다 KEY=VALUE 형식이어야 해요.");
      if (Object.keys(env).length > 0) input.env = env;
    }
    return input;
  }

  async function submitAdd() {
    if (disabled || busyAction()) return;
    let input: McpServerCreateInput;
    try { input = buildCreateInput(); } catch (reason) {
      setFormError(toErrorMessage(reason));
      return;
    }
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeMutateId.current = id;
    setMutating("add");
    setError(undefined);
    setNotice(undefined);
    setFormError(undefined);
    let actionError: string | undefined;
    try {
      await window.agentClient.addMcpServer(input, target);
    } catch (reason) {
      actionError = toErrorMessage(reason);
    }
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    const reloadError = await load({ clear: false });
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    if (actionError) {
      setError(`${actionError}${reloadError ? ` 서버 상태도 다시 조회하지 못했어요. ${reloadError}` : ""}`);
    } else {
      setForm(EMPTY_FORM);
      setFormOpen(false);
      setNotice(`MCP 서버 추가가 저장됐고 같은 프로필을 다시 조회했어요.${reloadError ? ` 다만 목록 재조회에 실패했어요. ${reloadError}` : ""} 저장 성공과 서버 연결·도구 등록 성공은 다른 단계예요. 연결 테스트로 실제 연결을 확인해 주세요.`);
    }
    if (activeMutateId.current === id) activeMutateId.current = undefined;
    if (mounted.current && requestEpoch === epoch.current) setMutating(undefined);
  }

  async function confirmRemove(server: McpServerSummary) {
    if (disabled || busyAction()) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeMutateId.current = id;
    setMutating(server.name);
    setConfirmDelete(undefined);
    setError(undefined);
    setNotice(undefined);
    setProbes({});
    let actionError: string | undefined;
    try {
      await window.agentClient.removeMcpServer(server.name, target);
    } catch (reason) {
      actionError = toErrorMessage(reason);
    }
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    const reloadError = await load({ clear: false });
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    if (actionError) {
      setError(`${actionError}${reloadError ? ` 서버 상태도 다시 조회하지 못했어요. ${reloadError}` : ""}`);
    } else if (!reloadError) {
      setNotice("MCP 서버 삭제가 저장됐고 같은 프로필을 다시 조회했어요. 표시된 목록은 Gateway가 보고한 값이에요.");
    } else {
      setNotice(`MCP 서버 삭제가 저장됐어요. 다만 목록 재조회에 실패했어요. ${reloadError}`);
    }
    if (activeMutateId.current === id) activeMutateId.current = undefined;
    if (mounted.current && requestEpoch === epoch.current) setMutating(undefined);
  }

  /**
   * OAuth 인증: 시작(연결·프로필 고정) → 승인 URL을 시스템 브라우저로 열기 → 상태
   * 폴링 → 승인 시 서버가 돌려준 도구 목록을 표시하고 같은 프로필을 재조회한다.
   * 등록(add)·연결 테스트와는 별도 단계다. 사용자 취소·만료·대상 전환은 루프가
   * 서버 측 취소를 보내 뒤처리한다.
   */
  async function authenticate(server: McpServerSummary) {
    if (disabled || busyAction()) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeAuthId.current = id;
    oauthCancelRequested.current = false;
    setAuthing(server.name);
    setError(undefined);
    setNotice(undefined);
    try {
      const flow = await runMcpOAuthFlow({
        start: async () => {
          const started = await window.agentClient.startMcpOauth(server.name, target);
          activeOauthFlowId.current = started.flowId;
          return started;
        },
        status: (flowId) => window.agentClient.getMcpOauthFlow(flowId, target),
        cancel: (flowId) => window.agentClient.cancelMcpOauthFlow(flowId, target),
        openExternal: (url) => window.agentClient.openExternal(url),
        cancelled: () => oauthCancelRequested.current,
      });
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      const toolCount = flow.tools?.length ?? 0;
      const reloadError = await load({ clear: false });
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setNotice(`${server.name} OAuth 인증이 완료됐어요. 서버가 확인한 도구 ${toolCount}개${reloadError ? ` · 다만 목록 재조회에 실패했어요. ${reloadError}` : " · 같은 프로필을 다시 조회했어요"}. 표시된 상태는 Gateway가 보고한 값이에요.`);
    } catch (reason) {
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      if (reason instanceof McpOAuthCancelled) {
        setNotice(`${server.name} OAuth 인증을 취소했어요. 서버에 남은 진행 흐름도 정리를 요청했어요.`);
      } else {
        setError(toErrorMessage(reason));
      }
    } finally {
      if (activeAuthId.current === id) activeAuthId.current = undefined;
      activeOauthFlowId.current = undefined;
      if (mounted.current && requestEpoch === epoch.current) setAuthing(undefined);
    }
  }

  /**
   * 카탈로그 재조회는 설치 뒤처리에서도 쓰므로 busy 검사 없이 호출하는 내부 경로다.
   * 실패 시 오류 문자열을 돌려주고 성공 시 상태를 갱신한다.
   */
  async function fetchCatalog(requestEpoch: number): Promise<string | undefined> {
    try {
      const result = await window.agentClient.listMcpCatalog(target);
      if (mounted.current && requestEpoch === epoch.current) setCatalog(result);
      return undefined;
    } catch (reason) {
      return toErrorMessage(reason);
    }
  }

  /** 카탈로그 조회는 읽기 전용이며 설치를 시작하지 않는다. */
  async function loadCatalog() {
    if (disabled || busyAction()) return;
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeCatalogId.current = id;
    setCatalogLoading(true);
    setCatalogOpen(true);
    setError(undefined);
    setNotice(undefined);
    const failure = await fetchCatalog(requestEpoch);
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    if (failure) setError(failure);
    if (activeCatalogId.current === id) activeCatalogId.current = undefined;
    setCatalogLoading(false);
  }

  /**
   * 카탈로그 항목 설치: 동기 설치는 응답 직후, 백그라운드(git bootstrap) 설치는
   * action 상태 폴링이 끝난 뒤 카탈로그·서버 목록을 재조회한다. 접수 응답이나
   * pid만으로는 완료로 표시하지 않고 종료 코드를 본다.
   */
  async function installEntry(entry: McpCatalogEntry) {
    if (disabled || busyAction()) return;
    const missing = entry.requiredEnv.filter((item) => item.required
      && !(installForm?.name === entry.name && installForm.env[item.name]?.trim()));
    if (missing.length > 0) {
      setError(`필수 입력 ${missing.length}개를 채워 주세요: ${missing.map((item) => item.name).join(", ")}`);
      return;
    }
    const id = ++requestId.current;
    const requestEpoch = epoch.current;
    activeInstallId.current = id;
    setInstalling(entry.name);
    setError(undefined);
    setNotice(undefined);
    const env = installForm?.name === entry.name ? installForm.env : undefined;
    try {
      const result = await window.agentClient.installMcpCatalogEntry({ name: entry.name, env, enable: true }, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      if (result.background && result.action) {
        const action = result.action;
        let status;
        do {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          if (!(mounted.current && requestEpoch === epoch.current)) return;
          status = await window.agentClient.getMcpActionStatus(action, target);
        } while (status.running);
        if (!(mounted.current && requestEpoch === epoch.current)) return;
        const catalogError = await fetchCatalog(requestEpoch);
        const listError = await load({ clear: false });
        if (!(mounted.current && requestEpoch === epoch.current)) return;
        const reload = catalogError || listError
          ? ` 다만 목록 재조회에 실패했어요. ${catalogError ?? listError}` : " 카탈로그와 서버 목록을 다시 조회했어요.";
        if (status.exitCode === 0) {
          setNotice(`${entry.name} 백그라운드 설치가 종료됐어요(종료 코드 0).${reload} 표시된 설치·사용 상태는 Gateway가 보고한 값이에요.`);
        } else if (status.exitCode === null) {
          setError(`${entry.name} 설치 작업의 종료 상태를 확인하지 못했어요(작업이 사라졌거나 결과가 없어요).${reload}`);
        } else {
          setError(`${entry.name} 백그라운드 설치가 실패로 끝났어요(종료 코드 ${status.exitCode}).${reload} 서버 로그에서 실패 원인을 확인해 주세요.`);
        }
      } else {
        const catalogError = await fetchCatalog(requestEpoch);
        const listError = await load({ clear: false });
        if (!(mounted.current && requestEpoch === epoch.current)) return;
        const reload = catalogError || listError
          ? ` 다만 목록 재조회에 실패했어요. ${catalogError ?? listError}` : " 카탈로그와 서버 목록을 다시 조회했어요.";
        setNotice(`${entry.name} 카탈로그 설치가 저장됐어요.${reload} 설치 성공과 서버 연결·도구 등록 성공은 다른 단계예요. 연결 테스트로 실제 연결을 확인해 주세요.`);
      }
      setInstallForm(undefined);
    } catch (reason) {
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      // 설치 요청이 실패로 보여도 서버가 부분 반영했을 수 있다 — 표시 상태를 최신으로 맞춘다.
      const catalogError = await fetchCatalog(requestEpoch);
      const listError = await load({ clear: false });
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      const reload = catalogError || listError
        ? ` 상태 재조회도 실패했어요. ${catalogError ?? listError}` : " 설치됨 여부는 재조회한 목록으로 확인해 주세요.";
      setError(`${toErrorMessage(reason)}${reload}`);
    } finally {
      if (activeInstallId.current === id) activeInstallId.current = undefined;
      if (mounted.current && requestEpoch === epoch.current) setInstalling(undefined);
    }
  }

  const controlsDisabled = disabled || loading || togglingName !== undefined || testingName !== undefined || mutating !== undefined || authing !== undefined || catalogLoading || installing !== undefined;

  return <section className="mcp-servers-panel" aria-label="MCP 서버">
    <h3>MCP 서버</h3>
    <p className="muted">{target.profileId ? `${target.profileId} 프로필` : "서버 기본 프로필"}에 등록된 MCP 서버의 사용 설정을 조회해요.
      켜짐·꺼짐은 Gateway가 보고한 값이며, 에이전트가 실제로 사용하는 상태와 다를 수 있어요. 변경은 다음 세션·Gateway부터 적용 대상이지만 실제 적용 여부를 확인한 것은 아니에요.
      주소·실행 명령·환경변수 같은 연결 설정값은 표시하지 않아요.
      도구 이름 필터는 서버가 노출하는 도구에만 적용되고, 리소스·프롬프트 유틸리티 도구는 별도 설정을 따라요.</p>
    <div className="button-row">
      <button className="quiet-button" type="button" disabled={loading || togglingName !== undefined || testingName !== undefined || mutating !== undefined || authing !== undefined || catalogLoading || installing !== undefined} onClick={() => void load()}>
        {loading ? "MCP 서버 불러오는 중…" : "MCP 서버 불러오기"}
      </button>
      <button className="quiet-button" type="button" disabled={controlsDisabled}
        onClick={() => { setFormOpen(!formOpen); setFormError(undefined); }}>
        {formOpen ? "추가 취소" : "MCP 서버 추가"}
      </button>
    </div>
    {formOpen ? <div className="mcp-add-form">
      <label>이름
        <input value={form.name} disabled={controlsDisabled} autoComplete="off"
          onChange={(event) => setForm((f) => ({ ...f, name: event.target.value }))} />
      </label>
      <label>전송 방식
        <select value={form.transport} disabled={controlsDisabled}
          onChange={(event) => setForm((f) => ({ ...f, transport: event.target.value as "http" | "stdio" }))}>
          <option value="http">HTTP 주소</option>
          <option value="stdio">로컬 프로세스</option>
        </select>
      </label>
      {form.transport === "http" ? <>
        <label>서버 주소
          <input value={form.url} disabled={controlsDisabled} autoComplete="off" placeholder="https://…"
            onChange={(event) => setForm((f) => ({ ...f, url: event.target.value }))} />
        </label>
        <label>인증
          <select value={form.auth} disabled={controlsDisabled}
            onChange={(event) => setForm((f) => ({ ...f, auth: event.target.value as "none" | "header" | "oauth" }))}>
            <option value="none">없음</option>
            <option value="header">Bearer 토큰 헤더</option>
            <option value="oauth">OAuth</option>
          </select>
        </label>
        {form.auth === "header" ? <label>Bearer 토큰
          <input type="password" value={form.bearerToken} disabled={controlsDisabled} autoComplete="off"
            onChange={(event) => setForm((f) => ({ ...f, bearerToken: event.target.value }))} />
          <span className="muted">토큰은 프로필 .env에만 저장되고 서버 설정·이 목록에는 남지 않아요.</span>
        </label> : null}
        {form.auth === "oauth" ? <p className="muted">OAuth는 저장 뒤 서버의 인증 흐름을 따로 진행해야 해요.</p> : null}
      </> : <>
        <label>실행 명령
          <input value={form.command} disabled={controlsDisabled} autoComplete="off" placeholder="예: npx, uvx, python"
            onChange={(event) => setForm((f) => ({ ...f, command: event.target.value }))} />
        </label>
        <label>인자 (줄마다 하나, 선택)
          <textarea value={form.args} disabled={controlsDisabled} rows={2}
            onChange={(event) => setForm((f) => ({ ...f, args: event.target.value }))} />
        </label>
        <label>환경변수 (줄마다 KEY=VALUE, 선택)
          <textarea value={form.env} disabled={controlsDisabled} rows={2}
            onChange={(event) => setForm((f) => ({ ...f, env: event.target.value }))} />
          <span className="muted">값은 서버 프로필 설정에 저장돼요. 이 목록에는 다시 표시하지 않아요.</span>
        </label>
      </>}
      {formError ? <p className="error-text" role="alert">{formError}</p> : null}
      <div className="button-row">
        <button className="primary-button" type="button" disabled={controlsDisabled}
          onClick={() => void submitAdd()}>
          {mutating === "add" ? "추가 중…" : "서버 추가"}
        </button>
      </div>
    </div> : null}
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    {notice ? <p className="muted" role="status">{notice}</p> : null}
    {list?.servers.length === 0 ? <p className="muted" role="status">
      {list.skipped > 0
        ? `표시할 수 있는 MCP 서버가 없어요. 이름·상태를 읽지 못한 항목 ${list.skipped}개는 건너뛰었어요.`
        : "등록된 MCP 서버가 없어요."}</p> : null}
    {list && list.servers.length > 0 ? <>
      <p className="muted" role="status">MCP 서버 {list.servers.length}개 · 켜짐 {list.servers.filter((server) => server.enabled).length}개
        {list.skipped > 0 ? ` · 이름·상태를 읽지 못한 항목 ${list.skipped}개는 건너뛰었어요.` : ""}</p>
      <div className="mcp-servers-list">
        {list.servers.map((server) => <div key={server.name} className="mcp-server-row">
          <div className="mcp-server-head">
            <span>{server.name} · {server.enabled ? "켜짐" : "꺼짐"}</span>
            <label className="toolset-toggle">
              <input type="checkbox" checked={server.enabled} disabled={controlsDisabled}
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
          <div className="button-row">
            <button className="quiet-button" type="button"
              disabled={controlsDisabled}
              onClick={() => void runTest(server)}>
              {testingName === server.name ? "연결 테스트 중… 최대 1분" : "연결 테스트"}
            </button>
            {server.transport === "http" && server.auth !== "header" ? (
              authing === server.name
                ? <button className="quiet-button" type="button"
                    onClick={() => { oauthCancelRequested.current = true; }}>
                    인증 취소
                  </button>
                : <button className="quiet-button" type="button"
                    disabled={controlsDisabled}
                    onClick={() => void authenticate(server)}>
                    OAuth 인증
                  </button>
            ) : null}
            <button className="quiet-button" type="button"
              disabled={controlsDisabled}
              onClick={() => setConfirmDelete(server.name)}>
              삭제
            </button>
          </div>
          {authing === server.name ? <p className="muted" role="status">
            OAuth 인증이 진행 중이에요. 열린 브라우저에서 인증을 완료하면 상태가 자동으로 갱신돼요. 이 창을 닫거나 프로필을 바꾸면 흐름을 정리해요.
          </p> : null}
          {confirmDelete === server.name ? <div className="mcp-confirm-delete" role="alert">
            <p className="error-text">{server.name} 서버를 이 프로필 설정에서 삭제할까요? 등록된 연결 설정이 제거돼요.</p>
            <div className="button-row">
              <button className="quiet-button danger" type="button" disabled={controlsDisabled}
                onClick={() => void confirmRemove(server)}>
                {mutating === server.name ? "삭제 중…" : "삭제 확인"}
              </button>
              <button className="quiet-button" type="button" disabled={controlsDisabled}
                onClick={() => setConfirmDelete(undefined)}>
                취소
              </button>
            </div>
          </div> : null}
          {probeLabel(Object.hasOwn(probes, server.name) ? probes[server.name] : undefined, server.auth)}
        </div>)}
      </div>
    </> : null}
    <div className="mcp-catalog">
      <h3>MCP 카탈로그</h3>
      <p className="muted">서버가 제공하는 승인 카탈로그를 조회해요. 조회만으로는 설치되지 않아요.
        설치 전에 실행 명령·주소·설치 소스를 확인하고, 선택한 항목만 설치해요.
        git 내려받기가 필요한 항목은 백그라운드로 설치되고 종료 코드를 확인한 뒤 목록을 다시 조회해요.</p>
      <div className="button-row">
        <button className="quiet-button" type="button" disabled={controlsDisabled}
          onClick={() => catalog ? setCatalogOpen(!catalogOpen) : void loadCatalog()}>
          {catalogLoading ? "카탈로그 불러오는 중…" : catalog ? (catalogOpen ? "카탈로그 닫기" : "카탈로그 열기") : "카탈로그 불러오기"}
        </button>
        {catalog ? <button className="quiet-button" type="button" disabled={controlsDisabled}
          onClick={() => void loadCatalog()}>
          다시 조회
        </button> : null}
      </div>
      {catalogOpen && catalog ? <>
        <p className="muted" role="status">카탈로그 항목 {catalog.entries.length}개 · 설치됨 {catalog.entries.filter((entry) => entry.installed).length}개
          {catalog.skipped > 0 ? ` · 읽지 못한 항목 ${catalog.skipped}개는 건너뛰었어요.` : ""}</p>
        {catalog.entries.length === 0 && catalog.skipped === 0 ? <p className="muted">서버에서 제공하는 카탈로그 항목이 없어요. Hermes v1.0 이상에서는 내장 MCP 카탈로그가 제거돼 위 &apos;MCP 서버 추가&apos;로 직접 등록해야 해요.</p> : null}
        <div className="mcp-servers-list">
          {catalog.entries.map((entry) => <div key={entry.name} className="mcp-server-row">
            <div className="mcp-server-head">
              <span>{entry.name}
                {entry.installed ? ` · 설치됨${entry.enabled ? " · 켜짐" : " · 꺼짐"}` : ""}</span>
            </div>
            {entry.description ? <p className="muted">{entry.description}</p> : null}
            <p className="muted">
              {TRANSPORT_LABELS[entry.transport] ?? entry.transport} · 인증 {entry.authType}
              {entry.needsInstall ? " · 내려받기·빌드 필요(백그라운드 설치)" : ""}
            </p>
            {entry.command ? <p className="muted">실행: {entry.command}{entry.args.length ? ` ${entry.args.join(" ")}` : ""}</p> : null}
            {entry.url ? <p className="muted">주소: {entry.url}</p> : null}
            {entry.installUrl ? <p className="muted">설치 소스: {entry.installUrl}{entry.installRef ? ` @ ${entry.installRef}` : ""}</p> : null}
            {entry.bootstrap.length > 0 ? <p className="muted">설치 명령: {entry.bootstrap.join(" && ")}</p> : null}
            {!entry.installed && entry.requiredEnv.length > 0 ? <div className="mcp-add-form">
              {entry.requiredEnv.map((env) => <label key={env.name}>{env.name}{env.required ? " (필수)" : " (선택)"}
                <input type="password" autoComplete="off" disabled={controlsDisabled}
                  value={installForm?.name === entry.name ? installForm.env[env.name] ?? "" : ""}
                  onChange={(event) => setInstallForm({
                    name: entry.name,
                    env: {
                      ...(installForm?.name === entry.name ? installForm.env : {}),
                      [env.name]: event.target.value,
                    },
                  })} />
                {env.prompt ? <span className="muted">{env.prompt}</span> : null}
              </label>)}
              <span className="muted">입력한 값은 프로필 .env에만 저장되고 이 목록에는 다시 표시하지 않아요.</span>
            </div> : null}
            {entry.installed
              ? <p className="muted" role="status">이 프로필에 설치된 항목이에요.</p>
              : <div className="button-row">
                  <button className="quiet-button" type="button" disabled={controlsDisabled}
                    onClick={() => void installEntry(entry)}>
                    {installing === entry.name ? "설치 중…" : "설치"}
                  </button>
                </div>}
            {installing === entry.name ? <p className="muted" role="status">
              설치를 진행 중이에요{entry.needsInstall ? " — 백그라운드 작업이 끝나면 상태가 갱신돼요" : ""}.
            </p> : null}
            {entry.postInstall ? <p className="muted">설치 후 안내: {entry.postInstall}</p> : null}
          </div>)}
        </div>
      </> : catalogOpen && catalogLoading ? <p className="muted" role="status">카탈로그를 불러오는 중이에요…</p> : null}
    </div>
  </section>;
}
