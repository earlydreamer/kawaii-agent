import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_HERMES_PORTS,
  DEFAULT_TAILNET_HTTPS_PORTS,
  normalizeExtraPorts,
  type DiscoveredHermesServer,
  type TailnetDiscoveryRequest,
  type TailnetDiscoveryResult,
} from "../../shared/tailnet-discovery";

const STATUS_TIMEOUT_MS = 5_000;
const STATUS_MAX_BUFFER = 4 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 2_500;
const OVERALL_TIMEOUT_MS = 15_000;
const DEFAULT_CONCURRENCY = 32;
const MAX_STATUS_BODY_BYTES = 256 * 1024;

// Strict FQDN check (lowercase labels, at least one dot) before building MagicDNS URLs.
const FQDN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]+/g;

export interface TailscalePeer {
  id: string;
  hostName: string;
  dnsName?: string;
  ipv4?: string;
  os?: string;
}

export interface ParsedTailscaleStatus {
  running: boolean;
  backendState?: string;
  magicDnsEnabled: boolean;
  peers: TailscalePeer[];
}

export interface ProbeTarget {
  peer: TailscalePeer;
  baseUrl: string;
  scheme: "https" | "http";
  port?: number;
  usesDns: boolean;
  priority: number;
}

export interface HermesStatusMetadata {
  version?: string;
  authRequired: boolean;
  gatewayRunning?: boolean;
  gatewayState?: string;
  installId?: string;
}

export interface ServerMatch {
  server: DiscoveredHermesServer;
  priority: number;
  peerId: string;
  usesDns: boolean;
}

export type TailscaleStatusCommandResult =
  | { kind: "ok"; data: unknown }
  | { kind: "not-installed" }
  | { kind: "error"; message: string };

export type ExecFileLike = (
  file: string,
  args: string[],
  options: { windowsHide: true; shell: false; timeout: number; maxBuffer: number; encoding: "utf8" },
  callback: (error: (NodeJS.ErrnoException & { killed?: boolean }) | null, stdout: string, stderr: string) => void,
) => void;

export interface TailnetDiscoveryDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  execFileImpl?: ExecFileLike;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  overallTimeoutMs?: number;
  concurrency?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(CONTROL_CHARS, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, maxLength);
}

function normalizeDnsName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const normalized = raw.trim().replace(/\.+$/, "").toLowerCase();
  if (!normalized || normalized.length > 253) return undefined;
  return FQDN_PATTERN.test(normalized) ? normalized : undefined;
}

function isValidIpv4(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!IPV4_PATTERN.test(trimmed)) return false;
  return trimmed.split(".").every((octet) => {
    const value = Number(octet);
    return value >= 0 && value <= 255;
  });
}

function firstIpv4(raw: unknown): string | undefined {
  if (!Array.isArray(raw)) return undefined;
  for (const item of raw) {
    if (isValidIpv4(item)) return item.trim();
  }
  return undefined;
}

export function findTailscaleBinary(options: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
} = {}): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;

  if (platform === "win32") {
    const candidates: string[] = [];
    if (env.ProgramFiles) candidates.push(join(env.ProgramFiles, "Tailscale", "tailscale.exe"));
    if (env["ProgramFiles(x86)"]) candidates.push(join(env["ProgramFiles(x86)"], "Tailscale", "tailscale.exe"));
    return candidates.find((candidate) => exists(candidate)) ?? "tailscale.exe";
  }

  if (platform === "darwin") {
    const candidates = [
      "/opt/homebrew/bin/tailscale",
      "/usr/local/bin/tailscale",
      "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    ];
    return candidates.find((candidate) => exists(candidate)) ?? "tailscale";
  }

  const candidates = ["/usr/bin/tailscale", "/usr/local/bin/tailscale"];
  return candidates.find((candidate) => exists(candidate)) ?? "tailscale";
}

export function runTailscaleStatus(
  binary: string,
  execFileImpl: ExecFileLike = execFile as unknown as ExecFileLike,
): Promise<TailscaleStatusCommandResult> {
  return new Promise((resolve) => {
    try {
      execFileImpl(
        binary,
        ["status", "--json"],
        {
          windowsHide: true,
          shell: false,
          timeout: STATUS_TIMEOUT_MS,
          maxBuffer: STATUS_MAX_BUFFER,
          encoding: "utf8",
        },
        (error, stdout) => {
          if (error) {
            if (error.code === "ENOENT") {
              resolve({ kind: "not-installed" });
              return;
            }
            resolve({ kind: "error", message: "Tailscale CLI returned an error." });
            return;
          }
          try {
            const parsed = JSON.parse(stdout) as unknown;
            resolve({ kind: "ok", data: parsed });
          } catch {
            resolve({ kind: "error", message: "Tailscale status JSON could not be parsed." });
          }
        },
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        resolve({ kind: "not-installed" });
        return;
      }
      resolve({ kind: "error", message: "Tailscale CLI could not be executed." });
    }
  });
}

