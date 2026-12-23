import { CanonicalFenceStore, createWireId, parseCanonicalRefusal, type WireMode } from "../../shared/canonical-protocol";

import { GatewayRpcError } from "./gateway-rpc";

export interface DesktopCanonicalContext {
  wireMode(): WireMode;
  fences: CanonicalFenceStore;
  ensureExplicitAttachments(): Promise<void>;
  readImage?(path: string): Promise<unknown>;
}

/**
 * Methods whose server contract takes a `profile` routing key: the strict session verbs the
 * server strips it from for its own home and routes to a sibling profile otherwise
 * (gateway/session_controls.py `_PROFILE_IMPLICIT`), plus `session.steer`, `session.history`
 * and `image.attach_bytes`, whose params extend `ProfileParams` / `SessionParams`. Params
 * refuse unknown keys, so a method whose contract was not confirmed never gets the envelope.
 * `session.create` carries it through its own closed-key builder.
 */
const PROFILE_ENVELOPE_METHODS = new Set(["session.list", "session.info", "session.resume", "session.detach",
  "prompt.submit", "prompt.receipt", "prompt.cancel", "prompt.resolve_unknown", "prompt.steer_queued",
  "prompt.replace_queued", "prompt.resume_queue", "session.interrupt", "session.events.since", "session.mutate",
  "session.stats", "session.account_usage", "approval.respond", "clarify.respond",
  "session.steer", "session.history", "image.attach_bytes"]);

export function withProfileEnvelope(method: string, params: Record<string, unknown> | undefined, profile: string | undefined): Record<string, unknown> | undefined {
  if (!profile || !PROFILE_ENVELOPE_METHODS.has(method) || params?.profile !== undefined) return params;
  return { ...params, profile };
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
    throw new Error("세션 상태를 확인하지 못했어요. 세션을 다시 연결해주세요.");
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

/**
 * A refused delete is definite (nothing was deleted), unlike a lost reply. Fence refusals are
 * already adopted by `canonicalMutate`, so asking the user to retry is enough. Other RPC errors
 * pass through for the caller's method-specific messages.
 */
export function canonicalDeleteError(error: unknown): Error {
  const refusal = error instanceof GatewayRpcError ? parseCanonicalRefusal(error.code, error.data) : undefined;
  if (refusal?.reason === "session_busy") return new Error("서버에서 사용 중인 세션이라 삭제하지 않았어요. 잠시 뒤 다시 시도해주세요.");
  if (refusal && (refusal.reason === "revision_conflict" || refusal.reason === "stale_generation")) {
    return new Error("세션 상태가 바뀌어서 삭제하지 않았어요. 다시 시도해주세요.");
  }
  if (refusal) return new Error("서버가 세션 삭제를 거절했어요. 목록에서 세션 상태를 확인해주세요.");
  if (error instanceof GatewayRpcError) return error;
  return new Error("삭제 결과를 받지 못했어요. 목록에서 삭제 여부를 확인해주세요.");
}
