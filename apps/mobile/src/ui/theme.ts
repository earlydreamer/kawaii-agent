import type { TextStyle, ViewStyle } from 'react-native';

// 데스크톱 src/renderer.css의 :root(라이트)와 :root[data-theme="dark"](다크) 토큰을 옮긴 값이다.
// 정본은 renderer.css이며, test/theme.test.ts가 두 값이 같은지 검사한다.
export type ThemeName = 'light' | 'dark';

export interface Palette {
  canvas: string;
  surface1: string;
  surface2: string;
  surface3: string;
  ink1: string;
  ink2: string;
  ink3: string;
  accent: string;
  accentPress: string;
  accentText: string;
  accentFill: string;
  accentFillHover: string;
  onAccent: string;
  accentSoft: string;
  accentGlow: string;
  accentTint: string;
  auraA: string;
  auraB: string;
  success: string;
  warn: string;
  error: string;
  onError: string;
  onWarn: string;
  errorSoft: string;
  warnSoft: string;
  hairline: string;
  hairlineStrong: string;
  bubbleAi: string;
  bubbleUser: string;
}

export const palettes: Record<ThemeName, Palette> = {
  light: {
    canvas: '#FAFAFD',
    surface1: '#F1F1F8',
    surface2: '#E9E9F3',
    surface3: '#FFFFFF',
    ink1: '#1A1A28',
    ink2: '#45465C',
    ink3: '#63646F',
    accent: '#6667AB',
    accentPress: '#4F51A0',
    accentText: '#4C4EA3',
    accentFill: '#5A5CB4',
    accentFillHover: '#6B6DC2',
    onAccent: '#FFFFFF',
    accentSoft: 'rgba(102, 103, 171, 0.14)',
    accentGlow: 'rgba(102, 103, 171, 0.28)',
    accentTint: '#ECEDF9',
    auraA: 'rgba(102, 103, 171, 0.22)',
    auraB: 'rgba(140, 120, 220, 0.14)',
    success: '#26784E',
    warn: '#8C641E',
    error: '#B23A3A',
    onError: '#FFFFFF',
    onWarn: '#FFFFFF',
    errorSoft: 'rgba(178, 58, 58, 0.10)',
    warnSoft: 'rgba(140, 100, 30, 0.12)',
    hairline: 'rgba(26, 26, 40, 0.10)',
    hairlineStrong: 'rgba(26, 26, 40, 0.16)',
    bubbleAi: '#F2F2F8',
    bubbleUser: '#E7E8F6',
  },
  dark: {
    canvas: '#1A1B26',
    surface1: '#222330',
    surface2: '#2A2B3C',
    surface3: '#34354A',
    ink1: '#F2F2FA',
    ink2: '#C2C3D8',
    ink3: '#A7A9C4',
    accent: '#9C9EE4',
    accentPress: '#8385DE',
    accentText: '#B4B6F2',
    accentFill: '#6567C4',
    accentFillHover: '#7678D4',
    onAccent: '#FFFFFF',
    accentSoft: 'rgba(156, 158, 228, 0.16)',
    accentGlow: 'rgba(156, 158, 228, 0.30)',
    accentTint: '#2C2D46',
    auraA: 'rgba(156, 158, 228, 0.26)',
    auraB: 'rgba(180, 150, 240, 0.18)',
    success: '#56CE8F',
    warn: '#E4B15E',
    error: '#FFA0A4',
    onError: '#10111C',
    onWarn: '#10111C',
    errorSoft: 'rgba(255, 160, 164, 0.14)',
    warnSoft: 'rgba(228, 177, 94, 0.14)',
    hairline: 'rgba(255, 255, 255, 0.10)',
    hairlineStrong: 'rgba(255, 255, 255, 0.17)',
    bubbleAi: '#242534',
    bubbleUser: '#2E2F45',
  },
};

/** :root 변수가 아닌 면 색이다. 컴포넌트에 rgba를 적지 않도록 여기에 모은다. */
export interface SurfaceExtras {
  // 데스크톱 CSS 규칙(.state-pill, 마크다운 코드, .settings-backdrop, .docked-action)에 직접 적힌 값과 같다.
  pillBg: string;
  codeBg: string;
  inlineCodeBg: string;
  backdrop: string;
  /** .docked-action의 color-mix(--warn 45%, transparent). */
  warnBorder: string;
  // 모바일 전용 파생값이다. 데스크톱에 같은 값이 없다.
  /** --success의 RGB에 배지용 투명도만 준 색. */
  successSoft: string;
  /** .avatar-shadow의 방사형 그라데이션과 blur를 단색 원 겹침으로 흉내 내려고 투명도를 낮춘 색. */
  avatarShadow: string;
}

