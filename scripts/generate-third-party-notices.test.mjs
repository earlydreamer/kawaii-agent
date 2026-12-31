import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { contentIssues } from './check-repo.mjs';
import {
  buildThirdPartyNotices,
  collectLockfilePackages,
  hasInstalledDependencies,
  verifyThirdPartyNoticesStatic,
} from './generate-third-party-notices.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function writeJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function writeText(filePath, text) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, text, 'utf8');
}

function createFixtureRepo() {
  const root = mkdtempSync(join(os.tmpdir(), 'kawaii-notices-fixture-'));

  writeJson(join(root, 'package.json'), {
    name: 'fixture-root',
    dependencies: { pretendard: '1.3.9', react: '19.0.0' },
  });
  writeJson(join(root, 'package-lock.json'), {
    packages: {
      '': { name: 'fixture-root', dependencies: { pretendard: '1.3.9', react: '19.0.0' } },
      'node_modules/electron': { version: '43.8.1', license: 'MIT', dev: true },
      'node_modules/react': { version: '19.0.0', license: 'MIT' },
      'node_modules/pretendard': { version: '1.3.9', license: 'OFL-1.1' },
      'node_modules/vitest': { version: '4.0.0', license: 'MIT', dev: true },
    },
  });

  writeJson(join(root, 'apps', 'mobile', 'package.json'), {
    name: 'fixture-mobile',
    dependencies: {
      'pkg-no-license-file': '1.0.0',
      'pkg-with-notice': '2.0.0',
      react: '19.0.0',
      'react-native': '0.88.0',
      expo: '58.0.0',
      'electron-like-apache': '1.0.0',
    },
  });
  writeJson(join(root, 'apps', 'mobile', 'package-lock.json'), {
    packages: {
      '': { name: 'fixture-mobile' },
      'node_modules/react': { version: '19.0.0', license: 'MIT' },
      'node_modules/react-native': { version: '0.88.0', license: 'MIT' },
      'node_modules/expo': { version: '58.0.0', license: 'MIT' },
      'node_modules/electron-like-apache': { version: '1.0.0', license: 'Apache-2.0' },
      'node_modules/pkg-with-notice': { version: '2.0.0', license: 'ISC' },
      'node_modules/pkg-no-license-file': { version: '1.0.0', license: 'MIT' },
      'node_modules/opt-linux-bin': {
        version: '0.1.0',
        license: 'MIT',
        optional: true,
        os: ['linux'],
      },
    },
  });

  writeJson(join(root, 'vendor', 'hermes-shared', 'MANIFEST.json'), {
    repository: 'https://github.com/NousResearch/hermes-agent',
    tag: 'v1.0.6',
    sourceSha: 'deadbeef0000',
    files: [{ path: 'src/a.ts' }],
  });
  writeText(
    join(root, 'vendor', 'hermes-shared', 'LICENSE'),
    'MIT License\n\nThird-Party Credentials and Fork Notice\n',
  );

  const sharedReactMit = 'MIT License\n\nCopyright (c) Meta Platforms, Inc.\n';
  writeText(
    join(root, 'node_modules', 'electron', 'LICENSE'),
    'MIT License\n\nCopyright (c) Electron contributors\n',
  );
  writeText(join(root, 'node_modules', 'react', 'LICENSE'), sharedReactMit);
  mkdirSync(join(root, 'node_modules', 'pretendard'), { recursive: true });

  writeText(join(root, 'apps', 'mobile', 'node_modules', 'react', 'LICENSE'), sharedReactMit);
  writeText(join(root, 'apps', 'mobile', 'node_modules', 'react-native', 'LICENSE'), sharedReactMit);
  writeText(
    join(root, 'apps', 'mobile', 'node_modules', 'expo', 'LICENSE'),
    'MIT License\n\nCopyright (c) 650 Industries, Inc.\n',
  );
  writeText(
    join(root, 'apps', 'mobile', 'node_modules', 'electron-like-apache', 'LICENSE'),
    'Apache License\nVersion 2.0\n',
  );
  writeText(
    join(root, 'apps', 'mobile', 'node_modules', 'pkg-with-notice', 'LICENSE'),
    'ISC License\n```sample\ninner fence\n```\n',
  );
  writeText(
    join(root, 'apps', 'mobile', 'node_modules', 'pkg-with-notice', 'NOTICE'),
    'Notice Body Text\n',
  );
  writeJson(join(root, 'apps', 'mobile', 'node_modules', 'pkg-no-license-file', 'package.json'), {
    name: 'pkg-no-license-file',
    version: '1.0.0',
    author: { name: 'Example Author' },
    repository: { url: 'git+https://github.com/example/pkg.git' },
  });

  return root;
}

test('collectLockfilePackages excludes dev entries, deduplicates, and resolves nested names', () => {
  const lock = {
    packages: {
      '': { name: 'fixture' },
      'node_modules/react': { version: '19.0.0', license: 'MIT' },
      'node_modules/foo': { version: '1.0.0', license: 'ISC' },
      'node_modules/foo/node_modules/bar': { version: '2.0.0', license: 'Apache-2.0' },
      'node_modules/baz/node_modules/bar': { version: '2.0.0', license: 'Apache-2.0' },
      'node_modules/vitest': { version: '4.0.0', license: 'MIT', dev: true },
      'node_modules/fsevents': { version: '2.0.0', license: 'MIT', devOptional: true },
    },
  };

  const result = collectLockfilePackages(lock, new Set(['react']));
  assert.deepEqual(result, [
    { name: 'bar', version: '2.0.0', license: 'Apache-2.0', direct: false },
    { name: 'foo', version: '1.0.0', license: 'ISC', direct: false },
    { name: 'react', version: '19.0.0', license: 'MIT', direct: true },
  ]);
});

