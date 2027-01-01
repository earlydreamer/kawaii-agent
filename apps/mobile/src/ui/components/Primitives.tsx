import type { ReactNode } from 'react';
import { Animated, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View, type AccessibilityState, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import type { Face } from '../character';
import { badgeColors, buttonColors, cappedTextStyle, cardShadow, noticeColors, radii, spacing, surfaces, typography, type BadgeTone, type ButtonTone, type ButtonVariant, type NoticeTone } from '../theme';
import { useAppTheme } from '../theme-context';
import { AlertIcon, CheckIcon, PinIcon } from './Icons';
import { useLoop, wave } from './use-loop';

/** 명령·경로·코드에 쓰는 고정폭 글꼴. */
export const mono: TextStyle = { fontFamily: Platform.select({ android: 'monospace', ios: 'Menlo' }), fontSize: 13, lineHeight: 19 };

interface AppButtonProps {
  label: string;
  onPress(): void;
  /** `primary`는 화면·카드에서 주 행동 하나에만 쓴다. */
  variant?: ButtonVariant;
  disabled?: boolean;
  accessibilityLabel?: string;
  /** 펼침 버튼이면 현재 상태를 넘긴다. */
  expanded?: boolean;
  tone?: ButtonTone;
  /** 캔버스나 surface1 위에 놓이는 quiet 버튼은 한 단계 밝은 면을 쓴다. */
  raised?: boolean;
  /** 주 행동은 아니지만 눈에 띄어야 하는 quiet 버튼에 액센트 보더를 준다. */
  emphasized?: boolean;
  leading?: (color: string) => ReactNode;
  trailing?: (color: string) => ReactNode;
  maxFontSizeMultiplier?: number;
  style?: StyleProp<ViewStyle>;
}

export function AppButton({ label, onPress, variant = 'quiet', disabled = false, accessibilityLabel = label, expanded, tone,
  raised = false, emphasized = false, leading, trailing, maxFontSizeMultiplier, style }: AppButtonProps) {
  const { palette, theme } = useAppTheme();
  const { fontScale } = useWindowDimensions();
  const color = buttonColors(theme, variant, { tone }).label;
  const face = (pressed: boolean) => { const { backgroundColor, borderColor } = buttonColors(theme, variant, { raised, pressed }); return { backgroundColor, borderColor }; };
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel}
    accessibilityState={{ disabled, ...(expanded !== undefined ? { expanded } : {}) }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, face(pressed), emphasized && { borderColor: palette.accent }, style, disabled && styles.disabled]}>
    {leading?.(color)}
    <Text maxFontSizeMultiplier={maxFontSizeMultiplier} style={[cappedTextStyle(typography.secondaryStrong, fontScale, maxFontSizeMultiplier), styles.buttonLabel, { color }]}>{label}</Text>
    {trailing?.(color)}
  </Pressable>;
}

interface IconButtonProps {
  accessibilityLabel: string;
  icon: (color: string) => ReactNode;
  onPress(): void;
  variant?: 'primary' | 'quiet' | 'ghost';
  disabled?: boolean;
  /** 펼침 버튼이면 현재 상태를 넘긴다. */
  expanded?: boolean;
}

/** 44×44 아이콘 버튼. 이름은 accessibilityLabel로만 전해지므로 필수다. */
export function IconButton({ accessibilityLabel, icon, onPress, variant = 'ghost', disabled = false, expanded }: IconButtonProps) {
  const { theme } = useAppTheme();
  const face = (pressed: boolean) => { const { backgroundColor, borderColor } = buttonColors(theme, variant, { pressed }); return { backgroundColor, borderColor }; };
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel}
    accessibilityState={{ disabled, ...(expanded !== undefined ? { expanded } : {}) }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.iconButton, face(pressed), disabled && styles.disabled]}>
    {icon(buttonColors(theme, variant, { tone: 'ink2' }).label)}
  </Pressable>;
}

