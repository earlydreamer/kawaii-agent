import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { setReleaseSigning } = require(resolve(root, 'plugins/with-android-release-signing.js')) as { setReleaseSigning(text: string): string };
const template = `android {
    signingConfigs {
        debug { storeFile file('debug.keystore') }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, use your own key.
            signingConfig signingConfigs.debug
            minifyEnabled false
        }
    }
}
`;

describe('Android release 서명 설정', () => {
  it('debug는 유지하고 release의 debug 서명은 명시적인 QA 속성에서만 허용한다', () => {
    const result = setReleaseSigning(template);
    expect(result).toContain('debug {\n            signingConfig signingConfigs.debug\n        }');
    expect(result).toContain("if (qaSigning == 'true') {\n                signingConfig signingConfigs.debug\n            }");
    expect(result).toContain("qaSigning != 'true' && qaSigning != 'false'");
    expect(setReleaseSigning(result)).toBe(result);
  });
  it('생성 템플릿의 release 서명이 다르면 조용히 수정하지 않는다', () => {
    expect(() => setReleaseSigning(template.replace('signingConfig signingConfigs.debug\n            minify', 'signingConfig signingConfigs.release\n            minify'))).toThrow('예상과 다릅니다');
    expect(() => setReleaseSigning('android {}')).toThrow('찾지 못했습니다');
  });
  it('이미 적용된 표식이 있어도 조건부 블록의 변조나 추가 서명을 거절한다', () => {
    const patched = setReleaseSigning(template);
    expect(() => setReleaseSigning(patched.replace("qaSigning == 'true'", "qaSigning == 'true' || true"))).toThrow('예상과 다릅니다');
    expect(() => setReleaseSigning(patched.replace('            minifyEnabled false', '            signingConfig signingConfigs.debug\n            minifyEnabled false'))).toThrow('예상과 다릅니다');
    expect(() => setReleaseSigning(`${patched}\n// Kawaii: release는 기본 미서명이며 내부 QA에서만 debug 키를 사용한다.`)).toThrow('예상과 다릅니다');
  });
});
