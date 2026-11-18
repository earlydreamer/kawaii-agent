/**
 * 모바일 마지막 연결 스코프 저장: 서버·프로필과 추적 중인 세션 id·source 힌트만 둔다.
 * 메시지 본문과 토큰은 저장하지 않는다. 연결 정보와 같은 이유로 이 기기에만 둔다 (auth-owner.ts와 동일 옵션).
 */
import * as SecureStore from 'expo-secure-store';

export interface TrackedSessionRef {
  id: string;
  source?: string;
}

export interface SessionScope {
  baseUrl: string;
  profile: string;
  focused?: string;
  tracked: TrackedSessionRef[];
}

const storageKey = 'kawaii-hermes-scope';
const storeOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

function parseRef(value: unknown): TrackedSessionRef | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { id, source } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !id) return null;
  if (source !== undefined && typeof source !== 'string') return null;
  return source === undefined ? { id } : { id, source };
}

function parseScope(value: unknown): SessionScope | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { baseUrl, profile, focused, tracked } = value as Record<string, unknown>;
  if (typeof baseUrl !== 'string' || typeof profile !== 'string') return null;
  if (focused !== undefined && typeof focused !== 'string') return null;
  if (!Array.isArray(tracked)) return null;
  const refs = tracked.map(parseRef);
  if (refs.some(ref => ref === null)) return null;
  return { baseUrl, profile, ...(focused === undefined ? {} : { focused }), tracked: refs as TrackedSessionRef[] };
}

/** 저장값을 읽는다. 없거나 깨졌거나 형식이 다르면 null이다. */
export async function loadScope(): Promise<SessionScope | null> {
  try {
    const raw = await SecureStore.getItemAsync(storageKey);
    if (!raw) return null;
    return parseScope(JSON.parse(raw));
  } catch {
    return null;
  }
}

// 읽기-수정-쓰기가 겹치면 뒤 쓰기가 앞 쓰기를 덮으므로 쓰기와 지우기를 한 줄로 직렬화한다.
let chain: Promise<unknown> = Promise.resolve();
function serialize(task: () => Promise<void>): Promise<void> {
  const run = chain.then(task);
  chain = run.catch(() => undefined);
  return run;
}

export function saveScope(scope: SessionScope): Promise<void> {
  return serialize(() => SecureStore.setItemAsync(storageKey, JSON.stringify(scope), storeOptions));
}

export function clearScope(): Promise<void> {
  return serialize(() => SecureStore.deleteItemAsync(storageKey));
}
