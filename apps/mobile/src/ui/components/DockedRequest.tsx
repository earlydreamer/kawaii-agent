import { useEffect, useRef, useState } from 'react';
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';
import type { RequestView } from '../../core/sessions/session-registry';
import { COMPACT_BAR_FONT_SCALE, requestSheetBodyHeight, revealRangeScrollY } from '../composer-model';
import { requestKey, type AnswerDraft, type RequestIdentity } from '../request-lifecycle';
import { cappedTextStyle, radii, spacing, surfaces, typography } from '../theme';
import { useAppTheme } from '../theme-context';
import { BottomSheet, useSheetBottomInset } from './BottomSheet';
import { ActivityIcon, AlertIcon, ChevronIcon } from './Icons';
import { AppButton, IconButton } from './Primitives';
import { RequestCard, requestTitle, type TapLock } from './RequestCard';

const activityLabel = (count: number) => count > 1 ? `외 ${count - 1}건 · 활동 탭에서 보기` : '활동 탭에서 보기';

/** 도킹 카드 아래의 활동 탭 링크. 캔버스 위에만 둔다. 시트의 surface3 위에서는 다크 대비가 모자라 버튼을 쓴다. */
export function ActivityLink({ count, onPress, onHeight }: { count: number; onPress(): void; onHeight?(height: number): void }) {
  const { palette } = useAppTheme();
  return <Pressable accessibilityRole="button" onPress={onPress} onLayout={event => onHeight?.(event.nativeEvent.layout.height)} style={styles.link}>
    <Text style={[typography.secondaryStrong, typography.tabularNums, styles.shrink, { color: palette.accentText }]}>{activityLabel(count)}</Text>
    <ChevronIcon direction="right" size={14} color={palette.accentText} />
  </Pressable>;
}

/** 카드 본문을 읽을 자리가 없을 때 대신 놓는 한 줄 바. 내용과 선택은 시트에서 다룬다. */
export function CompactRequestBar({ request, count, onOpen, onActivity }: { request: RequestView; count: number; onOpen(): void; onActivity(): void }) {
  const { palette, theme } = useAppTheme();
  const { fontScale } = useWindowDimensions();
  return <View style={[styles.bar, { backgroundColor: palette.surface3, borderColor: request.stale ? palette.hairline : surfaces[theme].warnBorder }]}>
    <AlertIcon size={18} color={palette.warn} />
    <Text numberOfLines={2} maxFontSizeMultiplier={COMPACT_BAR_FONT_SCALE}
      style={[cappedTextStyle(typography.secondaryStrong, fontScale, COMPACT_BAR_FONT_SCALE), styles.barTitle, { color: palette.ink1 }]}>{requestTitle(request)}</Text>
    <IconButton accessibilityLabel={activityLabel(count)} onPress={onActivity} icon={color => <ActivityIcon color={color} />} />
    <AppButton label="요청 확인" variant="primary" maxFontSizeMultiplier={COMPACT_BAR_FONT_SCALE} onPress={onOpen} />
  </View>;
}

interface SheetProps {
  request: RequestView;
  identity: RequestIdentity;
  sessionName: string;
  /** 시트를 그리는 화면의 높이(키보드 제외). */
  contentHeight: number;
  count: number;
  lock: TapLock;
  answerDraft: AnswerDraft;
  sharedError?: string;
  onErrorChange?(identity: RequestIdentity, message: string): void;
  autoFocusQid?: string;
  active?: boolean;
  respondApproval: Parameters<typeof RequestCard>[0]['respondApproval'];
  respondClarify: Parameters<typeof RequestCard>[0]['respondClarify'];
  onActivity(): void;
  onClose(): void;
}

/** 요청 카드 전체를 보이는 시트. 버튼 행까지 고정할 높이가 없으면 카드 전체가 시트 안에서 스크롤된다. */
export function RequestSheet({ request, identity, sessionName, contentHeight, count, lock, answerDraft, sharedError, onErrorChange, autoFocusQid, active = true, respondApproval, respondClarify, onActivity, onClose }: SheetProps) {
  const bottomInset = useSheetBottomInset();
  const { fontScale } = useWindowDimensions();
  const scrollRef = useRef<ScrollViewInstance>(null);
  const viewport = useRef({ y: 0, height: 0 });
  const scrollBody = (target: 'top' | { top: number; height: number }) => {
    // 선택지가 펼쳐지며 시트도 커질 수 있다. 같은 배치에서 오는 시트 높이 갱신까지 받은 뒤 옮긴다.
    requestAnimationFrame(() => scrollRef.current?.scrollTo({
      y: target === 'top' ? 0 : revealRangeScrollY(viewport.current.y, viewport.current.height, target.top, target.height), animated: false,
    }));
  };
  const [footer, setFooter] = useState(Math.max(44, 18 + 20 * fontScale));
  const [links, setLinks] = useState(Math.max(44, 18 + 20 * fontScale));
  useEffect(() => {
    if (!active) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { onClose(); return true; });
    return () => subscription.remove();
  }, [active, onClose]);
  return <BottomSheet zIndex={12} onBackdropPress={onClose}>
    <ScrollView ref={scrollRef} scrollEventThrottle={16} onLayout={event => { viewport.current.height = event.nativeEvent.layout.height; }}
      onScroll={event => { viewport.current.y = event.nativeEvent.contentOffset.y; }} nestedScrollEnabled keyboardShouldPersistTaps="handled" style={styles.sheetBody} contentContainerStyle={styles.sheetContent}>
      <RequestCard key={requestKey(identity)} lock={lock} request={request} sessionName={sessionName} answerDraft={answerDraft} identity={identity} autoFocusQid={autoFocusQid}
        sharedError={sharedError} onErrorChange={onErrorChange}
        maxBodyHeight={requestSheetBodyHeight({ contentHeight, bottomInset, footer, links })} onFooterHeight={setFooter}
        onBodyScroll={scrollBody}
        respondApproval={respondApproval} respondClarify={respondClarify} />
      <View onLayout={event => setLinks(event.nativeEvent.layout.height)} style={styles.sheetLinks}>
        <AppButton label={activityLabel(count)} onPress={onActivity} style={styles.shrink} trailing={color => <ChevronIcon direction="right" size={14} color={color} />} />
        <View style={styles.spacer} />
        <AppButton label="닫기" tone="ink2" onPress={onClose} />
      </View>
    </ScrollView>
  </BottomSheet>;
}

const styles = StyleSheet.create({
  link: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: 44, flexShrink: 1 },
  shrink: { flexShrink: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderWidth: 1, borderRadius: radii.md, paddingLeft: 10, paddingRight: 6, paddingVertical: 6 },
  barTitle: { flex: 1, minWidth: 0 },
  sheetBody: { flexGrow: 0, flexShrink: 1 },
  sheetContent: { gap: spacing.sm },
  sheetLinks: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  spacer: { flexGrow: 1 },
});
