// Generates and verifies THIRD_PARTY_NOTICES.md from lockfiles and vendor metadata.
// Usage: node scripts/generate-third-party-notices.mjs [--check]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUTPUT_FILE = 'THIRD_PARTY_NOTICES.md';

const PRETENDARD_OFL_LICENSE = `Copyright (c) 2021, Kil Hyung-jin (https://github.com/orioncactus/pretendard),
with Reserved Font Name 'Pretendard'.

Copyright 2014-2021 Adobe (http://www.adobe.com/),
with Reserved Font Name 'Source'.
Source is a trademark of Adobe in the United States and/or other countries.

Copyright (c) 2016 The Inter Project Authors (https://github.com/rsms/inter),
with Reserved Font Name 'Inter'.

Copyright 2021 The M+ FONTS Project Authors (https://github.com/coz-m/MPLUS_FONTS),
with Reserved Font Name 'M PLUS 1'.

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
https://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, publish,
distribute, sublicense, and/or sell modified and unmodified copies of the
Font Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
OTHER DEALINGS IN THE SOFTWARE.`;

const ELECTRON_MIT_LICENSE = `Copyright (c) Electron contributors
Copyright (c) 2013-2020 GitHub Inc.

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

function normalizeLf(text) {
  return text.replace(/\r\n/g, '\n');
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function formatLicenseCell(license) {
  return String(license).replace(/\|/g, '\\|');
}

export function collectLockfilePackages(lockJson, directDepNames = new Set()) {
  const packages = lockJson?.packages;
  if (!packages || typeof packages !== 'object') {
    throw new Error('ERR_NOTICES_INVALID_LOCKFILE: missing packages map.');
  }

  const deduped = new Map();
  for (const [key, entry] of Object.entries(packages)) {
    if (!key || !entry || typeof entry !== 'object') continue;
    if (entry.dev === true || entry.devOptional === true) continue;

    const marker = 'node_modules/';
    const idx = key.lastIndexOf(marker);
    const name = idx >= 0 ? key.slice(idx + marker.length) : key;
    const version = typeof entry.version === 'string' ? entry.version.trim() : '';
    const license = typeof entry.license === 'string' ? entry.license.trim() : '';

    if (!version || !license) {
      throw new Error(
        `ERR_NOTICES_MISSING_METADATA: package "${key}" is missing version or license metadata.`,
      );
    }

    const id = `${name}@${version}`;
    const isDirect = key === `node_modules/${name}` && directDepNames.has(name);
    const existing = deduped.get(id);
    if (existing) {
      existing.direct = existing.direct || isDirect;
    } else {
      deduped.set(id, { name, version, license, direct: isDirect });
    }
  }

  return [...deduped.values()].sort((a, b) => {
    const nameCmp = a.name.localeCompare(b.name, 'en');
    if (nameCmp !== 0) return nameCmp;
    return a.version.localeCompare(b.version, 'en');
  });
}

function getRequiredTopLevelPackage(lockJson, name, sourceLabel) {
  const entry = lockJson?.packages?.[`node_modules/${name}`];
  const version = typeof entry?.version === 'string' ? entry.version.trim() : '';
  const license = typeof entry?.license === 'string' ? entry.license.trim() : '';
  if (!version || !license) {
    throw new Error(
      `ERR_NOTICES_MISSING_METADATA: required package "${name}" in ${sourceLabel} is missing version or license metadata.`,
    );
  }
  return { name, version, license };
}

function renderPackageTable(entries, includeRole) {
  if (includeRole) {
    const lines = [
      '| 패키지 | 버전 | 구분 | 라이선스 |',
      '| --- | --- | --- | --- |',
    ];
    for (const item of entries) {
      const role = item.direct ? '직접' : '전이';
      lines.push(`| \`${item.name}\` | \`${item.version}\` | ${role} | ${formatLicenseCell(item.license)} |`);
    }
    return lines.join('\n');
  }

  const lines = [
    '| 패키지 | 버전 | 라이선스 |',
    '| --- | --- | --- |',
  ];
  for (const item of entries) {
    lines.push(`| \`${item.name}\` | \`${item.version}\` | ${formatLicenseCell(item.license)} |`);
  }
  return lines.join('\n');
}