interface FilterChipProps {
  label: string;
  selected: boolean;
  onPress(): void;
  disabled?: boolean;
  /** 고르지 못하는 항목은 disabled와 별개로 흐리게 보일 수 있다. 기본은 disabled와 같다. */
  dimmed?: boolean;
  accessibilityRole?: 'button' | 'radio' | 'checkbox';
  accessibilityLabel?: string;
  accessibilityState?: AccessibilityState;
}

export function FilterChip({ label, selected, onPress, disabled = false, dimmed = disabled, accessibilityRole = 'button', accessibilityLabel = label,
  accessibilityState = { selected } }: FilterChipProps) {
  const { palette } = useAppTheme();
  return <Pressable accessibilityRole={accessibilityRole} accessibilityLabel={accessibilityLabel} accessibilityState={accessibilityState}
    disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.chip, { backgroundColor: selected || pressed ? palette.accentTint : palette.surface3, borderColor: selected ? palette.accent : palette.hairline },
      dimmed && styles.disabled]}>
    {selected && <CheckIcon size={14} strokeWidth={2.6} color={palette.accentText} />}
    <Text style={[selected ? typography.secondaryStrong : typography.secondary, styles.chipLabel, { color: selected ? palette.accentText : palette.ink2 }]}>{label}</Text>
  </Pressable>;
}

const BADGE_TONES: Record<string, BadgeTone> = {
  '허용 대기': 'warn', '전송 확인 필요': 'warn', '찾을 수 없음': 'warn', '실행 중': 'accent', '실패': 'error',
};

/** tone을 주지 않으면 대화함 배지 문구에서 정한다. 모르는 문구는 중립이다. */
export function StatusBadge({ label, tone = BADGE_TONES[label] ?? 'neutral' }: { label: string; tone?: BadgeTone }) {
  const { palette, theme } = useAppTheme();
  const { backgroundColor, color } = badgeColors(theme, tone);
  return <View style={[styles.badge, { backgroundColor, borderColor: palette.hairline }]}>
    {label === '고정' && <PinIcon size={12} color={color} />}
    <Text style={[typography.captionStrong, typography.tabularNums, styles.shrink, { color }]}>{label}</Text>
  </View>;
}

export type StateTone = 'idle' | 'active' | 'waiting' | 'ok' | 'error';

const FACE_TONES: Record<Face, StateTone> = {
  idle: 'idle', sleepy: 'idle', thinking: 'active', speaking: 'active', working: 'active', awaiting: 'waiting',
  done: 'ok', ok: 'ok', greeting: 'ok', error: 'error', 'tool-error': 'error',
};
export const faceTone = (face: Face): StateTone => FACE_TONES[face];

/** 데스크톱 `.state-pill`. 진행·대기 중에만 점이 천천히 뛴다. */
export function StatePill({ tone, label, style }: { tone: StateTone; label: string; style?: StyleProp<ViewStyle> }) {
  const { palette, theme, reduceMotion } = useAppTheme();
  const pulse = useLoop(!reduceMotion && (tone === 'active' || tone === 'waiting'), tone === 'waiting' ? 2000 : 1600);
  const color = tone === 'active' ? palette.accent : tone === 'waiting' ? palette.warn : tone === 'error' ? palette.error : tone === 'ok' ? palette.success : palette.ink3;
  return <View style={[styles.pill, { backgroundColor: surfaces[theme].pillBg, borderColor: palette.hairline }, style]}>
    <Animated.View style={[styles.pillDot, { backgroundColor: color, opacity: wave(pulse, 1, 0.6), transform: [{ scale: wave(pulse, 1, 1.35) }] }]} />
    <Text accessibilityRole="text" style={[typography.captionStrong, typography.tabularNums, styles.shrink, { color: palette.ink2 }]}>{label}</Text>
  </View>;
}

interface NoticeBannerProps {
  message: string;
  tone?: NoticeTone;
  /** 나타나는 즉시 읽어야 하는 안내면 켠다. */
  alert?: boolean;
  /** 기본은 warn·error에만 경고 아이콘을 보인다. */
  icon?: boolean;
  action?: { label: string; onPress(): void };
}

