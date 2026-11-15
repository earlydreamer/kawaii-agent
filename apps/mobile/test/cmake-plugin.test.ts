import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 이 파일은 apps/mobile/test에 있으므로 앱 루트는 한 단계 위다.
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const plugin = require(resolve(mobileRoot, 'plugins/with-android-cmake-version.js')) as {
  (config: unknown, options?: { version?: string }): unknown;
  setCmakeVersion: (gradleText: string, version: string) => string;
};
const { setCmakeVersion } = plugin;

const gradle = `apply plugin: "com.android.application"

android {
    namespace "dev.earlydreamer.kawaiihermes"
    defaultConfig {
        applicationId "dev.earlydreamer.kawaiihermes"
    }
}
`;

describe('setCmakeVersion', () => {
  it('android 블록 바로 다음에 externalNativeBuild cmake 버전 블록을 한 번 넣는다', () => {
    const out = setCmakeVersion(gradle, '3.31.6');
    expect(out).toContain(
      'android {\n    externalNativeBuild {\n        cmake {\n            version "3.31.6"\n        }\n    }\n    namespace',
    );
    expect(out.match(/externalNativeBuild/g)).toHaveLength(1);
  });

  it('같은 버전을 두 번 적용해도 version 항목은 하나만 남는다', () => {
    const once = setCmakeVersion(gradle, '3.31.6');
    const twice = setCmakeVersion(once, '3.31.6');
    expect(twice).toBe(once);
    expect(twice.match(/version "3.31.6"/g)).toHaveLength(1);
  });

  it('이미 있는 다른 cmake 버전을 교체한다', () => {
    const withOld = setCmakeVersion(gradle, '3.22.1');
    const updated = setCmakeVersion(withOld, '3.31.6');
    expect(updated).not.toContain('3.22.1');
    expect(updated.match(/cmake \{/g)).toHaveLength(1);
    expect(updated.match(/version "3.31.6"/g)).toHaveLength(1);
  });

  it('android 블록이 없으면 한국어 오류를 던진다', () => {
    expect(() => setCmakeVersion('apply plugin: "java"\n', '3.31.6')).toThrow(
      'app/build.gradle에 android 블록이 없어.',
    );
  });

  it('기본 export는 config plugin 함수이고 setCmakeVersion을 노출한다', () => {
    expect(typeof plugin).toBe('function');
    expect(typeof plugin.setCmakeVersion).toBe('function');
  });
});
