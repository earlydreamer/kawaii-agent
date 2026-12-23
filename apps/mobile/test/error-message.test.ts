import { describe, expect, it } from 'vitest';
import { JsonRpcGatewayError } from '../../../vendor/hermes-shared/src/json-rpc-channel';
import { toUserMessage } from '../src/ui/error-message';

describe('toUserMessage', () => {
  it('RN fetch 네트워크 실패(TypeError)는 연결 안내 문구로 바꾼다', () => {
    const error = new TypeError('fetch failed: java.net.UnknownHostException: Unable to resolve host "example.test"');
    expect(toUserMessage(error)).toBe('서버에 연결하지 못했어요. 주소와 네트워크(VPN)를 확인해주세요.');
  });

  it('Android fetch 연결 실패가 일반 Error나 JS 값이어도 연결 안내를 표시한다', () => {
    const message = 'fetch failed: java.net.ConnectException: Failed to connect to /10.0.2.2:8477';
    const expected = '서버에 연결하지 못했어요. 주소와 네트워크(VPN)를 확인해주세요.';
    expect(toUserMessage(new Error(message))).toBe(expected);
    expect(toUserMessage({ name: 'Error', message })).toBe(expected);
    expect(toUserMessage(message)).toBe(expected);
    expect(toUserMessage(new Error('fetch failed: java.net.ConnectException'))).toBe(expected);
  });

  it('AbortError 이름의 객체는 응답 지연 문구로 바꾼다', () => {
    expect(toUserMessage({ name: 'AbortError' })).toBe('서버 응답이 너무 늦어요. 잠시 뒤에 다시 시도해주세요.');
    expect(toUserMessage(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      .toBe('서버 응답이 너무 늦어요. 잠시 뒤에 다시 시도해주세요.');
    expect(toUserMessage({ name: 'AbortError', message: 'fetch failed: java.net.ConnectException: interrupted' }))
      .toBe('서버 응답이 너무 늦어요. 잠시 뒤에 다시 시도해주세요.');
  });

  it('그 밖의 Error는 자신의 message를 그대로 보인다', () => {
    expect(toUserMessage(new Error('공식 인증/API 요청 실패 (HTTP 503)'))).toBe('공식 인증/API 요청 실패 (HTTP 503)');
    expect(toUserMessage(new Error('로그인을 취소했어.'))).toBe('로그인을 취소했어.');
    expect(toUserMessage(new Error('fetch failed: java.net.ConnectExceptionDetail'))).toBe('fetch failed: java.net.ConnectExceptionDetail');
    const rpcMessage = 'fetch failed: java.net.ConnectException: 서버가 보낸 오류';
    expect(toUserMessage(new JsonRpcGatewayError(rpcMessage, { code: -32603 }))).toBe(rpcMessage);
  });

  it('Error도 객체도 아닌 값은 일반 실패 문구로 바꾼다', () => {
    expect(toUserMessage('raw string')).toBe('요청에 실패했어요.');
    expect(toUserMessage(undefined)).toBe('요청에 실패했어요.');
  });
});
