/**
 * 모바일 로컬 세션 고정. 데스크톱 `controller.ts`의 setSessionPinned·pinnedForCurrentScope·hydratePinnedSessions 규칙을 따른다.
 * 고정은 서버 pinned와 별개이며, 연결 스코프(baseUrl+profile)마다 따로 저장된다.
 */
import * as SecureStore from 'expo-secure-store';
import { HttpError } from '../auth/auth-owner';
import { isCronRunSessionId, isSyntheticCronOutput } from '../../../../../src/shared/cron-run';

/** 데스크톱 `src/shared/protocol.ts`의 SessionPin과 같은 필드. 모바일은 그 파일을 import하지 않는다. */
export interface SessionPin {
  id: string;
  source?: 'cron';
  title?: string;
  preview?: string;
  /** 고정한 시각 epoch ms */
  pinnedAt: number;
  /** 최근 정확한 ID 조회에서 서버가 세션을 찾지 못함 — 항목을 지우지 않고 표시만 둔다. */
  missing?: boolean;
}

/** 데스크톱 `PINNED_SESSIONS_PER_SCOPE`와 같은 값. */
export const PINNED_SESSIONS_PER_SCOPE = 50;

const storageKey = 'kawaii-hermes-pins';
// 연결 정보와 같은 이유로 이 기기에만 둔다 (auth-owner.ts와 동일 옵션).
const storeOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

type PinMap = Record<string, SessionPin[]>;

/** 스코프 키. 연결 대상과 프로필 쌍이 같아야 같은 고정 목록을 쓴다. */
export function pinScope(baseUrl: string, profile?: string): string {
  return `${baseUrl}|${profile ?? ''}`;
}

/** 저장된 맵을 읽는다. 손상된 JSON이나 형식이 다른 값은 빈 맵으로 본다. */
async function readMap(): Promise<PinMap> {
  const raw = await SecureStore.getItemAsync(storageKey);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as PinMap : {};
  } catch {
    return {};
  }
}

/** 빈 스코프는 키째 지우고, 맵이 비면 항목 전체를 지운다. */
async function writeMap(map: PinMap): Promise<void> {
  const scopes = Object.keys(map);
  if (!scopes.length) {
    await SecureStore.deleteItemAsync(storageKey);
    return;
  }
  await SecureStore.setItemAsync(storageKey, JSON.stringify(map), storeOptions);
}

// 같은 저장 항목에 대한 읽기-수정-쓰기가 겹치면 뒤 쓰기가 앞 쓰기를 지우므로 직렬화한다.
let chain: Promise<unknown> = Promise.resolve();
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(task);
  chain = run.catch(() => undefined);
  return run;
}

export async function loadPins(scope: string): Promise<SessionPin[]> {
  return (await readMap())[scope] ?? [];
}

export interface PinItem {
  id: string;
  source?: string;
  title?: string;
  preview?: string;
}

const trimmedOrUndefined = (value: string | undefined) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/** 세션 하나의 고정을 켜거나 끈다. 결과는 저장된 스코프 목록이다. */
export function togglePin(scope: string, item: PinItem, pinned: boolean, now = Date.now()): Promise<SessionPin[]> {
  return serialize(async () => {
    if (typeof item.id !== 'string' || !item.id.trim()) throw new Error('선택한 세션이 없어요.');
    if (pinned && isSyntheticCronOutput(item.id, item.source)) throw new Error('자동 실행 출력은 고정할 수 없어요.');

    const map = await readMap();
    const list = [...(map[scope] ?? [])];
    const index = list.findIndex(pin => pin.id === item.id);
    if (pinned && index === -1) {
      if (list.length >= PINNED_SESSIONS_PER_SCOPE) {
        throw new Error(`고정은 스코프당 ${PINNED_SESSIONS_PER_SCOPE}개까지예요. 먼저 다른 고정을 해제해주세요.`);
      }
      const title = trimmedOrUndefined(item.title);
      const preview = trimmedOrUndefined(item.preview);
      const isCron = item.source === 'cron' || isCronRunSessionId(item.id);
      list.push({
        id: item.id,
        ...(isCron ? { source: 'cron' as const } : {}),
        ...(title ? { title } : {}),
        ...(preview ? { preview } : {}),
        pinnedAt: now,
      });
    } else if (!pinned && index !== -1) {
      list.splice(index, 1);
    } else {
      return list;
    }

    if (list.length) map[scope] = list;
    else delete map[scope];
    await writeMap(map);
    return list;
  });
}

