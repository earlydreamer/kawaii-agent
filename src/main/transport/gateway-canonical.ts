import { CanonicalFenceStore, createWireId, parseCanonicalRefusal, type WireMode } from "../../shared/canonical-protocol";

import { GatewayRpcError } from "./gateway-rpc";

export interface DesktopCanonicalContext {
  wireMode(): WireMode;
  fences: CanonicalFenceStore;
  ensureExplicitAttachments(): Promise<void>;
  readImage?(path: string): Promise<unknown>;
}

export function adoptCanonicalFence(context: DesktopCanonicalContext, profile: string | undefined, sessionId: string, value: Record<string, unknown>): void {
  context.fences.adopt(profile, sessionId, {
    revision: typeof value.revision === "number" ? value.revision : undefined,
    executionGeneration: typeof value.execution_generation === "number" ? value.execution_generation : undefined,
    subscriptionId: typeof value.subscription_id === "string" ? value.subscription_id : undefined,
  });
}


export interface CanonicalMutationOptions {
  profile?: string;
  sessionId: string;
  operation: string;
  payload: Record<string, unknown>;
  withGeneration?: boolean;
  retryOnFence?: boolean;
  timeoutMs?: number;
}

export type CanonicalMutationRequest = <T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<T>;

export function buildCanonicalMutationParams(context: DesktopCanonicalContext, options: CanonicalMutationOptions): Record<string, unknown> {
  const fence = context.fences.get(options.profile, options.sessionId);
  if (fence?.revision === undefined || (options.withGeneration && fence.executionGeneration === undefined)) {
    throw new Error("세션 상태를 확인하지 못했어. 세션을 다시 연결해줘.");
  }
  return { session_id: options.sessionId, request_id: createWireId(), expected_revision: fence.revision,
    ...(options.withGeneration ? { expected_generation: fence.executionGeneration } : {}),
    operation: options.operation, payload: options.payload,
    ...(options.profile ? { profile: options.profile } : {}) };
}

export async function canonicalMutate(context: DesktopCanonicalContext, request: CanonicalMutationRequest, options: CanonicalMutationOptions): Promise<Record<string, unknown>> {
  for (let attempt = 0; ; attempt++) {
    const params = buildCanonicalMutationParams(context, options);
    try {
      const result = await request<Record<string, unknown>>("session.mutate", params, options.timeoutMs);
      adoptCanonicalFence(context, options.profile, options.sessionId, result);
      return result;
    } catch (error) {
      const rpcError = error instanceof GatewayRpcError ? error : undefined;
      const refusal = rpcError && parseCanonicalRefusal(rpcError.code, rpcError.data);
      if (refusal && ["revision_conflict", "stale_generation", "session_busy"].includes(refusal.reason)) {
        context.fences.adopt(options.profile, options.sessionId, { revision: refusal.revision, executionGeneration: refusal.executionGeneration });
      }
      if (!(attempt === 0 && options.retryOnFence && ["model", "reasoning"].includes(options.operation)
        && (refusal?.reason === "revision_conflict" || refusal?.reason === "stale_generation"))) throw error;
    }
  }
}

export class ModelConfirmations {
  private readonly tokens = new Map<string, { token: string; target?: string }>();
  private key(profile: string | undefined, sessionId: string): string { return JSON.stringify([profile || "default", sessionId]); }
  set(profile: string | undefined, sessionId: string, token: string, target?: string): void { this.tokens.set(this.key(profile, sessionId), { token, target }); }
  has(profile: string | undefined, sessionId: string, target: string): boolean {
    return this.tokens.get(this.key(profile, sessionId))?.target === target;
  }
  consume(profile: string | undefined, sessionId: string): string | undefined {
    const key = this.key(profile, sessionId), token = this.tokens.get(key);
    this.tokens.delete(key);
    return token?.token;
  }
  clearConnectionState(): void { this.tokens.clear(); }
}
