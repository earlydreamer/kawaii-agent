export interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  provider: string;
}

export function gatewayBase(value: string): string {
  const url = new URL(value.trim());
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('자격·query·fragment가 없는 HTTPS 서버 주소를 입력해줘.');
  }
  return url.toString().replace(/\/+$/, '');
}

export function parseTokens(body: unknown): Tokens {
  if (!body || typeof body !== 'object') throw new Error('로그인 응답 형식이 올바르지 않아.');
  const value = body as Record<string, unknown>;
  if (typeof value.access_token !== 'string' || !value.access_token ||
      typeof value.refresh_token !== 'string' || !value.refresh_token ||
      typeof value.expires_at !== 'number' || !Number.isFinite(value.expires_at)) {
    throw new Error('로그인 응답에 필요한 자격 정보가 없어.');
  }
  return { accessToken: value.access_token, refreshToken: value.refresh_token,
    expiresAt: value.expires_at, provider: typeof value.provider === 'string' ? value.provider : '' };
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
