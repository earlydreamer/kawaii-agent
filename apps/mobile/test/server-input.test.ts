import { describe, expect, it } from 'vitest';
import {
  formatHttpsEndpoint,
  normalizeServerInput,
  normalizeServerWithManualPort,
  parseProbeHostInput,
} from '../src/ui/server-input';

const schemeMessage = 'https:// 로 시작하는 주소를 입력해주세요.';
const invalidMessage = 'https:// 로 시작하는 올바른 주소를 입력해주세요.';

describe('normalizeServerInput', () => {
  it('앞뒤 공백과 끝의 슬래시를 지운다', () => {
    expect(normalizeServerInput('  https://hermes.example.ts.net/  ')).toEqual({ ok: true, url: 'https://hermes.example.ts.net' });
  });

  it('경로가 붙은 주소는 끝의 슬래시만 지운다', () => {
    expect(normalizeServerInput('https://h/x/')).toEqual({ ok: true, url: 'https://h/x' });
  });

  it('http 주소는 HTTPS만 허용하는 gatewayBase 정책에 따라 거절한다', () => {
    expect(normalizeServerInput('http://192.168.0.10:9119')).toEqual({ ok: false, message: schemeMessage });
  });

  it('scheme이 없으면 거절한다', () => {
    expect(normalizeServerInput('hermes.example.ts.net')).toEqual({ ok: false, message: schemeMessage });
  });

  it('https가 아닌 scheme은 거절한다', () => {
    expect(normalizeServerInput('ftp://x')).toEqual({ ok: false, message: schemeMessage });
  });

  it('자격 정보가 있으면 gatewayBase의 오류 문구를 그대로 보인다', () => {
    const result = normalizeServerInput('https://user:pw@h');
    expect(result).toEqual({ ok: false, message: '자격·query·fragment가 없는 HTTPS 서버 주소를 입력해주세요.' });
  });

  it('호스트가 없는 주소는 영문 URL 오류 대신 한국어 문구를 보인다', () => {
    expect(normalizeServerInput('https://')).toEqual({ ok: false, message: invalidMessage });
  });

  it('공백이 든 호스트는 영문 URL 오류 대신 한국어 문구를 보인다', () => {
    expect(normalizeServerInput('https://a b')).toEqual({ ok: false, message: invalidMessage });
  });

  it('빈 입력이면 주소를 넣으라고 한다', () => {
    expect(normalizeServerInput('')).toEqual({ ok: false, message: '서버 주소를 입력해주세요.' });
    expect(normalizeServerInput('   ')).toEqual({ ok: false, message: '서버 주소를 입력해주세요.' });
  });
});

describe('parseProbeHostInput', () => {
  it('scheme 없는 Tailnet 도메인도 호스트와 경로로 파싱한다', () => {
    expect(parseProbeHostInput('hermes.example.ts.net')).toEqual({
      ok: true,
      hostname: 'hermes.example.ts.net',
      pathname: '',
    });
  });

  it('경로 prefix와 끝 슬래시를 정리하고 명시적 포트를 보존한다', () => {
    expect(parseProbeHostInput('https://hermes.example.ts.net:8443/app/')).toEqual({
      ok: true,
      hostname: 'hermes.example.ts.net',
      explicitPort: 8443,
      pathname: '/app',
    });
  });

  it('명시적 :443 포트를 놓치지 않고 구분한다', () => {
    expect(parseProbeHostInput('https://hermes.example.ts.net:443')).toEqual({
      ok: true,
      hostname: 'hermes.example.ts.net',
      explicitPort: 443,
      pathname: '',
    });
  });

  it('http, 다른 scheme, 자격 정보·query·fragment를 거절한다', () => {
    expect(parseProbeHostInput('http://hermes.example.ts.net:9120').ok).toBe(false);
    expect(parseProbeHostInput('ftp://hermes.example.ts.net').ok).toBe(false);
    expect(parseProbeHostInput('https://user:pw@hermes.example.ts.net').ok).toBe(false);
    expect(parseProbeHostInput('hermes.example.ts.net?token=x').ok).toBe(false);
    expect(parseProbeHostInput('hermes.example.ts.net#sec').ok).toBe(false);
    expect(parseProbeHostInput('   ').ok).toBe(false);
  });
});

describe('formatHttpsEndpoint', () => {
  it('표준 포트 443은 생략하고 나머지 포트는 붙이며 IPv6는 대괄호로 감싼다', () => {
    expect(formatHttpsEndpoint('hermes.example.ts.net', 443, '/hermes')).toBe('https://hermes.example.ts.net/hermes');
    expect(formatHttpsEndpoint('hermes.example.ts.net', 9120)).toBe('https://hermes.example.ts.net:9120');
    expect(formatHttpsEndpoint('[::1]', 9119)).toBe('https://[::1]:9119');
    expect(formatHttpsEndpoint('::1', 9119)).toBe('https://[::1]:9119');
  });
});

describe('normalizeServerWithManualPort', () => {
  it('수동 포트가 비어 있으면 기존 normalizeServerInput 동작을 유지한다', () => {
    expect(normalizeServerWithManualPort('hermes.example.ts.net', '')).toEqual({
      ok: false,
      message: schemeMessage,
    });
    expect(normalizeServerWithManualPort('https://hermes.example.ts.net/', '  ')).toEqual({
      ok: true,
      url: 'https://hermes.example.ts.net',
    });
  });

  it('호스트명과 단일 수동 포트를 HTTPS 주소로 조합한다', () => {
    expect(normalizeServerWithManualPort('hermes.example.ts.net', '9120')).toEqual({
      ok: true,
      url: 'https://hermes.example.ts.net:9120',
    });
    expect(normalizeServerWithManualPort('hermes.example.ts.net', '443')).toEqual({
      ok: true,
      url: 'https://hermes.example.ts.net',
    });
    expect(normalizeServerWithManualPort('https://hermes.example.ts.net/app/', '8443')).toEqual({
      ok: true,
      url: 'https://hermes.example.ts.net:8443/app',
    });
  });

  it('수동 포트가 여러 개거나 주소 포트와 다르면 거절한다', () => {
    expect(normalizeServerWithManualPort('hermes.example.ts.net', '9120, 9119')).toEqual({
      ok: false,
      message: '수동 포트가 여러 개예요. 포트 찾기로 서버를 고르거나 포트 하나만 입력해주세요.',
    });
    expect(normalizeServerWithManualPort('https://hermes.example.ts.net:8443', '9120')).toEqual({
      ok: false,
      message: '서버 주소의 포트와 수동 포트가 달라요. 한쪽만 입력해주세요.',
    });
    expect(normalizeServerWithManualPort('hermes.example.ts.net', '99999')).toEqual({
      ok: false,
      message: '포트는 1~65535 사이의 숫자로 입력해주세요.',
    });
  });
});
