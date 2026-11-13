import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { palettes, themeFor, type Palette } from '../src/ui/theme';

// 이 파일은 apps/mobile/test에 있으므로 저장소 루트는 세 단계 위다.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const rendererCss = readFileSync(resolve(repoRoot, 'src/renderer.css'), 'utf8');

// Palette 키와 데스크톱 CSS 변수의 대응이다. 이 16개만 비교하고 나머지 변수는 무시한다.
const TOKEN_VARIABLES: Record<keyof Palette, string> = {
  canvas: '--canvas',
  surface1: '--surface-1',
  surface2: '--surface-2',
  surface3: '--surface-3',
  ink1: '--ink-1',
  ink2: '--ink-2',
  ink3: '--ink-3',
  accent: '--accent',
  accentText: '--accent-text',
  accentFill: '--accent-fill',
  accentTint: '--accent-tint',
  success: '--success',
  warn: '--warn',
  error: '--error',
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

describe('디자인 토큰', () => {
  it('라이트·다크 토큰이 데스크톱 renderer.css 정본과 같다', () => {
    const light = cssVariables(readBlock(':root {'));
    const dark = cssVariables(readBlock(':root[data-theme="dark"] {'));

    for (const [key, variable] of Object.entries(TOKEN_VARIABLES) as [keyof Palette, string][]) {
      expect(light.get(variable)?.toLowerCase(), `light ${variable}`).toBe(palettes.light[key].toLowerCase());
      expect(dark.get(variable)?.toLowerCase(), `dark ${variable}`).toBe(palettes.dark[key].toLowerCase());
    }
  });

  it('시스템 테마가 없으면 라이트', () => {
    expect(themeFor(null)).toBe('light');
    expect(themeFor(undefined)).toBe('light');
    expect(themeFor('light')).toBe('light');
    expect(themeFor('dark')).toBe('dark');
  });
});
