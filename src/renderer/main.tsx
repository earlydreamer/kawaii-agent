import { createRoot } from "react-dom/client";
import { useAgentEvents } from "./state/useAgentEvents";
import { resolveWindowRole, toErrorMessage } from "./lib/format";
import { CharacterSurface } from "./surfaces/CharacterSurface";
import { ActivitySurface } from "./surfaces/ActivitySurface";
import { ActionSurface } from "./surfaces/ActionSurface";
import "../renderer.css";

const role = resolveWindowRole();

function App() {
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
      activeRunId={state.activeRunId}
      characterState={state.characterState}
      settings={state.settings}
      error={state.error}
      onSend={(text) => window.agentClient.sendMessage(text)}
      onStop={() => void window.agentClient.stopActiveRun()}
    />
  );
}

createRoot(document.getElementById("root")!).render(<App />);