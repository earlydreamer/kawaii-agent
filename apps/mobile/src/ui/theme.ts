import type { TextStyle } from 'react-native';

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
  accentText: string;
  accentFill: string;
  accentTint: string;
  success: string;
  warn: string;
  error: string;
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
    accentText: '#4C4EA3',
    accentFill: '#5A5CB4',
    accentTint: '#ECEDF9',
    success: '#26784E',
    warn: '#8C641E',
    error: '#B23A3A',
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
    ink3: '#9A9CB6',
    accent: '#9C9EE4',
    accentText: '#B4B6F2',
    accentFill: '#7F81D6',
    accentTint: '#2C2D46',
    success: '#56CE8F',
    warn: '#E4B15E',
    error: '#FFA0A4',
    bubbleAi: '#242534',
    bubbleUser: '#2E2F45',
  },
};

// 시스템 테마를 알 수 없으면 데스크톱 기본값인 라이트를 쓴다.
export function themeFor(scheme: 'light' | 'dark' | null | undefined): ThemeName {
  return scheme === 'dark' ? 'dark' : 'light';
}

/** accentFill 위의 텍스트는 각 모드에서 대비가 충분한 기존 토큰을 쓴다. */
export function accentForeground(theme: ThemeName): string {
  return theme === 'dark' ? palettes.dark.canvas : palettes.light.surface3;
}

const REGULAR = 'Pretendard-Regular';
const SEMIBOLD = 'Pretendard-SemiBold';
const BOLD = 'Pretendard-Bold';

// 폰 화면 기준으로 데스크톱 계층(10/16/13/12/11)을 키운 크기다. 한글은 자간을 0 근처로 둔다.
export const typography: { eyebrow: TextStyle; title: TextStyle; body: TextStyle; secondary: TextStyle; caption: TextStyle } = {
  eyebrow: { fontFamily: SEMIBOLD, fontSize: 12, lineHeight: 16, letterSpacing: 0.2 },
  title: { fontFamily: BOLD, fontSize: 20, lineHeight: 28 },
  body: { fontFamily: REGULAR, fontSize: 16, lineHeight: 24 },
  secondary: { fontFamily: REGULAR, fontSize: 14, lineHeight: 20 },
  caption: { fontFamily: REGULAR, fontSize: 12, lineHeight: 18 },
};