export const surfaces: Record<ThemeName, SurfaceExtras> = {
  light: {
    pillBg: 'rgba(26, 26, 40, 0.04)',
    codeBg: 'rgba(26, 26, 40, 0.055)',
    inlineCodeBg: 'rgba(26, 26, 40, 0.06)',
    successSoft: 'rgba(38, 120, 78, 0.12)',
    backdrop: 'rgba(26, 26, 40, 0.35)',
    warnBorder: 'rgba(140, 100, 30, 0.45)',
    avatarShadow: 'rgba(40, 40, 80, 0.18)',
  },
  dark: {
    pillBg: 'rgba(255, 255, 255, 0.05)',
    codeBg: 'rgba(0, 0, 0, 0.18)',
    inlineCodeBg: 'rgba(255, 255, 255, 0.07)',
    successSoft: 'rgba(86, 206, 143, 0.14)',
    backdrop: 'rgba(5, 5, 12, 0.5)',
    warnBorder: 'rgba(228, 177, 94, 0.45)',
    avatarShadow: 'rgba(0, 0, 0, 0.40)',
  },
};

export type NoticeTone = 'neutral' | 'warn' | 'error';
export type BadgeTone = NoticeTone | 'accent' | 'success';

// 다크의 surface3 위에서는 accentText와 상태색 글자가 APCA Lc 60에 못 미친다. 아래 함수가 고른 조합은 theme.test.ts가 검사한다.

/** quiet 버튼과 파일 칩의 면. raised는 캔버스나 surface1 위에 놓일 때다. */
export function quietSurface(theme: ThemeName, raised: boolean): string {
  const palette = palettes[theme];
  if (!raised) return palette.surface1;
  return theme === 'dark' ? palette.surface2 : palette.surface3;
}

/** `danger-quiet`은 대화 실행 중단에만 쓴다. 승인 거부는 `quiet`이다. */
export type ButtonVariant = 'primary' | 'quiet' | 'ghost' | 'danger-quiet';
/** quiet·ghost의 글자색. 보조 버튼은 무채색이 기본이고, 더 조용한 취소·거부는 ink2다. */
export type ButtonTone = 'ink1' | 'ink2' | 'accent';

/** 누름은 투명도로 표현하지 않는다. 글자까지 흐려져 대비가 무너진다. */
export function buttonColors(theme: ThemeName, variant: ButtonVariant, state: { tone?: ButtonTone; raised?: boolean; pressed?: boolean } = {}):
{ backgroundColor: string; borderColor: string; label: string } {
  const { tone = 'ink1', raised = false, pressed = false } = state;
  const palette = palettes[theme];
  const label = tone === 'accent' ? palette.accentText : palette[tone];
  switch (variant) {
    case 'primary': {
      const fill = pressed ? palette.accentPress : palette.accentFill;
      return { backgroundColor: fill, borderColor: fill, label: palette.onAccent };
    }
    case 'danger-quiet': return {
      backgroundColor: theme === 'dark' ? palette.surface2 : palette.errorSoft, borderColor: pressed ? palette.error : palette.errorSoft, label: palette.error,
    };
    case 'ghost': return { backgroundColor: pressed ? palette.accentTint : 'transparent', borderColor: 'transparent', label };
    case 'quiet': return { backgroundColor: pressed ? palette.accentTint : quietSurface(theme, raised), borderColor: palette.hairline, label };
  }
}

/** 상태는 면과 아이콘 색으로 구분하고 본문은 ink로 읽기 쉽게 둔다. */
export function noticeColors(theme: ThemeName, tone: NoticeTone): { backgroundColor: string; text: string; icon: string } {
  const palette = palettes[theme];
  switch (tone) {
    case 'warn': return { backgroundColor: palette.warnSoft, text: palette.ink1, icon: palette.warn };
    case 'error': return { backgroundColor: palette.errorSoft, text: palette.ink1, icon: palette.error };
    case 'neutral': return { backgroundColor: palette.surface1, text: palette.ink1, icon: palette.ink2 };
  }
}

