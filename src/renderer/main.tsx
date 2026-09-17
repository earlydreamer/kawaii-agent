import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import "pretendard/dist/web/variable/pretendardvariable.css";
import { useAgentEvents } from "./state/useAgentEvents";
import { resolveWindowRole } from "./lib/format";
import { applyTheme, getTheme } from "./theme";
import { CharacterSurface } from "./surfaces/CharacterSurface";
import { ActivitySurface } from "./surfaces/ActivitySurface";
import { ActionSurface } from "./surfaces/ActionSurface";
import { HistorySurface } from "./surfaces/HistorySurface";
import { ManagementSurface } from "./surfaces/ManagementSurface";
import type { WindowRole } from "./types";
import "../renderer.css";
import "./markdown.css";

const role = resolveWindowRole();

function App() {
  useEffect(() => {
    applyTheme(getTheme());
  }, []);

  return role === "history" ? <HistorySurface /> : <AgentApp role={role} />;
}

function AgentApp({ role }: { role: WindowRole }) {
  const state = useAgentEvents(role);

  if (role === "management") {
    return (
      <ManagementSurface
        connection={state.connection}
        settings={state.settings}
        busy={Boolean(state.activeRunId)}
      />
    );
  }
  if (role === "activity") {
    return (
      <ActivitySurface
        activities={state.activities}
        connection={state.connection}
      />
    );
  }
  if (role === "action") {
    return (
      <ActionSurface
        action={state.pendingAction}
        connection={state.connection}
        onResolve={(choice, requestId) => window.agentClient.resolveApproval(choice, requestId, state.pendingAction?.sessionId)}
        onClarify={(requestId, answers) => window.agentClient.resolveClarify(requestId, answers, state.pendingAction?.sessionId)}
      />
    );
  }

  return (
    <CharacterSurface
      messages={state.messages}
      activities={state.activities.length}
      connection={state.connection}
      connectionEpoch={state.connectionEpoch}
      activeRunId={state.activeRunId}
      characterState={state.characterState}
      settings={state.settings}
      error={state.error}
      historyHasMore={state.historyHasMore}
      historyLoading={state.historyLoading}
      onSend={(text, image, file) => window.agentClient.sendMessage(text, image, state.connection.sessionId, file)}
      onSteer={(text) => window.agentClient.steerActiveRun(text, state.connection.sessionId)}
      onStop={() => void window.agentClient.stopActiveRun(state.connection.sessionId)}
    />
  );
}

createRoot(document.getElementById("root")!).render(<App />);
