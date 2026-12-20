import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { contentIssues, pathIssues, scanRepository } from './check-repo.mjs';

// Fixtures are assembled at runtime so this file does not trip the scanner itself.
const bytes = (text) => Buffer.from(text, 'utf8');
const privateKey = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
const token = `ghp_${'a'.repeat(30)}`;
const lanAddress = ['192', '168', '0', '10'].join('.');
const tailnetHost = ['device', 'ts', 'net'].join('.');
const docRef = ['docs', 'workflow.md'].join('/');
const credentialUrl = ['https://admin', 'hunter2x@example.test'].join(':');
const winPath = ['C:', 'Users', 'someone'].join('\\');
const reviseMarker = ['[', 'REVISE] old contract'].join('');
const confirmedMarker = ['[', 'CONFIRMED] verified'].join('');
const unknownMarker = ['[', 'UNKNOWN] pending'].join('');
const planCode = ['H', '10-2'].join('');
const plansDoc = ['docs', 'plans', 'a.md'].join('/');
const writingScript = ['scripts', 'github-writing.py'].join('/');

test('path rules block local-only files and keep examples', () => {
  assert.deepEqual(pathIssues('.env.example'), []);
  assert.deepEqual(pathIssues('src/main.ts'), []);
  assert.deepEqual(pathIssues('.env'), ['private-file']);
  assert.deepEqual(pathIssues('keys/release.jks'), ['private-file']);
  assert.deepEqual(pathIssues('AGENTS.md'), ['private-file']);
  assert.deepEqual(pathIssues('.claude/settings.json'), ['private-directory']);
  assert.deepEqual(pathIssues(docRef), ['internal-document']);
});

test('content rules apply to every text file', () => {
  assert.deepEqual(contentIssues('src/a.ts', bytes(privateKey)), ['private-key']);
  assert.deepEqual(contentIssues('src/a.ts', bytes(token)), ['provider-token']);
  assert.deepEqual(contentIssues('src/a.ts', bytes(`https://${tailnetHost}/x`)), ['internal-host']);
  assert.deepEqual(contentIssues('src/a.ts', bytes('https://hermes.example.ts.net/')), []);
  assert.deepEqual(contentIssues('src/a.test.ts', bytes('https://user:pw@example.test')), []);
  assert.deepEqual(contentIssues('src/a.ts', bytes(credentialUrl)), ['url-credentials']);
});

test('document-only rules do not fire on source fixtures', () => {
  assert.deepEqual(contentIssues('src/a.test.ts', bytes(`connect('${lanAddress}')`)), []);
  assert.deepEqual(contentIssues('README.md', bytes(`server ${lanAddress}`)), ['private-ipv4']);
  assert.deepEqual(contentIssues('README.md', bytes(`path ${winPath}`)), ['absolute-path']);
  assert.deepEqual(contentIssues('README.md', bytes(`see ${docRef}`)), ['internal-doc-reference']);
  assert.deepEqual(contentIssues('src/a.ts', bytes(`see ${docRef}`)), []);
});

test('binary assets and exempt paths are not decoded', () => {
  assert.deepEqual(contentIssues('assets/icon.png', Buffer.from([0x89, 0x50, 0xff, 0xfe])), []);
  assert.deepEqual(contentIssues('vendor/x/y.ts', bytes(token)), []);
  assert.deepEqual(contentIssues('src/a.ts', Buffer.from([0xff, 0xfe, 0x00])), ['non-text']);
});

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'check-repo-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  const put = (name, text) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  return { root, git, put };
}

test('scanRepository separates staged and working tree content', () => {
  const { root, git, put } = makeRepo();
  try {
    put('src/ok.ts', 'export const ok = 1;\n');
    git('add', '.');
    assert.deepEqual(scanRepository(root, 'staged'), []);
    assert.deepEqual(scanRepository(root, 'worktree'), []);

    put('notes/leak.md', `host ${tailnetHost}\n`);
    assert.deepEqual(scanRepository(root, 'staged'), [], 'unstaged files are skipped in staged mode');
    assert.deepEqual(scanRepository(root, 'worktree'), [{ path: 'notes/leak.md', rule: 'internal-host' }]);

    git('add', 'notes/leak.md');
    assert.deepEqual(scanRepository(root, 'staged'), [{ path: 'notes/leak.md', rule: 'internal-host' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ignored files are not scanned', () => {
  const { root, git, put } = makeRepo();
  try {
    put('.gitignore', 'AGENTS.md\n');
    put('AGENTS.md', 'local notes\n');
    git('add', '.gitignore');
    assert.deepEqual(scanRepository(root, 'worktree'), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('staged mode scans only files changed in the index', () => {
  const { root, git, put } = makeRepo();
  try {
    put('notes/old.md', `host ${tailnetHost}\n`);
    git('add', '.');
    git('commit', '-q', '-m', 'seed');
    assert.deepEqual(scanRepository(root, 'staged'), [], 'unchanged committed files are not rescanned');
    assert.deepEqual(scanRepository(root, 'worktree'), [{ path: 'notes/old.md', rule: 'internal-host' }]);

    put('notes/new.md', `host ${tailnetHost}\n`);
    git('add', 'notes/new.md');
    assert.deepEqual(scanRepository(root, 'staged'), [{ path: 'notes/new.md', rule: 'internal-host' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('internal planning markers are blocked in every text file', () => {
  assert.deepEqual(contentIssues('docs/a.md', bytes(reviseMarker)), ['internal-marker']);
  assert.deepEqual(contentIssues('docs/a.md', bytes(confirmedMarker)), ['internal-marker']);
  assert.deepEqual(contentIssues('docs/a.md', bytes(unknownMarker)), ['internal-marker']);
  assert.deepEqual(contentIssues('src/a.test.ts', bytes(`it("${planCode} keeps order")`)), ['internal-marker']);
  assert.deepEqual(contentIssues('src/a.ts', bytes('const size = "H264-1080";')), []);
});

test('path rules and reference rules cover all ignored local directories and artifacts', () => {
  for (const internal of [
    plansDoc,
    ['docs', 'validation', 'a.md'].join('/'),
    ['docs', 'purupuru-integration-research.md'].join('/'),
  ]) {
    assert.deepEqual(pathIssues(internal), ['internal-document'], internal);
  }
  for (const forbidden of [
    'user-data/settings.json',
    'userData/settings.json',
    'credentials.json',
    'service-account-prod.json',
    'foo.secret',
    'app.asar',
    'app.apk',
    '.kawaii-apk-stage-1/a.txt',
  ]) {
    assert.ok(pathIssues(forbidden).length > 0, forbidden);
  }
  assert.deepEqual(contentIssues('README.md', bytes(`see ${plansDoc}`)), ['internal-doc-reference']);
  assert.deepEqual(contentIssues('README.md', bytes(`run ${writingScript}`)), ['internal-doc-reference']);
});

test('staged mode blocks symlinks recorded in the index', () => {
  const { root, git } = makeRepo();
  try {
    const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: root,
      input: 'target.txt',
      encoding: 'utf8',
    }).trim();
    git('update-index', '--add', '--cacheinfo', `120000,${oid},link`);
    assert.deepEqual(scanRepository(root, 'staged'), [{ path: 'link', rule: 'filesystem-link' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
