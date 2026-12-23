export interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  provider: string;
}

export function gatewayBase(value: string): string {
  const url = new URL(value.trim());
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('자격·query·fragment가 없는 HTTPS 서버 주소를 입력해주세요.');
  }
  return url.toString().replace(/\/+$/, '');
}

/** Desktop native-oauth.ts parseTokenResponse: only a missing access token makes a response malformed. */
export function parseTokens(body: unknown): Tokens {
  const value = (body ?? {}) as Record<string, unknown>;
  const accessToken = String(value.access_token || '');
  if (!accessToken) throw new Error('로그인 응답에 access token이 없어요.');
  const expiresAt = Number(value.expires_at);
  return { accessToken, refreshToken: String(value.refresh_token || ''),
    expiresAt: Number.isFinite(expiresAt) ? expiresAt : 0, provider: String(value.provider || '') };
}

/** Desktop native-token-store.ts parseStoredTokenSet: the stored form is already camelCase. */
export function parseStoredTokens(body: unknown): Tokens {
  const value = (body ?? {}) as Record<string, unknown>;
  const accessToken = String(value.accessToken || '');
  if (!accessToken) throw new Error('저장된 로그인에 access token이 없어요.');
  const expiresAt = Number(value.expiresAt);
  return { accessToken, refreshToken: String(value.refreshToken || ''),
    expiresAt: Number.isFinite(expiresAt) ? expiresAt : 0, provider: String(value.provider || '') };
}

export async function readStableHistory<T>(options: {
  current: () => boolean;
  revision: () => number;
  barrier: () => Promise<boolean> | undefined;
  read: () => Promise<T>;
}): Promise<T | undefined> {
  // A snapshot racing replay/live updates must not overwrite newer events.
  for (let attempt = 0; attempt < 3 && options.current(); attempt++) {
    if ((await options.barrier()) === false || !options.current()) return;
    const revision = options.revision();
    const snapshot = await options.read();
    if ((await options.barrier()) === false || !options.current()) return;
    if (revision === options.revision()) return snapshot;
  }
}
