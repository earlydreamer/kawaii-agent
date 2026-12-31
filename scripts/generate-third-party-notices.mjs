// Generates and verifies THIRD_PARTY_NOTICES.md from lockfiles, vendor metadata,
// and installed dependency LICENSE/COPYING/NOTICE files.
// Usage: node scripts/generate-third-party-notices.mjs [--check] [--strict]
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUTPUT_FILE = 'THIRD_PARTY_NOTICES.md';
const LICENSE_FILE_PATTERN = /^(?:licen[cs]e|copying)(?:\.[^/]+)?$/i;
const NOTICE_FILE_PATTERN = /^notice(?:\.[^/]+)?$/i;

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

function normalizeNoticeText(text) {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function formatTableCell(value) {
  return String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function packageNameFromKey(key) {
  const marker = 'node_modules/';
  const idx = key.lastIndexOf(marker);
  return idx >= 0 ? key.slice(idx + marker.length) : key;
}

function isPlatformSpecificOptional(entry) {
  return entry?.optional === true && (Array.isArray(entry.os) || Array.isArray(entry.cpu));
}

function renderFencedText(text) {
  const matches = text.match(/`+/g) || [];
  const maxLen = matches.reduce((max, run) => Math.max(max, run.length), 0);
  const fence = '`'.repeat(Math.max(3, maxLen + 1));
  return `${fence}text\n${text}\n${fence}`;
}

function extractAuthor(pkgJson) {
  const author = pkgJson?.author;
  if (typeof author === 'string') return author.trim();
  if (author && typeof author === 'object' && typeof author.name === 'string') {
    return author.name.trim();
  }
  return '';
}

function extractSourceUrl(pkgJson) {
  const rawRepo =
    typeof pkgJson?.repository === 'string'
      ? pkgJson.repository
      : typeof pkgJson?.repository?.url === 'string'
        ? pkgJson.repository.url
        : '';
  const cleanedRepo = rawRepo
    .trim()
    .replace(/^git\+/, '')
    .replace(/\.git$/, '')
    .replace(/^ssh:\/\/git@github\.com\//, 'https://github.com/')
    .replace(/^git:\/\/github\.com\//, 'https://github.com/')
    .replace(/^github:/, 'https://github.com/');
  if (cleanedRepo) return cleanedRepo;
  if (typeof pkgJson?.homepage === 'string' && pkgJson.homepage.trim()) {
    return pkgJson.homepage.trim();
  }
  return '';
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

    const name = packageNameFromKey(key);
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

export function collectInstalledNotices(baseDir, lockJson, extraKeys = []) {
  const packages = lockJson?.packages;
  if (!packages || typeof packages !== 'object') {
    throw new Error('ERR_NOTICES_INVALID_LOCKFILE: missing packages map.');
  }

  const extraKeySet = new Set(extraKeys);
  const licenseEntries = [];
  const metadataOnly = new Map();

  for (const [key, entry] of Object.entries(packages)) {
    if (!key || !entry || typeof entry !== 'object') continue;
    const isExtra = extraKeySet.has(key);
    if ((entry.dev === true || entry.devOptional === true) && !isExtra) continue;
    if (isPlatformSpecificOptional(entry) && !isExtra) continue;

    const name = packageNameFromKey(key);
    const version = typeof entry.version === 'string' ? entry.version.trim() : '';
    const license = typeof entry.license === 'string' ? entry.license.trim() : '';
    if (!version || !license) {
      throw new Error(
        `ERR_NOTICES_MISSING_METADATA: package "${key}" is missing version or license metadata.`,
      );
    }

    const pkgDir = join(baseDir, key);
    if (!existsSync(pkgDir) || !statSync(pkgDir).isDirectory()) {
      throw new Error(
        `ERR_NOTICES_NODE_MODULES_MISSING: installed directory not found for "${key}". Run npm ci in root and apps/mobile.`,
      );
    }

    const dirEntries = readdirSync(pkgDir).sort((a, b) => a.localeCompare(b, 'en'));
    const licenseFiles = dirEntries.filter((fileName) => {
      if (!LICENSE_FILE_PATTERN.test(fileName)) return false;
      return statSync(join(pkgDir, fileName)).isFile();
    });
    const noticeFiles = dirEntries.filter((fileName) => {
      if (!NOTICE_FILE_PATTERN.test(fileName)) return false;
      return statSync(join(pkgDir, fileName)).isFile();
    });

    const pkgId = `${name}@${version}`;
    if (licenseFiles.length > 0) {
      const parts = licenseFiles.map((fileName) =>
        normalizeNoticeText(readFileSync(join(pkgDir, fileName), 'utf8')),
      ).filter(Boolean);

      for (const fileName of noticeFiles) {
        const noticeText = normalizeNoticeText(readFileSync(join(pkgDir, fileName), 'utf8'));
        if (noticeText) {
          parts.push(`--- ${fileName} ---\n\n${noticeText}`);
        }
      }

      if (parts.length > 0) {
        licenseEntries.push({ pkgId, text: parts.join('\n\n') });
        continue;
      }
    }

    if (name === 'pretendard') {
      licenseEntries.push({ pkgId, text: normalizeNoticeText(PRETENDARD_OFL_LICENSE) });
      continue;
    }

    if (noticeFiles.length > 0) {
      const noticeParts = noticeFiles
        .map((fileName) => normalizeNoticeText(readFileSync(join(pkgDir, fileName), 'utf8')))
        .filter(Boolean);
      if (noticeParts.length > 0) {
        licenseEntries.push({ pkgId, text: noticeParts.join('\n\n') });
      }
    }

    if (!metadataOnly.has(pkgId)) {
      const pkgJsonPath = join(pkgDir, 'package.json');
      const pkgJson = existsSync(pkgJsonPath) ? readJson(pkgJsonPath) : {};
      metadataOnly.set(pkgId, {
        name,
        version,
        license,
        author: extractAuthor(pkgJson),
        sourceUrl: extractSourceUrl(pkgJson),
      });
    }
  }

  return {
    licenseEntries,
    metadataOnly: [...metadataOnly.values()].sort((a, b) => {
      const nameCmp = a.name.localeCompare(b.name, 'en');
      if (nameCmp !== 0) return nameCmp;
      return a.version.localeCompare(b.version, 'en');
    }),
  };
}

function groupLicenseTexts(entries) {
  const groups = new Map();
  for (const { pkgId, text } of entries) {
    let set = groups.get(text);
    if (!set) {
      set = new Set();
      groups.set(text, set);
    }
    set.add(pkgId);
  }

  return [...groups.entries()]
    .map(([text, pkgSet]) => ({
      text,
      packages: [...pkgSet].sort((a, b) => a.localeCompare(b, 'en')),
    }))
    .sort((a, b) => a.packages[0].localeCompare(b.packages[0], 'en'));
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
      lines.push(
        `| \`${item.name}\` | \`${item.version}\` | ${role} | ${formatTableCell(item.license)} |`,
      );
    }
    return lines.join('\n');
  }

  const lines = [
    '| 패키지 | 버전 | 라이선스 |',
    '| --- | --- | --- |',
  ];
  for (const item of entries) {
    lines.push(`| \`${item.name}\` | \`${item.version}\` | ${formatTableCell(item.license)} |`);
  }
  return lines.join('\n');
}

function renderMetadataOnlyTable(entries) {
  const lines = [
    '| 패키지 | 버전 | 라이선스 | 작성자/저작권자 | 출처 |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const item of entries) {
    const author = item.author ? formatTableCell(item.author) : '-';
    const source = item.sourceUrl ? formatTableCell(item.sourceUrl) : '-';
    lines.push(
      `| \`${item.name}\` | \`${item.version}\` | ${formatTableCell(item.license)} | ${author} | ${source} |`,
    );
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

function formatGroupHeading(index, packages) {
  const lead = packages[0];
  if (packages.length === 1) return `#### ${index}. \`${lead}\``;
  return `#### ${index}. \`${lead}\` 외 ${packages.length - 1}개`;
}

export function hasInstalledDependencies(repoRoot) {
  return (
    existsSync(join(repoRoot, 'node_modules', 'electron')) &&
    existsSync(join(repoRoot, 'apps', 'mobile', 'node_modules', 'react-native'))
  );
}

export function verifyThirdPartyNoticesStatic(repoRoot, actualText) {
  const missing = [];
  const rootPkg = readJson(join(repoRoot, 'package.json'));
  const rootLock = readJson(join(repoRoot, 'package-lock.json'));
  const mobilePkg = readJson(join(repoRoot, 'apps', 'mobile', 'package.json'));
  const mobileLock = readJson(join(repoRoot, 'apps', 'mobile', 'package-lock.json'));
  const vendorManifest = readJson(join(repoRoot, 'vendor', 'hermes-shared', 'MANIFEST.json'));
  const keshinManifestPath = join(repoRoot, 'vendor', 'keshin2d-unlimited', 'MANIFEST.json');
  const keshinUpstreamManifestPath = join(repoRoot, 'vendor', 'keshin2d-upstream', 'MANIFEST.json');

  const requiredPhrases = [
    vendorManifest.sourceSha,
    'Third-Party Credentials and Fork Notice',
    "Reserved Font Name 'Pretendard'",
    '## 4. 배포 의존성 저작권 및 라이선스 전문',
    'Electron contributors',
    'Meta Platforms',
    '650 Industries',
    'Apache License',
  ];
  if (existsSync(keshinManifestPath)) {
    const keshinManifest = readJson(keshinManifestPath);
    requiredPhrases.push(keshinManifest.sourceSha, 'Keshin2D-Unlimited', 'PuruPuru PNGTuber');
  }
  if (existsSync(keshinUpstreamManifestPath)) {
    const keshinUpstreamManifest = readJson(keshinUpstreamManifestPath);
    requiredPhrases.push(keshinUpstreamManifest.sourceSha, 'rotejin/Keshin2D', 'PuruPuru PNGTuber');
  }
  for (const phrase of requiredPhrases) {
    if (!actualText.includes(phrase)) {
      missing.push(`phrase:${phrase}`);
    }
  }

  const electron = getRequiredTopLevelPackage(rootLock, 'electron', 'package-lock.json');
  const rootPackages = collectLockfilePackages(
    rootLock,
    new Set(Object.keys(rootPkg.dependencies || {})),
  );
  for (const item of [electron, ...rootPackages]) {
    const token = `| \`${item.name}\` | \`${item.version}\` |`;
    if (!actualText.includes(token)) {
      missing.push(`root:${item.name}@${item.version}`);
    }
  }

  const mobilePackages = collectLockfilePackages(
    mobileLock,
    new Set(Object.keys(mobilePkg.dependencies || {})),
  );
  for (const item of mobilePackages) {
    const token = `| \`${item.name}\` | \`${item.version}\` |`;
    if (!actualText.includes(token)) {
      missing.push(`mobile:${item.name}@${item.version}`);
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `ERR_NOTICES_STATIC_CHECK_FAILED: missing ${missing.length} required entries (${missing.slice(0, 10).join(', ')}).`,
    );
  }
}

export function buildThirdPartyNotices(repoRoot) {
  const rootPkg = readJson(join(repoRoot, 'package.json'));
  const rootLock = readJson(join(repoRoot, 'package-lock.json'));
  const mobilePkg = readJson(join(repoRoot, 'apps', 'mobile', 'package.json'));
  const mobileLock = readJson(join(repoRoot, 'apps', 'mobile', 'package-lock.json'));
  const vendorManifest = readJson(join(repoRoot, 'vendor', 'hermes-shared', 'MANIFEST.json'));
  const vendorLicense = normalizeNoticeText(
    readFileSync(join(repoRoot, 'vendor', 'hermes-shared', 'LICENSE'), 'utf8'),
  );
  const keshinManifestPath = join(repoRoot, 'vendor', 'keshin2d-unlimited', 'MANIFEST.json');
  const keshinUpstreamManifestPath = join(repoRoot, 'vendor', 'keshin2d-upstream', 'MANIFEST.json');
  const keshinVendor = existsSync(keshinManifestPath)
    ? {
        manifest: readJson(keshinManifestPath),
        license: normalizeNoticeText(
          readFileSync(join(repoRoot, 'vendor', 'keshin2d-unlimited', 'LICENSE'), 'utf8'),
        ),
      }
    : null;
  const keshinUpstreamVendor = existsSync(keshinUpstreamManifestPath)
    ? {
        manifest: readJson(keshinUpstreamManifestPath),
        license: normalizeNoticeText(
          readFileSync(join(repoRoot, 'vendor', 'keshin2d-upstream', 'LICENSE'), 'utf8'),
        ),
      }
    : null;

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

  const rootNotices = collectInstalledNotices(repoRoot, rootLock, ['node_modules/electron']);
  const mobileNotices = collectInstalledNotices(join(repoRoot, 'apps', 'mobile'), mobileLock);
  const licenseGroups = groupLicenseTexts([
    ...rootNotices.licenseEntries,
    ...mobileNotices.licenseEntries,
  ]);

  const metadataOnlyMap = new Map();
  for (const item of [...rootNotices.metadataOnly, ...mobileNotices.metadataOnly]) {
    const id = `${item.name}@${item.version}`;
    if (!metadataOnlyMap.has(id)) {
      metadataOnlyMap.set(id, item);
    }
  }
  const metadataOnlyEntries = [...metadataOnlyMap.values()].sort((a, b) => {
    const nameCmp = a.name.localeCompare(b.name, 'en');
    if (nameCmp !== 0) return nameCmp;
    return a.version.localeCompare(b.version, 'en');
  });

  const vendorFileCount = Array.isArray(vendorManifest.files) ? vendorManifest.files.length : 0;
  const summaryLines = [
    '| 라이선스 | 패키지 수 |',
    '| --- | ---: |',
    ...mobileLicenseSummary.map(([lic, count]) => `| ${formatTableCell(lic)} | ${count} |`),
  ].join('\n');

  const groupBlocks = licenseGroups.map((group, idx) => {
    const pkgList = group.packages.map((id) => `\`${id}\``).join(', ');
    return [
      formatGroupHeading(idx + 1, group.packages),
      '',
      `- 적용 패키지: ${pkgList}`,
      '',
      renderFencedText(group.text),
    ].join('\n');
  });

  const keshinSection = keshinVendor
    ? [
        '## 1b. Keshin2D Unlimited 2D 아바타 엔진 벤더 모듈 (`vendor/keshin2d-unlimited/`)',
        '',
        `- 출처 저장소: ${keshinVendor.manifest.repository}`,
        `- 태그: \`${keshinVendor.manifest.tag}\``,
        `- 소스 커밋: \`${keshinVendor.manifest.sourceSha}\``,
        `- 매니페스트 파일 수: ${Array.isArray(keshinVendor.manifest.files) ? keshinVendor.manifest.files.length : 0}개 (원본: [\`vendor/keshin2d-unlimited/LICENSE\`](vendor/keshin2d-unlimited/LICENSE))`,
        '- 포함 범위: `js/` 런타임 모듈 및 라이선스 문서만 포함합니다. 샘플 캐릭터 아트워크(`models/`, `docs/images/`, `partsgen/chars/`)와 `vendor/mediapipe/` 웹캠 모델은 포함하지 않습니다.',
        '- 내부 이식 수식 고지: `js/sway.js`와 `js/input/auto.js`에는 `PuruPuru PNGTuber`(Copyright 2026 masa, https://github.com/rotejin/PuruPuruPNGTuber)의 식과 상수를 재작성해 사용한 부분이 있으며 Apache License 2.0이 적용됩니다(전문: [`vendor/keshin2d-unlimited/LICENSES/Apache-2.0.txt`](vendor/keshin2d-unlimited/LICENSES/Apache-2.0.txt), 상세: [`vendor/keshin2d-unlimited/THIRD_PARTY_NOTICES.md`](vendor/keshin2d-unlimited/THIRD_PARTY_NOTICES.md)).',
        '',
        renderFencedText(keshinVendor.license),
        '',
      ]
    : [];

  const keshinUpstreamSection = keshinUpstreamVendor
    ? [
        '## 1c. Keshin2D 본가 런타임 벤더 모듈 (`vendor/keshin2d-upstream/`)',
        '',
        `- 출처 저장소: ${keshinUpstreamVendor.manifest.repository}`,
        `- 태그: \`${keshinUpstreamVendor.manifest.tag}\``,
        `- 소스 커밋: \`${keshinUpstreamVendor.manifest.sourceSha}\``,
        `- 매니페스트 파일 수: ${Array.isArray(keshinUpstreamVendor.manifest.files) ? keshinUpstreamVendor.manifest.files.length : 0}개 (원본: [\`vendor/keshin2d-upstream/LICENSE\`](vendor/keshin2d-upstream/LICENSE))`,
        '- 포함 범위: `js/` 런타임 모듈 및 라이선스 문서만 포함합니다. 샘플 캐릭터 아트워크(`models/`, `hands/`, `docs/images/`)와 `vendor/mediapipe/` 웹캠 모델은 포함하지 않습니다.',
        '- 내부 이식 수식 고지: `js/avatar.js`에는 `PuruPuru PNGTuber`(Copyright 2026 masa, https://github.com/rotejin/PuruPuruPNGTuber)의 식과 상수를 재작성해 사용한 부분이 있으며 Apache License 2.0이 적용됩니다(전문: [`vendor/keshin2d-upstream/LICENSES/Apache-2.0.txt`](vendor/keshin2d-upstream/LICENSES/Apache-2.0.txt), 상세: [`vendor/keshin2d-upstream/THIRD_PARTY_NOTICES.md`](vendor/keshin2d-upstream/THIRD_PARTY_NOTICES.md)).',
        '',
        renderFencedText(keshinUpstreamVendor.license),
        '',
      ]
    : [];

  const sections = [
    '# 서드파티 라이선스 고지 (Third-Party Notices)',
    '',
    '이 문서는 `package-lock.json`, `apps/mobile/package-lock.json`, `vendor/hermes-shared/`, `vendor/keshin2d-unlimited/`, `vendor/keshin2d-upstream/`와 설치된 의존성의 `LICENSE`·`COPYING`·`NOTICE` 원문을 기준으로 `npm run notices:generate`가 생성합니다. 프로젝트 소프트웨어 라이선스([`LICENSE`](LICENSE))와 캐릭터·브랜드 에셋 라이선스([`ASSET_LICENSE.md`](ASSET_LICENSE.md))와는 별도이며 기존 정책을 변경하지 않습니다.',
    '',
    '## 1. 공식 공유 클라이언트 벤더 모듈 (`vendor/hermes-shared/`)',
    '',
    `- 출처 저장소: ${vendorManifest.repository}`,
    `- 태그: \`${vendorManifest.tag}\``,
    `- 소스 커밋: \`${vendorManifest.sourceSha}\``,
    `- 매니페스트 파일 수: ${vendorFileCount}개 (원본: [\`vendor/hermes-shared/LICENSE\`](vendor/hermes-shared/LICENSE))`,
    '',
    renderFencedText(vendorLicense),
    '',
    ...keshinSection,
    ...keshinUpstreamSection,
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
    '## 4. 배포 의존성 저작권 및 라이선스 전문',
    '',
    '설치된 루트(`electron` 포함) 및 모바일 비개발 패키지에서 수집한 실제 `LICENSE`·`COPYING`·`NOTICE` 원문을 동일 텍스트 기준으로 통합해 수록합니다. OS별 선택적 빌드 바이너리(`optional`·`os`/`cpu` 지정)는 상위 패키지의 라이선스를 따르며 중복 수집에서 제외했습니다. Chromium·V8·Node.js 내장 구성 요소의 상세 고지는 Windows 배포 폴더 루트의 `LICENSES.chromium.html`을 참고합니다.',
    '',
    `### 수집된 라이선스·NOTICE 원문 (${licenseGroups.length}개 그룹)`,
    '',
    groupBlocks.join('\n\n'),
    '',
  ];

  if (metadataOnlyEntries.length > 0) {
    sections.push(
      `### 별도 LICENSE 파일이 없는 비개발 패키지 (${metadataOnlyEntries.length}개)`,
      '',
      'npm 배포본에 별도 `LICENSE`·`COPYING` 파일이 포함되지 않은 패키지의 `package.json` 메타데이터입니다. 상위 저장소의 공통 라이선스(예: React Native·Metro·Flow의 MIT)는 해당 출처에서 확인할 수 있습니다.',
      '',
      renderMetadataOnlyTable(metadataOnlyEntries),
      '',
    );
  }

  sections.push(
    '## 5. 갱신 및 검증',
    '',
    '의존성이나 벤더 모듈이 바뀌면 루트와 `apps/mobile`에서 `npm ci`를 실행한 뒤 저장소 루트에서 다음 명령으로 이 문서를 갱신하고 검증합니다.',
    '',
    '```powershell',
    'npm run notices:generate',
    'npm run notices:check',
    '```',
    '',
  );

  return sections.join('\n');
}

function main() {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(scriptDir, '..');
  const outputPath = join(repoRoot, OUTPUT_FILE);
  const checkOnly = process.argv.includes('--check');
  const strict = process.argv.includes('--strict');

  if (checkOnly) {
    let actual = '';
    try {
      actual = readFileSync(outputPath, 'utf8').replace(/\r\n/g, '\n');
    } catch (error) {
      if (error.code === 'ENOENT') {
        console.error(`ERR_NOTICES_MISSING: ${OUTPUT_FILE} does not exist. Run "npm run notices:generate".`);
        process.exit(1);
      }
      throw error;
    }

    if (hasInstalledDependencies(repoRoot)) {
      const expected = buildThirdPartyNotices(repoRoot);
      if (actual !== expected) {
        console.error(`ERR_NOTICES_OUTDATED: ${OUTPUT_FILE} is out of date. Run "npm run notices:generate".`);
        process.exit(1);
      }
      console.log(`Third-party notices check passed: ${OUTPUT_FILE} (full exact match)`);
      return;
    }

    if (strict) {
      console.error('ERR_NOTICES_NODE_MODULES_MISSING: node_modules required for --strict check.');
      process.exit(1);
    }

    verifyThirdPartyNoticesStatic(repoRoot, actual);
    console.log(`Third-party notices static check passed: ${OUTPUT_FILE} (node_modules not installed)`);
    return;
  }

  const expected = buildThirdPartyNotices(repoRoot);
  writeFileSync(outputPath, expected, 'utf8');
  console.log(`Generated ${OUTPUT_FILE}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
