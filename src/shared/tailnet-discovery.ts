export const DEFAULT_TAILNET_HTTPS_PORTS = [443, 8443, 10000] as const;

export const DEFAULT_HERMES_PORTS = [9120, 9119] as const;

export const MAX_TAILNET_EXTRA_PORTS = 8;

export interface TailnetDiscoveryRequest {
  extraPorts?: number[];
}

export interface DiscoveredHermesServer {
  baseUrl: string;
  hostName: string;
  dnsName?: string;
  os?: string;
  scheme: "https" | "http";
  port?: number;
  version?: string;
  authRequired: boolean;
  gatewayRunning?: boolean;
  gatewayState?: string;
  installId?: string;
}

export interface TailnetDiscoveryResult {
  status: "ok" | "not-installed" | "not-running" | "error";
  backendState?: string;
  magicDnsEnabled?: boolean;
  scannedPeers: number;
  servers: DiscoveredHermesServer[];
  message?: string;
}

export type ExtraPortsParseResult =
  | { ok: true; ports: number[] }
  | { ok: false; message: string };

/** Parse comma-, semicolon-, or whitespace-separated TCP ports for the settings UI. */
export function parseExtraPortsInput(raw: string): ExtraPortsParseResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, ports: [] };

  const tokens = trimmed.split(/[\s,;]+/).filter(Boolean);
  const ports: number[] = [];
  const seen = new Set<number>();

  for (const token of tokens) {
    if (!/^\d+$/.test(token)) {
      return { ok: false, message: "포트는 1~65535 사이의 숫자로 입력해주세요." };
    }
    const port = Number(token);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, message: "포트는 1~65535 사이의 숫자로 입력해주세요." };
    }
    if (!seen.has(port)) {
      seen.add(port);
      ports.push(port);
    }
  }

  if (ports.length > MAX_TAILNET_EXTRA_PORTS) {
    return { ok: false, message: `추가 포트는 최대 ${MAX_TAILNET_EXTRA_PORTS}개까지 입력할 수 있어요.` };
  }

  return { ok: true, ports };
}

/** Sanitize untrusted extra port arrays crossing the IPC boundary. */
export function normalizeExtraPorts(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const ports: number[] = [];
  const seen = new Set<number>();
  for (const value of raw) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535) {
      continue;
    }
    if (seen.has(value)) continue;
    seen.add(value);
    ports.push(value);
    if (ports.length >= MAX_TAILNET_EXTRA_PORTS) break;
  }
  return ports;
}
