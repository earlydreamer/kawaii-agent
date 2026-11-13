export type ServerInputResult = { ok: true; url: string } | { ok: false; message: string };

const SCHEME_MESSAGE = 'http:// 또는 https:// 로 시작하는 주소를 넣어줘.';

// 사용자 입력 오류만 거른다. 최종 검증과 정규화 기준은 protocol.ts의 gatewayBase다.
export function normalizeServerInput(raw: string): ServerInputResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, message: '서버 주소를 넣어줘.' };
  if (!/^https?:\/\//i.test(trimmed)) return { ok: false, message: SCHEME_MESSAGE };
  try {
    return { ok: true, url: new URL(trimmed).toString().replace(/\/+$/, '') };
  } catch {
    return { ok: false, message: SCHEME_MESSAGE };
  }
}
