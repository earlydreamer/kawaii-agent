import { describe, expect, it } from 'vitest';
import { normalizeServerInput } from '../src/ui/server-input';

describe('normalizeServerInput', () => {
  it('앞뒤 공백과 끝의 슬래시를 지운다', () => {
    expect(normalizeServerInput('  https://hermes.example.ts.net/  ')).toEqual({ ok: true, url: 'https://hermes.example.ts.net' });
  });

  it('포트가 붙은 http 주소를 그대로 받는다', () => {
    expect(normalizeServerInput('http://192.168.0.10:9119')).toEqual({ ok: true, url: 'http://192.168.0.10:9119' });
  });

  it('경로가 붙은 주소는 끝의 슬래시만 지운다', () => {
    expect(normalizeServerInput('https://h/x/')).toEqual({ ok: true, url: 'https://h/x' });
  });

  it('scheme이 없으면 거절한다', () => {
    expect(normalizeServerInput('hermes.example.ts.net')).toEqual({ ok: false, message: 'http:// 또는 https:// 로 시작하는 주소를 넣어줘.' });
  });

  it('http·https가 아니면 거절한다', () => {
    expect(normalizeServerInput('ftp://x')).toEqual({ ok: false, message: 'http:// 또는 https:// 로 시작하는 주소를 넣어줘.' });
  });

  it('빈 입력이면 주소를 넣으라고 한다', () => {
    expect(normalizeServerInput('')).toEqual({ ok: false, message: '서버 주소를 넣어줘.' });
    expect(normalizeServerInput('   ')).toEqual({ ok: false, message: '서버 주소를 넣어줘.' });
  });
});
