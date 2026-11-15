import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FACES } from '../src/ui/character';

// 이 파일은 apps/mobile/test에 있으므로 저장소 루트는 세 단계 위다.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const charRoot = resolve(repoRoot, 'src/renderer/assets/char');

describe('캐릭터 표정', () => {
  it('모든 표정이 데스크톱 캐릭터 파일을 가리킨다', () => {
    expect(FACES).toHaveLength(11);
    for (const face of FACES) {
      expect(existsSync(resolve(charRoot, `${face}.png`)), face).toBe(true);
    }
  });
});
