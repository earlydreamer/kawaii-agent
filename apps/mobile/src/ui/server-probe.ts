import {
  DEFAULT_HERMES_PORTS,
  DEFAULT_TAILNET_HTTPS_PORTS,
  normalizeExtraPorts,
  parseHermesStatusResponse,
} from '../../../../src/shared/tailnet-discovery';
import { formatHttpsEndpoint, parseProbeHostInput } from './server-input';

const PROBE_TIMEOUT_MS = 2_500;
const OVERALL_TIMEOUT_MS = 8_000;
const DEFAULT_CONCURRENCY = 6;
const MAX_STATUS_BODY_BYTES = 256 * 1024;

export interface MobileProbeTarget {
  baseUrl: string;
  port: number;
  priority: number;
  source: 'manual' | 'hermes-default' | 'tailscale-https';
}

export interface ProbedMobileServer {
  baseUrl: string;
  port: number;
  source: MobileProbeTarget['source'];
  version?: string;
  authRequired: boolean;
  gatewayRunning?: boolean;
  gatewayState?: string;
  installId?: string;
}

export type MobileProbeTargetsResult =
  | { ok: true; host: string; targets: MobileProbeTarget[] }
  | { ok: false; message: string };

export type MobileServerProbeResult =
  | { ok: true; host: string; scannedPorts: number[]; servers: ProbedMobileServer[] }
  | { ok: false; message: string };

export interface MobileProbeOptions {
  serverInput: string;
  manualPorts?: number[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  overallTimeoutMs?: number;
  concurrency?: number;
  signal?: AbortSignal;
}

interface ProbeMatch {
  server: ProbedMobileServer;
  priority: number;
  order: number;
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 3;
}

function decodeUtf8Bytes(bytes: Uint8Array): string {
  if (typeof TextDecoder === 'function') {
    return new TextDecoder('utf-8').decode(bytes);
  }
  let encoded = '';
  for (let index = 0; index < bytes.length; index += 1) {
    encoded += `%${bytes[index].toString(16).padStart(2, '0')}`;
  }
  return decodeURIComponent(encoded);
}

function cancelResponseBody(response: Response): void {
  void response.body?.cancel?.().catch(() => undefined);
}

function isDisallowedContentType(contentType: string | null | undefined): boolean {
  const trimmed = contentType?.trim();
  if (!trimmed) return false;
  return !/(?:^|[;,\s])(?:application\/(?:[\w.+-]+\+)?json|text\/json)(?:\s*;|$)/i.test(trimmed);
}

// Enforce the byte limit incrementally so chunked or compressed responses cannot buffer unbounded data.
async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
  controller: AbortController,
): Promise<string | undefined> {
  const body = response.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          controller.abort();
          return undefined;
        }
        chunks.push(value);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore lock release failures after cancellation or abort.
      }
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return decodeUtf8Bytes(merged);
  }

  const text = await response.text();
  if (utf8ByteLength(text) > maxBytes) return undefined;
  return text;
}

/** Build ordered HTTPS probe targets for a single host without auto-adding ports 80 or 443. */
export function buildMobileProbeTargets(
  rawServer: string,
  manualPorts: number[] = [],
): MobileProbeTargetsResult {
  const parsed = parseProbeHostInput(rawServer);
  if (!parsed.ok) return parsed;

  const targets: MobileProbeTarget[] = [];
  const seen = new Set<number>();

  const pushTarget = (port: number, priority: number, source: MobileProbeTarget['source']) => {
    if (seen.has(port)) return;
    seen.add(port);
    try {
      const baseUrl = formatHttpsEndpoint(parsed.hostname, port, parsed.pathname);
      targets.push({ baseUrl, port, priority, source });
    } catch {
      // Skip targets rejected by gatewayBase validation.
    }
  };

  if (parsed.explicitPort !== undefined) {
    pushTarget(parsed.explicitPort, 0, 'manual');
  }
  for (const port of normalizeExtraPorts(manualPorts)) {
    pushTarget(port, 0, 'manual');
  }
  for (const port of DEFAULT_HERMES_PORTS) {
    pushTarget(port, 1, 'hermes-default');
  }
  for (const port of DEFAULT_TAILNET_HTTPS_PORTS) {
    if (port === 443) continue;
    pushTarget(port, 2, 'tailscale-https');
  }

  if (targets.length === 0) {
    return { ok: false, message: '올바른 서버 주소나 호스트명을 입력해주세요.' };
  }

  return { ok: true, host: parsed.hostname, targets };
}

