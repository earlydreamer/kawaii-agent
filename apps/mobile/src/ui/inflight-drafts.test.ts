import { describe, expect, it } from 'vitest';
import { SendFailure, type SendResult } from '../core/sessions/send-result';
import { finishDraftSend, InflightDrafts, visibleScopedDraft } from './inflight-drafts';

function deferred() {
  let resolve!: (value: SendResult) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<SendResult>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe('전송 중 초안', () => {
  it('홈 입력은 같은 범위에서만 보이고 인증 만료 중에는 숨는다', () => {
    const first = {}, second = {};
    const draft = { scope: first, text: '이전 연결 입력' };
    expect(visibleScopedDraft(draft, first, true)).toBe('이전 연결 입력');
    expect(visibleScopedDraft(draft, first, false)).toBe('');
    expect(visibleScopedDraft(draft, second, true)).toBe('');
    expect(visibleScopedDraft(draft, null, true)).toBe('');
  });
  it('늦은 명시 거절은 이후 쓴 글을 덮지 않고 원래 글 앞에 복원한다', async () => {
    const drafts = new InflightDrafts();
    const scope = {};
    drafts.activate(scope);
    const token = drafts.begin(scope, 's1', '  원래 글  ')!;
    const pending = deferred();
    const finish = finishDraftSend(drafts, 's1', token, () => pending.promise);
    drafts.updateText('s1', '새 글');
    pending.reject(new SendFailure('rejected', '서버 거절'));
    await finish;
    expect(drafts.get('s1')).toMatchObject({ text: '  원래 글  \n\n새 글', sending: false });
  });

  it('미전송은 화면을 떠난 뒤에도 해당 대화 초안으로 돌려준다', async () => {
    const drafts = new InflightDrafts();
    const scope = {};
    drafts.activate(scope);
    const token = drafts.begin(scope, 'new-session', '홈 입력')!;
    await finishDraftSend(drafts, 'new-session', token, async () => 'not-sent');
    expect(drafts.get('new-session')).toMatchObject({ text: '홈 입력', sending: false });
    // 완료 스냅샷을 읽은 직후에도 사용자가 입력하면, 수거 시점의 최신 글을 돌려준다.
    drafts.updateText('new-session', '홈 입력과 추가 입력');
    expect(drafts.consume('new-session', token)).toEqual({ text: '홈 입력과 추가 입력', tray: [] });
    expect(drafts.get('new-session')).toBeUndefined();
  });

  it.each(['sent', 'uncertain', 'unexpected'] as const)('%s 결과는 보낸 글을 되돌리지 않고 새 글은 남긴다', async outcome => {
    const drafts = new InflightDrafts();
    const scope = {};
    drafts.activate(scope);
    const token = drafts.begin(scope, 's1', '원래 글')!;
    drafts.updateText('s1', '새 글');
    await finishDraftSend(drafts, 's1', token, async () => {
      if (outcome === 'uncertain') throw new SendFailure('uncertain', '접수 미확인');
      if (outcome === 'unexpected') throw new Error('예상하지 못한 오류');
      return 'sent';
    });
    expect(drafts.get('s1')).toMatchObject({ text: '새 글', sending: false });
  });

  it('로그인 범위 변경 뒤 늦은 이전 완료는 같은 id의 새 초안을 바꾸지 않는다', async () => {
    const drafts = new InflightDrafts();
    const oldScope = {}, newScope = {};
    drafts.activate(oldScope);
    const old = drafts.begin(oldScope, 's1', '이전 글')!;
    const pending = deferred();
    const finish = finishDraftSend(drafts, 's1', old, () => pending.promise);
    drafts.activate(newScope);
    expect(drafts.begin(oldScope, 's1', '오래된 입력')).toBeNull();
    const current = drafts.begin(newScope, 's1', '새 범위 글')!;
    drafts.updateText('s1', '새 입력');
    pending.reject(new SendFailure('rejected', '이전 거절'));
    await finish;
    expect(drafts.get('s1')).toMatchObject({ text: '새 입력', sending: true, token: current });
  });
});
