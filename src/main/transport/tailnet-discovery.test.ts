import { describe, expect, it, vi } from "vitest";
import { normalizeExtraPorts, parseExtraPortsInput } from "../../shared/tailnet-discovery";
import {
  buildPeerProbeTargets,
  deduplicateAndSortServers,
  discoverTailnetServers,
  findTailscaleBinary,
  parseHermesStatusResponse,
  parseTailscaleStatus,
  probeTarget,
  type ExecFileLike,
  type ServerMatch,
} from "./tailnet-discovery";

function fakeResponse(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(text, {
    status: init.status ?? 200,
    headers: { "Content-Type": "application/json", ...init.headers },
  });
}

function fakeExec(stdout: string, error: (NodeJS.ErrnoException & { killed?: boolean }) | null = null): ExecFileLike {
  return (_file, _args, _options, callback) => {
    callback(error, stdout, "");
  };
}

describe("extra port parsing", () => {
  it("accepts empty input and splits multi-delimiter ports without duplicates", () => {
    expect(parseExtraPortsInput("   ")).toEqual({ ok: true, ports: [] });
    expect(parseExtraPortsInput("8443, 10000; 8443 9443")).toEqual({
      ok: true,
      ports: [8443, 10000, 9443],
    });
  });

  it("rejects out-of-range, non-numeric, and more than 8 ports", () => {
    expect(parseExtraPortsInput("0").ok).toBe(false);
    expect(parseExtraPortsInput("65536").ok).toBe(false);
    expect(parseExtraPortsInput("abc").ok).toBe(false);
    expect(parseExtraPortsInput("8001,8002,8003,8004,8005,8006,8007,8008,8009").ok).toBe(false);
  });

  it("sanitizes untrusted IPC port arrays", () => {
    expect(normalizeExtraPorts("8443")).toEqual([]);
    expect(normalizeExtraPorts([8443, 0, 65536, 8443, 9.5, 10000, 1, 2, 3, 4, 5, 6, 7, 8])).toEqual([
      8443, 10000, 1, 2, 3, 4, 5, 6,
    ]);
  });
});

describe("findTailscaleBinary", () => {
  it("prefers the standard Windows installation path before falling back to PATH", () => {
    expect(findTailscaleBinary({
      platform: "win32",
      env: { ProgramFiles: "C:\\Program Files" },
      exists: (path) => path === "C:\\Program Files\\Tailscale\\tailscale.exe",
    })).toBe("C:\\Program Files\\Tailscale\\tailscale.exe");

    expect(findTailscaleBinary({
      platform: "win32",
      env: { ProgramFiles: "C:\\Program Files" },
      exists: () => false,
    })).toBe("tailscale.exe");
  });
});

describe("parseTailscaleStatus", () => {
  it("returns not running for Stopped and NeedsLogin states", () => {
    expect(parseTailscaleStatus({ BackendState: "Stopped", Peer: {} })).toEqual({
      running: false,
      backendState: "Stopped",
      magicDnsEnabled: true,
      peers: [],
    });
    expect(parseTailscaleStatus({ BackendState: "NeedsLogin", CurrentTailnet: { MagicDNSEnabled: false } })).toEqual({
      running: false,
      backendState: "NeedsLogin",
      magicDnsEnabled: false,
      peers: [],
    });
  });

  it("filters offline, shared, and inactive peers and normalizes DNS names", () => {
    const parsed = parseTailscaleStatus({
      BackendState: "Running",
      CurrentTailnet: { MagicDNSEnabled: true },
      Peer: {
        online: {
          ID: "node-1",
          HostName: "nas",
          DNSName: "NAS.Example.TS.NET.",
          TailscaleIPs: ["fd7a:115c:a1e0::1", "100.64.0.10"],
          OS: "linux",
          Online: true,
        },
        offline: {
          ID: "node-2",
          HostName: "sleepy",
          DNSName: "sleepy.example.ts.net.",
          Online: false,
        },
        shared: {
          ID: "node-3",
          HostName: "guest",
          DNSName: "guest.example.ts.net.",
          Online: true,
          ShareeNode: true,
        },
        outside: {
          ID: "node-4",
          HostName: "ghost",
          DNSName: "ghost.example.ts.net.",
          Online: true,
          InNetworkMap: false,
        },
        badDns: {
          ID: "node-5",
          HostName: "ip-only",
          DNSName: "bad host.example.ts.net.",
          TailscaleIPs: ["100.64.0.15"],
          Online: true,
        },
      },
    });

    expect(parsed.running).toBe(true);
    expect(parsed.magicDnsEnabled).toBe(true);
    expect(parsed.peers).toEqual([
      {
        id: "node-1",
        hostName: "nas",
        dnsName: "nas.example.ts.net",
        ipv4: "100.64.0.10",
        os: "linux",
      },
      {
        id: "node-5",
        hostName: "ip-only",
        ipv4: "100.64.0.15",
      },
    ]);
  });
});

