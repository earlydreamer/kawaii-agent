import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { accentForeground, badgeColors, buttonColors, cappedTextStyle, motion, noticeColors, palettes, quietSurface, radii, spacing, surfaces, themeFor, type Palette } from '../src/ui/theme';
import { alphaOf, apcaLc, channels } from './apca';
import { findUiLiterals } from './ui-literals';

// 이 파일은 apps/mobile/test에 있으므로 저장소 루트는 세 단계 위다.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const rendererCss = readFileSync(resolve(repoRoot, 'src/renderer.css'), 'utf8').replaceAll('\r\n', '\n');
const markdownCss = readFileSync(resolve(repoRoot, 'src/renderer/markdown.css'), 'utf8').replaceAll('\r\n', '\n');
const uiRoot = resolve(repoRoot, 'apps/mobile/src/ui');

// Palette 키와 데스크톱 CSS 변수의 대응이다. 이 29개만 비교하고 나머지 변수는 무시한다.
const TOKEN_VARIABLES: Record<keyof Palette, string> = {
  canvas: '--canvas',
  surface1: '--surface-1',
  surface2: '--surface-2',
  surface3: '--surface-3',
  ink1: '--ink-1',
  ink2: '--ink-2',
  ink3: '--ink-3',
  accent: '--accent',
  accentPress: '--accent-press',
  accentText: '--accent-text',
  accentFill: '--accent-fill',
  accentFillHover: '--accent-fill-hover',
  onAccent: '--on-accent',
  accentSoft: '--accent-soft',
  accentGlow: '--accent-glow',
  accentTint: '--accent-tint',
  auraA: '--aura-a',
  auraB: '--aura-b',
  success: '--success',
  warn: '--warn',
  error: '--error',
  onError: '--on-error',
  onWarn: '--on-warn',
  errorSoft: '--error-soft',
  warnSoft: '--warn-soft',
  hairline: '--hairline',
  hairlineStrong: '--hairline-strong',
  bubbleAi: '--bubble-ai',
  bubbleUser: '--bubble-user',
};

// 블록 머리글부터 첫 줄바꿈 뒤 닫는 중괄호 직전까지를 잘라낸다.
function readBlock(header: string): string {
  const start = rendererCss.indexOf(header);
  if (start < 0) throw new Error(`renderer.css에 블록이 없다: ${header}`);
  const end = rendererCss.indexOf('\n}', start);
  return rendererCss.slice(start, end);
}

function cssVariables(block: string): Map<string, string> {
  const variables = new Map<string, string>();
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    variables.set(match[1], match[2].trim());
  }
  return variables;
}

