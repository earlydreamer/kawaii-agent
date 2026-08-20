import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { HarnessEvent } from "./shared/events";
import type {
  ApprovalChoice,
  ConnectionDraft,
  ConnectionSummary,
  HermesMessage,
  StoredSettings,
} from "./shared/protocol";
import "./renderer.css";

type WindowRole = "character" | "activity" | "action";

interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  runId?: string;
}

interface ActivityItem {
  id: string;
  kind: "started" | "completed";
  tool: string;
  detail?: string;
  error?: boolean;
  duration?: number;
}

interface PendingAction {
  runId: string;
  command?: string;
  choices: ApprovalChoice[];
}

const role = resolveWindowRole();

function App() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [pendingAction, setPendingAction] = useState<PendingAction>();
  const [connection, setConnection] = useState<ConnectionSummary>({ state: "disconnected" });
  const [activeRunId, setActiveRunId] = useState<string>();
  const [characterState, setCharacterState] = useState("idle");
  const [settings, setSettings] = useState<StoredSettings>();
  const [showSettings, setShowSettings] = useState(false);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string>();

  useEffect(() => {
    let mounted = true;
    void window.agentClient.getSettings().then((value) => {
      if (mounted) setSettings(value);
    });
    void window.agentClient.getConnectionSummary().then((value) => {
      if (mounted) setConnection(value);
    });

    const unsubscribe = window.agentClient.onHarnessEvent((event) => {
      if (!mounted) return;
      applyEvent(event);
    });
    if (role !== "character") {
      void window.agentClient.getRecentEvents().then((events) => {
        if (!mounted) return;
        for (const event of events) applyEvent(event);
      });
    }
    return () => {
      mounted = false;
      unsubscribe();
    };

    function applyEvent(event: HarnessEvent) {
      switch (event.type) {
        case "connection.changed":
          setConnection((current) => ({
            ...current,
            state: event.state,
            baseUrl: event.baseUrl ?? current.baseUrl,
            routing: event.routing ?? current.routing,
            profileId: event.profileId ?? current.profileId,
            profileSource: event.profileSource ?? current.profileSource,
            message: event.message,
          }));
          if (event.state === "connected") setError(undefined);
          if (event.state === "error") setError(event.message);
          break;
        case "session.history":
          setMessages(toChatMessages(event.messages));
          break;
        case "run.started":
          setActiveRunId(event.runId);
          setCharacterState("thinking");
          break;
        case "conversation.user":
          setMessages((current) => [
            ...current,
            { id: `user-${event.runId}`, role: "user", text: event.text, runId: event.runId },
          ]);
          break;
        case "conversation.delta":
          setCharacterState("speaking");
          setMessages((current) => appendAssistantDelta(current, event.runId, event.text));
          break;
        case "activity.started":
          setCharacterState("working");
          setActivities((current) => [
            ...current,
            {
              id: `${event.runId}-${current.length}`,
              kind: "started",
              tool: event.tool ?? "작업",
              detail: event.preview ? sanitizePreview(event.preview) : undefined,
            },
          ]);
          break;
        case "activity.completed":
          setActivities((current) => [
            ...current,
            {
              id: `${event.runId}-${current.length}`,
              kind: "completed",
              tool: event.tool ?? "작업",
              error: event.error,
              duration: event.duration,
            },
          ]);
          break;
        case "action.required":
          setPendingAction({ runId: event.runId, command: event.command, choices: event.choices });
          setCharacterState("awaiting-action");
          break;
        case "action.resolved":
          setPendingAction(undefined);
          setCharacterState("working");
          break;
        case "run.completed":
          setMessages((current) => replaceAssistantFinal(current, event.runId, event.output));
          setActiveRunId(undefined);
          setPendingAction(undefined);
          setCharacterState("idle");
          break;
        case "run.failed":
          setMessages((current) => [
            ...current,
            { id: `error-${event.runId}`, role: "system", text: event.message, runId: event.runId },
          ]);
          setError(event.message);
          setActiveRunId(undefined);
          setPendingAction(undefined);
          setCharacterState("error");
          break;
        case "run.cancelled":
          setMessages((current) => [
            ...current,
            { id: `cancelled-${event.runId}`, role: "system", text: "실행을 중단했어.", runId: event.runId },
          ]);
          setActiveRunId(undefined);
          setPendingAction(undefined);
          setCharacterState("idle");
          break;
        case "run.connection-gap":
          setError(event.message);
          setCharacterState("working");
          break;
        case "diagnostic":
          break;
        case "session.ready":
          break;
      }
    }
  }, []);

  const title = useMemo(() => {
    const profile = connection.profileId ? ` · ${connection.profileId}` : "";
    if (connection.state === "connected") {
      const model = connection.model && connection.model !== connection.profileId
        ? ` · ${connection.model}`
        : "";
      return `Hermes${profile}${model || " 연결됨"}`;
    }
    if (connection.state === "connecting" || connection.state === "reconnecting") return `Hermes${profile} 연결 중…`;
    return `Hermes${profile} 연결 필요`;
  }, [connection]);

  if (role === "activity") {
    return <ActivitySurface activities={activities} connection={connection} onBack={() => window.close()} />;
  }
  if (role === "action") {
    return (
      <ActionSurface
        action={pendingAction}
        onResolve={async (choice) => {
          try {
            await window.agentClient.resolveApproval(choice);
          } catch (reason) {
            setError(toErrorMessage(reason));
          }
        }}
      />
    );
  }

  async function submitMessage(event: React.FormEvent) {
    event.preventDefault();
    if (!input.trim() || activeRunId) return;
    const value = input;
    setInput("");
    setError(undefined);
    try {
      await window.agentClient.sendMessage(value);
    } catch (reason) {
      setError(toErrorMessage(reason));
      setCharacterState("error");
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
      setError(toErrorMessage(reason));
    }
  }

  return (
    <main className="character-surface">
      <header className="surface-header drag-region">
        <div>
          <p className="eyebrow">AGENT SURFACE</p>
          <h1>{title}</h1>
        </div>
        <div className="header-actions no-drag">
          <button className="icon-button" onClick={() => setShowSettings((value) => !value)} aria-label="설정">⚙</button>
          <button className="icon-button close-button" onClick={() => void window.agentClient.closeCurrentWindow()} aria-label="창 닫기">×</button>
        </div>
      </header>

      <section className={`avatar avatar-${characterState} drag-region`} aria-label={`캐릭터 상태: ${characterState}`}>
        <div className="avatar-glow" />
        <div className="avatar-face" aria-hidden="true">✦</div>
        <span>{characterStateLabel(characterState)}</span>
      </section>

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
            <input name="profileId" defaultValue={settings.connection.profileId ?? ""} placeholder="charlotte" spellCheck={false} />
          </label>
          <label>
            API key <span className="muted">(비워두면 기존 값 유지)</span>
            <input name="apiKey" type="password" placeholder="Bearer key" autoComplete="off" />
          </label>
          <div className="button-row">
            <button className="primary-button" type="submit">저장하고 연결</button>
            <button className="quiet-button" type="button" onClick={() => setShowSettings(false)}>닫기</button>
          </div>
        </form>
      ) : null}

      <section className="conversation-panel" aria-label="대화">
        {messages.length === 0 ? (
          <p className="empty-state">연결되면 여기서 에이전트와 대화할 수 있어.</p>
        ) : (
          messages.slice(-20).map((message) => (
            <article className={`message message-${message.role}`} key={message.id}>
              <span className="message-role">{message.role === "user" ? "나" : message.role === "assistant" ? "Hermes" : "상태"}</span>
              <p>{message.text}</p>
            </article>
          ))
        )}
      </section>

      {error ? <div className="error-banner" role="alert">{error}</div> : null}

      <footer className="composer-footer">
        <button className="activity-button" onClick={() => void window.agentClient.openActivityWindow()}>
          활동 <span>{activities.length}</span>
        </button>
        <form className="composer" onSubmit={submitMessage}>
          <input
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder={activeRunId ? "작업 중…" : "메시지를 입력해줘"}
            disabled={Boolean(activeRunId)}
          />
          {activeRunId ? (
            <button className="stop-button" type="button" onClick={() => void window.agentClient.stopActiveRun()}>중단</button>
          ) : (
            <button className="send-button" type="submit" disabled={!input.trim()}>보내기</button>
          )}
        </form>
      </footer>
    </main>
  );
}

