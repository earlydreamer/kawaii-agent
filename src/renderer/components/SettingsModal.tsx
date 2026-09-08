import { useEffect, useRef, useState } from "react";
import type { ConnectionDraft, ConnectionSummary, StoredSettings } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";
import { ModelSelector } from "./ModelSelector";
import { ProfilePicker } from "./ProfilePicker";
import { ToolsetsPanel } from "./ToolsetsPanel";
import { ProfileSkillsPanel } from "./ProfileSkillsPanel";
import { McpServersPanel } from "./McpServersPanel";
import { getTheme, storeTheme, type Theme } from "../theme";
import { CapabilityGate } from "./CapabilityGate";

export function SettingsModal({
  settings,
  connection,
  busy = false,
  onClose,
  onSaved,
}: {
  settings: StoredSettings;
  connection?: ConnectionSummary;
  busy?: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [theme, setTheme] = useState<Theme>(() => getTheme());
  const [mode, setMode] = useState<ConnectionDraft["mode"]>(settings.connection.mode);
  const [closeBehavior, setCloseBehavior] = useState(settings.closeBehavior);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const unconfirmedRemote = settings.connection.mode === "remote" && settings.connection.transport !== "gateway";
  const [baseUrl, setBaseUrl] = useState(unconfirmedRemote ? "" : settings.connection.baseUrl);
  const [routing, setRouting] = useState(settings.connection.routing);
  const [profileId, setProfileId] = useState(settings.connection.profileId ?? "");
  const sameServer = connection?.state === "connected" && mode === settings.connection.mode
    && (mode === "local-attach" || baseUrl.trim().replace(/\/+$/, "") === connection.baseUrl?.replace(/\/+$/, ""));
  const sameProfile = sameServer && (routing === "pinned"
    ? profileId.trim() === (connection?.profileId ?? "") : routing === settings.connection.routing);

  useEffect(() => {
    const opener = document.activeElement;
    formRef.current?.querySelector<HTMLInputElement>('input[name="baseUrl"]')?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      const form = formRef.current;
      if (event.key !== "Tab" || !form) return;
      const controls = form.querySelectorAll<HTMLElement>(
        "input:not(:disabled), select:not(:disabled), button:not(:disabled)",
      );
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!first || !last) return;
      const boundary = event.shiftKey ? first : last;
      if (document.activeElement === boundary || !form.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaving) return;
    setIsSaving(true);
    setSaveError(null);
    const form = new FormData(event.currentTarget);
    try {
      const connection: ConnectionDraft = {
        baseUrl: String(form.get("baseUrl") ?? ""),
        mode,
        routing: String(form.get("routing") ?? "follow-active") as "follow-active" | "pinned",
        profileId: String(form.get("profileId") ?? "").trim() || undefined,
        closeBehavior,
      };
      await window.agentClient.saveConnection(
        connection,
        undefined,
      );
    } catch (reason) {
      setSaveError(toErrorMessage(reason));
      setIsSaving(false);
      return;
    }

    try {
      await onSaved();
    } catch (reason) {
      console.error(toErrorMessage(reason));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="settings-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <form
        ref={formRef}
        className="settings-card"
        onSubmit={save}
        role="dialog"
        aria-modal="true"
        aria-label="연결 설정"
      >
        <header className="settings-head">
          <h2>연결 설정</h2>
          <p>Hermes 연결 대상과 방식을 정해요.</p>
        </header>
        <label>
          Hermes 주소
          <input name="baseUrl" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} required={mode === "remote"} spellCheck={false} />
        </label>
        {unconfirmedRemote ? <p className="muted" role="status">
          이전 원격 주소: {settings.connection.baseUrl}. Gateway 주소를 확인해서 입력해줘. 기존 API key는 사용하지 않고 연결할 때 서버 로그인으로 인증해.
        </p> : null}
        <label>
          연결 모드
          <select
            name="mode"
            value={mode}
            onChange={(event) => setMode(event.target.value as ConnectionDraft["mode"])}
          >
            <option value="local-attach">로컬 Hermes 프로필</option>
            <option value="remote">Remote</option>
          </select>
        </label>
        <label>
          프로필 연결 방식
          <select name="routing" value={routing} onChange={(event) => setRouting(event.target.value as "follow-active" | "pinned")}>
            <option value="follow-active">활성 프로필 따라가기</option>
            <option value="pinned">프로필 고정</option>
          </select>
        </label>
        <label>
          고정 profile ID <span className="muted">(고정 모드에서만 사용)</span>
          <input
            name="profileId"
            value={profileId}
            onChange={(event) => setProfileId(event.target.value)}
            placeholder="charlotte"
            spellCheck={false}
          />
        </label>
        {sameServer && connection ? <ProfilePicker key={JSON.stringify([connection.baseUrl, connection.profileId])}
          target={connection} value={profileId} disabled={busy || isSaving}
          onSelect={(name) => { setProfileId(name); setRouting("pinned"); }} />
          : <p className="muted">서버에 연결하면 프로필 목록을 불러올 수 있어. profile ID를 직접 입력할 수도 있어.</p>}
        {mode === "local-attach" ? (
          <p className="muted" role="status">
            선택된 Hermes profile로 앱 전용 서버를 자동 시작해요.
            로컬 연결에는 위 주소와 기존 API key를 사용하지 않아요.
          </p>
        ) : (
          <p className="muted" role="status">
            실행 중인 Hermes 서버 주소를 입력해요. 인증이 필요하면 연결할 때 서버 로그인 창이 열려요.
            기존 API 서버 주소와 API key는 Gateway 로그인에 사용할 수 없어요.
          </p>
        )}
        <label>
          화면 모드
          <select
            value={theme}
            onChange={(event) => {
              const next = event.target.value as Theme;
              setTheme(next);
              storeTheme(next);
            }}
          >
            <option value="light">라이트</option>
            <option value="dark">다크</option>
          </select>
        </label>
        <label>
          창 닫기
          <select
            name="closeBehavior"
            value={closeBehavior}
            onChange={(event) => setCloseBehavior(event.target.value === "quit" ? "quit" : "tray")}
          >
            <option value="tray">트레이에서 계속 실행</option>
            <option value="quit">앱 완전 종료</option>
          </select>
        </label>
        <p className="muted">
          {closeBehavior === "tray"
            ? "확인 없이 창만 숨겨요. 실행 중인 작업은 트레이에서 계속 확인할 수 있어요."
            : "앱과 모든 창을 완전히 종료해요. 실행 중인 작업이 있으면 종료 전에 확인해요."}
        </p>
        <CapabilityGate enabled={connection?.capabilities?.features?.model_options === true}>
          <section className="model-options" role="region" aria-label="모델 목록">
            <ModelSelector connection={connection!} busy={busy} />
            <p className="muted">모델 선택은 현재 세션에 바로 적용돼요. 새 세션은 서버 기본값을 사용해요.</p>
          </section>
        </CapabilityGate>
        {sameProfile && connection ? <ToolsetsPanel key={JSON.stringify(["toolsets", connection.baseUrl, connection.profileId])}
          target={connection} disabled={busy || isSaving} />
          : <p className="muted">도구 구성은 선택한 서버와 프로필에 연결한 뒤 조회할 수 있어.</p>}
        {sameProfile && connection ? <ProfileSkillsPanel key={JSON.stringify(["profile-skills", connection.baseUrl, connection.profileId])}
          target={connection} disabled={busy || isSaving} />
          : <p className="muted">스킬 설정은 선택한 서버와 프로필에 연결한 뒤 조회할 수 있어.</p>}
        {sameProfile && connection ? <McpServersPanel key={JSON.stringify(["mcp-servers", connection.baseUrl, connection.profileId])}
          target={connection} disabled={busy || isSaving} />
          : <p className="muted">MCP 서버는 선택한 서버와 프로필에 연결한 뒤 조회할 수 있어.</p>}
        {saveError !== null ? (
          <p className="error-banner" role="alert">
            설정 저장을 완료하지 못했어요. {saveError}
          </p>
        ) : null}
        <div className="button-row settings-foot">
          <button className="primary-button" type="submit" disabled={isSaving}>
            {isSaving ? "처리 중…" : "저장하고 연결"}
          </button>
          <button className="quiet-button" type="button" onClick={onClose}>
            취소
          </button>
        </div>
      </form>
    </div>
  );
}
