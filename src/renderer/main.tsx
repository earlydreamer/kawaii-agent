import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import "pretendard/dist/web/variable/pretendardvariable.css";
import { useAgentEvents } from "./state/useAgentEvents";
import { resolveWindowRole, toErrorMessage } from "./lib/format";
import { applyTheme, getTheme } from "./theme";
import { CharacterSurface } from "./surfaces/CharacterSurface";
import { ActivitySurface } from "./surfaces/ActivitySurface";
import { ActionSurface } from "./surfaces/ActionSurface";
import "../renderer.css";
import "./markdown.css";

const role = resolveWindowRole();

function App() {
  useEffect(() => {
    applyTheme(getTheme());
  }, []);

  const state = useAgentEvents(role);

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
        onResolve={async (choice) => {
          try {
            await window.agentClient.resolveApproval(choice);
          } catch (reason) {
            console.error(toErrorMessage(reason));
          }
        }}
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
      onSend={(text, image) => window.agentClient.sendMessage(text, image)}
      onSteer={(text) => window.agentClient.steerActiveRun(text)}
      onStop={() => void window.agentClient.stopActiveRun()}
    />
  );
}

createRoot(document.getElementById("root")!).render(<App />);
