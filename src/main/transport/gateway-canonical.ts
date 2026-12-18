import { CanonicalFenceStore, type WireMode } from "../../shared/canonical-protocol";

export interface DesktopCanonicalContext {
  wireMode(): WireMode;
  fences: CanonicalFenceStore;
  ensureExplicitAttachments(): Promise<void>;
}

export function adoptCanonicalFence(context: DesktopCanonicalContext, profile: string | undefined, sessionId: string, value: Record<string, unknown>): void {
  context.fences.adopt(profile, sessionId, {
    revision: typeof value.revision === "number" ? value.revision : undefined,
    executionGeneration: typeof value.execution_generation === "number" ? value.execution_generation : undefined,
    subscriptionId: typeof value.subscription_id === "string" ? value.subscription_id : undefined,
  });
}
