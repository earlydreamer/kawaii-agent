import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary, HermesSkill, StoredSettings } from "../../shared/protocol";
import type { ChatMessage } from "../types";
import { characterStateLabel, profileDisplayName, toErrorMessage } from "../lib/format";
import { Avatar } from "../components/Avatar";
import { ContextUsageMeter } from "../components/ContextUsageMeter";
import { SessionPill } from "../components/SessionPill";
import { SettingsModal } from "../components/SettingsModal";
import { CapabilityGate } from "../components/CapabilityGate";
import { useCapabilities } from "../state/useCapabilities";
import { shouldSubmitComposerKey } from "../lib/composer";

export function CharacterSurface({
  messages,
  activities,
  connection,
  activeRunId,
  characterState,
  settings,
  error,
  historyHasMore,
  historyLoading,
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
  historyHasMore?: boolean;
  historyLoading?: boolean;
  onSend: (text: string) => Promise<void>;
  onStop: () => void;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [input, setInput] = useState("");
  const [localError, setLocalError] = useState<string>();
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [skills, setSkills] = useState<HermesSkill[]>([]);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsError, setSkillsError] = useState<string>();
  const conversationRef = useRef<HTMLElement>(null);
  const restoreFromBottomRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const panel = conversationRef.current;
    if (!panel) {
      return;
    }
    if (restoreFromBottomRef.current !== undefined) {
      panel.scrollTop = panel.scrollHeight - restoreFromBottomRef.current;
      restoreFromBottomRef.current = undefined;
      return;
    }
    panel.scrollTop = panel.scrollHeight;
  }, [messages]);

  const connected = connection.state === "connected";
  const { isEnabled } = useCapabilities(connection);
  const connecting = connection.state === "connecting" || connection.state === "reconnecting";
  const companionName = profileDisplayName(connection.profileId, connection.model);

  const connectionMeta = connected
    ? `${companionName} · ${connection.baseUrl ?? "주소 확인 중"}`
    : connecting
      ? `${companionName}에 연결 중…`
      : connection.profileId
        ? `${companionName} · 연결 필요`
        : `${companionName} 연결 필요`;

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

  const banner = error ?? localError;

  async function toggleSkills() {
    if (skillsOpen) {
      setSkillsOpen(false);
      return;
    }
    setSkillsOpen(true);
    if (skills.length > 0 || skillsLoading) return;
    setSkillsLoading(true);
    setSkillsError(undefined);
    try {
      setSkills(await window.agentClient.getSkills());
    } catch (reason) {
      setSkillsError(toErrorMessage(reason));
    } finally {
      setSkillsLoading(false);
    }
  }

  return (
    <main className="character-surface">
      <header className="surface-header drag-region">
        <div className="surface-brand">
          <p className="eyebrow" aria-hidden="true">AGENT SURFACE</p>
          <h1 className="surface-title">{companionName}</h1>
        </div>
        <SessionPill connection={connection} />
        <div className="header-actions no-drag">
          <button
            className="icon-button"
            onClick={() => void window.agentClient.createSession()}
            aria-label="새 세션"
            disabled={connection.state !== "connected"}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
          <button className="icon-button" onClick={() => setSettingsOpen(true)} aria-label="설정">
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M2 4.5h12M2 8h12M2 11.5h12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              <circle cx="11" cy="4.5" r="1.9" fill="currentColor" />
              <circle cx="6.5" cy="8" r="1.9" fill="currentColor" />
              <circle cx="12.5" cy="11.5" r="1.9" fill="currentColor" />
            </svg>
          </button>
          <button
            className="icon-button close-button"
            onClick={() => void window.agentClient.closeCurrentWindow()}
            aria-label="창 닫기"
          >
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>

      <section className="hero" aria-label="캐릭터">
        <Avatar state={characterState} />
        <div className="hero-meta">
          <span className={`state-pill state-${characterState}`} role="status">
            <i className="state-dot" aria-hidden="true" />
            {characterStateLabel(characterState)}
          </span>
          <p className="connection-meta">{connectionMeta}</p>
          {connected ? <ContextUsageMeter usage={connection.usage} /> : null}
        </div>
      </section>

      <section
        className="conversation-panel"
        ref={conversationRef}
        role="log"
        aria-live="polite"
        aria-label="대화"
        onScroll={(event) => {
          const panel = event.currentTarget;
          if (panel.scrollTop > 24 || !historyHasMore || historyLoading) {
            return;
          }
          restoreFromBottomRef.current = panel.scrollHeight;
          void window.agentClient.loadOlderMessages();
        }}
      >
        {historyLoading ? <p className="history-status">이전 대화를 불러오는 중</p> : null}
        {!historyLoading && historyHasMore === false && messages.length > 0 ? (
          <p className="history-status">이전 대화 끝</p>
        ) : null}
        {messages.length === 0 ? (
          <div className="empty-state">
            <span className="empty-spark" aria-hidden="true">✦</span>
            <p className="empty-title">아직 대화가 없어요</p>
            <p className="empty-hint">
              아래 입력창에 메시지를 보내면
              <br />
              {connected ? `아래 입력창에 메시지를 보내면 ${companionName}에게 전달돼요.` : `먼저 Hermes에 연결하고 ${companionName}에게 말을 걸어보세요.`}
            </p>
            {!connected && !connecting ? (
              <button className="quiet-button empty-cta" onClick={() => setSettingsOpen(true)}>
                연결 설정 열기
              </button>
            ) : null}
          </div>
        ) : (
          messages.map((message) => (
            <article className={`message message-${message.role}`} key={message.id}>
              <span className="message-role">
                {message.role === "user" ? "나" : message.role === "assistant" ? companionName : "상태"}
              </span>
              <p>{message.text}</p>
            </article>
          ))
        )}
      </section>

      <CapabilityGate enabled={connected && isEnabled("skills_api")}>
        <section className="skills-panel-wrap" aria-label="스킬">
          <button className="skills-toggle" type="button" onClick={() => void toggleSkills()} aria-expanded={skillsOpen}>
            <span>스킬</span>
            <span aria-hidden="true">{skillsOpen ? "⌃" : "⌄"}</span>
          </button>
          {skillsOpen ? (
            <div className="skills-panel">
              {skillsLoading ? <p className="muted">사용 가능한 스킬을 불러오는 중…</p> : null}
              {skillsError ? <p className="error-text" role="alert">{skillsError}</p> : null}
              {!skillsLoading && !skillsError && skills.length === 0 ? (
                <p className="muted">사용 가능한 스킬이 없어.</p>
              ) : null}
              {skills.map((skill) => (
                <article className="skill-card" key={skill.name}>
                  <div>
                    <strong>/{skill.name}</strong>
                    {skill.category ? <span className="skill-category">{skill.category}</span> : null}
                    <p>{skill.description || "설명이 없는 스킬이야."}</p>
                  </div>
                  <button
                    className="quiet-button skill-use"
                    type="button"
                    onClick={() => {
                      setInput(`/${skill.name} `);
                      setSkillsOpen(false);
                    }}
                  >
                    사용
                  </button>
                </article>
              ))}
            </div>
          ) : null}
        </section>
      </CapabilityGate>

      {banner ? (
        <div className="error-banner" role="alert">
          {banner}
        </div>
      ) : null}

      <footer className="composer-footer">
        <button
          className="activity-button"
          onClick={() => void window.agentClient.openActivityWindow()}
          aria-label={`활동 창 열기 (${activities}건)`}
        >
          활동 {activities > 0 ? <span>{activities}</span> : null}
        </button>
        <form className="composer" onSubmit={submitMessage}>
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder={activeRunId ? "작업 중…" : "메시지를 입력해줘"}
            disabled={Boolean(activeRunId)}
            rows={1}
            aria-label="메시지 입력"
            onKeyDown={(event) => {
              if (!shouldSubmitComposerKey(event)) {
                return;
              }
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }}
          />
          {activeRunId ? (
            <button className="stop-button" type="button" onClick={onStop}>
              중단
            </button>
          ) : (
            <button className="send-button" type="submit" disabled={!input.trim()} aria-label="보내기">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M8 13V3.5M4.2 7.3L8 3.5l3.8 3.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
        </form>
      </footer>

      {settingsOpen && settings ? (
        <SettingsModal
          settings={settings}
          connection={connection}
          onClose={() => setSettingsOpen(false)}
          onSaved={async () => {
            setSettingsOpen(false);
            await window.agentClient.connect();
          }}
        />
      ) : null}
    </main>
  );
}