export function parseTailscaleStatus(raw: unknown): ParsedTailscaleStatus {
  if (!isPlainObject(raw)) {
    return { running: false, magicDnsEnabled: true, peers: [] };
  }
  const backendState = sanitizeText(raw.BackendState, 64);
  const currentTailnet = isPlainObject(raw.CurrentTailnet) ? raw.CurrentTailnet : undefined;
  const magicDnsEnabled = currentTailnet?.MagicDNSEnabled !== false;

  if (backendState !== "Running") {
    return { running: false, backendState, magicDnsEnabled, peers: [] };
  }

  const peerMap = isPlainObject(raw.Peer) ? raw.Peer : undefined;
  if (!peerMap) {
    return { running: true, backendState, magicDnsEnabled, peers: [] };
  }

  const peers: TailscalePeer[] = [];
  for (const [key, entry] of Object.entries(peerMap)) {
    if (!isPlainObject(entry)) continue;
    if (entry.Online !== true) continue;
    // Skip shared external nodes and entries absent from the active network map.
    if (entry.ShareeNode === true || entry.InNetworkMap === false) continue;

    const dnsName = normalizeDnsName(entry.DNSName);
    const ipv4 = firstIpv4(entry.TailscaleIPs);
    if (!dnsName && !ipv4) continue;

    const fallbackHost = dnsName ? dnsName.split(".")[0] : ipv4!;
    const hostName = sanitizeText(entry.HostName, 128) ?? fallbackHost;
    const os = sanitizeText(entry.OS, 32);
    const id = sanitizeText(entry.ID, 128)
      ?? sanitizeText(entry.NodeID, 128)
      ?? dnsName
      ?? ipv4
      ?? key;

    peers.push({
      id,
      hostName,
      ...(dnsName ? { dnsName } : {}),
      ...(ipv4 ? { ipv4 } : {}),
      ...(os ? { os } : {}),
    });
  }

  return { running: true, backendState, magicDnsEnabled, peers };
}

export function buildPeerProbeTargets(
  peer: TailscalePeer,
  options: { magicDnsEnabled: boolean; extraPorts: number[] },
): ProbeTarget[] {
  const targets: ProbeTarget[] = [];
  const seen = new Map<string, ProbeTarget>();

  const pushTarget = (target: ProbeTarget) => {
    const existing = seen.get(target.baseUrl);
    if (existing && existing.priority <= target.priority) return;
    seen.set(target.baseUrl, target);
  };

  const extraPorts = normalizeExtraPorts(options.extraPorts);

  if (peer.dnsName && options.magicDnsEnabled) {
    const host = peer.dnsName;
    // Priority 0: standard Tailscale Serve HTTPS (443).
    pushTarget({
      peer,
      baseUrl: `https://${host}`,
      scheme: "https",
      usesDns: true,
      priority: 0,
    });
    // Priority 1: standard alternate Tailscale Serve HTTPS ports (8443, 10000).
    for (const port of DEFAULT_TAILNET_HTTPS_PORTS) {
      if (port === 443) continue;
      pushTarget({
        peer,
        baseUrl: `https://${host}:${port}`,
        scheme: "https",
        port,
        usesDns: true,
        priority: 1,
      });
    }
    // Priority 2: user-specified custom HTTPS ports.
    for (const port of extraPorts) {
      if (port === 443) continue;
      pushTarget({
        peer,
        baseUrl: `https://${host}:${port}`,
        scheme: "https",
        port,
        usesDns: true,
        priority: 2,
      });
    }
    // Priority 3: default Hermes ports over HTTPS.
    for (const port of DEFAULT_HERMES_PORTS) {
      pushTarget({
        peer,
        baseUrl: `https://${host}:${port}`,
        scheme: "https",
        port,
        usesDns: true,
        priority: 3,
      });
    }
    // Priority 4: default Hermes ports over HTTP.
    for (const port of DEFAULT_HERMES_PORTS) {
      pushTarget({
        peer,
        baseUrl: `http://${host}:${port}`,
        scheme: "http",
        port,
        usesDns: true,
        priority: 4,
      });
    }
    // Priority 5: custom ports over HTTP.
    for (const port of extraPorts) {
      pushTarget({
        peer,
        baseUrl: port === 80 ? `http://${host}` : `http://${host}:${port}`,
        scheme: "http",
        ...(port === 80 ? {} : { port }),
        usesDns: true,
        priority: 5,
      });
    }
  } else if (peer.ipv4) {
    // Fallback only when MagicDNS is unavailable for this peer.
    const host = peer.ipv4;
    const ports: number[] = [];
    const portSeen = new Set<number>();
    for (const port of [...DEFAULT_HERMES_PORTS, ...extraPorts]) {
      if (portSeen.has(port)) continue;
      portSeen.add(port);
      ports.push(port);
    }
    for (const port of ports) {
      pushTarget({
        peer,
        baseUrl: port === 80 ? `http://${host}` : `http://${host}:${port}`,
        scheme: "http",
        ...(port === 80 ? {} : { port }),
        usesDns: false,
        priority: 6,
      });
    }
  }

  for (const target of seen.values()) {
    targets.push(target);
  }
  return targets.sort((left, right) => left.priority - right.priority);
}