describe("buildPeerProbeTargets", () => {
  const peer = {
    id: "node-1",
    hostName: "nas",
    dnsName: "nas.example.ts.net",
    ipv4: "100.64.0.10",
    os: "linux",
  };

  it("prioritizes tailnet HTTPS DNS URLs including 8443/10000 and omits IPv4 URLs when MagicDNS is enabled", () => {
    const targets = buildPeerProbeTargets(peer, {
      magicDnsEnabled: true,
      extraPorts: [9443, 8443, 443, 80, 9120],
    });

    expect(targets.map((target) => [target.priority, target.baseUrl])).toEqual([
      [0, "https://nas.example.ts.net"],
      [1, "https://nas.example.ts.net:8443"],
      [1, "https://nas.example.ts.net:10000"],
      [2, "https://nas.example.ts.net:9443"],
      [2, "https://nas.example.ts.net:80"],
      [2, "https://nas.example.ts.net:9120"],
      [3, "https://nas.example.ts.net:9119"],
      [4, "http://nas.example.ts.net:9120"],
      [4, "http://nas.example.ts.net:9119"],
      [5, "http://nas.example.ts.net:9443"],
      [5, "http://nas.example.ts.net:8443"],
      [5, "http://nas.example.ts.net:443"],
      [5, "http://nas.example.ts.net"],
    ]);
    expect(targets.some((target) => target.baseUrl === "http://nas.example.ts.net:10000")).toBe(false);
    expect(targets.every((target) => !target.baseUrl.includes("100.64.0.10"))).toBe(true);
    expect(targets.every((target) => target.usesDns)).toBe(true);
  });

  it("falls back to IPv4 HTTP URLs when MagicDNS is disabled or DNSName is absent", () => {
    const targets = buildPeerProbeTargets(peer, {
      magicDnsEnabled: false,
      extraPorts: [8443],
    });

    expect(targets.map((target) => target.baseUrl)).toEqual([
      "http://100.64.0.10:9120",
      "http://100.64.0.10:9119",
      "http://100.64.0.10:8443",
    ]);
    expect(targets.every((target) => !target.usesDns)).toBe(true);
  });
});

describe("parseHermesStatusResponse", () => {
  it("accepts v1.1.2 and older Hermes /api/status payloads", () => {
    expect(parseHermesStatusResponse({
      version: "1.1.2",
      auth_required: true,
      gateway_running: true,
      gateway_state: "running",
      install_id: "inst-123",
      config_version: 2,
    })).toEqual({
      version: "1.1.2",
      authRequired: true,
      gatewayRunning: true,
      gatewayState: "running",
      installId: "inst-123",
    });

    expect(parseHermesStatusResponse({
      version: "0.22.2",
      auth_required: false,
      gateway_state: "stopped",
    })).toEqual({
      version: "0.22.2",
      authRequired: false,
      gatewayState: "stopped",
    });
  });

  it("rejects unrelated JSON payloads", () => {
    expect(parseHermesStatusResponse({ auth_required: true })).toBeUndefined();
    expect(parseHermesStatusResponse({ ok: true })).toBeUndefined();
    expect(parseHermesStatusResponse(null)).toBeUndefined();
    expect(parseHermesStatusResponse(["not-an-object"])).toBeUndefined();
  });
});

