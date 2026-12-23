import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { normalizeNtfy, type NtfyConfig } from './ntfy';

export interface NotificationScope { baseUrl: string; profile: string; owner: string }
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const indexKey = 'kawaii-hermes-ntfy-index';
type IndexEntry = { owner: string; keys: string[] };
let queue: Promise<unknown> = Promise.resolve();
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task);
  queue = next.catch(() => undefined);
  return next;
}

async function readIndex(): Promise<IndexEntry[]> {
  const raw = await SecureStore.getItemAsync(indexKey);
  if (!raw) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error('알림 설정 목록을 읽지 못했어요.'); }
  if (!Array.isArray(parsed) || !parsed.every(item => item && typeof item.owner === 'string' && Array.isArray(item.keys)
    && item.keys.every((key: unknown) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)))) {
    throw new Error('알림 설정 목록을 읽지 못했어요.');
  }
  return parsed as IndexEntry[];
}

/** 키에 서버 주소·프로필을 평문으로 남기지 않고, 서버와 프로필마다 자격을 분리한다. */
export async function scopeKey(scope: NotificationScope): Promise<string> {
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, JSON.stringify([scope.baseUrl, scope.profile, scope.owner]));
}
export async function loadNtfyConfig(scope: NotificationScope): Promise<NtfyConfig | null> {
  const value = await SecureStore.getItemAsync(`ntfy-${await scopeKey(scope)}`);
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as NtfyConfig;
    if (typeof parsed?.server !== 'string' || typeof parsed.topic !== 'string' || typeof parsed.token !== 'string') return null;
    return normalizeNtfy(parsed);
  } catch { return null; }
}
export function saveNtfyConfig(scope: NotificationScope, config: NtfyConfig): Promise<void> {
  return serialize(async () => {
    const key = await scopeKey(scope);
    const index = await readIndex();
    let entry = index.find(item => item.owner === scope.owner);
    if (!entry) { entry = { owner: scope.owner, keys: [] }; index.push(entry); }
    if (!entry.keys.includes(key)) entry.keys.push(key);
    // 인덱스를 먼저 기록해야 설정 쓰기나 앱 종료가 겹쳐도 나중에 삭제할 수 있다.
    await SecureStore.setItemAsync(indexKey, JSON.stringify(index), options);
    await SecureStore.setItemAsync(`ntfy-${key}`, JSON.stringify(normalizeNtfy(config)), options);
  });
}

/** 다른 로그인 세대의 설정을 지우고, 남길 알림의 스코프 해시를 돌려준다. null이면 모두 지운다. */
export function pruneNtfyConfigs(keepOwner: string | null): Promise<string[]> {
  return serialize(async () => {
    const index = await readIndex();
    const removed = index.filter(item => item.owner !== keepOwner);
    const keys = [...new Set(removed.flatMap(item => item.keys))];
    for (const key of keys) await SecureStore.deleteItemAsync(`ntfy-${key}`);
    const kept = index.filter(item => item.owner === keepOwner);
    if (kept.length) await SecureStore.setItemAsync(indexKey, JSON.stringify(kept), options);
    else await SecureStore.deleteItemAsync(indexKey);
    return kept.flatMap(item => item.keys);
  });
}
