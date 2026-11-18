import type { AlertTarget } from '../core/app-runtime';

/** 저장된 알림에서 필요한 식별자만 읽고 본문과 링크는 무시한다. */
export function alertTarget(value: unknown): AlertTarget | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.scope !== 'string' || !/^[a-f0-9]{64}$/.test(raw.scope)
    || !['ntfy', 'request', 'complete', 'error'].includes(String(raw.kind))) return undefined;
  if (raw.kind === 'ntfy') return { kind: 'ntfy', scope: raw.scope };
  if (typeof raw.storedId !== 'string' || !raw.storedId || raw.storedId.length > 512) return undefined;
  if (raw.kind === 'request') {
    if (typeof raw.wireId !== 'string' || !raw.wireId || raw.wireId.length > 512) return undefined;
    return { kind: 'request', scope: raw.scope, storedId: raw.storedId, wireId: raw.wireId };
  }
  return { kind: raw.kind as 'complete' | 'error', scope: raw.scope, storedId: raw.storedId };
}

export function matchesNoticeRequest(request: { wireId: string; storedId?: string; stale: boolean; generation: number },
  target: { wireId?: string; storedId?: string }, link: { connection: string; generation: number }): boolean {
  return link.connection === 'open' && request.generation === link.generation && !!target.wireId && !!target.storedId
    && request.wireId === target.wireId && request.storedId === target.storedId && !request.stale;
}
