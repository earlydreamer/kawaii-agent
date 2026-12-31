import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { radii, spacing, surfaces } from '../theme';
import { useAppTheme } from '../theme-context';
import { useKeyboardVisible } from '../use-keyboard-visible';

/** 시트 아래에 비워 둘 시스템 여백. 키보드가 뜨면 시트가 그 위에 놓이므로 내비게이션 여백이 필요 없다. */
export function useSheetBottomInset(): number {
  const insets = useSafeAreaInsets();
  return useKeyboardVisible() ? 0 : Math.max(insets.bottom, 8);
}

/**
 * 첨부·파일 미리보기·요청 확인이 함께 쓰는 하단 시트의 면과 배경이다. 뒤로가기 처리는 각 시트가 맡는다.
 * 화면의 88%를 넘지 않으므로 내용은 줄어들 수 있는 ScrollView에 담아야 한다.
 * Android Modal은 닫는 애니메이션과 시스템 선택기의 Activity가 경합할 수 있다. 같은 화면 안에 시트를 그린다.
 */
export function BottomSheet({ zIndex, onBackdropPress, style, children }: { zIndex: number; onBackdropPress(): void; style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const { palette, theme } = useAppTheme();
  const bottomInset = useSheetBottomInset();
  return <View style={[StyleSheet.absoluteFill, { zIndex }]} accessibilityViewIsModal>
    <Pressable accessible={false} onPress={onBackdropPress} style={[styles.backdrop, { backgroundColor: surfaces[theme].backdrop }]} />
    <View style={[styles.sheet, { backgroundColor: palette.surface3, borderTopColor: palette.hairline, paddingBottom: bottomInset + 8 }, style]}>
      <View style={[styles.handle, { backgroundColor: palette.hairlineStrong }]} />
      {children}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  // 시트의 둥근 모서리 뒤에도 배경이 이어지도록 모서리만큼 겹친다.
  backdrop: { flex: 1, marginBottom: -radii.xl },
  sheet: { flexShrink: 1, maxHeight: '88%', borderTopWidth: 1, borderTopLeftRadius: radii.xl, borderTopRightRadius: radii.xl, paddingTop: 10, paddingHorizontal: spacing.lg },
  handle: { alignSelf: 'center', width: 36, height: 4, borderRadius: radii.full, marginBottom: spacing.sm },
});
