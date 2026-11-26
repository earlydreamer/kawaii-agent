import type { DeliveryStatus, HarnessEvent } from "./events";
import type { ApprovalChoice, ConnectionSummary, MessageImage } from "./protocol";
import type { ApprovalTarget } from "./approval-target";
import type { GatewayNotice, SessionProgress } from "./session-progress";

/** Stored-session anchor plus main-generated generation/run tokens; live IDs stay in main. */
export interface ActionReference {
  generation: number;
  sessionId: string;
  runId: string;
  actionId: string;
  kind: "approval" | "clarify";
}

export interface PendingAction extends ActionReference {
  command?: string;
  /** 폴더·사이트 승인 카드의 대상. 없으면 명령 카드다. */
  target?: ApprovalTarget;
  choices: ApprovalChoice[];
  questions?: Array<{ id: string; question: string; choices: string[]; multiSelect: boolean; answer?: string | null }>;
  submission?: "sending" | "uncertain";
}

export function actionKey(action: ActionReference): string {
  return JSON.stringify([action.generation, action.sessionId, action.runId, action.kind, action.actionId]);
}

export interface DisplayMessage {
  id: string;
  role: "user" | "assistant" | "system";
  rowId?: number;
  displayKind?: string;
  text: string;
  reasoning?: string;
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
  progress?: SessionProgress;
  notices?: GatewayNotice[];
}

export interface SurfaceSnapshot extends SurfaceRuntime {
  revision: number;
  display?: ConversationDisplay;
}

export interface SurfaceEvent extends SurfaceRuntime {
  revision: number;
  event: HarnessEvent;
}
