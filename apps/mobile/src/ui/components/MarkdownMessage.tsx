import { useMemo } from 'react';
import { Alert, Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { markdownBlocks, type MarkdownInline } from '../markdown-model';
import { typography } from '../theme';
import { useAppTheme } from '../theme-context';

/** 대화 이력의 Markdown을 텍스트로 렌더링한다. HTML은 실행하지 않는다. */
export function MarkdownMessage({ text }: { text: string }) {
  const { palette } = useAppTheme();
  const blocks = useMemo(() => markdownBlocks(text), [text]);
  const inline = (parts: MarkdownInline[]) => parts.map((part, index) => {
    if (part.kind === 'text') return part.text;
    if (part.kind === 'link') return <Text key={index} accessibilityRole="link"
      style={{ color: palette.accentText, textDecorationLine: 'underline' }}
      onPress={() => { void Linking.openURL(part.href).catch(() => Alert.alert('링크를 열지 못했어요.')); }}>{part.text}</Text>;
    return <Text key={index} style={part.kind === 'strong' ? styles.strong : part.kind === 'emphasis' ? styles.emphasis
      : [styles.code, { backgroundColor: palette.surface1 }]}>{part.text}</Text>;
  });
  return <View style={styles.blocks}>
    {blocks.map((block, index) => {
      if (block.kind === 'code') return <View key={index}
        style={[styles.codeBlock, { backgroundColor: palette.surface1, borderColor: palette.surface2 }]}>
        <ScrollView horizontal nestedScrollEnabled keyboardShouldPersistTaps="handled"
          style={styles.codeScroll} contentContainerStyle={styles.codeContent}>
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
      if (block.kind === 'quote') return <View key={index} style={[styles.quote, { borderLeftColor: palette.accent }]}>
        <Text selectable style={[typography.body, { color: palette.ink2 }]}>{inline(block.content)}</Text>
      </View>;
      return <Text key={index} selectable accessibilityRole={block.kind === 'heading' ? 'header' : 'text'}
        style={[typography.body, { color: palette.ink1 }, block.kind === 'heading' && styles.strong,
          block.kind === 'heading' && block.level === 1 && styles.heading1,
          block.kind === 'heading' && block.level === 2 && styles.heading2]}>{inline(block.content)}</Text>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  blocks: { gap: 8 },
  strong: { fontFamily: typography.eyebrow.fontFamily },
  emphasis: { fontStyle: 'italic' },
  heading1: { fontSize: 20, lineHeight: 28 },
  heading2: { fontSize: 18, lineHeight: 26 },
  code: { fontFamily: Platform.select({ android: 'monospace', ios: 'Menlo' }), fontSize: 14, lineHeight: 21 },
  codeBlock: { flexGrow: 0, flexShrink: 0, maxWidth: '100%', borderWidth: 1, borderRadius: 8 },
  codeScroll: { flexGrow: 0, flexShrink: 0 },
  codeContent: { padding: 8, alignItems: 'flex-start' },
  list: { gap: 2 },
  listRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, maxWidth: '100%' },
  listText: { flexShrink: 1 },
  quote: { borderLeftWidth: 3, paddingLeft: 10 },
});