function ActivitySurface({
  activities,
  connection,
  onBack,
}: {
  activities: ActivityItem[];
  connection: ConnectionSummary;
  onBack: () => void;
}) {
  return (
    <main className="auxiliary-surface">
      <header className="auxiliary-header drag-region">
        <div>
          <p className="eyebrow">ACTIVITY</p>
          <h1>작업 활동</h1>
        </div>
        <button className="quiet-button no-drag" onClick={() => void window.agentClient.closeCurrentWindow()}>닫기</button>
      </header>
      <p className="connection-line">
        {connection.state} · {connection.profileId ?? "profile 확인 중"} · {connection.executionHost ?? "server"}
      </p>
      <section className="activity-list">
        {activities.length === 0 ? <p className="empty-state">아직 받은 작업 활동이 없어.</p> : null}
        {activities.map((activity) => (
          <article className={`activity-row activity-${activity.kind}`} key={activity.id}>
            <span className="activity-mark">{activity.error ? "✕" : activity.kind === "started" ? "●" : "✓"}</span>
            <div>
              <strong>{activity.tool}</strong>
              <p>{activity.kind === "started" ? activity.detail ?? "실행 중" : activity.error ? "실패" : "완료"}</p>
            </div>
            {activity.duration !== undefined ? <time>{activity.duration.toFixed(1)}s</time> : null}
          </article>
        ))}
      </section>
    </main>
  );
}

