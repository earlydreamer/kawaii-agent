import { Image, Pressable, ScrollView, StyleSheet, Text, View, useColorScheme } from 'react-native';
import type { Attachment } from '../../core/attachments/attachment';
import { formatSize } from '../composer-model';
import { palettes, themeFor, typography } from '../theme';

interface Props {
  attachments: Attachment[];
  disabled: boolean;
  onRemove: (id: string) => void;
}

/** 입력줄 위에 첨부를 가로로 쌓는다. 이미지는 정사각 썸네일, 파일은 이름과 크기 칩이다. */
export function AttachmentTray({ attachments, disabled, onRemove }: Props) {
  const palette = palettes[themeFor(useColorScheme())];
  return <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}
    style={styles.tray} contentContainerStyle={styles.content}>
    {attachments.map(item => <View key={item.id} style={[styles.item, { backgroundColor: palette.surface1, borderColor: palette.surface2 }]}>
      {item.kind === 'image'
        ? <Image accessibilityLabel={item.name} source={{ uri: item.previewUri }} style={styles.thumb} />
        : <View style={styles.chip}>
          <Text numberOfLines={1} ellipsizeMode="middle" style={[typography.secondary, styles.name, { color: palette.ink1 }]}>{item.name}</Text>
          <Text style={[typography.secondary, { color: palette.ink3 }]}>{formatSize(item.size)}</Text>
        </View>}
      <Pressable accessibilityRole="button" accessibilityLabel={`${item.name} 빼기`} accessibilityState={{ disabled }}
        disabled={disabled} onPress={() => onRemove(item.id)} style={[styles.remove, disabled && styles.disabled]}>
        <Text style={[typography.body, { color: palette.ink2 }]}>✕</Text>
      </Pressable>
    </View>)}
  </ScrollView>;
}

const styles = StyleSheet.create({
  tray: { flexGrow: 0 },
  content: { paddingVertical: 4, gap: 8 },
  item: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 8, paddingLeft: 4 },
  thumb: { width: 56, height: 56, borderRadius: 6 },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  name: { maxWidth: 140 },
  remove: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.5 },
});