function createLinkedController(timeoutMs: number, parentSignal?: AbortSignal): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
    },
  };
}

async function probeSingleTarget(
  target: MobileProbeTarget,
  order: number,
  options: {
    fetchImpl: typeof fetch;
    timeoutMs: number;
    overallSignal: AbortSignal;
  },
): Promise<ProbeMatch | undefined> {
  if (options.overallSignal.aborted) return undefined;
  const probeUrl = `${target.baseUrl}/api/status`;
  const { controller, cleanup } = createLinkedController(options.timeoutMs, options.overallSignal);

  try {
    const response = await options.fetchImpl(probeUrl, {
      method: 'GET',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      cancelResponseBody(response);
      return undefined;
    }
    // Reject cross-port or cross-host redirects to avoid misidentifying unrelated services.
    if (response.redirected || (response.url && !response.url.startsWith(probeUrl))) {
      cancelResponseBody(response);
      return undefined;
    }

    const declaredLength = response.headers?.get?.('content-length');
    const parsedLength = declaredLength ? Number(declaredLength) : NaN;
    if (Number.isFinite(parsedLength) && parsedLength > MAX_STATUS_BODY_BYTES) {
      cancelResponseBody(response);
      controller.abort();
      return undefined;
    }
    if (isDisallowedContentType(response.headers?.get?.('content-type'))) {
      cancelResponseBody(response);
      controller.abort();
      return undefined;
    }

    const text = await readBoundedResponseText(response, MAX_STATUS_BODY_BYTES, controller);
    if (text === undefined) return undefined;

    const body = JSON.parse(text) as unknown;
    const status = parseHermesStatusResponse(body);
    if (!status) return undefined;

    return {
      priority: target.priority,
      order,
      server: {
        baseUrl: target.baseUrl,
        port: target.port,
        source: target.source,
        ...status,
      },
    };
  } catch {
    return undefined;
  } finally {
    cleanup();
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal: AbortSignal,
): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));

  const runWorker = async () => {
    while (cursor < items.length && !signal.aborted) {
      const index = cursor++;
      results.push(await worker(items[index], index));
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

/** Probe a single HTTPS host for official Hermes /api/status endpoints, prioritizing default Hermes ports. */
export async function probeMobileServerPorts(
  options: MobileProbeOptions,
): Promise<MobileServerProbeResult> {
  const built = buildMobileProbeTargets(options.serverInput, options.manualPorts);
  if (!built.ok) return built;

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const overallTimeoutMs = options.overallTimeoutMs ?? OVERALL_TIMEOUT_MS;
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const { controller, cleanup } = createLinkedController(overallTimeoutMs, options.signal);

  try {
    const rawMatches = await mapWithConcurrency(
      built.targets,
      concurrency,
      (target, index) => probeSingleTarget(target, index, {
        fetchImpl,
        timeoutMs,
        overallSignal: controller.signal,
      }),
      controller.signal,
    );

    const byUrl = new Map<string, ProbeMatch>();
    for (const match of rawMatches) {
      if (!match) continue;
      const existing = byUrl.get(match.server.baseUrl);
      if (!existing || match.priority < existing.priority || (match.priority === existing.priority && match.order < existing.order)) {
        byUrl.set(match.server.baseUrl, match);
      }
    }

    const servers = [...byUrl.values()]
      .sort((left, right) => (left.priority - right.priority) || (left.order - right.order))
      .map((entry) => entry.server);

    return {
      ok: true,
      host: built.host,
      scannedPorts: built.targets.map((target) => target.port),
      servers,
    };
  } finally {
    cleanup();
  }
}
