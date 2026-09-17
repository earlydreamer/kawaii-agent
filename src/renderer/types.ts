import type { ApprovalChoice } from "../shared/protocol";

export type WindowRole = "character" | "activity" | "action" | "history" | "management";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  runId?: string;
  delivery?: import("../shared/events").DeliveryStatus;
  images?: import("../shared/protocol").MessageImage[];
}

export interface ActivityItem {
  id: string;
  kind: "started" | "completed";
  tool: string;
  detail?: string;
  error?: boolean;
  duration?: number;
  startedAt?: number;
  args?: unknown;
  result?: unknown;
  sessionId?: string;
}

export interface PendingAction {
  runId: string;
  actionId: string;
  kind: "approval" | "clarify";
  command?: string;
  choices: ApprovalChoice[];
  questions?: Array<{ id: string; question: string; choices: string[]; multiSelect: boolean }>;
}
