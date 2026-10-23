import { describe, expect, it } from 'vitest';
import { gatewayBase, parseStoredTokens, parseTokens, readStableHistory } from './protocol';

describe('probe scope and restore boundaries', () => {
  it('preserves reverse-proxy prefixes and rejects unsafe endpoint inputs', () => {
    expect(gatewayBase('https://example.test/hermes/')).toBe('https://example.test/hermes');
    for (const value of ['http://example.test', 'https://user:pass@example.test', 'https://example.test/?token=x', 'https://example.test/#x']) {
      expect(() => gatewayBase(value)).toThrow();
    }
  });
  it('rejects a native credential response only when the access token is missing', () => {
    expect(() => parseTokens({})).toThrow();
    expect(() => parseTokens(null)).toThrow();
    expect(parseTokens({ access_token: 'x' })).toEqual({ accessToken: 'x', refreshToken: '', expiresAt: 0, provider: '' });
    expect(parseTokens({ access_token: 'x', refresh_token: 'y', expires_at: NaN })).toMatchObject({ refreshToken: 'y', expiresAt: 0 });
  });
  it('reads stored camelCase tokens by the same rules and rejects a missing accessToken', () => {
    expect(parseStoredTokens({ accessToken: 'x' })).toEqual({ accessToken: 'x', refreshToken: '', expiresAt: 0, provider: '' });
    expect(parseStoredTokens({ accessToken: 'x', refreshToken: 'y', expiresAt: NaN, provider: 'github' })).toEqual({ accessToken: 'x', refreshToken: 'y', expiresAt: 0, provider: 'github' });
    expect(() => parseStoredTokens({ refreshToken: 'y', expiresAt: 1 })).toThrow();
  });
  it('discards a history response after the connection owner changes', async () => {
    let current = true;
    expect(await readStableHistory({ current: () => current, revision: () => 0,
      barrier: () => undefined, read: async () => { current = false; return 'old-account'; } })).toBeUndefined();
  });
  it('re-reads history when a live event races the first snapshot', async () => {
    let revision = 0;
    let reads = 0;
    expect(await readStableHistory({ current: () => true, revision: () => revision,
      barrier: () => Promise.resolve(true), read: async () => {
        reads++;
        if (reads === 1) { revision++; return 'stale'; }
        return 'new';
      } })).toBe('new');
    expect(reads).toBe(2);
  });
  it('does not publish history when replay is interrupted', async () => {
    let reads = 0;
    expect(await readStableHistory({ current: () => true, revision: () => 0,
      barrier: () => Promise.resolve(false), read: async () => ++reads })).toBeUndefined();
    expect(reads).toBe(0);
  });
});
