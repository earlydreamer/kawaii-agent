import { useCallback, useEffect } from "react";
import { createRoot } from "react-dom/client";
import "pretendard/dist/web/variable/pretendardvariable.css";
import { useAgentEvents } from "./state/useAgentEvents";
import { resolveWindowRole } from "./lib/format";
import { applyTheme, getTheme, subscribeTheme } from "./theme";
import { CharacterSurface } from "./surfaces/CharacterSurface";
import { ActivitySurface } from "./surfaces/ActivitySurface";
import { ActionSurface } from "./surfaces/ActionSurface";
import { HistorySurface } from "./surfaces/HistorySurface";
import { ManagementSurface } from "./surfaces/ManagementSurface";
import { PetSurface } from "./surfaces/PetSurface";
import type { WindowRole } from "./types";
import "../renderer.css";
import "./markdown.css";

const role = resolveWindowRole();

function App() {
  useEffect(() => {
    applyTheme(getTheme());
    return subscribeTheme(applyTheme);
  }, []);

  return <AgentApp role={role} />;
}

function AgentApp({ role }: { role: WindowRole }) {
  const state = useAgentEvents(role);
  const { sessionId, baseUrl, profileId, generation } = state.connection;
  const refreshProgress = useCallback(() => window.agentClient.refreshSessionProgress({ sessionId, baseUrl, profileId, generation }),
    [sessionId, baseUrl, profileId, generation]);
  const onRefreshProgress = state.connection.state === "connected" && sessionId ? refreshProgress : undefined;

  if (role === "management") {
    return (
      <ManagementSurface
        connection={state.connection}
        settings={state.settings}
      />
    );
  }
  if (role === "history") {
    return (
      <HistorySurface
        connection={state.connection}
      />
    );
  }
  if (role === "activity") {
    return (
      <ActivitySurface
        activities={state.activities}
        connection={state.connection}
        activityLog={state.activityLog}
        progress={state.progress}
        notices={state.notices}
        onRefreshProgress={onRefreshProgress}
      />
    );
  }
  if (role === "pet") {
    return (
      <PetSurface
        connection={state.connection}
        pendingActions={state.pendingActions}
        activeRuns={state.activeRuns}
        characterState={state.characterState}
        reaction={state.reaction}
        error={state.error}
        petFailure={state.petFailure}
        lastDoneAt={state.lastDoneAt}
        settings={state.settings}
      />
    );
  }
  if (role === "action") {
    return (
      <ActionSurface
        action={state.pendingAction}
        connection={state.connection}
        onResolve={(choice, action, include) => window.agentClient.resolveApproval(choice, action, include)}
        onToggleJob={(action, jobIndex, selected) => window.agentClient.toggleApprovalJob(action, jobIndex, selected)}
        onClarify={(action, answers) => window.agentClient.resolveClarify(action, answers)}
      />
    );
  }

  return (
    <CharacterSurface
      messages={state.messages}
      activities={state.activities}
      connection={state.connection}
      connectionEpoch={state.connectionEpoch}
      activeRunId={state.activeRunId}
      characterState={state.characterState}
      reaction={state.reaction}
      settings={state.settings}
      error={state.error}
      pendingActions={state.pendingActions}
      progress={state.progress}
      notices={state.notices}
      onRefreshProgress={onRefreshProgress}
      onSend={(text, image, file) => window.agentClient.sendMessage(text, image, state.connection.sessionId, file)}
      onSteer={(text) => window.agentClient.steerActiveRun(text, state.connection.sessionId)}
      onStop={() => void window.agentClient.stopActiveRun(state.connection.sessionId)}
      onResolveAction={(choice, action, include) => window.agentClient.resolveApproval(choice, action, include)}
      onToggleActionJob={(action, jobIndex, selected) => window.agentClient.toggleApprovalJob(action, jobIndex, selected)}
      onClarifyAction={(action, answers) => window.agentClient.resolveClarify(action, answers)}
    />
  );
}

createRoot(document.getElementById("root")!).render(<App />);
