import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_MOBILE_HERMES_SCAN_PORTS } from '../../../src/shared/tailnet-discovery';
import { buildMobileProbeTargets, probeMobileServerPorts } from '../src/ui/server-probe';

function statusResponse(body: unknown, overrides: Partial<Response> = {}): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: true,
    redirected: false,
    url: '',
    headers: new Headers({ 'content-length': String(Buffer.byteLength(text, 'utf8')) }),
    text: async () => text,
    ...overrides,
  } as Response;
}

describe('buildMobileProbeTargets', () => {
  it('기본 후보 포트는 9120·9119·8443·10000 순서이며 80과 443을 자동으로 넣지 않는다', () => {
    expect([...DEFAULT_MOBILE_HERMES_SCAN_PORTS]).toEqual([9120, 9119, 8443, 10000]);
    const built = buildMobileProbeTargets('hermes.example.ts.net');
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    expect(built.targets.map((target) => target.port)).toEqual([9120, 9119, 8443, 10000]);
    expect(built.targets.map((target) => target.baseUrl)).toEqual([
      'https://hermes.example.ts.net:9120',
      'https://hermes.example.ts.net:9119',
      'https://hermes.example.ts.net:8443',
      'https://hermes.example.ts.net:10000',
    ]);
    expect(built.targets.some((target) => target.port === 80 || target.port === 443)).toBe(false);
  });

  it('수동 포트와 명시적 포트를 최우선으로 넣고 사용자가 입력한 443만 표준 HTTPS URL로 만든다', () => {
    const built = buildMobileProbeTargets('https://hermes.example.ts.net:9443/app/', [443, 9120]);
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    expect(built.targets.map((target) => ({ url: target.baseUrl, port: target.port, priority: target.priority, source: target.source }))).toEqual([
      { url: 'https://hermes.example.ts.net:9443/app', port: 9443, priority: 0, source: 'manual' },
      { url: 'https://hermes.example.ts.net/app', port: 443, priority: 0, source: 'manual' },
      { url: 'https://hermes.example.ts.net:9120/app', port: 9120, priority: 0, source: 'manual' },
      { url: 'https://hermes.example.ts.net:9119/app', port: 9119, priority: 1, source: 'hermes-default' },
      { url: 'https://hermes.example.ts.net:8443/app', port: 8443, priority: 2, source: 'tailscale-https' },
      { url: 'https://hermes.example.ts.net:10000/app', port: 10000, priority: 2, source: 'tailscale-https' },
    ]);
  });

  it('http 주소는 스캔 대상에서도 거절한다', () => {
    const built = buildMobileProbeTargets('http://hermes.example.ts.net:9120');
    expect(built.ok).toBe(false);
  });
});

describe('probeMobileServerPorts', () => {
  it('Hermes 기본 포트(9120)와 8443이 모두 응답하면 9120을 먼저 정렬하고 credentials omit으로 호출한다', async () => {
    const seenInits: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seenInits.push({ url, init });
      if (url === 'https://hermes.example.ts.net:8443/api/status') {
        return statusResponse({ auth_required: true, version: '0.23.5', gateway_running: false, install_id: 'srv-a' }, { url });
      }
      if (url === 'https://hermes.example.ts.net:9120/api/status') {
        return statusResponse({ auth_required: false, version: '0.24.0', gateway_running: true, install_id: 'srv-b' }, { url });
      }
      return statusResponse('', { ok: false, status: 404 });
    });

    const result = await probeMobileServerPorts({
      serverInput: 'hermes.example.ts.net',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      concurrency: 2,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scannedPorts).toEqual([9120, 9119, 8443, 10000]);
    expect(result.servers.map((server) => server.port)).toEqual([9120, 8443]);
    expect(result.servers[0]).toMatchObject({
      baseUrl: 'https://hermes.example.ts.net:9120',
      version: '0.24.0',
      authRequired: false,
      gatewayRunning: true,
      source: 'hermes-default',
    });
    expect(result.servers[1]).toMatchObject({
      baseUrl: 'https://hermes.example.ts.net:8443',
      version: '0.23.5',
      authRequired: true,
      gatewayRunning: false,
      source: 'tailscale-https',
    });
    for (const entry of seenInits) {
      expect(entry.init?.credentials).toBe('omit');
      expect(entry.init?.method).toBe('GET');
    }
  });

  it('HTML 200, 무관 JSON, auth_required 누락, 256KiB 초과 본문, 리다이렉트 응답을 거른다', async () => {
    const oversized = JSON.stringify({
      auth_required: true,
      gateway_running: true,
      padding: 'a'.repeat(270 * 1024),
    });
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(':9120/')) return statusResponse('<html>not hermes</html>', { url });
      if (url.includes(':9119/')) return statusResponse({ ok: true, service: 'other' }, { url });
      if (url.includes(':8443/')) return statusResponse({ gateway_running: true }, { url });
      if (url.includes(':10000/')) return statusResponse(oversized, { url });
      if (url.includes(':9443/')) {
        return statusResponse(
          { auth_required: true, gateway_running: true },
          { redirected: true, url: 'https://other.example.ts.net/api/status' },
        );
      }
      if (url.includes(':9444/')) {
        return statusResponse(
          { auth_required: true, gateway_running: true },
          { redirected: false, url: 'https://other.example.ts.net/api/status' },
        );
      }
      return statusResponse('', { ok: false, status: 404 });
    });

    const result = await probeMobileServerPorts({
      serverInput: 'hermes.example.ts.net',
      manualPorts: [9443, 9444],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result).toEqual({
      ok: true,
      host: 'hermes.example.ts.net',
      scannedPorts: [9443, 9444, 9120, 9119, 8443, 10000],
      servers: [],
    });
  });

  it('상위 AbortSignal이 취소되면 추가 요청 없이 빈 결과를 반환한다', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn();

    const result = await probeMobileServerPorts({
      serverInput: 'hermes.example.ts.net',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      signal: controller.signal,
    });

    expect(result).toEqual({
      ok: true,
      host: 'hermes.example.ts.net',
      scannedPorts: [9120, 9119, 8443, 10000],
      servers: [],
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
