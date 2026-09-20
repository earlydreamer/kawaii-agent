import type { DeliveryStatus, HarnessEvent } from "./events";
import type { ApprovalChoice, ConnectionSummary, MessageImage } from "./protocol";

/** Main-process display references; never backend request/idempotency IDs. */
export interface ActionReference {
  generation: number;
  liveSessionId: string;
  sessionId: string;
  runId: string;
  actionId: string;
  kind: "approval" | "clarify";
}

export interface PendingAction extends ActionReference {
  command?: string;
  choices: ApprovalChoice[];
  questions?: Array<{ id: string; question: string; choices: string[]; multiSelect: boolean }>;
  submission?: "sending" | "uncertain";
}

export function actionKey(action: ActionReference): string {
  return JSON.stringify([action.generation, action.liveSessionId, action.runId, action.kind, action.actionId]);
}

export interface DisplayMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  runId?: string;
  delivery?: DeliveryStatus;
  images?: MessageImage[];
}

export interface ConversationDisplay {
  sessionId: string;
  messages: DisplayMessage[];
  error?: string;
}

export interface SurfaceRuntime {
  generation: number;
  connection: ConnectionSummary;
  activeRuns: Array<{ runId: string; sessionId: string }>;
  pendingActions: PendingAction[];
}

export interface SurfaceSnapshot extends SurfaceRuntime {
  revision: number;
  display?: ConversationDisplay;
}

export interface SurfaceEvent extends SurfaceRuntime {
  revision: number;
  event: HarnessEvent;
}
