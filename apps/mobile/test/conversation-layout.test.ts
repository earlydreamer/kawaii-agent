import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const markdownSource = readFileSync(resolve(mobileRoot, 'src/ui/components/MarkdownMessage.tsx'), 'utf8');
const conversationSource = readFileSync(resolve(mobileRoot, 'src/ui/screens/ConversationScreen.tsx'), 'utf8');

describe('모바일 대화 화면 레이아웃 불변식', () => {
  it('코드블록은 세로 flex 확장을 막고 목록 텍스트는 intrinsic width 수축을 피한다', () => {
    expect(markdownSource).toMatch(/codeBlock:\s*\{[^}]*flexGrow:\s*0[^}]*flexShrink:\s*0/);
    expect(markdownSource).toMatch(/codeScroll:\s*\{[^}]*flexGrow:\s*0[^}]*flexShrink:\s*0/);
    expect(markdownSource).toMatch(/codeContent:\s*\{[^}]*alignItems:\s*'flex-start'/);
    expect(markdownSource).toMatch(/listText:\s*\{[^}]*flexShrink:\s*1/);
    expect(markdownSource).not.toMatch(/listText:\s*\{[^}]*\bflex:\s*1\b/);
  });

  it('대화 목록은 역방향 FlatList와 offset 0 스크롤을 사용한다', () => {
    expect(conversationSource).toContain('inverted={hasContent}');
    expect(conversationSource).toContain("ListHeaderComponent={session.streaming ? bubble('assistant', session.streaming) : undefined}");
    expect(conversationSource).not.toContain('ListFooterComponent=');
    expect(conversationSource).toContain('scrollToOffset({ offset: 0, animated: false })');
    expect(conversationSource).not.toContain('scrollToEnd');
    expect(conversationSource).toMatch(/messageList:\s*\{\s*flex:\s*1\b/);
  });
});
