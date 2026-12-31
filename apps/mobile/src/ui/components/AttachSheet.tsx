import { useEffect, type ComponentType } from 'react';
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { radii, spacing, typography } from '../theme';
import { useAppTheme } from '../theme-context';
import { BottomSheet } from './BottomSheet';
import { CameraIcon, DocumentIcon, ImageIcon, type IconProps } from './Icons';
import { AppButton } from './Primitives';

export type AttachKind = 'images' | 'camera' | 'file';

const OPTIONS: Array<{ kind: AttachKind; label: string; Icon: ComponentType<IconProps> }> = [
  { kind: 'images', label: '사진 선택', Icon: ImageIcon },
  { kind: 'camera', label: '카메라', Icon: CameraIcon },
  { kind: 'file', label: '파일', Icon: DocumentIcon },
];

interface Props {
  visible: boolean;
  active?: boolean;
  onClose: () => void;
  onSelect: (kind: AttachKind) => void;
}

/** 첨부 방법을 고르는 하단 시트. 고르면 시트를 닫고 선택기를 연다. */
export function AttachSheet({ visible, active = true, onClose, onSelect }: Props) {
  const { palette } = useAppTheme();
  useEffect(() => {
    if (!visible || !active) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { onClose(); return true; });
    return () => subscription.remove();
  }, [visible, active, onClose]);
  if (!visible) return null;
  return <BottomSheet zIndex={10} onBackdropPress={onClose}>
    <ScrollView keyboardShouldPersistTaps="handled" style={styles.body}>
    {OPTIONS.map(({ kind, label, Icon }) => <Pressable key={kind} accessibilityRole="button" accessibilityLabel={label}
      onPress={() => { onClose(); onSelect(kind); }} style={({ pressed }) => [styles.option, pressed && { backgroundColor: palette.accentTint }]}>
      <Icon size={22} color={palette.ink2} />
      <Text style={[typography.body, { color: palette.ink1 }]}>{label}</Text>
    </Pressable>)}
    <View style={[styles.footer, { borderTopColor: palette.hairline }]}>
      <AppButton label="닫기" tone="ink2" onPress={onClose} />
    </View>
    </ScrollView>
  </BottomSheet>;
}

const styles = StyleSheet.create({
  body: { flexGrow: 0, flexShrink: 1 },
  option: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 48, borderRadius: radii.sm, paddingHorizontal: spacing.sm },
  footer: { borderTopWidth: 1, marginTop: spacing.sm, paddingTop: spacing.md },
});
