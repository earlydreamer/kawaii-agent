import { useEffect, useMemo, useRef, useState } from "react";
import type { ConnectionSummary, EnvVarRow } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";

type RowState = {
  draft: string;
  saving?: boolean;
  validating?: boolean;
  deleting?: boolean;
  confirmingDelete?: boolean;
  /** reveal 결과 — 화면 표시 전용. state에 두지만 타이머로 지우고 다른 곳에 기록하지 않는다. */
  revealed?: string;
  revealFor?: number;
  message?: string;
  messageKind?: "error" | "warn" | "ok";
};

const REVEAL_TTL_MS = 30_000;

/**
 * 인증 · 환경 키 표면 — `GET /api/env`의 공개 메타만 보여주고, 값 저장·삭제·조회는
 * 명시적 사용자 동작으로만 서버에 보낸다. Messaging 플랫폼 소유 키(channel_managed)는
 * 서버가 전용 카드에 두라고 표시한 것이므로 여기서 숨긴다.
 */
export function CredentialsPanel({ target, disabled }: {
  target: Pick<ConnectionSummary, "baseUrl" | "profileId">;
  disabled: boolean;
}) {
  const [rows, setRows] = useState<EnvVarRow[]>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [rowState, setRowState] = useState<Record<string, RowState>>({});
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customKey, setCustomKey] = useState("");
  const [customValue, setCustomValue] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const mounted = useRef(true);
  const epoch = useRef(0);
  const revealTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const hasRevealed = Object.values(rowState).some((s) => s.revealed !== undefined);

  useEffect(() => {
    if (!hasRevealed) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasRevealed]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const t of Object.values(revealTimers.current)) clearTimeout(t);
    };
  }, []);

  // 대상이 바뀌면 전부 초기화 — 이전 프로필의 reveal·draft가 새 대상에 새어 나가지 않게 한다.
  useEffect(() => {
    ++epoch.current;
    for (const t of Object.values(revealTimers.current)) clearTimeout(t);
    revealTimers.current = {};
    setRows(undefined);
    setError(undefined);
    setNotice(undefined);
    setLoading(false);
    setRowState({});
    setCustomKey("");
    setCustomValue("");
    setShowAdvanced(false);
    void load();
  }, [target.baseUrl, target.profileId]);

  // 관리 창이 숨겨지면 평문·입력 draft를 지운다. 서버 세션은 건드리지 않는다.
  useEffect(() => window.agentClient.onManagementWindowHidden?.(() => {
    for (const t of Object.values(revealTimers.current)) clearTimeout(t);
    revealTimers.current = {};
    setRowState((prev) => {
      const next: Record<string, RowState> = {};
      for (const [k, s] of Object.entries(prev)) {
        next[k] = { draft: s.draft, confirmingDelete: s.confirmingDelete };
      }
      return next;
    });
    setCustomValue("");
  }), []);

  const setRow = (key: string, patch: Partial<RowState>) =>
    setRowState((prev) => ({ ...prev, [key]: { ...prev[key], ...patch, draft: patch.draft ?? prev[key]?.draft ?? "" } }));

  async function load() {
    const requestEpoch = epoch.current;
    setLoading(true);
    setError(undefined);
    try {
      const result = await window.agentClient.getEnvVars(target);
      if (mounted.current && requestEpoch === epoch.current) setRows(result);
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) setError(toErrorMessage(reason));
    } finally {
      if (mounted.current && requestEpoch === epoch.current) setLoading(false);
    }
  }

  async function save(key: string, value: string): Promise<boolean> {
    if (disabled || !value.trim()) return false;
    const requestEpoch = epoch.current;
    setRow(key, { saving: true, message: undefined });
    let actionError: string | undefined;
    try {
      await window.agentClient.setEnvVar(key, value, target);
    } catch (reason) {
      actionError = toErrorMessage(reason);
    }
    if (!(mounted.current && requestEpoch === epoch.current)) return false;
    // 성공·실패와 무관하게 서버 정본을 다시 조회한다 — 저장 실패 후 낙관 상태를 남기지 않는다.
    const result = await window.agentClient.getEnvVars(target).catch(() => undefined);
    if (!(mounted.current && requestEpoch === epoch.current)) return false;
    if (result) setRows(result);
    if (actionError) {
      // draft는 유지 — 사용자가 고쳐서 다시 저장할 수 있다.
      setRow(key, { saving: false, message: actionError, messageKind: "error" });
      return false;
    }
    setRow(key, { saving: false, draft: "", message: "저장했어요.", messageKind: "ok" });
    setNotice(`'${key}'를 저장하고 서버 상태를 다시 확인했어요.`);
    return true;
  }

  async function validate(key: string, value: string, apiKey?: string) {
    if (disabled || !value.trim()) return;
    const requestEpoch = epoch.current;
    setRow(key, { validating: true, message: undefined });
    try {
      const result = await window.agentClient.validateProviderCredential(key, value, apiKey, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      if (result.ok && result.reachable) {
        setRow(key, { validating: false, message: `키를 확인했어요.${result.models?.length ? ` 모델 ${result.models.length}개를 찾았어요.` : ""}`, messageKind: "ok" });
      } else if (result.ok && !result.reachable) {
        setRow(key, { validating: false, message: "이 키는 서버가 검증할 방법이 없어요. 저장은 가능해요.", messageKind: "warn" });
      } else if (!result.reachable) {
        setRow(key, { validating: false, message: `${result.message || "provider에 닿지 못했어요."} 저장은 가능하지만 확인되지 않은 상태예요.`, messageKind: "warn" });
      } else {
        setRow(key, { validating: false, message: result.message || "키가 거부됐어요. 저장 전에 다시 확인해 주세요.", messageKind: "error" });
      }
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) {
        setRow(key, { validating: false, message: toErrorMessage(reason), messageKind: "error" });
      }
    }
  }

  async function reveal(key: string) {
    if (disabled) return;
    const requestEpoch = epoch.current;
    setRow(key, { message: undefined });
    try {
      const result = await window.agentClient.revealEnvVar(key, target);
      if (!(mounted.current && requestEpoch === epoch.current)) return;
      setRow(key, { revealed: result.value, revealFor: Date.now() + REVEAL_TTL_MS });
      if (revealTimers.current[key]) clearTimeout(revealTimers.current[key]);
      revealTimers.current[key] = setTimeout(() => {
        if (mounted.current) setRow(key, { revealed: undefined, revealFor: undefined });
        delete revealTimers.current[key];
      }, REVEAL_TTL_MS);
    } catch (reason) {
      if (mounted.current && requestEpoch === epoch.current) {
        setRow(key, { message: toErrorMessage(reason), messageKind: "error" });
      }
    }
  }

  async function remove(key: string) {
    if (disabled) return;
    const requestEpoch = epoch.current;
    setRow(key, { deleting: true, confirmingDelete: false, message: undefined });
    let actionError: string | undefined;
    try {
      await window.agentClient.deleteEnvVar(key, target);
    } catch (reason) {
      actionError = toErrorMessage(reason);
    }
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    const result = await window.agentClient.getEnvVars(target).catch(() => undefined);
    if (!(mounted.current && requestEpoch === epoch.current)) return;
    if (result) setRows(result);
    if (actionError) {
      setRow(key, { deleting: false, message: actionError, messageKind: "error" });
    } else {
      setRow(key, { deleting: false, message: "삭제했어요. OAuth 로그인 자격은 그대로예요.", messageKind: "ok" });
      setNotice(`'${key}'를 모든 저장소에서 삭제했어요.`);
    }
  }

  async function saveCustom() {
    const key = customKey.trim();
    if (!key || !customValue.trim()) return;
    if (await save(key, customValue)) {
      setCustomKey("");
      setCustomValue("");
    }
  }

  const visible = useMemo(() => (rows ?? []).filter((r) => !r.channelManaged
    && (showAdvanced || !r.advanced || r.isSet || r.custom)), [rows, showAdvanced]);
  const groups = useMemo(() => {
    const map = new Map<string, EnvVarRow[]>();
    for (const r of visible) {
      const label = r.providerLabel || (r.category === "custom" ? "사용자 지정 키" : r.category || "기타");
      const list = map.get(label) ?? [];
      list.push(r);
      map.set(label, list);
    }
    return [...map.entries()];
  }, [visible]);

  const busy = disabled || loading;

  return <section className="credentials-panel" aria-label="인증 · 환경 키">
    <h3>인증 · 환경 키</h3>
    <p className="muted">
      {target.profileId ? `${target.profileId} 프로필` : "서버 기본 프로필"}의 자격증명이에요.
      원문 보기는 명시할 때만 실행돼요.
    </p>
    <div className="button-row">
      <button className="quiet-button" type="button" disabled={loading} onClick={() => void load()}>
        {loading ? "불러오는 중…" : "키 목록 불러오기"}
      </button>
      {rows ? <button className="quiet-button" type="button" disabled={busy}
        onClick={() => setShowAdvanced((v) => !v)}>
        {showAdvanced ? "고급 키 숨기기" : "고급 키도 보기"}
      </button> : null}
    </div>
    {error ? <p className="error-banner" role="alert">{error}</p> : null}
    {notice ? <p className="muted" role="status">{notice}</p> : null}
    {groups.map(([label, list]) => <div key={label} className="credential-group">
      <h4>{label}</h4>
      <ul className="credential-list">
        {list.map((r) => {
          const s = rowState[r.key] ?? { draft: "" };
          return <li key={r.key} className="credential-row">
            <div className="credential-head">
              <code>{r.key}</code>
              <span className="muted">
                {r.isSet ? `저장됨${r.redactedValue ? ` · ${r.redactedValue}` : ""}` : "미설정"}
                {r.advanced ? " · 고급" : ""}{r.custom ? " · 사용자 지정" : ""}
              </span>
            </div>
            {r.description ? <p className="muted">
              {r.description}
              {r.url ? <> — <button className="link-button" type="button"
                onClick={() => void window.agentClient.openExternal(r.url!)}>발급 페이지</button></> : null}
            </p> : null}
            {r.tools.length > 0 ? <p className="muted">사용 도구: {r.tools.join(", ")}</p> : null}
            <div className="credential-input-row">
              <input type="password" autoComplete="off" aria-label={`${r.key} 값`}
                placeholder={r.isSet ? "새 값으로 교체" : "값 입력"}
                value={s.draft} disabled={busy || s.saving || s.validating}
                onChange={(event) => setRow(r.key, { draft: event.target.value })} />
              <button className="quiet-button" type="button"
                disabled={busy || s.saving || s.validating || !s.draft.trim()}
                onClick={() => void validate(r.key, s.draft)}>
                {s.validating ? "검증 중…" : "검증"}
              </button>
              <button className="quiet-button" type="button"
                disabled={busy || s.saving || s.validating || !s.draft.trim()}
                onClick={() => void save(r.key, s.draft)}>
                {s.saving ? "저장 중…" : "저장"}
              </button>
              {r.isSet ? <>
                <button className="quiet-button" type="button" disabled={busy || s.saving}
                  onClick={() => void reveal(r.key)}>
                  잠깐 보기
                </button>
                {s.confirmingDelete ? <>
                  <button className="quiet-button danger" type="button" disabled={busy || s.deleting}
                    onClick={() => void remove(r.key)}>
                    {s.deleting ? "삭제 중…" : "삭제 확인"}
                  </button>
                  <button className="quiet-button" type="button" disabled={s.deleting}
                    onClick={() => setRow(r.key, { confirmingDelete: false })}>
                    취소
                  </button>
                </> : <button className="quiet-button" type="button" disabled={busy || s.saving}
                  onClick={() => setRow(r.key, { confirmingDelete: true })}>
                  삭제
                </button>}
              </> : null}
            </div>
            {s.revealed !== undefined ? <p className="credential-revealed" role="status">
              <code>{s.revealed}</code>
              <span className="muted"> · {Math.max(0, Math.ceil(((s.revealFor ?? 0) - now) / 1000))}초 뒤 숨김</span>
            </p> : null}
            {s.message ? <p className={s.messageKind === "error" ? "error-banner" : "muted"} role={s.messageKind === "error" ? "alert" : "status"}>
              {s.message}
            </p> : null}
          </li>;
        })}
      </ul>
    </div>)}
    {rows ? <div className="credential-group">
      <h4>키 직접 추가</h4>
      <p className="muted">카탈로그에 없는 환경 키도 저장할 수 있어요. 저장하면 ‘사용자 지정 키’에 나타나요.</p>
      <div className="credential-input-row">
        <input type="text" aria-label="새 키 이름" placeholder="SOME_API_KEY"
          value={customKey} disabled={busy}
          onChange={(event) => setCustomKey(event.target.value)} />
        <input type="password" autoComplete="off" aria-label="새 키 값" placeholder="값"
          value={customValue} disabled={busy}
          onChange={(event) => setCustomValue(event.target.value)} />
        <button className="primary-button" type="button"
          disabled={busy || !customKey.trim() || !customValue.trim()}
          onClick={() => void saveCustom()}>
          추가
        </button>
      </div>
    </div> : null}
  </section>;
}
