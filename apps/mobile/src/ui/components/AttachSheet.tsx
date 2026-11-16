import { useEffect } from 'react';
import { BackHandler, Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { palettes, themeFor, typography } from '../theme';

export type AttachKind = 'images' | 'camera' | 'file';

const OPTIONS: Array<{ kind: AttachKind; label: string }> = [
  { kind: 'images', label: '사진 선택' },
  { kind: 'camera', label: '카메라' },
  { kind: 'file', label: '파일' },
];

interface Props {
  visible: boolean;
  onClose: () => void;
  onSelect: (kind: AttachKind) => void;
}

/** 첨부 방법을 고르는 하단 시트. 고르면 시트를 닫고 선택기를 연다. */
export function AttachSheet({ visible, onClose, onSelect }: Props) {
  const palette = palettes[themeFor(useColorScheme())];
  const insets = useSafeAreaInsets();
  useEffect(() => {
    if (!visible) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { onClose(); return true; });
    return () => subscription.remove();
  }, [visible, onClose]);
  if (!visible) return null;
  // Android Modal은 닫는 애니메이션과 시스템 선택기의 Activity가 경합할 수 있다. 같은 화면 안에 시트를 그린다.
  return <View style={styles.overlay} accessibilityViewIsModal>
    <Pressable accessible={false} onPress={onClose} style={styles.backdrop} />
    <View style={[styles.sheet, { backgroundColor: palette.surface3, paddingBottom: Math.max(insets.bottom, 8) + 8 }]}>
      {OPTIONS.map(option => <Pressable key={option.kind} accessibilityRole="button" accessibilityLabel={option.label}
        onPress={() => { onClose(); onSelect(option.kind); }} style={styles.option}>
        <Text style={[typography.body, { color: palette.ink1 }]}>{option.label}</Text>
      </Pressable>)}
      <Pressable accessibilityRole="button" accessibilityLabel="닫기" onPress={onClose} style={styles.option}>
        <Text style={[typography.body, { color: palette.ink3 }]}>닫기</Text>
      </Pressable>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  overlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 10 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: { borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingTop: 8, paddingHorizontal: 12 },
  option: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 8 },
});