/** Validate official Hermes /api/status shape to reject unrelated HTTP servers. */
export function parseHermesStatusResponse(body: unknown): HermesStatusMetadata | undefined {
  if (!isPlainObject(body)) return undefined;
  if (typeof body.auth_required !== "boolean") return undefined;

  const installId = sanitizeText(body.install_id, 128);
  const hasSignature =
    typeof body.gateway_running === "boolean"
    || typeof body.gateway_state === "string"
    || typeof body.config_version === "number"
    || typeof body.nous_session_valid === "boolean"
    || Boolean(installId)
    || typeof body.active_sessions === "number"
    || isPlainObject(body.gateway_platforms);

  if (!hasSignature) return undefined;

  const version = sanitizeText(body.version, 64);
  const gatewayState = sanitizeText(body.gateway_state, 64);

  return {
    authRequired: body.auth_required,
    ...(version ? { version } : {}),
    ...(typeof body.gateway_running === "boolean" ? { gatewayRunning: body.gateway_running } : {}),
    ...(gatewayState ? { gatewayState } : {}),
    ...(installId ? { installId } : {}),
  };
}

export async function probeTarget(
  target: ProbeTarget,
  options: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<ServerMatch | undefined> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([timeoutSignal, options.signal]) : timeoutSignal;

  try {
    const response = await fetchImpl(`${target.baseUrl}/api/status`, {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      headers: { Accept: "application/json" },
      signal,
    });
    if (!response.ok) return undefined;

    const declaredLength = response.headers?.get?.("content-length");
    if (declaredLength && Number(declaredLength) > MAX_STATUS_BODY_BYTES) return undefined;

    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > MAX_STATUS_BODY_BYTES) return undefined;

    const parsed = JSON.parse(text) as unknown;
    const status = parseHermesStatusResponse(parsed);
    if (!status) return undefined;

    return {
      peerId: target.peer.id,
      priority: target.priority,
      usesDns: target.usesDns,
      server: {
        baseUrl: target.baseUrl,
        hostName: target.peer.hostName,
        ...(target.peer.dnsName ? { dnsName: target.peer.dnsName } : {}),
        ...(target.peer.os ? { os: target.peer.os } : {}),
        scheme: target.scheme,
        ...(target.port !== undefined ? { port: target.port } : {}),
        ...status,
      },
    };
  } catch {
    return undefined;
  }
}