/** 다크의 상태 배지는 옅은 상태색 면 대신 어두운 surface1에 상태색 글자를 얹는다. */
export function badgeColors(theme: ThemeName, tone: BadgeTone): { backgroundColor: string; color: string } {
  const palette = palettes[theme];
  const soft = (color: string) => theme === 'dark' ? palette.surface1 : color;
  switch (tone) {
    case 'warn': return { backgroundColor: soft(palette.warnSoft), color: palette.warn };
    case 'error': return { backgroundColor: soft(palette.errorSoft), color: palette.error };
    case 'success': return { backgroundColor: soft(surfaces[theme].successSoft), color: palette.success };
    case 'accent': return { backgroundColor: palette.accentTint, color: palette.accentText };
    case 'neutral': return { backgroundColor: palette.surface2, color: palette.ink2 };
  }
}

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28 } as const;
/** fold는 말풍선의 접힌 모서리다. */
export const radii = { fold: 4, sm: 8, md: 12, lg: 16, xl: 20, full: 999 } as const;
export const motion = { fast: 120, base: 200, slow: 320 } as const;

/** 라이트는 은은한 그림자로, 다크는 그림자 없이 hairline 보더로만 계층을 구분한다. */
export function cardShadow(theme: ThemeName): ViewStyle {
  return theme === 'dark'
    ? { elevation: 0 }
    : { shadowColor: '#46466E', shadowOpacity: 0.06, shadowRadius: 12, shadowOffset: { width: 0, height: 3 }, elevation: 1 };
}

// 시스템 테마를 알 수 없으면 데스크톱 기본값인 라이트를 쓴다.
export function themeFor(scheme: 'light' | 'dark' | null | undefined): ThemeName {
  return scheme === 'dark' ? 'dark' : 'light';
}

/** accentFill 위의 텍스트는 데스크톱 --on-accent 정본과 같다. */
export function accentForeground(theme: ThemeName): string {
  return palettes[theme].onAccent;
}

/**
 * Android는 maxFontSizeMultiplier를 글자 크기에만 적용하고 lineHeight에는 시스템 확대율을 그대로 곱한다.
 * 상한을 둔 글자의 줄 높이도 상한 배율에 머물도록 미리 나눠 둔다. 올림하면 바 높이를 넘으므로 내린다.
 */
export function cappedTextStyle(style: TextStyle, fontScale: number, maxMultiplier: number | undefined): TextStyle {
  if (maxMultiplier === undefined || fontScale <= maxMultiplier || style.lineHeight === undefined) return style;
  return { ...style, lineHeight: Math.floor(style.lineHeight * maxMultiplier / fontScale) };
}

export const fonts = { REGULAR: 'Pretendard-Regular', SEMIBOLD: 'Pretendard-SemiBold', BOLD: 'Pretendard-Bold' } as const;

type TypographyKey = 'title' | 'sectionHeading' | 'cardTitle' | 'body' | 'bodyStrong'
  | 'secondary' | 'secondaryStrong' | 'caption' | 'captionStrong' | 'badge' | 'tabularNums';

// 폰 화면 기준으로 데스크톱 계층(10/16/13/12/11)을 키운 크기다. 한글은 자간을 넓히지 않는다.
export const typography: Record<TypographyKey, TextStyle> = {
  title: { fontFamily: fonts.BOLD, fontSize: 20, lineHeight: 28 },
  sectionHeading: { fontFamily: fonts.SEMIBOLD, fontSize: 13, lineHeight: 18, letterSpacing: 0 },
  cardTitle: { fontFamily: fonts.SEMIBOLD, fontSize: 16, lineHeight: 22 },
  body: { fontFamily: fonts.REGULAR, fontSize: 16, lineHeight: 24 },
  bodyStrong: { fontFamily: fonts.SEMIBOLD, fontSize: 16, lineHeight: 24 },
  secondary: { fontFamily: fonts.REGULAR, fontSize: 14, lineHeight: 20 },
  secondaryStrong: { fontFamily: fonts.SEMIBOLD, fontSize: 14, lineHeight: 20 },
  caption: { fontFamily: fonts.REGULAR, fontSize: 12, lineHeight: 18 },
  captionStrong: { fontFamily: fonts.SEMIBOLD, fontSize: 12, lineHeight: 16 },
  // 숫자 뱃지에만 쓴다. 글자 라벨은 captionStrong이다.
  badge: { fontFamily: fonts.BOLD, fontSize: 11, lineHeight: 14 },
  tabularNums: { fontVariant: ['tabular-nums'] },
};
