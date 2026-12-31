import { describe, expect, it } from 'vitest';
import { keepLive, requestIdentity, requestKey, requestOwner, sameRequest, savedAnswers, savedRequestError, scopeToken, type AnswerDraftEntry, type OpenRequest, type RequestErrorEntry } from '../src/ui/request-lifecycle';

const scope = { baseUrl: 'https://a.example', profile: 'p' };
const first = { wireId: 'w', seq: 1 };
const reopened = { wireId: 'w', seq: 2 };
const identity = requestIdentity(scope, 's1', first);
const draft: AnswerDraftEntry = { ...identity, answers: { q: '스테이징' } };
const open: OpenRequest = { ...identity, qid: 'q' };

describe('요청 수명', () => {
  it('같은 요청이면 도킹 카드와 시트가 쓰던 답을 함께 쓴다', () => {
    expect(savedAnswers(draft, requestIdentity(scope, 's1', { ...first }))).toEqual({ q: '스테이징' });
    expect(keepLive(draft, scope, 's1', [first])).toBe(draft);
    expect(keepLive(open, scope, 's1', [{ wireId: 'x', seq: 0 }, first])).toBe(open);
  });

  it('답해서 사라진 요청은 같은 wireId로 다시 열려도 답·시트·입력 위치를 되살리지 않는다', () => {
    expect(keepLive(draft, scope, 's1', [])).toBeUndefined();
    expect(keepLive(open, scope, 's1', [])).toBeUndefined();
    // 사라짐과 재등록이 한 번에 반영돼도 seq로 구별한다.
    expect(keepLive(draft, scope, 's1', [reopened])).toBeUndefined();
    expect(keepLive(open, scope, 's1', [reopened])?.qid).toBeUndefined();
    expect(savedAnswers(draft, requestIdentity(scope, 's1', reopened))).toEqual({});
    expect(requestKey(requestIdentity(scope, 's1', reopened))).not.toBe(requestKey(identity));
  });

  it('로그인 범위나 대화가 바뀌면 되살리지 않는다', () => {
    const relogin = { ...scope };
    for (const [nextScope, nextStored] of [[relogin, 's1'], [null, 's1'], [scope, 's2']] as const) {
      expect(keepLive(draft, nextScope, nextStored, [first])).toBeUndefined();
      expect(keepLive(open, nextScope, nextStored, [first])).toBeUndefined();
      expect(savedAnswers(draft, requestIdentity(nextScope, nextStored, first))).toEqual({});
    }
  });

  it('key가 같은 것과 같은 요청인 것은 언제나 같은 뜻이다', () => {
    const scopes = [scope, { ...scope }, null];
    // 구분자를 흉내 낸 값이 섞여도 다른 요청의 key와 겹치지 않는다.
    const identities = scopes.flatMap(owner => ['s1', 's1,"w"', 'runtime:s1'].flatMap(stored => ['w', 'w:1', '1'].flatMap(wireId => [1, 2].map(seq => requestIdentity(owner, stored, { wireId, seq })))));
    for (const a of identities) for (const b of identities) expect(requestKey(a) === requestKey({ ...b })).toBe(sameRequest(a, b));
    expect(scopeToken(null)).toBe(0);
    expect(scopeToken(scope)).toBe(scopeToken(scope));
  });

  it('대화를 모르는 요청은 실행 세션으로 구별한다', () => {
    expect(requestOwner({ storedId: 's1', runtimeSessionId: 'r1' })).toBe('s1');
    expect(requestOwner({ runtimeSessionId: 'r1' })).toBe('runtime:r1');
  });

  it('초안이나 식별자가 없으면 빈 답이다', () => {
    expect(savedAnswers(null, identity)).toEqual({});
    expect(savedAnswers(draft, undefined)).toEqual({});
    expect(keepLive(undefined, scope, 's1', [first])).toBeUndefined();
  });

  it('요청별 오류 안내 목록은 서로 다른 요청을 격리한다', () => {
    const other = requestIdentity(scope, 's1', { wireId: 'w2', seq: 1 });
    const errors: RequestErrorEntry[] = [
      { ...identity, message: 'failed-a' },
      { ...other, message: 'failed-b' },
    ];
    expect(savedRequestError(errors, identity)).toBe('failed-a');
    expect(savedRequestError(errors, other)).toBe('failed-b');
    expect(savedRequestError(errors, requestIdentity(scope, 's1', reopened))).toBe('');
    expect(savedRequestError(errors, undefined)).toBe('');
  });
});
