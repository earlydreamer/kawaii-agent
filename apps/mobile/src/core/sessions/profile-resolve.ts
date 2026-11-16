/**
 * 프로필 입력을 비웠을 때 목록·자동 실행 REST가 쓸 프로필 id를 공식 `GET /api/profiles/active`의 `current`에서 읽는다.
 * 세션 목록 REST 슬라이스와 자동 실행은 profile 쿼리가 있어야 하므로, 비워 둔 채로는 WS 목록과 안내 문구로만 남는다.
 *
 * 응답 모양: `{ active, current }`. `current`는 이 서버가 실제로 묶여 있는 프로필 이름이다(`get_active_profile_name()`:
 * 기본 홈이면 "default", `profiles/<name>`이면 그 name, 그 밖의 홈이면 "custom"). `active`는 `hermes profile use`가 적는 고정 기본값이라 쓰지 않는다.
 * 공식 Desktop도 `current || 'default'`를 실행 중인 서버의 프로필로 쓴다(`apps/desktop/src/store/profile.ts` `refreshActiveProfile`).
 * `GET /api/profiles`의 `is_default`는 "~/.hermes 기본 홈 행"이라는 뜻이라 이 서버의 프로필과 같지 않을 수 있으므로 읽지 않는다.
 * `"custom"`은 이름이 없는 홈이라 REST profile 쿼리로 보낼 수 없어 해석하지 않는다.
 *
 * 해석한 값은 REST(목록·고정 보강·자동 실행)에만 쓴다. 세션 열기·만들기·WS 목록은 프로필 없이 가며, 서버는 이를 launch 프로필로 읽는다.
 * `current`가 launch 프로필이므로 두 경로는 같은 프로필을 읽는다.
 */

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {};

/** 서버가 묶여 있는 프로필 name. 형식이 어긋나거나 비었거나 `custom`이면 null이다. */
export function parseCurrentProfile(payload: unknown): string | null {
  const current = asRecord(payload).current;
  if (typeof current !== 'string') return null;
  const name = current.trim();
  return name && name !== 'custom' ? name : null;
}

/**
 * 목록·자동 실행 REST가 쓸 프로필 id. 사용자가 적은 프로필은 건드리지 않는다.
 * 비어 있으면 서버의 현재 프로필을 읽고, 엔드포인트가 없거나 실패하거나 쓸 값이 없으면 null이다(기존 WS 경로 유지).
 */
export async function resolveProfile(typed: string, rest: (path: string) => Promise<unknown>): Promise<string | null> {
  const profile = typed.trim();
  if (profile) return profile;
  try {
    return parseCurrentProfile(await rest('/api/profiles/active'));
  } catch {
    return null;
  }
}
