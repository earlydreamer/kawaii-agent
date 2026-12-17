import { describe, expect, it } from 'vitest';
import { markdownBlocks, markdownInline } from '../src/ui/markdown-model';

describe('모바일 대화의 Markdown 표시', () => {
  it('굵게·기울임·인라인 코드와 일반 문장을 순서대로 보존한다', () => {
    expect(markdownInline('확인 **중요** · `value` · *참고*')).toEqual([
      { kind: 'text', text: '확인 ' }, { kind: 'strong', text: '중요' }, { kind: 'text', text: ' · ' },
      { kind: 'code', text: 'value' }, { kind: 'text', text: ' · ' }, { kind: 'emphasis', text: '참고' },
    ]);
    expect(markdownInline('아직 **미완성')).toEqual([{ kind: 'text', text: '아직 **미완성' }]);
  });

  it('제목·목록·코드 블록과 문단의 원래 순서를 유지한다', () => {
    expect(markdownBlocks('# 제목\n\n설명\n다음 줄\n- **첫 항목**\n- `둘째`\n\n```ts\nconst x = 1;\n```')).toEqual([
      { kind: 'heading', level: 1, content: [{ kind: 'text', text: '제목' }] },
      { kind: 'paragraph', content: [{ kind: 'text', text: '설명\n다음 줄' }] },
      { kind: 'list', items: [[{ kind: 'strong', text: '첫 항목' }], [{ kind: 'code', text: '둘째' }]] },
      { kind: 'code', language: 'ts', text: 'const x = 1;' },
    ]);
  });

  it('http·https만 링크로 만들고 다른 주소와 HTML은 실행하지 않는다', () => {
    expect(markdownInline('[문서](https://example.test/a) [파일](file:///private) [명령](javascript:alert) <b>그대로</b>')).toEqual([
      { kind: 'link', text: '문서', href: 'https://example.test/a' }, { kind: 'text', text: ' ' },
      { kind: 'text', text: '[파일](file:///private)' }, { kind: 'text', text: ' ' }, { kind: 'text', text: '[명령](javascript:alert)' },
      { kind: 'text', text: ' <b>그대로</b>' },
    ]);
  });

  it('주소의 괄호는 전부 보존하고 닫히지 않은 주소는 링크로 만들지 않는다', () => {
    expect(markdownInline('[문서](https://example.test/wiki/Foo_(bar))')).toEqual([
      { kind: 'link', text: '문서', href: 'https://example.test/wiki/Foo_(bar)' },
    ]);
    expect(markdownInline('[문서](https://example.test/wiki/Foo_(bar)')).toEqual([
      { kind: 'text', text: '[' }, { kind: 'text', text: '문서](https://example.test/wiki/Foo_(bar)' },
    ]);
    expect(markdownInline('\\[문서](https://example.test)')).toEqual([
      { kind: 'text', text: '\\' }, { kind: 'text', text: '[' }, { kind: 'text', text: '문서](https://example.test)' },
    ]);
  });

  it('물결표와 긴 백틱 펜스의 본문은 링크를 포함해 코드 원문으로 둔다', () => {
    expect(markdownBlocks('~~~txt\n[문서](https://example.test)\n~~~\n````\n```\n[x](https://example.test)\n````')).toEqual([
      { kind: 'code', language: 'txt', text: '[문서](https://example.test)' },
      { kind: 'code', text: '```\n[x](https://example.test)' },
    ]);
  });

  it('번호 목록과 인용문을 문단과 구분하고 번호와 인용 내용을 보존한다', () => {
    expect(markdownBlocks('시작\n1. 첫째\n3. **셋째**\n> 인용\n> 다음 줄')).toEqual([
      { kind: 'paragraph', content: [{ kind: 'text', text: '시작' }] },
      { kind: 'ordered-list', items: [
        { marker: '1.', content: [{ kind: 'text', text: '첫째' }] },
        { marker: '3.', content: [{ kind: 'strong', text: '셋째' }] },
      ] },
      { kind: 'quote', content: [{ kind: 'text', text: '인용\n다음 줄' }] },
    ]);
  });
});
