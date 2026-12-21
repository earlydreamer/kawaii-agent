import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(mobileRoot, '..', '..');
const { NOTICE_FILES, copyNoticeFiles } = require(
  path.resolve(mobileRoot, 'plugins/with-android-third-party-notices.js'),
) as {
  NOTICE_FILES: string[];
  copyNoticeFiles(sourceRoot: string, assetsDir: string): void;
};

describe('Android 서드파티 라이선스 고지 복사 플러그인', () => {
  it('LICENSE, ASSET_LICENSE.md, THIRD_PARTY_NOTICES.md를 assets 디렉터리로 복사한다', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawaii-notices-test-'));
    try {
      const sourceDir = path.join(tempDir, 'repo');
      const assetsDir = path.join(tempDir, 'android', 'app', 'src', 'main', 'assets');
      fs.mkdirSync(sourceDir, { recursive: true });
      for (const fileName of NOTICE_FILES) {
        fs.writeFileSync(path.join(sourceDir, fileName), `fixture:${fileName}\n`, 'utf8');
      }

      copyNoticeFiles(sourceDir, assetsDir);

      for (const fileName of NOTICE_FILES) {
        const copied = fs.readFileSync(path.join(assetsDir, fileName), 'utf8');
        expect(copied).toBe(`fixture:${fileName}\n`);
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('필수 고지 파일이 누락되면 실패한다', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawaii-notices-missing-'));
    try {
      const sourceDir = path.join(tempDir, 'repo');
      const assetsDir = path.join(tempDir, 'assets');
      fs.mkdirSync(sourceDir, { recursive: true });
      fs.writeFileSync(path.join(sourceDir, 'LICENSE'), 'license\n', 'utf8');

      expect(() => copyNoticeFiles(sourceDir, assetsDir)).toThrow('ERR_ANDROID_NOTICE_MISSING');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('저장소 루트에 복사 대상 고지 파일 3종이 모두 존재한다', () => {
    for (const fileName of NOTICE_FILES) {
      expect(fs.existsSync(path.join(repoRoot, fileName))).toBe(true);
    }
  });
});
