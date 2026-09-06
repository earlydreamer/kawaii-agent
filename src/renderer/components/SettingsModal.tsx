import { useEffect, useRef, useState } from "react";
import type { ConnectionDraft, ConnectionSummary, StoredSettings } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";
import { encodeModelChoice } from "../../shared/model-options";
import { useCapabilities } from "../state/useCapabilities";
import { getTheme, storeTheme, type Theme } from "../theme";
import { CapabilityGate } from "./CapabilityGate";

export function SettingsModal({
  settings,
  connection,
  onClose,
  onSaved,
}: {
  settings: StoredSettings;
  connection?: ConnectionSummary;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [theme, setTheme] = useState<Theme>(() => getTheme());
  const [mode, setMode] = useState<ConnectionDraft["mode"]>(settings.connection.mode);
  const [closeBehavior, setCloseBehavior] = useState(settings.closeBehavior);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const { isEnabled } = useCapabilities(connection ?? { state: "disconnected" });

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
      const modelSectionVisible = isEnabled("model_options");
      const lockVisible = modelSectionVisible && isEnabled("session_model_lock");
      const connection: ConnectionDraft = {
        baseUrl: String(form.get("baseUrl") ?? ""),
        mode,
        routing: String(form.get("routing") ?? "follow-active") as "follow-active" | "pinned",
        profileId: String(form.get("profileId") ?? "").trim() || undefined,
        runModel: modelSectionVisible ? String(form.get("runModel") ?? "") : undefined,
        lockCurrentSessionModel: lockVisible ? form.get("lockSession") === "on" : undefined,
        closeBehavior,
      };
      await window.agentClient.saveConnection(
        connection,
        mode === "remote"
          ? String(form.get("apiKey") ?? "").trim() || undefined
          : undefined,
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
          <p>Hermes API 연결 대상과 방식을 정해요.</p>
        </header>
        <label>
          Hermes 주소
          <input name="baseUrl" defaultValue={settings.connection.baseUrl} spellCheck={false} />
        </label>
        <label>
          연결 모드
          <select
            name="mode"
            value={mode}
            onChange={(event) => setMode(event.target.value as ConnectionDraft["mode"])}
          >
            <option value="local-attach">Local attach (Hermes profile)</option>
            <option value="remote">Remote</option>
          </select>
        </label>
        <label>
          프로필 연결 방식
          <select name="routing" defaultValue={settings.connection.routing}>
            <option value="follow-active">활성 프로필 따라가기</option>
            <option value="pinned">프로필 고정</option>
          </select>
        </label>
        <label>
          고정 profile ID <span className="muted">(고정 모드에서만 사용)</span>
          <input
            name="profileId"
            defaultValue={settings.connection.profileId ?? ""}
            placeholder="charlotte"
            spellCheck={false}
          />
        </label>
        {mode === "local-attach" ? (
          <p className="muted" role="status">
            로컬 연결은 선택된 Hermes profile의 <code>API_SERVER_KEY</code>를 사용해요.
            이 화면에는 key를 저장하지 않아요.
          </p>
        ) : (
          <label>
            API key <span className="muted">(비워두면 기존 값 유지)</span>
            <input name="apiKey" type="password" placeholder="Bearer key" autoComplete="off" />
          </label>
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
        <CapabilityGate enabled={isEnabled("model_options")}>
          <section className="model-options" role="region" aria-label="모델 목록">
            <label>
              실행 모델
              <select
                name="runModel"
                defaultValue={
                  settings.preferredRunModel && settings.preferredRunProvider
                    ? encodeModelChoice({
                      id: settings.preferredRunModel,
                      provider: settings.preferredRunProvider,
                    })
                    : settings.preferredRunModel ?? ""
                }
              >
                <option value="">서버 기본값</option>
                {(connection?.modelOptions?.models ?? []).map((model) => (
                  <option key={`${model.provider}:${model.id}`} value={encodeModelChoice(model)}>
                    {model.id} ({model.provider})
                  </option>
                ))}
              </select>
            </label>
            {connection?.modelOptions?.models.length ? null : (
              <p className="muted">표시할 모델 후보가 없어요.</p>
            )}
            <CapabilityGate enabled={isEnabled("session_model_lock")}>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  name="lockSession"
                  defaultChecked={Boolean(settings.lockCurrentSessionModel)}
                />
                현재 세션에 모델 고정
              </label>
            </CapabilityGate>
          </section>
        </CapabilityGate>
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