describe("probeTarget", () => {
  it("sends credential-free GET requests with redirect error and rejects non-JSON or oversize bodies", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(fakeResponse({ auth_required: true, gateway_running: true, install_id: "a" }))
      .mockResolvedValueOnce(fakeResponse("<html>login</html>", { headers: { "Content-Type": "text/html" } }))
      .mockResolvedValueOnce(fakeResponse("x".repeat(257 * 1024)));

    const target = {
      peer: { id: "n1", hostName: "nas", dnsName: "nas.example.ts.net" },
      baseUrl: "https://nas.example.ts.net",
      scheme: "https" as const,
      usesDns: true,
      priority: 0,
    };

    const ok = await probeTarget(target, { fetchImpl: fetchMock, timeoutMs: 500 });
    expect(ok?.server.baseUrl).toBe("https://nas.example.ts.net");
    expect(fetchMock).toHaveBeenNthCalledWith(1, "https://nas.example.ts.net/api/status", expect.objectContaining({
      method: "GET",
      credentials: "omit",
      redirect: "error",
      headers: { Accept: "application/json" },
    }));

    expect(await probeTarget(target, { fetchImpl: fetchMock, timeoutMs: 500 })).toBeUndefined();
    expect(await probeTarget(target, { fetchImpl: fetchMock, timeoutMs: 500 })).toBeUndefined();
  });
});

describe("deduplicateAndSortServers", () => {
  it("keeps the highest-priority tailnet HTTPS URL per installId and preserves distinct instances", () => {
    const matches: ServerMatch[] = [
      {
        peerId: "nas",
        priority: 3,
        usesDns: true,
        server: {
          baseUrl: "http://nas.example.ts.net:9120",
          hostName: "nas",
          dnsName: "nas.example.ts.net",
          scheme: "http",
          port: 9120,
          authRequired: true,
          installId: "inst-main",
        },
      },
      {
        peerId: "nas",
        priority: 0,
        usesDns: true,
        server: {
          baseUrl: "https://nas.example.ts.net",
          hostName: "nas",
          dnsName: "nas.example.ts.net",
          scheme: "https",
          authRequired: true,
          installId: "inst-main",
        },
      },
      {
        peerId: "lab",
        priority: 3,
        usesDns: true,
        server: {
          baseUrl: "http://lab.example.ts.net:9120",
          hostName: "lab",
          dnsName: "lab.example.ts.net",
          scheme: "http",
          port: 9120,
          authRequired: true,
          installId: "inst-lab",
        },
      },
      {
        peerId: "lab",
        priority: 1,
        usesDns: true,
        server: {
          baseUrl: "https://lab.example.ts.net:8443",
          hostName: "lab",
          dnsName: "lab.example.ts.net",
          scheme: "https",
          port: 8443,
          authRequired: true,
          installId: "inst-lab",
        },
      },
      {
        peerId: "nas",
        priority: 1,
        usesDns: true,
        server: {
          baseUrl: "https://nas.example.ts.net:8443",
          hostName: "nas",
          dnsName: "nas.example.ts.net",
          scheme: "https",
          port: 8443,
          authRequired: false,
          installId: "inst-secondary",
        },
      },
      {
        peerId: "beta",
        priority: 5,
        usesDns: false,
        server: {
          baseUrl: "http://100.64.0.20:9120",
          hostName: "beta",
          scheme: "http",
          port: 9120,
          authRequired: false,
        },
      },
    ];

    expect(deduplicateAndSortServers(matches).map((server) => server.baseUrl)).toEqual([
      "https://nas.example.ts.net",
      "https://lab.example.ts.net:8443",
      "https://nas.example.ts.net:8443",
      "http://100.64.0.20:9120",
    ]);
  });
});