export function deduplicateAndSortServers(matches: ServerMatch[]): DiscoveredHermesServer[] {
  const byInstallId = new Map<string, ServerMatch>();
  const withoutInstallId: ServerMatch[] = [];

  for (const match of matches) {
    const installId = match.server.installId;
    if (installId) {
      const existing = byInstallId.get(installId);
      if (
        !existing
        || match.priority < existing.priority
        || (match.priority === existing.priority && match.usesDns && !existing.usesDns)
        || (match.priority === existing.priority && match.usesDns === existing.usesDns
          && match.server.baseUrl.localeCompare(existing.server.baseUrl) < 0)
      ) {
        byInstallId.set(installId, match);
      }
      continue;
    }
    withoutInstallId.push(match);
  }

  // Drop IP duplicates when the same peer, scheme, and port answered over MagicDNS.
  const dnsPeerEndpoints = new Set<string>();
  const byBaseUrl = new Map<string, ServerMatch>();
  for (const match of withoutInstallId) {
    if (match.usesDns) {
      dnsPeerEndpoints.add(`${match.peerId}|${match.server.scheme}|${match.server.port ?? ""}`);
    }
  }
  for (const match of withoutInstallId) {
    if (!match.usesDns && dnsPeerEndpoints.has(`${match.peerId}|${match.server.scheme}|${match.server.port ?? ""}`)) {
      continue;
    }
    const existing = byBaseUrl.get(match.server.baseUrl);
    if (!existing || match.priority < existing.priority) {
      byBaseUrl.set(match.server.baseUrl, match);
    }
  }

  const combined = [...byInstallId.values(), ...byBaseUrl.values()].map((entry) => entry.server);
  return combined.sort((left, right) => {
    if (left.scheme !== right.scheme) return left.scheme === "https" ? -1 : 1;
    const leftDefaultPort = left.port === undefined;
    const rightDefaultPort = right.port === undefined;
    if (leftDefaultPort !== rightDefaultPort) return leftDefaultPort ? -1 : 1;
    const hostCompare = left.hostName.localeCompare(right.hostName, "en", { sensitivity: "base" });
    if (hostCompare !== 0) return hostCompare;
    return left.baseUrl.localeCompare(right.baseUrl);
  });
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
  signal: AbortSignal,
): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));

  const runWorker = async () => {
    while (cursor < items.length && !signal.aborted) {
      const index = cursor++;
      results.push(await worker(items[index]));
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

export async function discoverTailnetServers(
  request: TailnetDiscoveryRequest = {},
  deps: TailnetDiscoveryDeps = {},
): Promise<TailnetDiscoveryResult> {
  const extraPorts = normalizeExtraPorts(request.extraPorts);
  const binary = findTailscaleBinary({
    platform: deps.platform,
    env: deps.env,
    exists: deps.exists,
  });

  const statusResult = await runTailscaleStatus(binary, deps.execFileImpl);
  if (statusResult.kind === "not-installed") {
    return {
      status: "not-installed",
      scannedPeers: 0,
      servers: [],
      message: "Tailscale 실행 파일을 찾지 못했어요.",
    };
  }
  if (statusResult.kind === "error") {
    return {
      status: "error",
      scannedPeers: 0,
      servers: [],
      message: "Tailscale 상태를 읽지 못했어요.",
    };
  }

  const parsed = parseTailscaleStatus(statusResult.data);
  if (!parsed.running) {
    return {
      status: "not-running",
      ...(parsed.backendState ? { backendState: parsed.backendState } : {}),
      magicDnsEnabled: parsed.magicDnsEnabled,
      scannedPeers: 0,
      servers: [],
    };
  }

  // Sort globally by priority so every peer's tailnet HTTPS ports run before HTTP fallbacks.
  const targets = parsed.peers
    .flatMap((peer) =>
      buildPeerProbeTargets(peer, {
        magicDnsEnabled: parsed.magicDnsEnabled,
        extraPorts,
      }),
    )
    .sort((left, right) => left.priority - right.priority);

  if (targets.length === 0) {
    return {
      status: "ok",
      backendState: "Running",
      magicDnsEnabled: parsed.magicDnsEnabled,
      scannedPeers: parsed.peers.length,
      servers: [],
    };
  }

  const controller = new AbortController();
  const overallTimer = setTimeout(
    () => controller.abort(),
    deps.overallTimeoutMs ?? OVERALL_TIMEOUT_MS,
  );
  try {
    const rawMatches = await mapWithConcurrency(
      targets,
      deps.concurrency ?? DEFAULT_CONCURRENCY,
      (target) =>
        probeTarget(target, {
          fetchImpl: deps.fetchImpl,
          timeoutMs: deps.timeoutMs ?? PROBE_TIMEOUT_MS,
          signal: controller.signal,
        }),
      controller.signal,
    );
    const matches = rawMatches.filter((match): match is ServerMatch => match !== undefined);
    return {
      status: "ok",
      backendState: "Running",
      magicDnsEnabled: parsed.magicDnsEnabled,
      scannedPeers: parsed.peers.length,
      servers: deduplicateAndSortServers(matches),
    };
  } finally {
    clearTimeout(overallTimer);
  }
}
