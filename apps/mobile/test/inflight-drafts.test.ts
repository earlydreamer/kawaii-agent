import { describe, expect, it } from 'vitest';
import { InflightDrafts } from '../src/ui/inflight-drafts';
import type { Attachment } from '../src/core/attachments/attachment';

const file: Attachment = { kind: 'file', id: 'one', name: 'a', size: 1, dataUrl: 'data:text/plain;base64,QQ==' };

describe('화면 이탈 중 전송 초안', () => {
  it.each(['rejected', 'not-sent'] as const)('%s이면 후속 입력을 덮지 않고 원래 글도 복원한다', outcome => {
    const drafts = new InflightDrafts();
    const token = drafts.begin('a', '원래 글', []);
    drafts.updateText('a', '새 글');
    drafts.finish('a', token, outcome);
    expect(drafts.get('a')).toMatchObject({ text: '원래 글\n\n새 글', tray: [], sending: false });
    drafts.consume('a', token);
    expect(drafts.get('a')).toBeUndefined();
  });
  it.each(['sent', 'uncertain'] as const)('%s이면 보낸 첨부는 비우고 사용자가 고친 입력은 유지한다', outcome => {
    const drafts = new InflightDrafts();
    const token = drafts.begin('a', '보낸 글', [file]);
    drafts.updateText('a', '고친 글');
    drafts.finish('a', token, outcome);
    expect(drafts.get('a')).toMatchObject({ text: '고친 글', tray: [], sending: false });
  });
  it('거절된 첨부와 글을 재진입까지 유지하고 다른 스코프의 늦은 완료는 폐기한다', () => {
    const drafts = new InflightDrafts();
    const first = drafts.begin('a', '글', [file]);
    drafts.finish('a', first, 'rejected');
    expect(drafts.get('a')).toMatchObject({ text: '글', tray: [file] });
    drafts.clear();
    const next = drafts.begin('a', '새 범위', [file]);
    drafts.finish('a', first, 'uncertain');
    expect(drafts.get('a')).toMatchObject({ text: '새 범위', sending: true, token: next });
  });
});
