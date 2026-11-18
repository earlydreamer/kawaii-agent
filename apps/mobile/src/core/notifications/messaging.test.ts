import { describe, expect, it, vi } from 'vitest';
import { disableMessaging, parseMessagingPlatforms, readMessaging, testMessaging, writeMessaging } from './messaging';

const fixture = { platforms: [{ id: 'ntfy', enabled: true, configured: true, gateway_running: false, state: 'gateway_stopped',
  home_channel: { platform: 'ntfy', chat_id: 'cron-topic', name: 'Home' }, env_vars: [
    { key: 'NTFY_TOKEN', is_set: true, redacted_value: '...secret', value: null },
    { key: 'NTFY_SERVER_URL', is_set: true, value: null }, { key: 'NTFY_TOPIC', is_set: true, value: null },
  ] }] };
const platform = parseMessagingPlatforms(fixture);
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
    await expect(writeMessaging(request, '프로필')).resolves.toEqual({ hotServed: false });
    const [, init] = request.mock.calls[1];
    expect(JSON.parse(String(init?.body))).toEqual({ enabled: true, env: {} });
    await testMessaging(request, '프로필');
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      '/api/messaging/platforms?profile=%ED%94%84%EB%A1%9C%ED%95%84',
      '/api/messaging/platforms/ntfy?profile=%ED%94%84%EB%A1%9C%ED%95%84',
      '/api/messaging/platforms/ntfy/test?profile=%ED%94%84%EB%A1%9C%ED%95%84',
    ]);
  });
  it('명시한 inbound 변경과 비활성화만 반영하고 주소·토큰은 보내지 않는다', async () => {
    const request = fakeRequest();
    await writeMessaging(request, 'p', 'inbound');
    await disableMessaging(request, 'p');
    const bodies = request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies).toEqual([
      { enabled: true, env: { NTFY_TOPIC: 'inbound' } },
      { enabled: false, env: {} },
    ]);
  });
  it('env is_set=false여도 YAML 자격·토픽이 있을 수 있어 기본 설정을 추측하지 않는다', async () => {
    const request = fakeRequest();
    const empty = parseMessagingPlatforms({ platforms: [{ ...fixture.platforms[0], env_vars: [
      { key: 'NTFY_TOKEN', is_set: false, value: null }, { key: 'NTFY_TOPIC', is_set: false, value: null },
    ] }] });
    expect(empty.fieldsSet.NTFY_TOKEN).toBe(false);
    await writeMessaging(request, 'p');
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ enabled: true, env: {} });
    await expect(writeMessaging(request, 'p', '../invalid')).rejects.toThrow('토픽');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
