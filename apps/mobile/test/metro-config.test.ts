import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 이 파일은 apps/mobile/test에 있으므로 앱 루트는 한 단계 위다.
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

describe('Metro 설정', () => {
  it('앱 밖 파일도 앱 node_modules에서 패키지를 찾는다', () => {
    const config = require(resolve(mobileRoot, 'metro.config.js')) as {
      resolver: { nodeModulesPaths: string[] };
    };
    expect(config.resolver.nodeModulesPaths).toEqual([resolve(mobileRoot, 'node_modules')]);
  });
});
