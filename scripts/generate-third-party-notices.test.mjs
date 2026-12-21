import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { contentIssues } from './check-repo.mjs';
import {
  buildThirdPartyNotices,
  collectLockfilePackages,
} from './generate-third-party-notices.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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

test('buildThirdPartyNotices includes desktop, mobile, vendor, and Pretendard notices without dev packages', () => {
  const content = buildThirdPartyNotices(REPO_ROOT);
  const manifest = JSON.parse(
    readFileSync(join(REPO_ROOT, 'vendor', 'hermes-shared', 'MANIFEST.json'), 'utf8'),
  );
  const rootPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  const mobilePkg = JSON.parse(
    readFileSync(join(REPO_ROOT, 'apps', 'mobile', 'package.json'), 'utf8'),
  );

  assert.ok(content.includes(manifest.sourceSha));
  assert.ok(content.includes('Third-Party Credentials and Fork Notice'));
  assert.ok(content.includes("Reserved Font Name 'Pretendard'"));
  assert.ok(content.includes('`electron`'));

  for (const name of ['debug', 'electron-squirrel-startup', 'ms', 'pretendard', 'react', 'react-dom', 'scheduler']) {
    assert.ok(content.includes(`\`${name}\``), `missing root runtime package: ${name}`);
  }
  for (const name of Object.keys(rootPkg.dependencies || {})) {
    assert.ok(content.includes(`\`${name}\``), `missing root direct dependency: ${name}`);
  }
  for (const name of Object.keys(mobilePkg.dependencies || {})) {
    assert.ok(content.includes(`\`${name}\``), `missing mobile direct dependency: ${name}`);
  }

  assert.ok(!content.includes('| `vitest` |'));
  assert.ok(!content.includes('| `@electron-forge/cli` |'));
});

test('checked-in THIRD_PARTY_NOTICES.md matches generator output and passes repo leak rules', () => {
  const expected = buildThirdPartyNotices(REPO_ROOT);
  const actual = readFileSync(join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8').replace(/\r\n/g, '\n');

  assert.equal(actual, expected);
  assert.deepEqual(contentIssues('THIRD_PARTY_NOTICES.md', Buffer.from(actual, 'utf8')), []);
});
