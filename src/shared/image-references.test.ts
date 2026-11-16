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
  it('숨은 첨부 context 뒤에 저장된 이미지 suffix를 보존한다', () => {
    const raw = '@file:/server/input.txt\n\nQA mixed\n\n--- Attached Context ---\n📄 @file:/server/input.txt (40 bytes)\n```text\n[Image attached at: /hidden.png]\n[screenshot]\n```\n\n[Image attached at: /server/qa.png]\n[screenshot]';
    expect(extractImageRefs(raw)).toEqual({ cleanText: '@file:/server/input.txt\n\nQA mixed', paths: ['/server/qa.png'] });
  });
  it('파일 context가 닫힌 뒤 이미지 표식과 마지막 일반 문장이 오면 이미지를 보존한다', () => {
    const note = '일반'.repeat(82);
    const raw = `@file:/server/input.txt\n\nQA mixed\n\n--- Attached Context ---\n📄 @file:/server/input.txt (40 bytes)\n\`\`\`text\n[Image attached at: /hidden.png]\n[screenshot]\n\`\`\`\n\n[Image attached at: /server/qa.png]\n[screenshot]\n${note}`;
    expect(note).toHaveLength(164);
    expect(extractImageRefs(raw)).toEqual({ cleanText: '@file:/server/input.txt\n\nQA mixed', paths: ['/server/qa.png'] });
  });
  it('닫힌 파일 context 뒤의 다중 이미지와 같은 수의 screenshot을 읽는다', () => {
    const raw = '질문\n\n--- Attached Context ---\n📄 @file:/a.txt (5 bytes)\n```text\n내용\n```\n\n[Image attached at: /one.png]\n[Image attached at: /two.png]\n[screenshot]\n[screenshot]\n이어진 문장';
    expect(extractImageRefs(raw)).toEqual({ cleanText: '@file:/a.txt\n\n질문', paths: ['/one.png', '/two.png'] });
  });
  it('파일 내부 인용, 개수 불일치, 추가 표식과 뒤따르는 파일 블록은 허용하지 않는다', () => {
    const prefix = '질문\n\n--- Attached Context ---\n📄 @file:/a.txt (5 bytes)\n```text\n내용\n```\n\n';
    for (const tail of [
      '[Image attached at: /one.png]\n[Image attached at: /two.png]\n[screenshot]\n이어진 문장',
      '[Image attached at: /one.png]\n[screenshot]\n[screenshot]',
      '[Image attached at: /one.png]\n[screenshot]\n[Image attached at: /two.png]',
      '[Image attached at: /one.png]\n[screenshot]\n📄 @file:/next.txt (2 bytes)',
      '[Image attached at: /one.png]\n[screenshot]\n📄 @file:/next.txt (2 bytes)\n```text\n내용\n```',
      '[Image attached at: /one.png]\n[screenshot]\n```text',
      '[Image attached at: /one.png]\n[screenshot]\n인용 내용\n```text\n남은 파일 본문\n```',
    ]) expect(extractImageRefs(prefix + tail).paths).toEqual([]);
    const quoted = '질문\n\n--- Attached Context ---\n📄 @file:/a.txt (5 bytes)\n```text\n인용\n\n[Image attached at: /hidden.png]\n[screenshot]\n문장\n```';
    expect(extractImageRefs(quoted).paths).toEqual([]);
    const noFile = '질문\n\n--- Attached Context ---\n```text\n내용\n```\n\n[Image attached at: /hidden.png]\n[screenshot]\n문장';
    expect(extractImageRefs(noFile).paths).toEqual([]);
  });
  it('파일 내용의 가짜 닫는 fence와 이미지 표식 뒤에 다시 열린 fence는 무시한다', () => {
    const raw = '질문\n\n--- Attached Context ---\n📄 @file:/a.txt (80 bytes)\n```text\n파일 시작\n```\n\n[Image attached at: /hidden.png]\n[screenshot]\n가짜 설명\n```text\n파일 나머지\n```';
    expect(extractImageRefs(raw).paths).toEqual([]);
  });
  it('이미지 힌트와 screenshot을 각각 묶어 같은 수로 남긴 다중 첨부를 읽는다', () => {
    const raw = '질문\n\n--- Attached Context ---\n내용\n\n[Image attached at: /one.png]\n[Image attached: /two.png]\n[screenshot]\n[screenshot]';
    expect(extractImageRefs(raw)).toEqual({ cleanText: '질문', paths: ['/one.png', '/two.png'] });
    expect(extractImageRefs(raw.replace(/\n/g, '\r\n'))).toEqual({ cleanText: '질문', paths: ['/one.png', '/two.png'] });
  });
  it('이미 표시된 @image와 같은 suffix 경로는 중복해 표시하지 않는다', () => {
    const raw = '@image:/one.png\n질문\n\n--- Attached Context ---\n내용\n\n[Image attached at: /one.png]\n[screenshot]';
    expect(extractImageRefs(raw)).toEqual({ cleanText: '질문', paths: ['/one.png'] });
  });
  it('숨은 context 중간 인용이나 개수가 맞지 않는 suffix는 이미지로 취급하지 않는다', () => {
    const prefix = '질문\n\n--- Attached Context ---\n';
    for (const context of [
      '인용\n\n[Image attached at: /middle.png]\n[screenshot]\n뒤쪽 내용',
      '📄 @file:/server/input.txt (40 bytes)\n```text\n\n[Image attached at: /middle.png]\n[screenshot]\n```',
      '내용\n\n[Image attached at: /one.png]\n[Image attached at: /two.png]\n[screenshot]',
      '내용\n\n[Image attached at: /one.png]\n[screenshot]\n[screenshot]',
      '내용\n\n[Image attached at: /one.png]',
      '문장 안의 [Image attached at: /quoted.png]\n[screenshot]',
    ]) expect(extractImageRefs(prefix + context).paths).toEqual([]);
  });
});