describe("discoverTailnetServers", () => {
  it("reports not-installed on ENOENT and not-running when Tailscale is stopped", async () => {
    const enoent = Object.assign(new Error("missing"), { code: "ENOENT" });
    expect(await discoverTailnetServers({}, { execFileImpl: fakeExec("", enoent) })).toMatchObject({
      status: "not-installed",
      scannedPeers: 0,
      servers: [],
    });

    expect(await discoverTailnetServers({}, {
      execFileImpl: fakeExec(JSON.stringify({ BackendState: "Stopped" })),
    })).toMatchObject({
      status: "not-running",
      backendState: "Stopped",
      scannedPeers: 0,
      servers: [],
    });
  });

  it("discovers tailnet HTTPS servers across multiple peers while tolerating individual failures", async () => {
    const statusJson = JSON.stringify({
      BackendState: "Running",
      CurrentTailnet: { MagicDNSEnabled: true },
      Peer: {
        nas: {
          ID: "n1",
          HostName: "nas",
          DNSName: "nas.example.ts.net.",
          TailscaleIPs: ["100.64.0.10"],
          OS: "linux",
          Online: true,
        },
        alpha: {
          ID: "n2",
          HostName: "alpha",
          DNSName: "alpha.example.ts.net.",
          TailscaleIPs: ["100.64.0.11"],
          OS: "windows",
          Online: true,
        },
      },
    });

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      expect(init?.credentials).toBe("omit");
      expect(init?.redirect).toBe("error");
      const url = String(input);
      if (url === "https://nas.example.ts.net/api/status" || url === "http://nas.example.ts.net:9120/api/status") {
        return fakeResponse({
          version: "1.1.2",
          auth_required: true,
          gateway_running: true,
          gateway_state: "running",
          install_id: "inst-nas",
        });
      }
      if (url === "https://alpha.example.ts.net:8443/api/status") {
        return fakeResponse({
          version: "1.1.2",
          auth_required: false,
          gateway_running: false,
          gateway_state: "stopped",
          install_id: "inst-alpha",
        });
      }
      throw new Error("unreachable");
    });

    const result = await discoverTailnetServers(
      { extraPorts: [8443] },
      { execFileImpl: fakeExec(statusJson), fetchImpl: fetchMock },
    );

    expect(result.status).toBe("ok");
    expect(result.magicDnsEnabled).toBe(true);
    expect(result.scannedPeers).toBe(2);
    expect(result.servers).toEqual([
      {
        baseUrl: "https://nas.example.ts.net",
        hostName: "nas",
        dnsName: "nas.example.ts.net",
        os: "linux",
        scheme: "https",
        version: "1.1.2",
        authRequired: true,
        gatewayRunning: true,
        gatewayState: "running",
        installId: "inst-nas",
      },
      {
        baseUrl: "https://alpha.example.ts.net:8443",
        hostName: "alpha",
        dnsName: "alpha.example.ts.net",
        os: "windows",
        scheme: "https",
        port: 8443,
        version: "1.1.2",
        authRequired: false,
        gatewayRunning: false,
        gatewayState: "stopped",
        installId: "inst-alpha",
      },
    ]);
  });

  it("schedules tailnet HTTPS targets across all peers before slower HTTP fallbacks", async () => {
    const statusJson = JSON.stringify({
      BackendState: "Running",
      CurrentTailnet: { MagicDNSEnabled: true },
      Peer: {
        first: {
          ID: "n1",
          HostName: "first",
          DNSName: "first.example.ts.net.",
          OS: "linux",
          Online: true,
        },
        second: {
          ID: "n2",
          HostName: "second",
          DNSName: "second.example.ts.net.",
          OS: "linux",
          Online: true,
        },
        last: {
          ID: "n3",
          HostName: "last",
          DNSName: "last.example.ts.net.",
          OS: "linux",
          Online: true,
        },
      },
    });

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url === "https://last.example.ts.net:8443/api/status") {
        return fakeResponse({
          version: "1.1.2",
          auth_required: true,
          gateway_running: true,
          gateway_state: "running",
          install_id: "inst-last",
        });
      }
      if (url.startsWith("http://")) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 120);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(init.signal?.reason ?? new Error("aborted"));
          }, { once: true });
        });
      }
      throw new Error("unreachable");
    });

    const result = await discoverTailnetServers(
      {},
      {
        execFileImpl: fakeExec(statusJson),
        fetchImpl: fetchMock,
        concurrency: 2,
        timeoutMs: 120,
        overallTimeoutMs: 220,
      },
    );

    expect(result.status).toBe("ok");
    expect(result.scannedPeers).toBe(3);
    expect(result.servers.map((server) => server.baseUrl)).toEqual([
      "https://last.example.ts.net:8443",
    ]);
  });
});