function ActionSurface({
  action,
  onResolve,
}: {
  action?: PendingAction;
  onResolve: (choice: ApprovalChoice) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  async function resolve(choice: ApprovalChoice) {
    setBusy(true);
    try {
      await onResolve(choice);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="action-surface">
      <header className="action-header drag-region">
        <div>
          <p className="eyebrow">ACTION REQUIRED</p>
          <h1>허용 여부를 선택해줘</h1>
        </div>
        <button className="quiet-button no-drag" onClick={() => void window.agentClient.closeCurrentWindow()}>닫기</button>
      </header>
      <p className="action-copy">Hermes가 다음 작업을 진행하려면 확인이 필요해.</p>
      <pre>{action?.command ?? "세부 명령은 Hermes가 제공하지 않았어."}</pre>
      <div className="action-buttons">
        {(action?.choices ?? ["once", "session", "always", "deny"]).map((choice) => (
          <button
            className={choice === "deny" ? "danger-button" : "primary-button"}
            key={choice}
            disabled={busy}
            onClick={() => void resolve(choice)}
          >
            {approvalLabel(choice)}
          </button>
        ))}
      </div>
    </main>
  );
}

function appendAssistantDelta(messages: ChatMessage[], runId: string, delta: string): ChatMessage[] {
  const last = messages.at(-1);
  if (last?.role === "assistant" && last.runId === runId) {
    return [...messages.slice(0, -1), { ...last, text: `${last.text}${delta}` }];
  }
  return [...messages, { id: `assistant-${runId}`, role: "assistant", text: delta, runId }];
}

function replaceAssistantFinal(messages: ChatMessage[], runId: string, output: string): ChatMessage[] {
  const index = messages.findIndex((message) => message.role === "assistant" && message.runId === runId);
  if (index < 0) {
    return output ? [...messages, { id: `assistant-${runId}`, role: "assistant", text: output, runId }] : messages;
  }
  const next = [...messages];
  next[index] = { ...next[index], text: output || next[index].text };
  return next;
}

function toChatMessages(messages: HermesMessage[]): ChatMessage[] {
  return messages
    .map((message, index) => {
      const text = contentToText(message.content);
      const role = message.role === "user" || message.role === "assistant" ? message.role : undefined;
      return role && text ? { id: `history-${index}`, role, text } : undefined;
    })
    .filter((message): message is ChatMessage => Boolean(message));
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => (typeof item === "object" && item !== null && "text" in item ? String(item.text) : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function sanitizePreview(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 160);
}

function characterStateLabel(state: string): string {
  return {
    idle: "대기 중",
    thinking: "생각 중",
    speaking: "응답 중",
    working: "작업 중",
    "awaiting-action": "확인 필요",
    error: "연결 확인 필요",
  }[state] ?? state;
}

function approvalLabel(choice: ApprovalChoice): string {
  return {
    once: "이번 한 번 허용",
    session: "이 세션 동안 허용",
    always: "항상 허용",
    deny: "거부",
  }[choice];
}

function resolveWindowRole(): WindowRole {
  const value = new URLSearchParams(window.location.search).get("window");
  return value === "activity" || value === "action" ? value : "character";
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

createRoot(document.getElementById("root")!).render(<App />);
