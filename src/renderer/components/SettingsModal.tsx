import { useEffect, useState } from "react";
import type { ConnectionDraft, StoredSettings } from "../../shared/protocol";
import { toErrorMessage } from "../lib/format";
import { getTheme, storeTheme, type Theme } from "../theme";

export function SettingsModal({
  settings,
  onClose,
  onSaved,
}: {
  settings: StoredSettings;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [theme, setTheme] = useState<Theme>(() => getTheme());

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const connection: ConnectionDraft = {
        baseUrl: String(form.get("baseUrl") ?? ""),
        mode: String(form.get("mode") ?? "local-attach") as "local-attach" | "remote",
        routing: String(form.get("routing") ?? "follow-active") as "follow-active" | "pinned",
        profileId: String(form.get("profileId") ?? "").trim() || undefined,
      };
      await window.agentClient.saveConnection(
        connection,
        String(form.get("apiKey") ?? "").trim() || undefined,
      );
      await onSaved();
    } catch (reason) {
      console.error(toErrorMessage(reason));
    }
  }

  return (
    <div className="settings-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <form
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
          <input name="baseUrl" defaultValue={settings.connection.baseUrl} spellCheck={false} autoFocus />
        </label>
        <label>
          연결 모드
          <select name="mode" defaultValue={settings.connection.mode}>
            <option value="local-attach">Local attach</option>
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
        <label>
          API key <span className="muted">(비워두면 기존 값 유지)</span>
          <input name="apiKey" type="password" placeholder="Bearer key" autoComplete="off" />
        </label>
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
        <div className="button-row settings-foot">
          <button className="primary-button" type="submit">
            저장하고 연결
          </button>
          <button className="quiet-button" type="button" onClick={onClose}>
            취소
          </button>
        </div>
      </form>
    </div>
  );
}
