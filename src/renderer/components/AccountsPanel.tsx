import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary, OAuthProvider, OAuthStartResult } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";

type PendingLogin = {
  providerId: string;
  sessionId: string;
  flow: string;
  userCode?: string;
  verificationUrl?: string;
  authUrl?: string;
  pkceCode: string;
  /** 폴링 종료 후의 최종 상태 메시지. */
  finished?: string;
};

/**
 * 계정(OAuth) 표면 — `GET /api/providers/oauth`의 provider 목록과 로그인 상태를
 * 보여주고, device_code/pkce 로그인 시작·폴링·취소·해제를 공식 라우트로 수행한다.
 * external provider는 앱에서 시작할 수 없으므로 서버 안내(CLI 명령)를 그대로 보여준다.
 */
export function AccountsPanel({ target, disabled }: {
  target: Pick<ConnectionSummary, "baseUrl" | "profileId">;
  disabled: boolean;
}) {
  const [providers, setProviders] = useState<OAuthProvider[]>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [pending, setPending] = useState<PendingLogin>();
  const [confirmingDisconnect, setConfirmingDisconnect] = useState<string>();
  const [disconnecting, setDisconnecting] = useState<string>();
  const mounted = useRef(true);
  const epoch = useRef(0);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; if (pollTimer.current) clearTimeout(pollTimer.current); };
  }, []);

  // 대상 전환: 이전 프로필의 진행 중 세션 ID·코드 입력을 새 대상에 이어 붙이지 않는다.
  // 서버 세션은 남지만, 다른 프로필/서버의 세션을 이 UI에서 취소·폴링하지 않는 게 맞다.
  useEffect(() => {
    ++epoch.current;
    if (pollTimer.current) { clearTimeout(pollTimer.current); pollTimer.current = undefined; }
    setProviders(undefined);
    setError(undefined);
    setNotice(undefined);
    setLoading(false);
    setPending(undefined);
    setConfirmingDisconnect(undefined);
    setDisconnecting(undefined);
    void load();
  }, [target.baseUrl, target.profileId]);

  // 창이 숨겨지면 폴링과 코드 입력만 멈춘다 — 서버 세션은 명시 취소가 아니면 그대로 둔다.
  useEffect(() => window.agentClient.onManagementWindowHidden?.(() => {
    if (pollTimer.current) { clearTimeout(pollTimer.current); pollTimer.current = undefined; }
    setPending((p) => p ? { ...p, pkceCode: "", finished: p.finished ?? "창이 숨겨져 진행 확인을 멈췄어요. 세션은 서버에 남아 있어요 — 다시 시작하거나 목록을 새로고침해 주세요." } : p);
  }), []);

  async function load() {
    const requestEpoch = epoch.current;
    setLoading(true);
    setError(undefined);
    try {
      const result = await window.agentClient.listOAuthProviders(target);
      if (mounted.current && requestEpoch === epoch.current) setProviders(result);
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) setError(toErrorMessage(reason));
    } finally {
      if (mounted.current && requestEpoch === epoch.current) setLoading(false);
    }
  }

  async function start(provider: OAuthProvider) {
    if (disabled || pending) return;
    const requestEpoch = epoch.current;
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await window.agentClient.startOAuthLogin(provider.id, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      const login: PendingLogin = {
        providerId: provider.id,
        sessionId: result.sessionId,
        flow: result.flow,
        userCode: result.userCode,
        verificationUrl: result.verificationUrl,
        authUrl: result.authUrl,
        pkceCode: "",
      };
      setPending(login);
      if (result.authUrl) void window.agentClient.openExternal(result.authUrl);
      if (result.flow === "device_code") poll(requestEpoch, provider.id, result.sessionId, result.pollInterval);
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) setError(toErrorMessage(reason));
    }
  }

  function poll(requestEpoch: number, providerId: string, sessionId: string, interval?: number) {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    const delay = Math.max(1, Math.min(interval ?? 3, 15)) * 1000;
    pollTimer.current = setTimeout(() => {
      void (async () => {
        try {
          const status = await window.agentClient.pollOAuthSession(providerId, sessionId, target);
          if (!(mounted.current && requestEpoch === epoch.current)) return;
          if (status.status === "pending") { poll(requestEpoch, providerId, sessionId, interval); return; }
          const message = status.status === "approved" ? "로그인이 완료됐어요."
            : status.status === "denied" ? "로그인이 거부됐어요."
            : status.status === "expired" ? "로그인 세션이 만료됐어요. 다시 시작해 주세요."
            : status.errorMessage ?? `로그인이 '${status.status}' 상태로 끝났어요.`;
          setPending((p) => p && p.sessionId === sessionId ? { ...p, finished: message } : p);
          setNotice(`${providerId}: ${message}`);
          await load();
        } catch (reason) {
          if (!(mounted.current && requestEpoch === epoch.current)) return;
          const message = toErrorMessage(reason);
          setPending((p) => p && p.sessionId === sessionId ? { ...p, finished: message } : p);
          setError(message);
        }
      })();
    }, delay);
  }

  async function submitCode() {
    if (!pending || pending.flow !== "pkce" || !pending.pkceCode.trim() || disabled) return;
    const requestEpoch = epoch.current;
    setError(undefined);
    try {
      const result = await window.agentClient.submitOAuthCode(
        pending.providerId, pending.sessionId, pending.pkceCode.trim(), target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      if (result.ok) {
        setPending((p) => p ? { ...p, finished: "로그인이 완료됐어요." } : p);
        setNotice(`${pending.providerId}: 로그인이 완료됐어요.`);
        await load();
      } else {
        setPending((p) => p ? { ...p, pkceCode: "", finished: undefined } : p);
        setError(result.message ?? `코드가 받아들여지지 않았어요(상태: ${result.status ?? "알 수 없음"}). 다시 입력하거나 로그인을 재시작해 주세요.`);
      }
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) setError(toErrorMessage(reason));
    }
  }

  async function cancel() {
    if (!pending) return;
    const requestEpoch = epoch.current;
    const sessionId = pending.sessionId;
    if (pollTimer.current) { clearTimeout(pollTimer.current); pollTimer.current = undefined; }
    try {
      await window.agentClient.cancelOAuthSession(sessionId, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setPending(undefined);
      setNotice("로그인을 취소했어요.");
    } catch (reason) {
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      // 취소 요청 실패는 세션이 남았을 수 있음을 뜻한다 — 진행 표시는 유지하고 알린다.
      setError(`로그인 취소를 확인하지 못했어요. ${toErrorMessage(reason)}`);
    }
  }

  async function disconnect(provider: OAuthProvider) {
    if (disabled || disconnecting) return;
    const requestEpoch = epoch.current;
    setDisconnecting(provider.id);
    setConfirmingDisconnect(undefined);
    setError(undefined);
    try {
      await window.agentClient.disconnectOAuthProvider(provider.id, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setNotice(`'${provider.name}' 연결을 해제했어요.`);
      await load();
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) setError(toErrorMessage(reason));
    } finally {
      if (mounted.current && requestEpoch === epoch.current) setDisconnecting(undefined);
    }
  }

  const busy = disabled || loading;

  return <section className="accounts-panel" aria-label="계정 로그인">
    <h3>계정 로그인</h3>
    <p className="muted">
      {target.profileId ? `${target.profileId} 프로필` : "서버 기본 프로필"}의 OAuth 로그인이에요.
    </p>
    <div className="button-row">
      <button className="quiet-button" type="button" disabled={loading} onClick={() => void load()}>
        {loading ? "불러오는 중…" : "계정 목록 불러오기"}
      </button>
    </div>
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    {notice ? <p className="muted" role="status">{notice}</p> : null}
    {providers?.length === 0 ? <p className="muted" role="status">서버가 반환한 로그인 가능한 provider가 없어요.</p> : null}
    {providers && providers.length > 0 ? <ul className="account-list">
      {providers.map((p) => <li key={p.id} className="account-row">
        <div className="credential-head">
          <span className="provider-row-name">{p.name}</span>
          <span className="muted">
            {p.status.loggedIn
              ? `로그인됨${p.status.sourceLabel ? ` · ${p.status.sourceLabel}` : ""}${p.status.tokenPreview ? ` · …${p.status.tokenPreview}` : ""}${p.status.expiresAt ? ` · 만료 ${p.status.expiresAt}` : ""}`
              : "로그인 안 됨"}
            {" · "}{p.flow === "device_code" ? "기기 코드" : p.flow === "pkce" ? "브라우저 인증" : "외부 CLI"}
          </span>
        </div>
        {p.docsUrl ? <button className="link-button" type="button"
          onClick={() => void window.agentClient.openExternal(p.docsUrl!)}>안내 문서</button> : null}
        {pending?.providerId === p.id ? <div className="oauth-pending" role="status">
          {pending.finished ? <p>{pending.finished}</p> : <>
            {pending.flow === "device_code" ? <>
              {pending.userCode ? <p>인증 코드: <code className="oauth-code">{pending.userCode}</code></p> : null}
              {pending.verificationUrl ? <button className="quiet-button" type="button"
                onClick={() => void window.agentClient.openExternal(pending.verificationUrl!)}>
                인증 페이지 열기
              </button> : null}
              <p className="muted">인증 페이지에서 코드를 입력하면 여기서 완료를 확인해요.</p>
            </> : null}
            {pending.flow === "pkce" ? <>
              <p className="muted">브라우저에서 로그인한 뒤 표시되는 코드를 붙여 넣어 주세요.</p>
              <div className="credential-input-row">
                <input type="text" aria-label="인증 코드" placeholder="code#state"
                  value={pending.pkceCode} disabled={disabled}
                  onChange={(event) => setPending((prev) => prev ? { ...prev, pkceCode: event.target.value } : prev)} />
                <button className="primary-button" type="button"
                  disabled={disabled || !pending.pkceCode.trim()}
                  onClick={() => void submitCode()}>
                  코드 제출
                </button>
              </div>
              {pending.authUrl ? <button className="link-button" type="button"
                onClick={() => void window.agentClient.openExternal(pending.authUrl!)}>로그인 페이지 다시 열기</button> : null}
            </> : null}
          </>}
          {!pending.finished ? <button className="quiet-button" type="button"
            onClick={() => void cancel()}>
            로그인 취소
          </button> : <button className="quiet-button" type="button"
            onClick={() => setPending(undefined)}>
            닫기
          </button>}
        </div> : null}
        <div className="button-row">
          {p.flow === "external"
            ? <span className="muted">앱에서 시작할 수 없어요 — <code>{p.cliCommand ?? "provider CLI"}</code>를 직접 실행해 로그인해 주세요.</span>
            : <button className="quiet-button" type="button" disabled={busy || pending !== undefined}
              onClick={() => void start(p)}>
              {p.status.loggedIn ? "다시 로그인" : "로그인"}
            </button>}
          {p.status.loggedIn ? (p.disconnectable
            ? (confirmingDisconnect === p.id ? <>
              <button className="quiet-button danger" type="button" disabled={disconnecting === p.id}
                onClick={() => void disconnect(p)}>
                {disconnecting === p.id ? "해제 중…" : "해제 확인"}
              </button>
              <button className="quiet-button" type="button" disabled={disconnecting === p.id}
                onClick={() => setConfirmingDisconnect(undefined)}>
                취소
              </button>
            </> : <button className="quiet-button" type="button" disabled={busy || disconnecting !== undefined}
              onClick={() => setConfirmingDisconnect(p.id)}>
              연결 해제
            </button>)
            : <span className="muted">{p.disconnectHint ?? "자동 해제를 지원하지 않아요."}{p.disconnectCommand ? <> — <code>{p.disconnectCommand}</code></> : null}</span>)
            : null}
        </div>
      </li>)}
    </ul> : null}
  </section>;
}
