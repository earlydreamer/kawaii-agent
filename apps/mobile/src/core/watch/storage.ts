import * as SecureStore from 'expo-secure-store';
import type { WatchSettings } from './watch-bridge';

const indexKey = 'kawaii-hermes-watch-index';
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
type Entry = { owner: string; keys: string[] };
let queue: Promise<unknown> = Promise.resolve();
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = queue.then(operation);
  queue = result.catch(() => undefined);
  return result;
}

async function index(): Promise<Entry[]> {
  const raw = await SecureStore.getItemAsync(indexKey);
  if (!raw) return [];
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('워치 설정 목록을 읽지 못했어요.'); }
  if (!Array.isArray(value) || !value.every(row => row && typeof row.owner === 'string' && Array.isArray(row.keys)
    && row.keys.every((key: unknown) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)))) throw new Error('워치 설정 목록을 읽지 못했어요.');
  return value as Entry[];
}

export function saveWatchSettings(owner: string, key: string, settings: WatchSettings): Promise<void> {
  return serialize(async () => {
    const rows = await index();
    let row = rows.find(item => item.owner === owner);
    if (!row) { row = { owner, keys: [] }; rows.push(row); }
    if (!row.keys.includes(key)) row.keys.push(key);
    // 인덱스를 먼저 기록해 중간 실패 뒤에도 계정의 설정을 지울 수 있게 한다.
    await SecureStore.setItemAsync(indexKey, JSON.stringify(rows), options);
    await SecureStore.setItemAsync(`watch-${key}`, JSON.stringify(settings), options);
  });
}

export function pruneWatchSettings(owner: string | null): Promise<void> {
  return serialize(async () => {
    const rows = await index();
    for (const key of new Set(rows.filter(row => row.owner !== owner).flatMap(row => row.keys))) await SecureStore.deleteItemAsync(`watch-${key}`);
    const keep = rows.filter(row => row.owner === owner);
    if (keep.length) await SecureStore.setItemAsync(indexKey, JSON.stringify(keep), options);
    else await SecureStore.deleteItemAsync(indexKey);
  });
}
