export type WindowRole = "character" | "activity" | "action" | "history" | "management";

export type { DisplayMessage as ChatMessage, PendingAction } from "../shared/surface-state";

export interface ActivityItem {
  /** Main event order when this item came from the live/ring supplement. */
  revision?: number;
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
