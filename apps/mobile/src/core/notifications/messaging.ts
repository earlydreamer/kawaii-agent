import { normalizeNtfy, type NtfyConfig } from './ntfy';

export interface MessagingPlatform {
  enabled: boolean;
  configured: boolean;
  gatewayRunning: boolean;
  state: string;
  homeChannel?: string;
  fieldsSet: Record<string, boolean>;
}

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const query = (profile: string) => `?profile=${encodeURIComponent(profile)}`;

/** GET은 저장된 credential 미리보기를 제공한다. 그것을 실제 값으로 취급하지 않는다. */
export function parseMessagingPlatforms(payload: unknown): MessagingPlatform {
  const rows = object(payload).platforms;
  if (!Array.isArray(rows)) throw new Error('메시징 설정을 읽지 못했어.');
  const raw = rows.find(row => object(row).id === 'ntfy');
  if (!raw) throw new Error('이 서버에서 ntfy 설정을 찾지 못했어.');
  const row = object(raw);
  if (typeof row.enabled !== 'boolean' || typeof row.configured !== 'boolean' || typeof row.gateway_running !== 'boolean' || typeof row.state !== 'string' || !Array.isArray(row.env_vars)) {
    throw new Error('메시징 설정 응답을 확인하지 못했어.');
  }
  const fieldsSet: Record<string, boolean> = {};
  for (const value of row.env_vars) {
    const item = object(value);
    if (typeof item.key === 'string' && typeof item.is_set === 'boolean') fieldsSet[item.key] = item.is_set;
  }
  const home = object(row.home_channel);
  return { enabled: row.enabled, configured: row.configured, gatewayRunning: row.gateway_running, state: row.state,
    ...(home.platform === 'ntfy' && typeof home.chat_id === 'string' && home.chat_id ? { homeChannel: home.chat_id } : {}), fieldsSet };
}

export type Request = (path: string, init?: RequestInit) => Promise<unknown>;
export async function readMessaging(request: Request, profile: string): Promise<MessagingPlatform> {
  return parseMessagingPlatforms(await request(`/api/messaging/platforms${query(profile)}`));
}
export function mayChangeServer(platform: MessagingPlatform, tokenChanged: boolean, clearToken: boolean): boolean {
  return tokenChanged || clearToken || platform.fieldsSet.NTFY_TOKEN === false;
}
export async function writeMessaging(request: Request, profile: string, config: NtfyConfig,
  options: { platform: MessagingPlatform; tokenChanged: boolean; clearToken: boolean; inboundTopic?: string }): Promise<{ hotServed: boolean; serverChanged: boolean }> {
  const value = normalizeNtfy(config);
  const { tokenChanged, clearToken, platform, inboundTopic } = options;
  if (tokenChanged && !value.token) throw new Error('새 ntfy 토큰을 확인해줘.');
  const changeServer = mayChangeServer(platform, tokenChanged, clearToken);
  const env: Record<string, string> = {};
  if (inboundTopic) env.NTFY_TOPIC = normalizeNtfy({ ...value, topic: inboundTopic, token: '' }).topic;
  if (changeServer) env.NTFY_SERVER_URL = value.server;
  if (tokenChanged && !clearToken) env.NTFY_TOKEN = value.token;
  const result = object(await request(`/api/messaging/platforms/ntfy${query(profile)}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true, env, ...(clearToken ? { clear_env: ['NTFY_TOKEN'] } : {}) }),
  }));
  if (result.ok !== true || result.platform !== 'ntfy' || typeof result.hot_served !== 'boolean') throw new Error('ntfy 설정 저장 결과를 확인하지 못했어.');
  return { hotServed: result.hot_served, serverChanged: changeServer };
}
export async function testMessaging(request: Request, profile: string): Promise<{ ok: boolean; state: string }> {
  const result = object(await request(`/api/messaging/platforms/ntfy/test${query(profile)}`, { method: 'POST' }));
  if (typeof result.ok !== 'boolean' || typeof result.state !== 'string') throw new Error('ntfy 상태 확인 결과를 읽지 못했어.');
  return { ok: result.ok, state: result.state };
}
export async function disableMessaging(request: Request, profile: string): Promise<{ hotServed: boolean }> {
  const result = object(await request(`/api/messaging/platforms/ntfy${query(profile)}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: false, env: {} }),
  }));
  if (result.ok !== true || result.platform !== 'ntfy' || typeof result.hot_served !== 'boolean') throw new Error('ntfy 설정 저장 결과를 확인하지 못했어.');
  return { hotServed: result.hot_served };
}
