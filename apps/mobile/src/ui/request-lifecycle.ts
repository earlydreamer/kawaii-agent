import type { RequestView } from '../core/sessions/session-registry';

/**
 * 요청 한 건의 수명. 답한 wireId도 서버가 replay로 다시 열 수 있고 그때 seq가 새로 붙으므로 wireId만으로는 같은 요청이 아니다.
 * 재연결로 다시 받은 미응답 요청은 seq가 유지된다.
 */
export interface RequestIdentity {
  scope: object | null;
  storedId: string;
  wireId: string;
  seq: number;
}

export interface AnswerDraftEntry extends RequestIdentity { answers: Record<string, string> }
/** 쓰던 답. 카드가 도킹 자리와 시트를 오가며 다시 마운트돼도 남도록 화면이 소유한다. */
export type AnswerDraft = { current: AnswerDraftEntry | null };

/** 전송 실패 안내. 시트가 닫혀도 같은 수명의 요청이 남아 있으면 도킹 자리나 안내 바에 유지한다. */
export interface RequestErrorEntry extends RequestIdentity { message: string }

/** 전체 시트로 연 요청. qid는 바로 입력할 질문이다. */
export interface OpenRequest extends RequestIdentity { qid?: string }

type RequestRef = Pick<RequestView, 'wireId' | 'seq'>;

const scopeTokens = new WeakMap<object, number>();
let lastScopeToken = 0;

/** 로그인 범위는 객체 자체로 구별하므로, 문자열 key에 넣을 수 있게 객체마다 고유한 번호를 붙인다. */
export function scopeToken(scope: object | null): number {
  if (!scope) return 0;
  let token = scopeTokens.get(scope);
  if (token === undefined) scopeTokens.set(scope, token = ++lastScopeToken);
  return token;
}

/** 요청 수명을 나타내는 문자열. 두 key가 같은 것과 sameRequest가 참인 것은 같은 뜻이다. */
export const requestKey = (identity: RequestIdentity): string =>
  JSON.stringify([scopeToken(identity.scope), identity.storedId, identity.wireId, identity.seq]);

/** 아직 대화를 모르는 요청은 실행 중인 세션 id로 구별한다. */
export const requestOwner = (request: Pick<RequestView, 'storedId' | 'runtimeSessionId'>): string => request.storedId ?? `runtime:${request.runtimeSessionId}`;

export const requestIdentity = (scope: object | null, storedId: string, request: RequestRef): RequestIdentity =>
  ({ scope, storedId, wireId: request.wireId, seq: request.seq });

export function sameRequest(a: RequestIdentity | null | undefined, b: RequestIdentity | null | undefined): boolean {
  return !!a && !!b && a.scope === b.scope && a.storedId === b.storedId && a.wireId === b.wireId && a.seq === b.seq;
}

export function savedAnswers(draft: AnswerDraftEntry | null | undefined, identity: RequestIdentity | undefined): Record<string, string> {
  return draft && sameRequest(draft, identity) ? draft.answers : {};
}

export function savedRequestError(
  entries: readonly RequestErrorEntry[] | RequestErrorEntry | null | undefined,
  identity: RequestIdentity | undefined,
): string {
  if (!entries || !identity) return '';
  const list = Array.isArray(entries) ? entries : [entries];
  return list.find(entry => sameRequest(entry, identity))?.message ?? '';
}

/** 현재 대화의 요청 목록에 같은 수명으로 남아 있을 때만 돌려준다. 사라졌거나 범위가 바뀌었으면 버린다. */
export function keepLive<T extends RequestIdentity>(kept: T | null | undefined, scope: object | null, storedId: string, requests: readonly RequestRef[]): T | undefined {
  return kept && requests.some(request => sameRequest(kept, requestIdentity(scope, storedId, request))) ? kept : undefined;
}
