import { useMemo, useState } from "react";
import type { ConnectionDraft, ConnectionSummary, StoredSettings } from "../../shared/protocol";
import type { ChatMessage } from "../types";
import { toErrorMessage } from "../lib/format";
import { Avatar } from "../components/Avatar";

export function CharacterSurface({
  messages,
  activities,
  connection,
  activeRunId,
  characterState,
  settings,
  error,
  onSend,
  onStop,
}: {
  messages: ChatMessage[];
  activities: number;
  connection: ConnectionSummary;
  activeRunId?: string;
  characterState: string;
  settings?: StoredSettings;
  error?: string;
  onSend: (text: string) => Promise<void>;
  onStop: () => void;
}) {
  const [showSettings, setShowSettings] = useState(false);
  const [input, setInput] = useState("");
  const [localError, setLocalError] = useState<string>();

  const title = useMemo(() => {
    const profile = connection.profileId ? ` · ${connection.profileId}` : "";
    if (connection.state === "connected") {
      const model =
        connection.model && connection.model !== connection.profileId
          ? ` · ${connection.model}`
          : "";
      return `Hermes${profile}${model || " 연결됨"}`;
    }
    if (connection.state === "connecting" || connection.state === "reconnecting") {
      return `Hermes${profile} 연결 중…`;
    }
    return `Hermes${profile} 연결 필요`;
  }, [connection]);

  async function submitMessage(event: React.FormEvent) {
    event.preventDefault();
    if (!input.trim() || activeRunId) return;
    const value = input;
    setInput("");
    setLocalError(undefined);
    try {
      await onSend(value);
    } catch (reason) {
      setLocalError(toErrorMessage(reason));
    }
  }

  async function saveConnection(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings) return;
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
      setShowSettings(false);
      await window.agentClient.connect();
    } catch (reason) {
      setLocalError(toErrorMessage(reason));
    }
  }

  const banner = error ?? localError;

  return (
    <main className="character-surface">
      <header className="surface-header drag-region">
        <div>
          <p className="eyebrow">AGENT SURFACE</p>
          <h1>{title}</h1>
        </div>
        <div className="header-actions no-drag">
          <button
            className="icon-button"
            onClick={() => setShowSettings((value) => !value)}
            aria-label="설정"
          >
            ⚙
          </button>
          <button
            className="icon-button close-button"
            onClick={() => void window.agentClient.closeCurrentWindow()}
            aria-label="창 닫기"
          >
            ×
          </button>
        </div>
      </header>

      <Avatar state={characterState} />

      <p className="profile-line">
        {connection.profileId
          ? `활성 프로필: ${connection.profileId} · ${connection.baseUrl ?? "주소 확인 중"}`
          : "활성 Hermes 프로필 확인 중"}
      </p>

      {showSettings && settings ? (
        <form className="settings-card" onSubmit={saveConnection}>
          <label>
            Hermes 주소
            <input name="baseUrl" defaultValue={settings.connection.baseUrl} spellCheck={false} />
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
          <div className="button-row">
            <button className="primary-button" type="submit">
              저장하고 연결
            </button>
            <button className="quiet-button" type="button" onClick={() => setShowSettings(false)}>
              닫기
            </button>
          </div>
        </form>
      ) : null}

      <section className="conversation-panel" aria-label="대화">
        {messages.length === 0 ? (
          <p className="empty-state">연결되면 여기서 에이전트와 대화할 수 있어.</p>
        ) : (
          messages.slice(-20).map((message) => (
            <article className={`message message-${message.role}`} key={message.id}>
              <span className="message-role">
                {message.role === "user" ? "나" : message.role === "assistant" ? "Hermes" : "상태"}
              </span>
              <p>{message.text}</p>
            </article>
          ))
        )}
      </section>

      {banner ? (
        <div className="error-banner" role="alert">
          {banner}
        </div>
      ) : null}

      <footer className="composer-footer">
        <button
          className="activity-button"
          onClick={() => void window.agentClient.openActivityWindow()}
        >
          활동 <span>{activities}</span>
        </button>
        <form className="composer" onSubmit={submitMessage}>
          <input
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder={activeRunId ? "작업 중…" : "메시지를 입력해줘"}
            disabled={Boolean(activeRunId)}
          />
          {activeRunId ? (
            <button className="stop-button" type="button" onClick={onStop}>
              중단
            </button>
          ) : (
            <button className="send-button" type="submit" disabled={!input.trim()}>
              보내기
            </button>
          )}
        </form>
      </footer>
    </main>
  );
}