test('collectLockfilePackages fails closed when version or license metadata is missing', () => {
  assert.throws(
    () =>
      collectLockfilePackages({
        packages: {
          'node_modules/broken': { version: '1.0.0' },
        },
      }),
    /ERR_NOTICES_MISSING_METADATA/,
  );

  assert.throws(
    () =>
      collectLockfilePackages({
        packages: {
          'node_modules/broken': { license: 'MIT' },
        },
      }),
    /ERR_NOTICES_MISSING_METADATA/,
  );
});

test('buildThirdPartyNotices deduplicates texts, includes NOTICE, fences backticks, and skips optional os binaries', () => {
  const fixture = createFixtureRepo();
  try {
    const content = buildThirdPartyNotices(fixture);

    assert.ok(content.includes('deadbeef0000'));
    assert.ok(content.includes('Third-Party Credentials and Fork Notice'));
    assert.ok(content.includes("Reserved Font Name 'Pretendard'"));
    assert.ok(content.includes('적용 패키지: `react-native@0.88.0`, `react@19.0.0`'));
    assert.equal(content.match(/Copyright \(c\) Meta Platforms, Inc\./g)?.length, 1);
    assert.ok(content.includes('--- NOTICE ---'));
    assert.ok(content.includes('Notice Body Text'));
    assert.ok(content.includes('````text\nISC License\n```sample\ninner fence\n```\n\n--- NOTICE ---'));
    assert.ok(content.includes('| `pkg-no-license-file` | `1.0.0` | MIT | Example Author | https://github.com/example/pkg |'));
    assert.ok(!content.includes('| `vitest` |'));

    verifyThirdPartyNoticesStatic(fixture, content);
    assert.throws(
      () => verifyThirdPartyNoticesStatic(fixture, content.replace('Meta Platforms', 'Removed')),
      /ERR_NOTICES_STATIC_CHECK_FAILED/,
    );

    rmSync(join(fixture, 'node_modules', 'react'), { recursive: true, force: true });
    assert.throws(() => buildThirdPartyNotices(fixture), /ERR_NOTICES_NODE_MODULES_MISSING/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('checked-in THIRD_PARTY_NOTICES.md passes static checks, exact check when installed, and repo leak rules', () => {
  const actual = readFileSync(join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8').replace(/\r\n/g, '\n');

  verifyThirdPartyNoticesStatic(REPO_ROOT, actual);
  assert.deepEqual(contentIssues('THIRD_PARTY_NOTICES.md', Buffer.from(actual, 'utf8')), []);

  if (hasInstalledDependencies(REPO_ROOT)) {
    const expected = buildThirdPartyNotices(REPO_ROOT);
    assert.equal(actual, expected);
  }
});

test('buildThirdPartyNotices includes Keshin2D-Unlimited section when vendor manifest exists', () => {
  const fixture = createFixtureRepo();
  try {
    writeJson(join(fixture, 'vendor', 'keshin2d-unlimited', 'MANIFEST.json'), {
      repository: 'https://github.com/sa2kiryo/Keshin2D-Unlimited',
      tag: 'v2.0.0',
      sourceSha: 'cafebabe1234',
      files: [{ path: 'js/avatar.js' }, { path: 'LICENSE' }],
    });
    writeText(
      join(fixture, 'vendor', 'keshin2d-unlimited', 'LICENSE'),
      'MIT License\n\nCopyright (c) 2026 Kakko\n',
    );
    const content = buildThirdPartyNotices(fixture);
    assert.ok(content.includes('cafebabe1234'));
    assert.ok(content.includes('Keshin2D-Unlimited'));
    assert.ok(content.includes('PuruPuru PNGTuber'));
    assert.ok(content.includes('Copyright (c) 2026 Kakko'));
    verifyThirdPartyNoticesStatic(fixture, content);
    assert.throws(
      () => verifyThirdPartyNoticesStatic(fixture, content.replace('cafebabe1234', 'missing')),
      /ERR_NOTICES_STATIC_CHECK_FAILED/,
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('buildThirdPartyNotices includes upstream Keshin2D section when vendor manifest exists', () => {
  const fixture = createFixtureRepo();
  try {
    writeJson(join(fixture, 'vendor', 'keshin2d-upstream', 'MANIFEST.json'), {
      repository: 'https://github.com/rotejin/Keshin2D',
      tag: 'v0.2.0',
      sourceSha: 'feedface5678',
      files: [{ path: 'js/avatar.js' }, { path: 'js/hands.js' }, { path: 'js/twin.js' }, { path: 'LICENSE' }],
    });
    writeText(
      join(fixture, 'vendor', 'keshin2d-upstream', 'LICENSE'),
      'MIT License\n\nCopyright (c) 2026 rotejin\n',
    );
    const content = buildThirdPartyNotices(fixture);
    assert.ok(content.includes('feedface5678'));
    assert.ok(content.includes('rotejin/Keshin2D'));
    assert.ok(content.includes('PuruPuru PNGTuber'));
    assert.ok(content.includes('Copyright (c) 2026 rotejin'));
    verifyThirdPartyNoticesStatic(fixture, content);
    assert.throws(
      () => verifyThirdPartyNoticesStatic(fixture, content.replace('feedface5678', 'missing')),
      /ERR_NOTICES_STATIC_CHECK_FAILED/,
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
