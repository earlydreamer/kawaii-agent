import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary, McpProbeResult, McpServerCreateInput, McpServerList, McpServerSummary } from "../../shared/protocol";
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
  const mounted = useRef(true);
  const epoch = useRef(0);
  const requestId = useRef(0);
  const activeLoadId = useRef<number | undefined>(undefined);
  const activeToggleId = useRef<number | undefined>(undefined);
  const activeTestId = useRef<number | undefined>(undefined);
  const activeMutateId = useRef<number | undefined>(undefined);
  const busyAction = () => activeLoadId.current !== undefined || activeToggleId.current !== undefined
    || activeTestId.current !== undefined || activeMutateId.current !== undefined;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    ++epoch.current;
    activeLoadId.current = undefined;
    activeToggleId.current = undefined;
    activeTestId.current = undefined;
    activeMutateId.current = undefined;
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
      setError(`${actionError}${reloadError ? ` 서버 상태도 다시 조회하지 못했어. ${reloadError}` : ""}`);
    } else if (!reloadError) {
      setNotice(`MCP 서버 ${enabled ? "켜기" : "끄기"} 요청이 저장됐고 같은 프로필을 다시 조회했어. 표시된 상태는 Gateway가 보고한 값이야. 에이전트의 실제 적용 여부는 확인하지 않았어.`);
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
      if (env === undefined) throw new Error("환경변수는 줄마다 KEY=VALUE 형식이어야 해.");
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
      setError(`${actionError}${reloadError ? ` 서버 상태도 다시 조회하지 못했어. ${reloadError}` : ""}`);
    } else {
      setForm(EMPTY_FORM);
      setFormOpen(false);
      setNotice(`MCP 서버 추가가 저장됐고 같은 프로필을 다시 조회했어.${reloadError ? ` 다만 목록 재조회에 실패했어. ${reloadError}` : ""} 저장 성공과 서버 연결·도구 등록 성공은 다른 단계야. 연결 테스트로 실제 연결을 확인해줘.`);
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
      setError(`${actionError}${reloadError ? ` 서버 상태도 다시 조회하지 못했어. ${reloadError}` : ""}`);
    } else if (!reloadError) {
      setNotice("MCP 서버 삭제가 저장됐고 같은 프로필을 다시 조회했어. 표시된 목록은 Gateway가 보고한 값이야.");
    } else {
      setNotice(`MCP 서버 삭제가 저장됐어. 다만 목록 재조회에 실패했어. ${reloadError}`);
    }
    if (activeMutateId.current === id) activeMutateId.current = undefined;
    if (mounted.current && requestEpoch === epoch.current) setMutating(undefined);
  }

  const controlsDisabled = disabled || loading || togglingName !== undefined || testingName !== undefined || mutating !== undefined;

  return <section className="mcp-servers-panel" aria-label="MCP 서버">
    <h3>MCP 서버</h3>
    <p className="muted">{target.profileId ? `${target.profileId} 프로필` : "서버 기본 프로필"}에 등록된 MCP 서버의 사용 설정을 조회해요.
      켜짐·꺼짐은 Gateway가 보고한 값이며, 에이전트가 실제로 사용하는 상태와 다를 수 있어요. 변경은 다음 세션·Gateway부터 적용 대상이지만 실제 적용 여부를 확인한 것은 아니에요.
      주소·실행 명령·환경변수 같은 연결 설정값은 표시하지 않아요.
      도구 이름 필터는 서버가 노출하는 도구에만 적용되고, 리소스·프롬프트 유틸리티 도구는 별도 설정을 따라요.</p>
    <div className="button-row">
      <button className="quiet-button" type="button" disabled={controlsDisabled} onClick={() => void load()}>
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
            <button className="quiet-button" type="button"
              disabled={controlsDisabled}
              onClick={() => setConfirmDelete(server.name)}>
              삭제
            </button>
          </div>
          {confirmDelete === server.name ? <p className="error-text" role="alert">
            {server.name} 서버를 이 프로필 설정에서 삭제할까요? 등록된 연결 설정이 제거돼요.
            <span className="button-row">
              <button className="quiet-button" type="button" disabled={controlsDisabled}
                onClick={() => void confirmRemove(server)}>
                {mutating === server.name ? "삭제 중…" : "삭제 확인"}
              </button>
              <button className="quiet-button" type="button" disabled={controlsDisabled}
                onClick={() => setConfirmDelete(undefined)}>
                취소
              </button>
            </span>
          </p> : null}
          {probeLabel(Object.hasOwn(probes, server.name) ? probes[server.name] : undefined, server.auth)}
        </div>)}
      </div>
    </> : null}
  </section>;
}
