import { describe, expect, it } from 'vitest';
import { alertTarget, matchesNoticeRequest } from './notification-routing';

describe('알림에서 최신 상태로 이동', () => {
  const scope = 'a'.repeat(64);
  it('ntfy 알림은 식별자 없는 자동 실행으로만 연결하고 본문과 링크를 버린다', () => {
    expect(alertTarget({ kind: 'ntfy', scope, message: 'secret', click: 'https://outside', storedId: 'forged' }))
      .toEqual({ kind: 'ntfy', scope });
    expect(alertTarget({ kind: 'request', scope, wireId: 'wire' })).toBeUndefined();
    expect(alertTarget({ kind: 'ntfy', scope: 'invalid' })).toBeUndefined();
  });
  it('허용·질문은 현재 세션과 wire ID가 모두 같고 stale이 아닐 때만 초점 후보가 된다', () => {
    const target = { storedId: 'session-a', wireId: 'wire' };
    expect(matchesNoticeRequest({ ...target, stale: false }, target)).toBe(true);
    expect(matchesNoticeRequest({ ...target, storedId: 'session-b', stale: false }, target)).toBe(false);
    expect(matchesNoticeRequest({ ...target, wireId: 'other', stale: false }, target)).toBe(false);
    expect(matchesNoticeRequest({ ...target, stale: true }, target)).toBe(false);
  });
});