/** 목록에 있는 고정은 최신 제목·미리보기로 갱신하고 missing 표시를 지운다. 저장하지 않는다. */
export function mergePinsWithList(pins: SessionPin[], sessions: { id: string; title?: string; preview?: string }[]): SessionPin[] {
  const rows = new Map(sessions.map(session => [session.id, session]));
  return pins.map((pin) => {
    const row = rows.get(pin.id);
    if (!row) return pin;
    const { missing: _missing, ...rest } = pin;
    return { ...rest, title: row.title ?? pin.title, preview: row.preview ?? pin.preview };
  });
}

/**
 * 목록 밖 고정을 단건 조회로 갱신한 값을 원래 id 키로 돌려준다. 저장하지 않는다.
 * 조회 중에도 사용자가 고정을 바꿀 수 있으므로, 실제 저장은 saveHydratedPins가 현재 목록을 다시 읽어 반영한다.
 * - profile이 없으면 조회하지 않고 빈 맵을 돌려준다.
 * - 응답 profile이 다르면 그 고정은 바꾸지 않는다.
 * - 응답 id가 다르면(압축 tip) 그 id로 옮기고 pinnedAt을 유지한다.
 * - 404·410이면 지우지 않고 missing: true로 표시한다. 다른 오류는 갱신하지 않는다.
 */
export async function hydratePins(
  pins: SessionPin[],
  listedIds: Set<string>,
  detail: (id: string) => Promise<unknown>,
  profile: string | undefined,
): Promise<Map<string, SessionPin>> {
  const updates = new Map<string, SessionPin>();
  if (!profile) return updates;

  await Promise.all(pins.filter(pin => !listedIds.has(pin.id)).map(async (pin) => {
    try {
      const row = (await detail(pin.id) ?? {}) as Record<string, unknown>;
      if (typeof row.profile === 'string' && row.profile !== profile) return;
      const id = typeof row.id === 'string' && row.id.trim() ? row.id : pin.id;
      const title = typeof row.title === 'string' && row.title ? row.title : pin.title;
      const preview = typeof row.preview === 'string' && row.preview ? row.preview : pin.preview;
      const isCron = row.source === 'cron' || pin.source === 'cron';
      updates.set(pin.id, {
        id,
        pinnedAt: pin.pinnedAt,
        ...(isCron ? { source: 'cron' as const } : {}),
        ...(title ? { title } : {}),
        ...(preview ? { preview } : {}),
      });
    } catch (error) {
      if (error instanceof HttpError && (error.statusCode === 404 || error.statusCode === 410)) {
        updates.set(pin.id, { ...pin, missing: true });
      }
    }
  }));
  return updates;
}

/**
 * hydratePins 결과를 저장한다. 직렬화 안에서 현재 저장된 목록을 다시 읽고 원래 id 키로 적용하므로,
 * 조회 중 해제된 고정은 되살아나지 않고 새로 고정된 항목은 지워지지 않는다 (데스크톱 hydratePinnedSessions와 같은 방식).
 */
export function saveHydratedPins(scope: string, updates: Map<string, SessionPin>, listSources?: Map<string, string>): Promise<void> {
  return serialize(async () => {
    const map = await readMap();
    const current = map[scope];
    if (!current?.length) return;
    const merged: SessionPin[] = [];
    const seen = new Set<string>();
    for (const pin of current) {
      const next = updates.get(pin.id) ?? pin;
      const withSource = listSources?.get(next.id) === 'cron' && next.source !== 'cron'
        ? { ...next, source: 'cron' as const } : next;
      // 이전된 id가 이미 있으면 먼저 저장된 항목을 살리고 나머지는 버린다.
      if (seen.has(withSource.id)) continue;
      seen.add(withSource.id);
      merged.push(withSource);
    }
    if (JSON.stringify(merged) === JSON.stringify(current)) return;
    if (merged.length) map[scope] = merged;
    else delete map[scope];
    await writeMap(map);
  });
}
