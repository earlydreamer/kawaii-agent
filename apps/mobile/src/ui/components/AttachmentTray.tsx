import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Attachment } from '../../core/attachments/attachment';
import { formatSize } from '../composer-model';
import { radii, spacing, typography } from '../theme';
import { useAppTheme } from '../theme-context';
import { CloseIcon, DocumentIcon } from './Icons';
import { IconButton } from './Primitives';

interface Props {
  attachments: Attachment[];
  disabled: boolean;
  compact?: boolean;
  onRemove: (id: string) => void;
}

/** 입력줄 위에 첨부를 가로로 쌓는다. 이미지는 정사각 썸네일, 파일은 이름과 크기 칩이다. */
export function AttachmentTray({ attachments, disabled, compact = false, onRemove }: Props) {
  const { palette } = useAppTheme();
  return <ScrollView horizontal nestedScrollEnabled keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}
    style={styles.tray} contentContainerStyle={styles.content}>
    {attachments.map(item => <View key={item.id} style={[styles.item, { backgroundColor: palette.surface2, borderColor: palette.hairline }]}>
      {item.kind === 'image'
        ? <Image accessibilityLabel={item.name} source={{ uri: item.previewUri }} style={[styles.thumb, compact && styles.compactThumb]} />
        : <View style={styles.chip}>
          <DocumentIcon size={18} color={palette.ink2} />
          <View>
            <Text numberOfLines={1} ellipsizeMode="middle" style={[typography.secondaryStrong, styles.name, { color: palette.ink1 }]}>{item.name}</Text>
            <Text style={[typography.caption, typography.tabularNums, { color: palette.ink3 }]}>{formatSize(item.size)}</Text>
          </View>
        </View>}
      <IconButton accessibilityLabel={`${item.name} 빼기`} disabled={disabled} onPress={() => onRemove(item.id)} icon={color => <CloseIcon size={16} color={color} />} />
    </View>)}
  </ScrollView>;
}

const styles = StyleSheet.create({
  tray: { flexGrow: 0 },
  content: { paddingVertical: spacing.xs, gap: spacing.sm },
  item: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: radii.sm, paddingLeft: spacing.xs },
  thumb: { width: 56, height: 56, borderRadius: radii.fold, marginVertical: spacing.xs },
  compactThumb: { width: 32, height: 32 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.sm },
  name: { maxWidth: 140 },
});
