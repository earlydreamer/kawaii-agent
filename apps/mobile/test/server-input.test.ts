import { describe, expect, it } from 'vitest';
import { normalizeServerInput } from '../src/ui/server-input';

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
