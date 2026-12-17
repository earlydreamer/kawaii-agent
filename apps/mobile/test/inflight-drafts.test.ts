import { describe, expect, it } from 'vitest';
import { InflightDrafts } from '../src/ui/inflight-drafts';
import type { Attachment } from '../src/core/attachments/attachment';

const scope = {};
const file: Attachment = { kind: 'file', id: 'one', name: 'a', size: 1, dataUrl: 'data:text/plain;base64,QQ==' };
const createDrafts = () => { const drafts = new InflightDrafts(); drafts.activate('profile-a'); return drafts; };

describe('화면 이탈 중 전송 초안', () => {
  it.each(['rejected', 'not-sent'] as const)('%s이면 후속 입력을 덮지 않고 원래 글도 복원한다', outcome => {
    const drafts = createDrafts();
    const token = drafts.begin('a', '원래 글', []);
    drafts.updateText('a', '새 글');
    drafts.finish('a', token, outcome);
    expect(drafts.get('a')).toMatchObject({ text: '원래 글\n\n새 글', tray: [], sending: false });
    drafts.updateText('a', '수정한 초안');
    expect(drafts.get('a')?.text).toBe('수정한 초안');
  });
  it('시작하면 보낸 글은 입력칸에서 비우고 트레이는 그대로 보관한다', () => {
    const drafts = createDrafts();
    drafts.begin('a', '보낸 글', [file]);
    expect(drafts.get('a')).toMatchObject({ text: '', tray: [file], sending: true, sentText: '보낸 글' });
  });
  describe('첨부와 함께 보낸 경우', () => {
    it.each(['sent', 'uncertain'] as const)('%s이면 보낸 글을 복원하지 않고 보낸 첨부만 비운다(후속 입력 없음)', outcome => {
      const drafts = createDrafts();
      const token = drafts.begin('a', '보낸 글', [file]);
      drafts.finish('a', token, outcome);
      expect(drafts.get('a')).toMatchObject({ text: '', tray: [], sending: false });
    });
    it.each(['sent', 'uncertain'] as const)('%s이면 업로드 중 새로 쓴 글만 남긴다', outcome => {
      const drafts = createDrafts();
      const token = drafts.begin('a', '보낸 글', [file]);
      drafts.updateText('a', '새로 쓴 글');
      drafts.finish('a', token, outcome);
      expect(drafts.get('a')).toMatchObject({ text: '새로 쓴 글', tray: [], sending: false });
    });
    it.each(['rejected', 'not-sent'] as const)('%s이고 입력이 비어 있으면 보낸 글과 첨부를 되돌린다', outcome => {
      const drafts = createDrafts();
      const token = drafts.begin('a', '보낸 글', [file]);
      drafts.finish('a', token, outcome);
      expect(drafts.get('a')).toMatchObject({ text: '보낸 글', tray: [file], sending: false });
    });
    it.each(['rejected', 'not-sent'] as const)('%s이고 업로드 중 글을 지웠다 다시 비워도 되돌린다', outcome => {
      const drafts = createDrafts();
      const token = drafts.begin('a', '보낸 글', [file]);
      drafts.updateText('a', '새 글');
      drafts.updateText('a', '  ');
      drafts.finish('a', token, outcome);
      expect(drafts.get('a')).toMatchObject({ text: '보낸 글\n\n  ', tray: [file] });
    });
    it.each(['rejected', 'not-sent'] as const)('%s이고 업로드 중 새로 쓴 글이 있으면 보낸 글을 그 앞에 합쳐 되돌리고 첨부를 유지한다', outcome => {
      const drafts = createDrafts();
      const token = drafts.begin('a', '보낸 글', [file]);
      drafts.updateText('a', '새로 쓴 글');
      drafts.finish('a', token, outcome);
      expect(drafts.get('a')).toMatchObject({ text: '보낸 글\n\n새로 쓴 글', tray: [file], sending: false });
    });
    it('첨부 없는 글은 미전송·거절이면 이후 글과 합쳐 되돌린다', () => {
      const drafts = createDrafts();
      const token = drafts.begin('a', '보낸 글', []);
      drafts.finish('a', token, 'rejected');
      expect(drafts.get('a')).toMatchObject({ text: '보낸 글', tray: [] });
    });
    it('첨부 없는 글도 이후에 쓴 글이 있으면 앞에 합쳐 되돌린다', () => {
      const drafts = createDrafts();
      const token = drafts.begin('a', '보낸 글', []);
      drafts.updateText('a', '새로 쓴 글');
      drafts.finish('a', token, 'not-sent');
      expect(drafts.get('a')).toMatchObject({ text: '보낸 글\n\n새로 쓴 글', tray: [] });
    });
  });
  it('거절된 첨부와 글을 재진입까지 유지하고 다른 스코프의 늦은 완료는 폐기한다', () => {
    const drafts = new InflightDrafts();
    drafts.activate(scope);
    const first = drafts.begin(scope, 'a', '글', [file])!;
    drafts.finish('a', first, 'rejected');
    expect(drafts.get('a')).toMatchObject({ text: '글', tray: [file] });
    drafts.activate(null);
    drafts.activate(scope);
    const next = drafts.begin(scope, 'a', '새 범위', [file])!;
    drafts.finish('a', first, 'uncertain');
    expect(drafts.get('a')).toMatchObject({ text: '', sentText: '새 범위', sending: true, token: next });
  });
  it('미전송 글과 첨부를 세션별로 보관하고 진행 중인 전송을 이탈 시 덮지 않는다', () => {
    const drafts = createDrafts();
    drafts.save('a', '초안 A', [file]);
    drafts.save('b', '초안 B', []);
    expect(drafts.get('a')).toMatchObject({ text: '초안 A', tray: [file] });
    expect(drafts.get('b')).toMatchObject({ text: '초안 B', tray: [] });
    const token = drafts.begin('a', '전송', []);
    drafts.save('a', '오래된 화면', [file]);
    expect(drafts.get('a')).toMatchObject({ token, sending: true, sentText: '전송' });
    drafts.clear();
    expect(drafts.get('a')).toBeUndefined();
  });
  it('전송이 끝난 직후 오래된 화면의 cleanup이 성공·실패 결과를 덮지 않는다', () => {
    const drafts = createDrafts();
    const sent = drafts.begin('a', '보낸 글', []);
    drafts.finish('a', sent, 'sent');
    drafts.save('a', '보낸 글', []);
    expect(drafts.get('a')).toMatchObject({ text: '', sending: false, sentText: '', sentIds: [] });
    const rejected = drafts.begin('b', '거절된 글', []);
    drafts.finish('b', rejected, 'rejected');
    drafts.save('b', '', []);
    expect(drafts.get('b')).toMatchObject({ text: '거절된 글', sending: false, sentText: '', sentIds: [] });
  });
  it('프로필 전환과 늦은 전송 결과를 원래 범위에 보관하고 잠긴 동안은 숨긴다', () => {
    const drafts = createDrafts();
    drafts.setHome('첫 프로필 홈 초안');
    const token = drafts.begin('same-id', '첫 프로필 전송', [file]);
    drafts.activate(null);
    expect(drafts.getHome()).toBe('');
    expect(drafts.get('same-id')).toBeUndefined();
    drafts.activate('profile-b');
    drafts.setHome('두 번째 홈 초안');
    drafts.save('same-id', '두 번째 대화 초안', []);
    drafts.finish('same-id', token, 'rejected');
    expect(drafts.get('same-id')?.text).toBe('두 번째 대화 초안');
    drafts.activate('profile-a');
    expect(drafts.getHome()).toBe('첫 프로필 홈 초안');
    expect(drafts.get('same-id')).toMatchObject({ text: '첫 프로필 전송', tray: [file], sending: false });
    drafts.clear();
    drafts.activate('profile-b');
    expect(drafts.getHome()).toBe('');
    expect(drafts.get('same-id')).toBeUndefined();
  });
});
