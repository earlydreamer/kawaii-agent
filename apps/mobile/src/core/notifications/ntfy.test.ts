import { describe, expect, it, vi } from 'vitest';
import { NtfySubscriber, normalizeNtfy, ntfyAuthorization, parseNtfyFrame, selectNtfyConfig, type NtfyState } from './ntfy';

describe('ntfy 입력과 수신 경계', () => {
  const config = { server: 'https://ntfy.example/base/', topic: 'topic_123', token: 'abc' };
  it('서버·토픽을 확인하고 인증은 헤더로만 보낸다', () => {
    expect(normalizeNtfy(config)).toEqual({ ...config, server: 'https://ntfy.example/base' });
    expect(() => normalizeNtfy({ ...config, server: 'https://user:pw@example.test' })).toThrow();
    expect(() => normalizeNtfy({ ...config, topic: '../other' })).toThrow();
    expect(ntfyAuthorization('abc')).toBe('Bearer abc');
    expect(ntfyAuthorization('사용자:암호')).toBe(`Basic ${Buffer.from('사용자:암호').toString('base64')}`);
  });
  it('저장 토큰은 같은 정규화 서버에만 재사용하고 HTTP 자격 전송은 막는다', () => {
    expect(selectNtfyConfig({ ...config, server: 'https://ntfy.example/base/', token: '' }, config, false).token).toBe('abc');
    expect(() => selectNtfyConfig({ ...config, server: 'https://other.test', token: '' }, config, false)).toThrow('서버를 바꾸려면');
    expect(selectNtfyConfig({ ...config, server: 'https://other.test', token: 'new-token' }, config, false).token).toBe('new-token');
    expect(selectNtfyConfig({ ...config, server: 'http://other.test', token: '' }, config, true).token).toBe('');
    expect(() => normalizeNtfy({ ...config, server: 'http://ntfy.test' })).toThrow('HTTPS');
    expect(() => selectNtfyConfig({ ...config, server: 'http://ntfy.test', token: '' }, { ...config, server: 'http://ntfy.test' }, false)).toThrow('HTTPS');
  });
  it('선택한 topic의 hermes-agent 메시지만 받아 id 이외의 정보는 버린다', () => {
    const frame = { event: 'message', topic: 'topic_123', id: 'm1', tags: ['hermes-agent'], message: 'secret', click: 'https://bad', actions: ['bad'] };
    expect(parseNtfyFrame(JSON.stringify(frame), config.topic)).toEqual({ id: 'm1' });
    for (const bad of [{ ...frame, topic: 'other' }, { ...frame, tags: [] }, { ...frame, event: 'open' }, { ...frame, message: null }]) {
      expect(parseNtfyFrame(JSON.stringify(bad), config.topic)).toBeUndefined();
    }
    expect(parseNtfyFrame(new Uint8Array([1]), config.topic)).toBeUndefined();
  });
  it('재연결 시 중복을 무시하고 중지 뒤 늦은 메시지를 폐기한다', () => {
    const sockets: Array<{ onopen: (() => void) | null; onmessage: ((e: { data: unknown }) => void) | null; onclose: (() => void) | null; onerror: (() => void) | null; close: () => void }> = [];
    let retry!: () => void;
    const state: NtfyState[] = [];
    const message = vi.fn();
    const subscriber = new NtfySubscriber({ socket: vi.fn((url, auth) => {
      expect(url).toBe('wss://ntfy.example/base/topic_123/ws');
      expect(auth).toBe('Bearer abc');
      const socket = { onopen: null, onmessage: null, onclose: null, onerror: null, close: vi.fn() };
      sockets.push(socket); return socket;
    }), state: value => state.push(value), message, timer: callback => { retry = callback; return 1 as unknown as ReturnType<typeof setTimeout>; }, clear: vi.fn() });
    subscriber.start(config);
    sockets[0].onopen?.();
    const frame = JSON.stringify({ event: 'message', topic: config.topic, id: 'm1', tags: ['hermes-agent'], message: 'private' });
    sockets[0].onmessage?.({ data: frame });
    sockets[0].onclose?.();
    retry();
    sockets[1].onmessage?.({ data: frame });
    expect(message).toHaveBeenCalledTimes(1);
    subscriber.stop();
    sockets[1].onmessage?.({ data: frame });
    expect(message).toHaveBeenCalledTimes(1);
    expect(state).toContain('reconnecting');
    expect(state.at(-1)).toBe('idle');
  });
  it('짧게 연결됐다 끊기는 반복에는 지연을 늘리고 안정적인 연결 뒤에는 초기화한다', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    const sockets: Array<{ onopen: (() => void) | null; onmessage: ((e: { data: unknown }) => void) | null; onclose: (() => void) | null; onerror: (() => void) | null; close: () => void }> = [];
    const delays: number[] = [];
    let retry!: () => void;
    const subscriber = new NtfySubscriber({ socket: () => {
      const socket = { onopen: null, onmessage: null, onclose: null, onerror: null, close: vi.fn() }; sockets.push(socket); return socket;
    }, state: vi.fn(), message: vi.fn(), timer: (callback, delay) => {
      retry = callback; delays.push(delay); return 1 as unknown as ReturnType<typeof setTimeout>;
    }, clear: vi.fn() });
    subscriber.start(config);
    sockets[0].onopen?.(); sockets[0].onclose?.(); retry();
    sockets[1].onopen?.(); sockets[1].onclose?.(); retry();
    sockets[2].onopen?.(); now.mockReturnValue(60_000); sockets[2].onclose?.();
    expect(delays).toEqual([2000, 5000, 2000]);
    subscriber.stop(); now.mockRestore();
  });
});