export function NoticeBanner({ message, tone = 'neutral', alert = false, icon = tone !== 'neutral', action }: NoticeBannerProps) {
  const { palette, theme } = useAppTheme();
  const colors = noticeColors(theme, tone);
  return <View style={[styles.notice, { backgroundColor: colors.backgroundColor, borderColor: palette.hairline }]}>
    <View style={styles.noticeText}>
      {icon && <View style={styles.noticeIcon}><AlertIcon size={16} color={colors.icon} /></View>}
      <Text accessibilityRole={alert ? 'alert' : undefined} accessibilityLiveRegion={alert ? (tone === 'error' ? 'assertive' : 'polite') : undefined}
        style={[typography.secondary, typography.tabularNums, styles.noticeMessage, { color: colors.text }]}>{message}</Text>
    </View>
    {action && <AppButton label={action.label} onPress={action.onPress} raised />}
  </View>;
}

/** 제목을 주면 카드 안 첫 줄에 섹션 제목으로 둔다. */
export function SectionCard({ title, children, style }: { title?: string; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { palette, theme } = useAppTheme();
  return <View style={[styles.card, cardShadow(theme), { backgroundColor: palette.surface3, borderColor: palette.hairline }, style]}>
    {!!title && <SectionHeading>{title}</SectionHeading>}
    {children}
  </View>;
}

export function SectionHeading({ children, style }: { children: string; style?: StyleProp<TextStyle> }) {
  const { palette } = useAppTheme();
  return <Text accessibilityRole="header" style={[typography.sectionHeading, { color: palette.ink2 }, style]}>{children}</Text>;
}

/** 폼 라벨과 입력 묶음. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  const { palette } = useAppTheme();
  return <View style={styles.field}>
    <Text style={[typography.captionStrong, { color: palette.ink2 }]}>{label}</Text>
    {children}
  </View>;
}

/** 연결 전 화면 가운데에 두는 안내와 유일한 주 행동. */
export function EmptyState({ icon, message, actionLabel, onAction, topInset }: {
  icon: (color: string) => ReactNode; message: string; actionLabel: string; onAction(): void; topInset: number;
}) {
  const { palette } = useAppTheme();
  return <View style={[styles.empty, { backgroundColor: palette.canvas, paddingTop: topInset }]}>
    <View style={[styles.emptyIcon, { backgroundColor: palette.accentTint }]}>{icon(palette.accentText)}</View>
    <Text style={[typography.body, styles.emptyText, { color: palette.ink2 }]}>{message}</Text>
    <AppButton label={actionLabel} onPress={onAction} variant="primary" />
  </View>;
}

const styles = StyleSheet.create({
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 44, minWidth: 44, borderWidth: 1, borderRadius: radii.sm, paddingHorizontal: 14, paddingVertical: 8 },
  buttonLabel: { flexShrink: 1, textAlign: 'center' },
  iconButton: { width: 44, height: 44, borderWidth: 1, borderRadius: radii.full, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.5 },
  shrink: { flexShrink: 1 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, maxWidth: '100%', borderWidth: 1, borderRadius: radii.full, paddingHorizontal: 14, paddingVertical: 8 },
  chipLabel: { flexShrink: 1 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', borderWidth: 1, borderRadius: radii.full, paddingHorizontal: spacing.sm, paddingVertical: 1 },
  pill: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', flexShrink: 1, gap: 6, borderWidth: 1, borderRadius: radii.full, paddingHorizontal: 11, paddingVertical: 5 },
  pillDot: { width: 6, height: 6, borderRadius: 3 },
  notice: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm, borderWidth: 1, borderRadius: radii.md, paddingHorizontal: spacing.md, paddingVertical: 10 },
  noticeText: { flexGrow: 1, flexShrink: 1, flexBasis: 180, flexDirection: 'row', gap: spacing.sm },
  noticeIcon: { paddingTop: 2 },
  noticeMessage: { flex: 1 },
  card: { borderWidth: 1, borderRadius: radii.lg, padding: spacing.lg, gap: spacing.md },
  field: { gap: 6 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xxl, gap: spacing.lg },
  emptyIcon: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
  emptyText: { textAlign: 'center' },
});
