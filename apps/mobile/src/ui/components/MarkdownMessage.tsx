import { useMemo } from 'react';
import { Alert, Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { markdownBlocks, type MarkdownInline } from '../markdown-model';
import { fonts, radii, spacing, surfaces, typography } from '../theme';
import { useAppTheme } from '../theme-context';
import { mono } from './Primitives';

/** 대화 이력의 Markdown을 텍스트로 렌더링한다. HTML은 실행하지 않는다. */
export function MarkdownMessage({ text }: { text: string }) {
  const { palette, theme } = useAppTheme();
  const blocks = useMemo(() => markdownBlocks(text), [text]);
  const inline = (parts: MarkdownInline[]) => parts.map((part, index) => {
    if (part.kind === 'text') return part.text;
    if (part.kind === 'link') return <Text key={index} accessibilityRole="link"
      style={{ color: palette.accentText, textDecorationLine: 'underline' }}
      onPress={() => { void Linking.openURL(part.href).catch(() => Alert.alert('링크를 열지 못했어요.')); }}>{part.text}</Text>;
    return <Text key={index} style={part.kind === 'strong' ? styles.strong : part.kind === 'emphasis' ? styles.emphasis
      : [styles.code, { backgroundColor: surfaces[theme].inlineCodeBg }]}>{part.text}</Text>;
  });
  return <View style={styles.blocks}>
    {blocks.map((block, index) => {
      if (block.kind === 'code') return <View key={index} style={[styles.codeBlock, { backgroundColor: surfaces[theme].codeBg, borderColor: palette.hairline }]}>
        {!!block.language && <View style={[styles.codeHead, { borderBottomColor: palette.hairline }]}>
          <Text style={[typography.captionStrong, { color: palette.ink3 }]}>{block.language}</Text>
        </View>}
        <ScrollView horizontal nestedScrollEnabled keyboardShouldPersistTaps="handled" style={styles.codeScroll} contentContainerStyle={styles.codeContent}>
          <Text selectable style={[styles.code, { color: palette.ink1 }]}>{block.text}</Text>
        </ScrollView>
      </View>;
      if (block.kind === 'list') return <View key={index} style={styles.list}>
        {block.items.map((item, itemIndex) => <View key={itemIndex} style={styles.listRow}>
          <Text style={[typography.body, { color: palette.ink1 }]}>•</Text>
          <Text selectable style={[typography.body, styles.listText, { color: palette.ink1 }]}>{inline(item)}</Text>
        </View>)}
      </View>;
      if (block.kind === 'ordered-list') return <View key={index} style={styles.list}>
        {block.items.map((item, itemIndex) => <View key={itemIndex} style={styles.listRow}>
          <Text style={[typography.body, { color: palette.ink1 }]}>{item.marker}</Text>
          <Text selectable style={[typography.body, styles.listText, { color: palette.ink1 }]}>{inline(item.content)}</Text>
        </View>)}
      </View>;
      if (block.kind === 'quote') return <View key={index} style={[styles.quote, { backgroundColor: palette.surface1, borderLeftColor: palette.accent }]}>
        <Text selectable style={[typography.body, { color: palette.ink2 }]}>{inline(block.content)}</Text>
      </View>;
      return <Text key={index} selectable accessibilityRole={block.kind === 'heading' ? 'header' : 'text'}
        style={[typography.body, { color: palette.ink1 }, block.kind === 'heading' && (block.level <= 2 ? styles.headingLarge
          : block.level === 3 ? styles.headingMedium : [styles.headingSmall, { color: palette.ink2 }])]}>{inline(block.content)}</Text>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  blocks: { gap: spacing.sm },
  strong: { fontFamily: fonts.SEMIBOLD },
  emphasis: { fontStyle: 'italic' },
  headingLarge: { fontFamily: fonts.BOLD, fontSize: 18, lineHeight: 25 },
  headingMedium: { fontFamily: fonts.SEMIBOLD, fontSize: 16, lineHeight: 23 },
  headingSmall: { fontFamily: fonts.SEMIBOLD, fontSize: 15, lineHeight: 22 },
  code: { ...mono, fontSize: 14, lineHeight: 21 },
  codeBlock: { flexGrow: 0, flexShrink: 0, maxWidth: '100%', borderWidth: 1, borderRadius: radii.md, overflow: 'hidden' },
  codeHead: { borderBottomWidth: 1, paddingHorizontal: 11, paddingVertical: 6 },
  codeScroll: { flexGrow: 0, flexShrink: 0 },
  codeContent: { paddingHorizontal: 11, paddingVertical: spacing.sm, alignItems: 'flex-start' },
  list: { gap: 2 },
  listRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, maxWidth: '100%' },
  listText: { flexShrink: 1 },
  quote: { borderLeftWidth: 3, borderTopRightRadius: radii.sm, borderBottomRightRadius: radii.sm, paddingHorizontal: 10, paddingVertical: 6 },
});
