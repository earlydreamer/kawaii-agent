import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

export interface ImageJournalScope { baseUrl: string; profile: string }
export interface ImageMarker { runtimeId: string; token: string }
export interface ImageJournal {
  load(scope: ImageJournalScope, storedId: string): Promise<ImageMarker[]>;
  mark(scope: ImageJournalScope, storedId: string, marker: ImageMarker): Promise<void>;
  clear(scope: ImageJournalScope, storedId: string, marker: ImageMarker): Promise<boolean>;
}

const storeOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const tails = new Map<string, Promise<unknown>>();
let nextToken = 0;

/** 서로 다른 시도의 표식은 늦은 완료가 지우지 못한다. */
export function imageMarkerToken(): string { return `${Crypto.randomUUID()}-${++nextToken}`; }

async function keyFor(scope: ImageJournalScope, storedId: string): Promise<string> {
  const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,
    JSON.stringify([scope.baseUrl, scope.profile, storedId]), { encoding: Crypto.CryptoEncoding.BASE64 });
  return `kawaii-hermes-image-${digest.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

function serialize<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const run = (tails.get(key) ?? Promise.resolve()).catch(() => undefined).then(operation);
  const tail = run.catch(() => undefined);
  tails.set(key, tail);
  void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
  return run;
}

async function read(key: string): Promise<ImageMarker[]> {
  const raw = await SecureStore.getItemAsync(key);
  if (raw === null) return [];
  const data: unknown = JSON.parse(raw);
  if (!Array.isArray(data) || data.some(item => !item || typeof item !== 'object'
    || typeof item.runtimeId !== 'string' || !item.runtimeId || typeof item.token !== 'string' || !item.token)) {
    throw new Error('이미지 전송 상태를 읽지 못했어요.');
  }
  return data as ImageMarker[];
}

/** 이미지 내용과 서버 경로는 쓰지 않는다. storage 오류는 빈 목록으로 바꾸지 않는다. */
export const imageJournal: ImageJournal = {
  async load(scope, storedId) {
    const key = await keyFor(scope, storedId);
    return serialize(key, () => read(key));
  },
  async mark(scope, storedId, marker) {
    const key = await keyFor(scope, storedId);
    return serialize(key, async () => {
      const items = await read(key);
      if (items.some(item => item.runtimeId === marker.runtimeId)) throw new Error('확인되지 않은 이미지가 있어요.');
      await SecureStore.setItemAsync(key, JSON.stringify([...items, marker]), storeOptions);
    });
  },
  async clear(scope, storedId, marker) {
    const key = await keyFor(scope, storedId);
    return serialize(key, async () => {
      const items = await read(key);
      const found = items.find(item => item.runtimeId === marker.runtimeId);
      if (!found) return true;
      if (found.token !== marker.token) return false;
      const next = items.filter(item => item !== found);
      if (next.length) await SecureStore.setItemAsync(key, JSON.stringify(next), storeOptions);
      else await SecureStore.deleteItemAsync(key);
      return true;
    });
  },
};
