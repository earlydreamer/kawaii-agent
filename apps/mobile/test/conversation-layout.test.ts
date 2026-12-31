import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const markdownSource = readFileSync(resolve(mobileRoot, 'src/ui/components/MarkdownMessage.tsx'), 'utf8').replaceAll('\r\n', '\n');
const conversationSource = readFileSync(resolve(mobileRoot, 'src/ui/screens/ConversationScreen.tsx'), 'utf8').replaceAll('\r\n', '\n');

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
    expect(conversationSource).toContain('data={invertedMessages}');
    expect(conversationSource).not.toContain('ListFooterComponent=');
    expect(conversationSource).toContain('scrollToOffset({ offset: 0, animated: false })');
    expect(conversationSource).not.toContain('scrollToEnd');
    expect(conversationSource).toMatch(/messageList:\s*\{\s*flex:\s*1\b/);
  });

  it('목록 안으로 옮긴 영역은 스트리밍 말풍선과 함께 화면 아래쪽 헤더 하나에 순서대로 놓이고 방향 전환 시 스크롤 기준을 맞춘다', () => {
    expect(conversationSource.match(/ListHeaderComponent=/g)).toHaveLength(1);
    const header = /ListHeaderComponent=\{limits\.overflow\s*\?([\s\S]*?)\n\s*:\s*([^\n]*)\}\n\s*ListEmptyComponent=/.exec(conversationSource);
    expect(header, 'ListHeaderComponent의 overflow 분기').not.toBeNull();
    const [, overflow, normal] = header!;
    // 평소에는 스트리밍 말풍선만 최신 대화 자리에 둔다.
    expect(normal).toBe("session.streaming ? bubble('assistant', session.streaming) : undefined");
    const order = ["bubble('assistant', session.streaming)", '{stageBar}', '{noticeArea}', '{requestBar}', '{accessory}'].map(part => overflow.indexOf(part));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // 헤더가 목록 아래에 있으므로 위쪽 여백을 되돌리면 앞 영역과 겹친다.
    expect(conversationSource).not.toMatch(/overflow\w*:\s*\{[^}]*marginTop/);
    // 빈 대화 overflow(정방향)에서는 스크롤을 강제로 되돌리지 않고, 방향이 바뀔 때는 양방향 모두 offset 0으로 맞춘다.
    expect(conversationSource).toContain('if (hasContent && nearBottom.current) listRef.current?.scrollToOffset({ offset: 0, animated: false });');
    expect(conversationSource).toContain('nearBottom.current = hasContent ? isNearConversationBottom(event.nativeEvent.contentOffset.y) : true;');
    const flipEffect = /if \(prevHasContent\.current === hasContent\) return;[\s\S]*?\}, \[hasContent\]\);/.exec(conversationSource);
    expect(flipEffect, 'hasContent 방향 전환 effect').not.toBeNull();
    expect(flipEffect![0]).toContain('prevHasContent.current = hasContent;');
    expect(flipEffect![0]).toContain('listRef.current?.scrollToOffset({ offset: 0, animated: false });');
    expect(flipEffect![0]).not.toContain('if (hasContent)');
    // 종료된 요청의 늦은 실패가 현재 살아 있는 요청의 오류 안내를 덮어쓰지 않는다.
    expect(conversationSource).toContain('if (!keepLive(target, scopeRef.current, storedIdRef.current, mineRef.current)) return previous;');
  });
});
