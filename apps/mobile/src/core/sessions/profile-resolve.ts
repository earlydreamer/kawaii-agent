/**
 * 프로필 입력을 비웠을 때 쓸 서버 기본 프로필 id를 공식 `GET /api/profiles`에서 읽는다.
 * 세션 목록 REST 슬라이스와 자동 실행은 profile 쿼리가 있어야 하므로, 비워 둔 채로는 WS 목록과 안내 문구로만 남는다.
 *
 * 응답 모양: 데스크톱 `ProfileManagement.listProfiles`가 `{ profiles: [{ name, ... }] }`와 행마다 비어 있지 않은 name을 요구한다
 * (docs/hermes-api-contract.md #162, 테스트 픽스처는 name·path·has_env만 보인다).
 * 기본 프로필 표지는 데스크톱 파서·픽스처에는 없고 공식 계약 `vendor/hermes-shared`의 ProfileRow `is_default`에만 있다.
 * 그래서 `is_default: true`인 행이 정확히 하나일 때만 그 name을 쓰고, 그 밖에는 추측하지 않는다.
 */

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {};

/** 서버가 기본 프로필로 표시한 단 하나의 name. 형식이 어긋나거나 표지가 없거나 둘 이상이면 null이다. */
export function parseDefaultProfile(payload: unknown): string | null {
  const profiles = asRecord(payload).profiles;
  if (!Array.isArray(profiles)) return null;
  const names: string[] = [];
  for (const raw of profiles) {
    const row = asRecord(raw);
    if (typeof row.name !== 'string' || !row.name.trim()) return null;
    if (row.is_default === true) names.push(row.name.trim());
  }
  return names.length === 1 ? names[0] : null;
}

/**
 * 목록·자동 실행 REST가 쓸 프로필 id. 사용자가 적은 프로필은 건드리지 않는다.
 * 비어 있으면 서버 기본 프로필을 읽고, 엔드포인트가 없거나 실패하거나 쓸 값이 없으면 null이다(기존 WS 경로 유지).
 */
export async function resolveProfile(typed: string, rest: (path: string) => Promise<unknown>): Promise<string | null> {
  const profile = typed.trim();
  if (profile) return profile;
  try {
    return parseDefaultProfile(await rest('/api/profiles'));
  } catch {
    return null;
  }
}