/** 규칙 블록에서 background의 rgba 값을 읽는다. 여러 개면 순서대로 돌려준다. */
function backgroundRgba(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const block = new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`).exec(css);
  const value = block && /background:[^;]*?(rgba\([^)]*\))/.exec(block[1]);
  if (!value) throw new Error(`Background not found: ${selector}`);
  return value[1];
}
const sameColor = (actual: string, expected: string) => expect([...channels(actual), alphaOf(actual)]).toEqual([...channels(expected), alphaOf(expected)]);

const uiLiterals = readdirSync(uiRoot, { recursive: true, encoding: 'utf8' })
  .filter(name => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
  .map(name => ({ path: name.replaceAll('\\', '/'), ...findUiLiterals(readFileSync(resolve(uiRoot, name), 'utf8'), name) }));

describe('디자인 토큰', () => {
  it('라이트·다크 토큰이 데스크톱 renderer.css 정본과 같다', () => {
    const light = cssVariables(readBlock(':root {'));
    const dark = cssVariables(readBlock(':root[data-theme="dark"] {'));

    expect(Object.keys(TOKEN_VARIABLES)).toHaveLength(29);
    for (const theme of ['light', 'dark'] as const) {
      expect(Object.keys(palettes[theme]).sort()).toEqual(Object.keys(TOKEN_VARIABLES).sort());
    }
    for (const [key, variable] of Object.entries(TOKEN_VARIABLES) as [keyof Palette, string][]) {
      expect(light.get(variable)?.toLowerCase(), `light ${variable}`).toBe(palettes.light[key].toLowerCase());
      expect(dark.get(variable)?.toLowerCase(), `dark ${variable}`).toBe(palettes.dark[key].toLowerCase());
    }
  });

  it('색 리터럴은 theme.ts에만 있다', () => {
    expect(uiLiterals.length).toBeGreaterThan(20);
    // 검사기가 실제 파일에서 동작하는지 정본 파일로 함께 확인한다.
    expect(uiLiterals.find(source => source.path === 'theme.ts')?.colors.length).toBeGreaterThan(58);
    expect(uiLiterals.filter(source => source.path !== 'theme.ts').flatMap(source => source.colors.map(color => `${source.path}: ${color}`))).toEqual([]);
  });

  it('상태는 문자 글리프 대신 아이콘으로 그린다', () => {
    expect(uiLiterals.flatMap(source => source.glyphs.map(glyph => `${source.path}: ${glyph}`))).toEqual([]);
  });

  it('데스크톱 규칙에 직접 적힌 면 색은 정본과 같다', () => {
    const dark = (selector: string) => `:root[data-theme="dark"] ${selector}`;
    const inlineCode = '.markdown-content :not(pre) > code';
    sameColor(surfaces.light.pillBg, backgroundRgba(rendererCss, '.state-pill'));
    sameColor(surfaces.dark.pillBg, backgroundRgba(rendererCss, dark('.state-pill')));
    sameColor(surfaces.light.backdrop, backgroundRgba(rendererCss, '.settings-backdrop'));
    sameColor(surfaces.dark.backdrop, backgroundRgba(rendererCss, dark('.settings-backdrop')));
    sameColor(surfaces.light.codeBg, backgroundRgba(markdownCss, '.markdown-code-block'));
    sameColor(surfaces.dark.codeBg, backgroundRgba(markdownCss, dark('.markdown-code-block')));
    sameColor(surfaces.light.inlineCodeBg, backgroundRgba(markdownCss, inlineCode));
    sameColor(surfaces.dark.inlineCodeBg, backgroundRgba(markdownCss, dark(inlineCode)));
  });

  it('요청 카드 보더는 데스크톱 도킹 카드처럼 warn을 45%만 섞는다', () => {
    expect(rendererCss).toMatch(/\n\.docked-action \{[^}]*color-mix\(in srgb, var\(--warn\) 45%, transparent\)/);
    for (const theme of ['light', 'dark'] as const) {
      expect(channels(surfaces[theme].warnBorder)).toEqual(channels(palettes[theme].warn));
      expect(alphaOf(surfaces[theme].warnBorder)).toBe(0.45);
    }
  });

  it('모바일 전용 면 색은 정본 색에서 투명도만 바꾼 값이다', () => {
    const shadow = { light: backgroundRgba(rendererCss, '.avatar-shadow'), dark: backgroundRgba(rendererCss, ':root[data-theme="dark"] .avatar-shadow') };
    for (const theme of ['light', 'dark'] as const) {
      expect(channels(surfaces[theme].successSoft)).toEqual(channels(palettes[theme].success));
      expect(alphaOf(surfaces[theme].successSoft)).toBeLessThan(0.2);
      expect(channels(surfaces[theme].avatarShadow)).toEqual(channels(shadow[theme]));
      expect(alphaOf(surfaces[theme].avatarShadow)).toBeLessThan(alphaOf(shadow[theme]));
    }
  });

  it('여백·곡률·지속 시간 토큰이 데스크톱 renderer.css 정본과 같다', () => {
    const root = cssVariables(readBlock(':root {'));
    const px = (name: string) => Number(root.get(name)?.replace(/px$/, ''));
    const ms = (name: string) => Number(root.get(name)?.replace(/ms$/, ''));
    expect(spacing).toEqual({ xs: px('--space-1'), sm: px('--space-2'), md: px('--space-3'), lg: px('--space-4'), xl: px('--space-5'), xxl: px('--space-6') });
    expect(radii).toEqual({ fold: 4, sm: px('--radius-sm'), md: px('--radius-md'), lg: px('--radius-lg'), xl: px('--radius-xl'), full: px('--radius-full') });
    expect(motion).toEqual({ fast: ms('--dur-fast'), base: ms('--dur-base'), slow: ms('--dur-slow') });
  });

  it('버튼·입력·검색창·정렬 버튼은 8dp(radii.sm), 아이콘 버튼은 원형(radii.full) 곡률을 쓴다', () => {
    const readUi = (rel: string) => readFileSync(resolve(uiRoot, rel), 'utf8').replaceAll('\r\n', '\n');
    const primitives = readUi('components/Primitives.tsx');
    const input = readUi('components/ThemedInput.tsx');
    const inbox = readUi('screens/InboxScreen.tsx');
    expect(primitives).toMatch(/\bbutton:\s*\{[^}]*borderRadius:\s*radii\.sm\b/);
    expect(primitives).toMatch(/\biconButton:\s*\{[^}]*borderRadius:\s*radii\.full\b/);
    expect(input).toMatch(/\bframed:\s*\{[^}]*borderRadius:\s*radii\.sm\b/);
    expect(inbox).toMatch(/\bsearchBox:\s*\{[^}]*borderRadius:\s*radii\.sm\b/);
    expect(inbox).toMatch(/\bsortButton:\s*\{[^}]*borderRadius:\s*radii\.sm\b/);
    expect(radii.sm).toBe(8);
    expect(radii.full).toBe(999);
  });

  it('시스템 테마가 없으면 라이트', () => {
    expect(themeFor(null)).toBe('light');
    expect(themeFor(undefined)).toBe('light');
    expect(themeFor('light')).toBe('light');
    expect(themeFor('dark')).toBe('dark');
  });

  it('주요 버튼 텍스트는 두 모드에서 배경과 4.5:1 이상 대비한다', () => {
    const luminance = (color: string) => {
      const values = [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16) / 255)
        .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
    };
    for (const theme of ['light', 'dark'] as const) {
      const values = [luminance(accentForeground(theme)), luminance(palettes[theme].accentFill)].sort((a, b) => b - a);
      expect((values[0] + 0.05) / (values[1] + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('글자 확대 상한', () => {
  const style = { fontSize: 14, lineHeight: 20 };

  it('상한을 넘으면 시스템이 곱할 배율을 미리 나눠 줄 높이가 상한에 머문다', () => {
    expect(cappedTextStyle(style, 2, 1.3)).toEqual({ fontSize: 14, lineHeight: 13 });
    for (let fontScale = 1; fontScale <= 2; fontScale += 0.05) {
      expect((cappedTextStyle(style, fontScale, 1.3).lineHeight ?? 0) * fontScale, `${fontScale}`).toBeLessThanOrEqual(20 * 1.3 + 1e-9);
    }
  });

  it('상한이 없거나 넘지 않으면 그대로 둔다', () => {
    expect(cappedTextStyle(style, 2, undefined)).toBe(style);
    expect(cappedTextStyle(style, 1.3, 1.3)).toBe(style);
    expect(cappedTextStyle({ fontSize: 14 }, 2, 1.3)).toEqual({ fontSize: 14 });
  });
});

describe('APCA 대비', () => {
  it('계산이 DESIGN.md의 표와 같다', () => {
    expect(apcaLc(palettes.light.ink1, palettes.light.canvas)).toBeCloseTo(101.2, 1);
    expect(apcaLc(palettes.light.onAccent, palettes.light.accentFill)).toBeCloseTo(84.0, 1);
    expect(apcaLc(palettes.dark.ink2, palettes.dark.canvas)).toBeCloseTo(69.6, 1);
    expect(apcaLc(palettes.dark.onAccent, palettes.dark.accentFill)).toBeCloseTo(79.2, 1);
  });

  it.each(['light', 'dark'] as const)('%s의 컴포넌트 글자가 본문 75, 보조와 버튼 60, 3차 45를 넘는다', theme => {
    const palette = palettes[theme];
    const { pillBg, codeBg } = surfaces[theme];
    const { canvas, surface1, surface3 } = palette;
    const checks: [string, number, string, ...string[]][] = [
      ['본문 / 카드', 75, palette.ink1, surface3],
      ['본문 / 코드', 75, palette.ink1, surface3, codeBg],
      ['본문 / 사용자 말풍선', 75, palette.ink1, palette.bubbleUser],
      ['본문 / 답변 말풍선', 75, palette.ink1, palette.bubbleAi],
      ['보조 / 카드', 60, palette.ink2, surface3],
      ['상태 필 / 카드', 60, palette.ink2, surface3, pillBg],
      ['상태 필 / 캔버스', 60, palette.ink2, canvas, pillBg],
      ['링크 / 답변 말풍선', 60, palette.accentText, palette.bubbleAi],
      ['3차 / 카드', 45, palette.ink3, surface3],
      ['안내 문구 / 입력칸', 45, palette.ink3, surface1],
      ['고른 탭', 60, palette.accentText, palette.accentTint],
      ['선택한 칩', 60, palette.accentText, palette.accentTint],
      ['고르지 않은 칩', 60, palette.ink2, surface3],
      ['탭 숫자 배지', 60, palette.onWarn, palette.warn],
    ];
    for (const variant of ['primary', 'quiet', 'ghost', 'danger-quiet'] as const) for (const tone of ['ink1', 'ink2', 'accent'] as const) {
      for (const raised of [false, true]) for (const pressed of [false, true]) {
        const { backgroundColor, label } = buttonColors(theme, variant, { tone, raised, pressed });
        // 버튼은 컴포저(surface1)나 캔버스 위에 놓인다. ghost는 면이 없어 바닥이 그대로 배경이다.
        for (const base of [canvas, surface1]) checks.push([`${variant} ${tone} raised=${raised} pressed=${pressed} / ${base}`, 60, label, base, ...(backgroundColor === 'transparent' ? [] : [backgroundColor])]);
      }
    }
    for (const pressed of [false, true]) {
      const danger = buttonColors(theme, 'danger-quiet', { pressed });
      checks.push([`danger-quiet pressed=${pressed} / 카드`, 60, danger.label, surface3, danger.backgroundColor]);
    }
    checks.push(['승인 위험 문구 / 코드 면', 60, palette.warn, surface3, codeBg]);
    const sheetLink = buttonColors(theme, 'quiet');
    checks.push(['도킹 활동 링크 / 캔버스', 60, palette.accentText, canvas]);
    checks.push(['시트 활동 버튼 / 시트', 60, sheetLink.label, surface3, sheetLink.backgroundColor]);
    checks.push(['파일 칩', 60, palette.accentText, quietSurface(theme, true)]);
    for (const base of [canvas, surface3]) {
      for (const tone of ['neutral', 'warn', 'error'] as const) {
        const notice = noticeColors(theme, tone);
        checks.push([`안내 ${tone} / ${base}`, tone === 'neutral' ? 75 : 85, notice.text, base, notice.backgroundColor]);
        checks.push([`안내 아이콘 ${tone} / ${base}`, 30, notice.icon, base, notice.backgroundColor]);
      }
      for (const tone of ['neutral', 'accent', 'warn', 'error', 'success'] as const) {
        const badge = badgeColors(theme, tone);
        checks.push([`배지 ${tone} / ${base}`, 60, badge.color, base, badge.backgroundColor]);
      }
    }
    const failures = checks.map(([name, minimum, text, ...background]) => ({ name, minimum, lc: apcaLc(text, ...background) }))
      .filter(check => check.lc < check.minimum);
    expect(failures).toEqual([]);
  });
});

describe('UI 리터럴 검사기', () => {
  it.each([
    ["const a = { color: 'red' };", ['red']],
    ['const str="//";color="#fff";', ['#fff']],
    ['const p="/*";color="#fff";const t="*/";', ['#fff']],
    ['const a = `1px solid ${width} rgba(0,0,0,0.4)`;', ['rgba(']],
    ["const a = '\\x23FFF';", ['#FFF']],
    ['const a = <View color="White" />;', ['White']],
    ["const a = 'r' + 'ed';", ['red']],
    ["const a = '#' + ('ff' + `f`);", ['#fff']],
    ["const a = 'rgb' + 'a(' + red + ')';", ['rgba(']],
    ["const a = { backgroundColor: 0xff0000ff };", ['0xff0000ff']],
    ["const a = { borderColor: on ? 0xff0000ff : palette.accent };", ['0xff0000ff']],
    ["style.color = 0xff0000ff;", ['0xff0000ff']],
    ["const a = <Text selectionColor={0xff00ff00} />;", ['0xff00ff00']],
    ["const a = { 'color': 0xff0000ff };", ['0xff0000ff']],
    ["const a = { ['background' + 'Color']: 0xff0000ff };", ['0xff0000ff']],
    ["o['color'] = 0xff0000ff;", ['0xff0000ff']],
    ["o['border' + 'Color'] = 0xff0000ff;", ['0xff0000ff']],
    ["const a = { color: (0xff0000ff satisfies number)! };", ['0xff0000ff']],
    ["o['color' as const] = 0xff0000ff;", ['0xff0000ff']],
    ["const a = { ['color' satisfies string]: 0xff0000ff };", ['0xff0000ff']],
    ["o['color'!] = 0xff0000ff;", ['0xff0000ff']],
    ["o['color']! = 0xff0000ff;", ['0xff0000ff']],
    ["(o as Style).color = 0xff0000ff;", ['0xff0000ff']],
    ["const a = { [`border${'Color'}`]: 0xff0000ff };", ['0xff0000ff']],
    ["const a = ('r' as string) + `e${'d'}`;", ['red']],
    ["const a = `#${'fff'}`;", ['#fff']],
    ["const a = `#${123}`;", ['#123']],
    ["const a = `#${(123 as const)!}`;", ['#123']],
    ["const a = `#ff${0}`;", ['#ff0']],
    ["const a = `#${1}ab`;", ['#1ab']],
    ["const a = '#' + 123;", ['#123']],
    ["const a = '#' + (100 + 23);", ['#123']],
    ["const a = 'rgba(0,0,0,' + 0.5 + ')';", ['rgba(']],
  ])('색을 찾는다: %s', (code, expected) => {
    expect(findUiLiterals(code).colors).toEqual(expected);
  });

  it('꺾쇠 타입 단언도 풀어 읽는다', () => {
    expect(findUiLiterals("o[<string>'color'] = <number>0xff0000ff;", 'source.ts').colors).toEqual(['0xff0000ff']);
  });

  it.each([
    'const u="https://a/#abc";',
    'const u="https://a/page#abcdef";',
    'const u="https://example.org/한글#abc";',
    'const u="https://example.org/" + "한글#abc";',
    "const a = { width: 0xff, opacity: 0.5 };",
    "const a = { width: 100 + 200 };",
    "const a = `${-1}${true}${null}`;",
    "const a = { color: palettes[0] };",
    "const a = { 'width': 0xff, [key]: 0xff };",
    "o['width'] = 0xff; o[key] = 0xff;",
    "const a = { backgroundColor: 'transparent' };",
    "// color: '#fff' or 'red'",
    "/* rgba(0, 0, 0, 1) */ const red = palette.error;",
    "import red from './red';",
    'const a = <Text>red</Text>;',
  ])('색이 아닌 것은 넘어간다: %s', code => {
    expect(findUiLiterals(code).colors).toEqual([]);
  });

  it.each([
    ["const a = '\\u2713';", ['✓']],
    ["const a = '\\u25CF';", ['●']],
    ['const a = `${label} \\u25BE`;', ['▾']],
    ['const a = <Text>✕ {label}</Text>;', ['✕']],
    ['const a = <Text>&#x2713;</Text>;', ['✓']],
    ['// ✓ ● in a comment', []],
  ])('해독한 글리프를 찾는다: %s', (code, expected) => {
    expect(findUiLiterals(code).glyphs).toEqual(expected);
  });
});
