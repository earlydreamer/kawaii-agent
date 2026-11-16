import { describe, expect, it } from 'vitest';
import { extractImageRefs } from './image-references';
import { lastReplyTarget } from './session-rewrite';

describe('이력 이미지 참조', () => {
  it.each(['@image:"/a b.png"', "@image:'/a b.png'", '@image:`/a b.png`', '@image:/a.png', '[Image attached at: /a b.png]'])
  ('session-rewrite가 읽는 %s 경로와 같다', ref => {
    const raw = `${ref}\n질문`;
    const rewrite = lastReplyTarget([{ role: 'user', text: raw, row_id: 1 }, { role: 'assistant', text: '답' }]);
    expect(extractImageRefs(raw)).toEqual({ cleanText: '질문', paths: rewrite.imagePaths });
  });
  it('레거시 이미지 바로 뒤 screenshot 표식을 제거하고 이미지 전용 행을 보존할 경로를 돌려준다', () => {
    expect(extractImageRefs('[Image attached at: /tmp/a.png]\n[screenshot]')).toEqual({ cleanText: '', paths: ['/tmp/a.png'] });
  });
  it('일반 본문의 screenshot 표식은 제거하지 않는다', () => {
    expect(extractImageRefs('질문\n[screenshot]')).toEqual({ cleanText: '질문\n[screenshot]', paths: [] });
  });
});
