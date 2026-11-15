import { describe, expect, it } from 'vitest';
import { toUserMessage } from '../src/ui/error-message';

describe('toUserMessage', () => {
  it('RN fetch 네트워크 실패(TypeError)는 연결 안내 문구로 바꾼다', () => {
    const error = new TypeError('fetch failed: java.net.UnknownHostException: Unable to resolve host "example.test"');
    expect(toUserMessage(error)).toBe('서버에 연결하지 못했어. 주소와 네트워크(VPN)를 확인해줘.');
  });

  it('AbortError 이름의 객체는 응답 지연 문구로 바꾼다', () => {
    expect(toUserMessage({ name: 'AbortError' })).toBe('서버 응답이 너무 늦어. 잠시 뒤에 다시 해줘.');
    expect(toUserMessage(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      .toBe('서버 응답이 너무 늦어. 잠시 뒤에 다시 해줘.');
  });

  it('그 밖의 Error는 자신의 message를 그대로 보인다', () => {
    expect(toUserMessage(new Error('공식 인증/API 요청 실패 (HTTP 503)'))).toBe('공식 인증/API 요청 실패 (HTTP 503)');
  });

  it('Error도 객체도 아닌 값은 일반 실패 문구로 바꾼다', () => {
    expect(toUserMessage('raw string')).toBe('요청에 실패했어.');
    expect(toUserMessage(undefined)).toBe('요청에 실패했어.');
  });
});
