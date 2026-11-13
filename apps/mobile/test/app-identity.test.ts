import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 이 파일은 apps/mobile/test에 있으므로 앱 루트는 한 단계 위다.
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appJson = JSON.parse(readFileSync(resolve(mobileRoot, 'app.json'), 'utf8')) as {
  expo: { scheme: string; android: { package: string } };
};
const kotlinSource = readFileSync(
  resolve(
    mobileRoot,
    'modules/hermes-loopback/android/src/main/java/dev/earlydreamer/hermesloopback/HermesLoopbackModule.kt',
  ),
  'utf8',
);

describe('앱 identity', () => {
  it('Android 제품 ID와 scheme이 설계 값이다', () => {
    expect(appJson.expo.android.package).toBe('dev.earlydreamer.kawaiihermes');
    expect(appJson.expo.scheme).toBe('kawaiihermes');
  });

  it('로그인 완료 페이지가 app.json scheme으로 돌아온다', () => {
    const links = [...kotlinSource.matchAll(/[a-z]+:\/\/login-complete/g)].map((m) => m[0]);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link).toBe(`${appJson.expo.scheme}://login-complete`);
    }
  });
});
