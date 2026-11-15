import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearScope, loadScope, saveScope, type SessionScope } from './persisted';

const store = vi.hoisted(() => new Map<string, string>());
const setItem = vi.hoisted(() => vi.fn(async (key: string, value: string) => { store.set(key, value); }));

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  getItemAsync: async (key: string) => store.get(key) ?? null,
  setItemAsync: setItem,
  deleteItemAsync: async (key: string) => { store.delete(key); },
}));

const KEY = 'kawaii-hermes-scope';
const scope: SessionScope = { baseUrl: 'https://example.test', profile: 'p', focused: 's1', tracked: [{ id: 's1', source: 'cron' }, { id: 's2' }] };

beforeEach(() => {
  store.clear();
  setItem.mockClear();
});

describe('보관 스코프', () => {
  it('저장한 적이 없으면 null이다', async () => {
    await expect(loadScope()).resolves.toBeNull();
  });

  it('저장한 값을 그대로 읽고, 이 기기에만 두는 옵션으로 쓴다', async () => {
    await saveScope(scope);
    expect(setItem).toHaveBeenCalledWith(KEY, JSON.stringify(scope), { keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY' });
    await expect(loadScope()).resolves.toEqual(scope);
  });

  it('깨진 JSON이나 형식이 다른 값은 null로 읽는다', async () => {
    store.set(KEY, '{not json');
    await expect(loadScope()).resolves.toBeNull();
    store.set(KEY, JSON.stringify({ baseUrl: 'https://example.test', profile: 'p', tracked: 'nope' }));
    await expect(loadScope()).resolves.toBeNull();
    store.set(KEY, JSON.stringify({ baseUrl: 'https://example.test', profile: 'p', tracked: [{ source: 'cron' }] }));
    await expect(loadScope()).resolves.toBeNull();
    store.set(KEY, JSON.stringify(['x']));
    await expect(loadScope()).resolves.toBeNull();
  });

  it('clearScope는 저장값을 지운다', async () => {
    await saveScope(scope);
    await clearScope();
    await expect(loadScope()).resolves.toBeNull();
  });
});