function summarizeLicenses(entries) {
  const counts = new Map();
  for (const item of entries) {
    counts.set(item.license, (counts.get(item.license) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0], 'en');
  });
}

export function buildThirdPartyNotices(repoRoot) {
  const rootPkg = readJson(join(repoRoot, 'package.json'));
  const rootLock = readJson(join(repoRoot, 'package-lock.json'));
  const mobilePkg = readJson(join(repoRoot, 'apps', 'mobile', 'package.json'));
  const mobileLock = readJson(join(repoRoot, 'apps', 'mobile', 'package-lock.json'));
  const vendorManifest = readJson(join(repoRoot, 'vendor', 'hermes-shared', 'MANIFEST.json'));
  const vendorLicense = normalizeLf(
    readFileSync(join(repoRoot, 'vendor', 'hermes-shared', 'LICENSE'), 'utf8'),
  ).trimEnd();

  const electron = getRequiredTopLevelPackage(rootLock, 'electron', 'package-lock.json');
  const rootDirectNames = new Set(Object.keys(rootPkg.dependencies || {}));
  const rootPackages = collectLockfilePackages(rootLock, rootDirectNames);

  const mobileDirectSorted = Object.keys(mobilePkg.dependencies || {}).sort((a, b) =>
    a.localeCompare(b, 'en'),
  );
  const mobileDirectEntries = mobileDirectSorted.map((name) =>
    getRequiredTopLevelPackage(mobileLock, name, 'apps/mobile/package-lock.json'),
  );
  const mobilePackages = collectLockfilePackages(mobileLock, new Set(mobileDirectSorted));
  const mobileLicenseSummary = summarizeLicenses(mobilePackages);

  const vendorFileCount = Array.isArray(vendorManifest.files) ? vendorManifest.files.length : 0;
  const summaryLines = [
    '| 라이선스 | 패키지 수 |',
    '| --- | ---: |',
    ...mobileLicenseSummary.map(([lic, count]) => `| ${formatLicenseCell(lic)} | ${count} |`),
  ].join('\n');

  const sections = [
    '# 서드파티 라이선스 고지 (Third-Party Notices)',
    '',
    '이 문서는 `package-lock.json`, `apps/mobile/package-lock.json`, `vendor/hermes-shared/`를 기준으로 `npm run notices:generate`가 생성합니다. 프로젝트 소프트웨어 라이선스([`LICENSE`](LICENSE))와 캐릭터·브랜드 에셋 라이선스([`ASSET_LICENSE.md`](ASSET_LICENSE.md))와는 별도이며 기존 정책을 변경하지 않습니다.',
    '',
    '## 1. 공식 공유 클라이언트 벤더 모듈 (`vendor/hermes-shared/`)',
    '',
    `- 출처 저장소: ${vendorManifest.repository}`,
    `- 태그: \`${vendorManifest.tag}\``,
    `- 소스 커밋: \`${vendorManifest.sourceSha}\``,
    `- 매니페스트 파일 수: ${vendorFileCount}개 (원본: [\`vendor/hermes-shared/LICENSE\`](vendor/hermes-shared/LICENSE))`,
    '',
    '```text',
    vendorLicense,
    '```',
    '',
    '## 2. Windows 데스크톱 배포 번들',
    '',
    `Windows 데스크톱 앱은 \`electron@${electron.version}\`(${electron.license}) 런타임 위에서 실행됩니다. 배포 폴더 루트에는 Electron의 \`LICENSE\`와 Chromium·V8·Node.js 서드파티 고지를 담은 \`LICENSES.chromium.html\`이 포함되며, \`resources/\` 폴더에는 이 저장소의 \`LICENSE\`, \`ASSET_LICENSE.md\`, \`THIRD_PARTY_NOTICES.md\`가 함께 포함됩니다.`,
    '',
    renderPackageTable([{ ...electron, direct: true }, ...rootPackages], true),
    '',
    '## 3. 모바일 배포 번들 (`apps/mobile`)',
    '',
    '아래 표는 `apps/mobile/package.json`의 직접 `dependencies`와 `apps/mobile/package-lock.json`에 기록된 비개발(`dev`/`devOptional` 제외) 패키지 요약입니다.',
    '',
    '### 직접 의존성',
    '',
    renderPackageTable(mobileDirectEntries, false),
    '',
    `### 비개발 잠금 목록 라이선스 요약 (총 ${mobilePackages.length}개)`,
    '',
    summaryLines,
    '',
    '`expo`와 `react-native`가 `dependencies`에 선언되어 있어 `@babel/*`, `metro`, `@expo/cli` 같은 빌드·번들러 도구도 비개발 잠금 목록에 함께 집계됩니다. Android APK 빌드에는 React Native, Hermes JS 엔진, Expo Modules, AndroidX, Kotlin 표준 라이브러리 등 네이티브·Gradle 의존성이 함께 포함되며, Wear OS 워치 컴패니언 앱의 서드파티 고지는 워치 저장소에서 별도로 관리합니다. Android prebuild·APK 빌드 시 `assets/` 디렉터리에 `LICENSE`, `ASSET_LICENSE.md`, `THIRD_PARTY_NOTICES.md`가 함께 복사됩니다.',
    '',
    '<details>',
    `<summary>apps/mobile/package-lock.json 비개발 의존성 전체 목록 (${mobilePackages.length}개)</summary>`,
    '',
    renderPackageTable(mobilePackages, true),
    '',
    '</details>',
    '',
    '## 4. 주요 라이선스 원문 및 안내',
    '',
    '### Pretendard (SIL Open Font License 1.1)',
    '',
    '```text',
    PRETENDARD_OFL_LICENSE,
    '```',
    '',
    '### Electron (MIT License)',
    '',
    'Chromium, V8, Node.js 등 Electron에 내장된 서드파티 구성 요소의 상세 고지는 배포 폴더 루트의 `LICENSES.chromium.html`에서 확인할 수 있습니다.',
    '',
    '```text',
    ELECTRON_MIT_LICENSE,
    '```',
    '',
    '### Apache License 2.0',
    '',
    '`electron-squirrel-startup` 등 Apache-2.0이 적용되는 패키지는 Apache License, Version 2.0 조건을 따릅니다. 공식 전문은 https://www.apache.org/licenses/LICENSE-2.0 에서 확인할 수 있습니다.',
    '',
    '## 5. 갱신 및 검증',
    '',
    '의존성이나 벤더 모듈이 바뀌면 저장소 루트에서 다음 명령으로 이 문서를 갱신하고 일치 여부를 확인합니다.',
    '',
    '```powershell',
    'npm run notices:generate',
    'npm run notices:check',
    '```',
    '',
  ];

  return sections.join('\n');
}

function main() {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(scriptDir, '..');
  const outputPath = join(repoRoot, OUTPUT_FILE);
  const checkOnly = process.argv.includes('--check');
  const expected = buildThirdPartyNotices(repoRoot);

  if (checkOnly) {
    let actual = '';
    try {
      actual = normalizeLf(readFileSync(outputPath, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') {
        console.error(`ERR_NOTICES_MISSING: ${OUTPUT_FILE} does not exist. Run "npm run notices:generate".`);
        process.exit(1);
      }
      throw error;
    }
    if (actual !== expected) {
      console.error(`ERR_NOTICES_OUTDATED: ${OUTPUT_FILE} is out of date. Run "npm run notices:generate".`);
      process.exit(1);
    }
    console.log(`Third-party notices check passed: ${OUTPUT_FILE}`);
    return;
  }

  writeFileSync(outputPath, expected, 'utf8');
  console.log(`Generated ${OUTPUT_FILE}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
