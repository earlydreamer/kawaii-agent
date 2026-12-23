import { gatewayBase } from '../protocol';

export type ServerInputResult = { ok: true; url: string } | { ok: false; message: string };

// 입력 오류만 여기서 거르고, 정규화와 최종 검증은 protocol.ts의 gatewayBase를 그대로 쓴다.
export function normalizeServerInput(raw: string): ServerInputResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, message: '서버 주소를 입력해주세요.' };
  if (!/^https:\/\//i.test(trimmed)) return { ok: false, message: 'https:// 로 시작하는 주소를 입력해주세요.' };
  try {
    return { ok: true, url: gatewayBase(trimmed) };
  } catch (failure) {
    // URL 생성기의 TypeError(영문 'Invalid URL')는 사용자 문구로 바꾸고, 나머지 오류는 그 문구를 그대로 쓴다.
    if (failure instanceof TypeError) return { ok: false, message: 'https:// 로 시작하는 올바른 주소를 입력해주세요.' };
    return { ok: false, message: failure instanceof Error ? failure.message : '서버 주소를 확인해주세요.' };
  }
}
