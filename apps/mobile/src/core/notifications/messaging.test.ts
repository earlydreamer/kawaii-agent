import { describe, expect, it, vi } from 'vitest';
import { disableMessaging, parseMessagingPlatforms, readMessaging, testMessaging, writeMessaging } from './messaging';

const fixture = { platforms: [{ id: 'ntfy', enabled: true, configured: true, gateway_running: false, state: 'gateway_stopped',
  home_channel: { platform: 'ntfy', chat_id: 'cron-topic', name: 'Home' }, env_vars: [
    { key: 'NTFY_TOKEN', is_set: true, redacted_value: '...secret', value: null },
    { key: 'NTFY_SERVER_URL', is_set: true, value: null }, { key: 'NTFY_TOPIC', is_set: true, value: null },
  ] }] };
const platform = parseMessagingPlatforms(fixture);
const config = { server: 'https://ntfy.test', topic: 'phone-topic', token: 'new-secret' };
const fakeRequest = () => vi.fn(async (path: string, _init?: RequestInit) => path.includes('/test?') ? { ok: true, state: 'connected' }
  : path.includes('/ntfy?') ? { ok: true, platform: 'ntfy', hot_served: false } : fixture);

describe('Hermes ntfy 설정', () => {
  it('공식 home_channel 객체와 설정 여부만 읽고 마스킹값은 credential로 사용하지 않는다', () => {
    expect(platform).toEqual({ enabled: true, configured: true, gatewayRunning: false, state: 'gateway_stopped',
      homeChannel: 'cron-topic', fieldsSet: { NTFY_TOKEN: true, NTFY_SERVER_URL: true, NTFY_TOPIC: true } });
    expect(() => parseMessagingPlatforms({ platforms: [] })).toThrow();
  });
  it('기존 토큰과 서버 주소를 확인할 수 없으면 서버 URL과 inbound 토픽을 보존한다', async () => {
    const request = fakeRequest();
    await readMessaging(request, '프로필');
    await expect(writeMessaging(request, '프로필', config, { platform, tokenChanged: false, clearToken: false }))
      .resolves.toEqual({ hotServed: false, serverChanged: false });
    const [, init] = request.mock.calls[1];
    expect(JSON.parse(String(init?.body))).toEqual({ enabled: true, env: {} });
    await testMessaging(request, '프로필');
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      '/api/messaging/platforms?profile=%ED%94%84%EB%A1%9C%ED%95%84',
      '/api/messaging/platforms/ntfy?profile=%ED%94%84%EB%A1%9C%ED%95%84',
      '/api/messaging/platforms/ntfy/test?profile=%ED%94%84%EB%A1%9C%ED%95%84',
    ]);
  });
  it('명시한 토큰 교체·삭제, inbound 변경과 비활성화만 반영한다', async () => {
    const request = fakeRequest();
    await writeMessaging(request, 'p', config, { platform, tokenChanged: true, clearToken: false, inboundTopic: 'inbound' });
    await writeMessaging(request, 'p', { ...config, token: '' }, { platform, tokenChanged: false, clearToken: true });
    await disableMessaging(request, 'p');
    const bodies = request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies).toEqual([
      { enabled: true, env: { NTFY_TOPIC: 'inbound', NTFY_SERVER_URL: config.server, NTFY_TOKEN: config.token } },
      { enabled: true, env: { NTFY_SERVER_URL: config.server }, clear_env: ['NTFY_TOKEN'] },
      { enabled: false, env: {} },
    ]);
  });
  it('기존 토큰 없음이 확인되면 주소와 초기 토픽을 설정하고, HTTP 토큰 저장은 거절한다', async () => {
    const request = fakeRequest();
    const empty = { ...platform, fieldsSet: { NTFY_TOKEN: false, NTFY_TOPIC: false } };
    await writeMessaging(request, 'p', { ...config, token: '' }, { platform: empty, tokenChanged: false, clearToken: false, inboundTopic: config.topic });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ enabled: true, env: { NTFY_TOPIC: 'phone-topic', NTFY_SERVER_URL: config.server } });
    await expect(writeMessaging(request, 'p', { ...config, server: 'http://ntfy.test' },
      { platform, tokenChanged: true, clearToken: false })).rejects.toThrow('HTTPS');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
