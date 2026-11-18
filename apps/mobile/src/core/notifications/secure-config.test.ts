import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadNtfyConfig, pruneNtfyConfigs, saveNtfyConfig, scopeKey } from './secure-config';

const store = vi.hoisted(() => new Map<string, string>());
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only',
  getItemAsync: async (key: string) => store.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { store.set(key, value); },
  deleteItemAsync: async (key: string) => { store.delete(key); },
}));
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA256' },
  digestStringAsync: async (_algorithm: string, value: string) => createHash('sha256').update(value).digest('hex'),
}));

describe('기기 ntfy 설정 스코프', () => {
  beforeEach(() => store.clear());
  it('서버와 프로필별로 토픽·토큰을 분리하고 저장 키에는 평문을 남기지 않는다', async () => {
    const a = { baseUrl: 'https://a.test', profile: 'default', owner: 'account-a' };
    const b = { baseUrl: 'https://a.test', profile: 'other', owner: 'account-a' };
    const c = { baseUrl: 'https://b.test', profile: 'default', owner: 'account-a' };
    const d = { ...a, owner: 'account-b' };
    const config = { server: 'https://ntfy.test', topic: 'private_topic', token: 'private-token' };
    await saveNtfyConfig(a, config);
    expect(await loadNtfyConfig(a)).toEqual(config);
    expect(await loadNtfyConfig(b)).toBeNull();
    expect(await loadNtfyConfig(c)).toBeNull();
    expect(await loadNtfyConfig(d)).toBeNull();
    const key = [...store.keys()].find(value => value.startsWith('ntfy-'));
    expect(key).toBe(`ntfy-${await scopeKey(a)}`);
    expect(key).not.toContain('private'); expect(key).not.toContain('a.test');
    expect(await scopeKey(a)).not.toBe(await scopeKey(d));
  });
  it('새 로그인에는 이전 로그인 전체 프로필을 지우고 현재 설정만 남기며 로그아웃은 모두 지운다', async () => {
    const a = { baseUrl: 'https://a.test', profile: 'default', owner: 'account-a' };
    const a2 = { ...a, profile: 'other' };
    const b = { ...a, owner: 'account-b' };
    const config = { server: 'https://ntfy.test', topic: 'topic', token: 'secret' };
    await saveNtfyConfig(a, config); await saveNtfyConfig(a2, config); await saveNtfyConfig(b, config);
    expect(await pruneNtfyConfigs('account-b')).toEqual([await scopeKey(b)]);
    expect(await loadNtfyConfig(a)).toBeNull(); expect(await loadNtfyConfig(a2)).toBeNull();
    expect(await loadNtfyConfig(b)).toEqual(config);
    expect(await pruneNtfyConfigs(null)).toEqual([]);
    expect(await loadNtfyConfig(b)).toBeNull();
  });
});
