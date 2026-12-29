import { parseExtraPortsInput } from '../../../../src/shared/tailnet-discovery';
import { gatewayBase } from '../protocol';

export type ServerInputResult = { ok: true; url: string } | { ok: false; message: string };

export type ProbeHostParseResult =
  | { ok: true; hostname: string; explicitPort?: number; pathname: string }
  | { ok: false; message: string };

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;
const EXPLICIT_PORT_PATTERN = /^(?:\[[^\]]+\]|[^:\s]+):(\d+)$/;

// 입력 오류만 여기서 거르고, 정규화와 최종 검증은 protocol.ts의 gatewayBase를 그대로 쓴다.
export function normalizeServerInput(raw: string): ServerInputResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, message: '서버 주소를 입력해주세요.' };
  if (!/^https:\/\//i.test(trimmed)) return { ok: false, message: 'https:// 로 시작하는 주소를 입력해주세요.' };
  try {
    return { ok: true, url: gatewayBase(trimmed) };
  } catch (failure) {
    // URL 생성기의 TypeError(영문 'Invalid URL')는 사용자 문구로 바꾸고, 나머지 오류는 그 문구를 그대로 쓴다.
    if (failure instanceof TypeError) return { ok: false, message: 'https:// 로 시작하는 올바른 주소를 입력해주세요.' };
    return { ok: false, message: failure instanceof Error ? failure.message : '서버 주소를 확인해주세요.' };
  }
}

/** Parse a server URL or bare hostname into HTTPS host probe parts without defaulting to port 80 or 443. */
export function parseProbeHostInput(raw: string): ProbeHostParseResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, message: '서버 주소를 입력해주세요.' };
  if (/^http:\/\//i.test(trimmed)) {
    return { ok: false, message: '모바일 앱은 HTTPS(https://) 서버만 연결할 수 있어요.' };
  }
  const hasScheme = SCHEME_PATTERN.test(trimmed);
  if (hasScheme && !/^https:\/\//i.test(trimmed)) {
    return { ok: false, message: 'https:// 로 시작하는 주소나 호스트명을 입력해주세요.' };
  }
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;
  if (/\s/.test(candidate)) {
    return { ok: false, message: '올바른 서버 주소나 호스트명을 입력해주세요.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, message: '올바른 서버 주소나 호스트명을 입력해주세요.' };
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, message: '자격·query·fragment가 없는 HTTPS 서버 주소를 입력해주세요.' };
  }
  if (!parsed.hostname || /\s/.test(parsed.hostname)) {
    return { ok: false, message: '올바른 서버 주소나 호스트명을 입력해주세요.' };
  }

  const afterScheme = candidate.slice('https://'.length);
  const authority = afterScheme.split('/')[0]?.split('?')[0]?.split('#')[0] ?? '';
  const portMatch = EXPLICIT_PORT_PATTERN.exec(authority);
  let explicitPort: number | undefined;
  if (portMatch) {
    const value = Number(portMatch[1]);
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      return { ok: false, message: '포트는 1~65535 사이의 숫자로 입력해주세요.' };
    }
    explicitPort = value;
  } else if (parsed.port) {
    const value = Number(parsed.port);
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      return { ok: false, message: '포트는 1~65535 사이의 숫자로 입력해주세요.' };
    }
    explicitPort = value;
  }

  const pathname = parsed.pathname.replace(/\/+$/, '');
  return {
    ok: true,
    hostname: parsed.hostname,
    ...(explicitPort !== undefined ? { explicitPort } : {}),
    pathname,
  };
}

/** Format an HTTPS gateway origin (plus optional reverse-proxy prefix), omitting the standard port 443. */
export function formatHttpsEndpoint(hostname: string, port: number, pathname = ''): string {
  const host = hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname;
  const suffix = port === 443 ? '' : `:${port}`;
  return gatewayBase(`https://${host}${suffix}${pathname}`);
}

/** Combine server input with an optional manual port before login; empty port preserves normalizeServerInput behavior. */
export function normalizeServerWithManualPort(rawServer: string, rawPort: string): ServerInputResult {
  const trimmedPort = rawPort.trim();
  if (!trimmedPort) return normalizeServerInput(rawServer);

  const parsedPorts = parseExtraPortsInput(trimmedPort);
  if (!parsedPorts.ok) return { ok: false, message: parsedPorts.message };
  if (parsedPorts.ports.length > 1) {
    return { ok: false, message: '수동 포트가 여러 개예요. 포트 찾기로 서버를 고르거나 포트 하나만 입력해주세요.' };
  }
  const manualPort = parsedPorts.ports[0];
  if (manualPort === undefined) return normalizeServerInput(rawServer);

  const parsedHost = parseProbeHostInput(rawServer);
  if (!parsedHost.ok) return { ok: false, message: parsedHost.message };
  if (parsedHost.explicitPort !== undefined && parsedHost.explicitPort !== manualPort) {
    return { ok: false, message: '서버 주소의 포트와 수동 포트가 달라요. 한쪽만 입력해주세요.' };
  }

  try {
    return { ok: true, url: formatHttpsEndpoint(parsedHost.hostname, manualPort, parsedHost.pathname) };
  } catch (failure) {
    return { ok: false, message: failure instanceof Error ? failure.message : '서버 주소를 확인해주세요.' };
  }
}
