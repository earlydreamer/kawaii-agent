import type { SessionModelLock } from "./model-lock";
import type { HermesModelCatalog } from "./model-options";
import type { SessionUsage } from "./session-usage";
import type { SessionListItem } from "./session-list";

export type ConnectionMode = "local-attach" | "remote";

export type ProfileRouting = "follow-active" | "pinned";

export type CloseBehavior = "tray" | "quit";

export type PersistedWindowRole = "character" | "activity";

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  displayId?: number;
}

export const DEFAULT_CHARACTER_WINDOW_BOUNDS = { width: 460, height: 640 } as const;
export const DEFAULT_ACTIVITY_WINDOW_BOUNDS = { width: 560, height: 700 } as const;

export type ProfileResolutionSource =
  | "desktop-preference"
  | "active-profile"
  | "fallback"
  | "pinned"
  | "remote";

export type ApprovalChoice = "once" | "session" | "always" | "deny";

export interface ConnectionProfile {
  baseUrl: string;
  transport?: "gateway";
  mode: ConnectionMode;
  routing: ProfileRouting;
  profileId?: string;
  sessionId?: string;
  sessionProfileId?: string;
  sessionBaseUrl?: string;
}

export interface ConnectionDraft {
  baseUrl: string;
  mode: ConnectionMode;
  routing: ProfileRouting;
  profileId?: string;
  runModel?: string;
  lockCurrentSessionModel?: boolean;
  closeBehavior?: CloseBehavior;
}

export interface ResolvedConnection {
  baseUrl: string;
  profileId?: string;
  source: ProfileResolutionSource;
}

export interface HermesCapabilities {
  object?: string;
  platform?: string;
  model?: string;
  auth?: {
    type?: string;
    required?: boolean;
  };
  runtime?: {
    mode?: string;
    tool_execution?: string;
    split_runtime?: boolean;
    description?: string;
  };
  features?: Record<string, unknown>;
  endpoints?: Record<string, { method: string; path: string }>;
}

export interface HermesSession {
  id: string;
  source?: string;
  model?: string;
  title?: string | null;
  input_tokens?: number;
  output_tokens?: number;
  [key: string]: unknown;
}

export interface HermesMessage {
  images?: MessageImage[];
  role?: string;
  content?: unknown;
  [key: string]: unknown;
}

export interface HermesSkill {
  name: string;
  description?: string;
  category?: string;
}

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const SUPPORTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type SupportedImageType = (typeof SUPPORTED_IMAGE_TYPES)[number];

export interface ImageAttachment {
  name: string;
  mimeType: SupportedImageType;
  dataUrl: string;
  size: number;
  previewDataUrl?: string;
}

export interface MessageImage {
  path: string;
  name: string;
  previewUrl?: string;
}

export function isSupportedImageType(value: string): value is SupportedImageType {
  return (SUPPORTED_IMAGE_TYPES as readonly string[]).includes(value);
}

export interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
}

export interface RunHandle {
  runId: string;
  status: string;
}

export interface RunStatus {
  object?: string;
  run_id: string;
  status: string;
  output?: string;
  error?: string;
  usage?: Usage;
  last_event?: string;
  created_at?: number;
  updated_at?: number;
  session_id?: string;
  [key: string]: unknown;
}

export interface HermesRunEventBase {
  event?: string;
  run_id?: string;
  timestamp?: number;
  [key: string]: unknown;
}

export type HermesRunEvent = HermesRunEventBase & {
  event:
    | "message.delta"
    | "tool.started"
    | "tool.completed"
    | "reasoning.available"
    | "approval.request"
    | "approval.responded"
    | "run.completed"
    | "run.failed"
    | "run.cancelled"
    | string;
};

export interface ConnectionSummary {
  state: "disconnected" | "connecting" | "connected" | "reconnecting" | "error";
  baseUrl?: string;
  mode?: ConnectionMode;
  routing?: ProfileRouting;
  profileId?: string;
  profileSource?: ProfileResolutionSource;
  model?: string;
  executionHost?: string;
  message?: string;
  capabilities?: HermesCapabilities;
  modelOptions?: HermesModelCatalog;
  sessionModelLock?: SessionModelLock;
  usage?: SessionUsage;
  accountUsage?: import("./session-usage").AccountUsage;
  sessions?: SessionListItem[];
  sessionListIncludesHidden?: boolean;
  sessionListLoading?: boolean;
  sessionListError?: string;
  sessionId?: string;
}

export interface StoredSettings {
  connection: ConnectionProfile;
  closeBehavior: CloseBehavior;
  alwaysOnTop: boolean;
  clickThrough: boolean;
  characterState: string;
  preferredRunModel?: string;
  preferredRunProvider?: string;
  lockCurrentSessionModel?: boolean;
  sessionModelLock?: SessionModelLock;
  windowBounds?: WindowBounds;
  activityWindowBounds?: WindowBounds;
}

export const REQUIRED_HERMES_FEATURES = [
  "run_submission",
  "run_status",
  "run_events_sse",
  "run_stop",
  "run_approval_response",
  "session_resources",
] as const;

export const OPTIONAL_HERMES_FEATURES = [
  "model_options",
  "session_model_lock",
  "session_fork",
  "session_chat",
  "skills_api",
  "run_steer",
] as const;

export const UNSUPPORTED_HERMES_FEATURE_HINT = "이 Hermes 버전 미지원";

export function hasRequiredHermesFeatures(capabilities: HermesCapabilities): boolean {
  return REQUIRED_HERMES_FEATURES.every(
    (feature) => capabilities.features?.[feature] === true,
  );
}

export function isHermesFeatureEnabled(
  capabilities: HermesCapabilities | undefined,
  feature: string,
): boolean {
  return capabilities?.features?.[feature] === true;
}

export function withConnectionCapabilities(
  summary: ConnectionSummary,
  capabilities?: HermesCapabilities,
): ConnectionSummary {
  if (summary.state === "connected" && capabilities) {
    return { ...summary, capabilities };
  }
  const next = { ...summary };
  delete next.capabilities;
  delete next.modelOptions;
  delete next.sessionModelLock;
  delete next.usage;
  delete next.accountUsage;
  delete next.sessions;
  delete next.sessionId;
  return next;
}
