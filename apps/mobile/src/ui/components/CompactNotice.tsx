import { useEffect, type ReactNode } from 'react';
import { BackHandler, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { COMPACT_BAR_FONT_SCALE } from '../composer-model';
import { cappedTextStyle, noticeColors, radii, spacing, typography, type NoticeTone } from '../theme';
import { useAppTheme } from '../theme-context';
import { BottomSheet } from './BottomSheet';
import { AlertIcon } from './Icons';
import { AppButton } from './Primitives';

/** 안내를 읽고 누를 자리가 없을 때 대신 놓는 한 줄 바. 전체 문구와 복구 버튼은 시트에서 다룬다. */
export function CompactNoticeBar({ message, tone, onOpen }: { message: string; tone: NoticeTone; onOpen(): void }) {
  const { palette, theme } = useAppTheme();
  const { fontScale } = useWindowDimensions();
  const colors = noticeColors(theme, tone);
  return <View style={styles.wrapper}>
    <View style={[styles.bar, { backgroundColor: colors.backgroundColor, borderColor: palette.hairline }]}>
      <AlertIcon size={16} color={colors.icon} />
      <Text accessibilityRole="alert" accessibilityLiveRegion={tone === 'error' ? 'assertive' : 'polite'} numberOfLines={1} maxFontSizeMultiplier={COMPACT_BAR_FONT_SCALE}
        style={[cappedTextStyle(typography.secondary, fontScale, COMPACT_BAR_FONT_SCALE), styles.message, { color: colors.text }]}>{message}</Text>
      <AppButton label="안내 확인" variant="ghost" maxFontSizeMultiplier={COMPACT_BAR_FONT_SCALE} onPress={onOpen} />
    </View>
  </View>;
}

export function NoticeSheet({ children, active = true, onClose }: { children: ReactNode; active?: boolean; onClose(): void }) {
  useEffect(() => {
    if (!active) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { onClose(); return true; });
    return () => subscription.remove();
  }, [active, onClose]);
  return <BottomSheet zIndex={13} onBackdropPress={onClose}>
    <ScrollView keyboardShouldPersistTaps="handled" style={styles.sheetBody} contentContainerStyle={styles.sheetContent}>
      {children}
      <AppButton label="닫기" tone="ink2" onPress={onClose} />
    </ScrollView>
  </BottomSheet>;
}

const styles = StyleSheet.create({
  wrapper: { paddingHorizontal: spacing.lg, paddingTop: spacing.xs },
  bar: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderWidth: 1, borderRadius: radii.md, paddingLeft: spacing.md },
  message: { flex: 1, minWidth: 0 },
  sheetBody: { flexGrow: 0, flexShrink: 1 },
  sheetContent: { gap: spacing.md },
});
