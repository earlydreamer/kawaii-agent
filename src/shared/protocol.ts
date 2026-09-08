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

export interface ToolsetSummary {
  name: string;
  label: string;
  description: string;
  enabled: boolean;
  configured: boolean;
  tools: string[];
  platform?: string;
}

export interface ToolsetToggleResult {
  ok: true;
  name: string;
  enabled: boolean;
  platform?: string;
  postSetupStarted?: string;
}

export interface ProfileSkillSummary {
  name: string;
  description: string;
  enabled: boolean;
  category?: string;
  provenance?: string;
}

export interface ProfileSkillList {
  skills: ProfileSkillSummary[];
  /** 표시할 수 없는 형식이라 건너뛴 항목 수. 사용자에게 그대로 알린다. */
  skipped: number;
}

export interface SkillToggleResult {
  ok: true;
  name: string;
  enabled: boolean;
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

export const UNSUPPORTED_HERMES_FEATURE_HINT = "이 Hermes 버전 미지원";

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
  delete next.usage;
  delete next.accountUsage;
  delete next.sessions;
  delete next.sessionId;
  return next;
}
