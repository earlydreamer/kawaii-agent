import { gatewayBase } from '../protocol';

export type ServerInputResult = { ok: true; url: string } | { ok: false; message: string };

// 입력 오류만 여기서 거르고, 정규화와 최종 검증은 protocol.ts의 gatewayBase를 그대로 쓴다.
export function normalizeServerInput(raw: string): ServerInputResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, message: '서버 주소를 넣어줘.' };
  if (!/^https:\/\//i.test(trimmed)) return { ok: false, message: 'https:// 로 시작하는 주소를 넣어줘.' };
  try {
    return { ok: true, url: gatewayBase(trimmed) };
  } catch (failure) {
    return { ok: false, message: failure instanceof Error ? failure.message : '서버 주소를 확인해줘.' };
  }
}
