// Public-repository leak check. Blocks secrets, private addresses, local-only files
// and internal document references before they reach a commit or a pull request.
// Usage: node scripts/check-repo.mjs [--staged]   (--staged checks only files changed in the index)
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_BYTES = 5 * 1024 * 1024;

// Binary assets are accepted by extension; everything else must decode as UTF-8 text.
const BINARY_FILE = /\.(?:png|jpe?g|gif|webp|ico|icns|woff2?|ttf|otf|zip|webm|mp4|mp3|wav|ogg)$/i;
// Upstream bytes and generated lockfiles are not authored here, so their content is not scanned.
const CONTENT_EXEMPT = /^(?:vendor\/|package-lock\.json$|apps\/mobile\/package-lock\.json$)/;

const FORBIDDEN_DIR = /^(?:\.(?:agents|codex|claude|cursor|gstack|omo|opencode|worktrees|workflow|superpowers|local-work-records)|\.kawaii-apk-(?:stage|lock)-[^/]+|user-data|userData|vault|obsidian-vault|secrets|credentials|certs)$/i;
const FORBIDDEN_FILE = /(?:^|\/)(?:\.env(?:\.(?!example$).+)?|\.npmrc|id_(?:rsa|ed25519)|credentials\.json|service-account[^/]*\.json|local\.properties|AGENTS(?:\.local)?\.md|CLAUDE(?:\.local)?\.md|HANDOFF(?:\.[\w-]+)?\.md|TODOS\.md|[^/]*\.local\.md)$|\.(?:pem|key|p8|p12|pfx|jks|keystore|crt|cer|mobileprovision|secrets?|asar|apk|aab|ipa|bak|orig|swp|log|sqlite3?|db)$/i;
// Local-only guides that must stay ignored. Tracking one of them is a leak.
const INTERNAL_PATH = /^(?:docs\/(?:workflow|versioning|github-writing|purupuru-integration-research)\.md|docs\/(?:adr|design|handoffs|history|plans|research|reviews|validation)\/.*|scripts\/github-writing\.py)$/;

// High-signal rules apply to every text file.
const ALL_TEXT_RULES = [
  ['private-key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  ['provider-token', /\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b/],
  // user:pw, user:pass, user:password and user:secret are the placeholder pairs used by rejection tests.
  ['url-credentials', /https?:\/\/(?!user:(?:pw|pass|password|secret)@)[^\s/@:]+:[^\s/@]+@/i],
  // Hostnames under an example. label are documentation fixtures.
  ['internal-host', /(?<![\w.-])(?!(?:[\w-]+\.)*example\.)[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:ts\.net|home\.arpa)(?![\w.-])/i],
  ['private-resource', /\b(?:obsidian|vault):\/\/|\[\[[^\]\n]*(?:vault|handoff|decisions|retrospectives)[^\]\n]*\]\]/i],
  // Planning codes and review markers from private notes mean nothing to outside readers.
  // Built from parts so this file does not match its own rule.
  ['internal-marker', new RegExp(['\\[', '(?:REVISE|CONFIRMED|UNKNOWN|UNVERIFIED)\\b', '|\\b(?:H|MC)\\d{1,2}-\\d{1,2}\\b'].join(''))],
];

// Prose and config files only. Source and test fixtures legitimately contain sample values.
const DOC_RULES = [
  ['credential-value', /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|secret)\b["']?\s*[:=]\s*["'][^"'\r\n]{8,}["']/i],
  ['private-ipv4', /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|169\.254)\.\d{1,3}\.\d{1,3}\b/],
  ['absolute-path', /\b[A-Za-z]:[\\/](?:Users|projects|Projects|hermes|keys|Documents)\b|\/(?:Users|home)\/[^\s/]+\//],
  ['agent-signature', /Generated with \[?(?:Claude|Codex|Gemini|Copilot)|^Co-Authored-By:.*(?:Claude|Anthropic|Codex|OpenAI|Gemini|Copilot)/im],
];

// Markdown and workflow files must not point readers at local-only documents.
const INTERNAL_REFERENCE_RULES = [
  ['internal-doc-reference', new RegExp(['(?:^|[\\s`(/])(?:AGENTS\\.md|CLAUDE\\.md|HANDOFF(?:\\.[\\w-]+)?\\.md|TODOS\\.md|scripts/', 'github-writing\\.py|docs/(?:workflow|versioning|github-writing|purupuru-integration-research)\\.md|docs/(?:adr|design|handoffs|history|plans|research|reviews|validation)/)'].join(''), 'm')],
];

const DOC_FILE = /\.(?:md|ya?ml|json|txt)$|(?:^|\/)\.env\.example$/i;
const REFERENCE_FILE = /\.(?:md|ya?ml)$/i;

export function pathIssues(name) {
  const issues = [];
  if (name.split('/').some((part) => FORBIDDEN_DIR.test(part))) issues.push('private-directory');
  if (FORBIDDEN_FILE.test(name)) issues.push('private-file');
  if (INTERNAL_PATH.test(name)) issues.push('internal-document');
  return issues;
}

export function contentIssues(name, bytes) {
  if (BINARY_FILE.test(name)) return bytes.length > MAX_BYTES ? ['oversize'] : [];
  if (CONTENT_EXEMPT.test(name)) return [];
  if (bytes.length > MAX_BYTES) return ['oversize'];
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return ['non-text'];
  }
  if (text.includes('\0')) return ['non-text'];
  const rules = [...ALL_TEXT_RULES];
  if (DOC_FILE.test(name)) rules.push(...DOC_RULES);
  if (REFERENCE_FILE.test(name)) rules.push(...INTERNAL_REFERENCE_RULES);
  return rules.filter(([, rule]) => rule.test(text)).map(([id]) => id);
}

export function scanRepository(root, mode = 'worktree') {
  const findings = [];
  const report = (path, ids) => ids.forEach((rule) => findings.push({ path, rule }));
  const git = (args) => execFileSync('git', args, { cwd: root, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const staged = mode === 'staged';

  const entries = new Map();
  for (const record of git(['ls-files', '--stage', '-z']).toString('utf8').split('\0').filter(Boolean)) {
    const tab = record.indexOf('\t');
    const [fileMode, oid, stage] = record.slice(0, tab).split(' ');
    entries.set(record.slice(tab + 1), { fileMode, oid, stage });
  }
  if (staged) {
    // Pre-commit scope: only files added or changed in the index, so the hook stays fast.
    const changed = new Set(git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']).toString('utf8').split('\0').filter(Boolean));
    for (const name of [...entries.keys()]) if (!changed.has(name)) entries.delete(name);
  } else {
    const untracked = git(['ls-files', '--others', '--exclude-standard', '-z']).toString('utf8').split('\0').filter(Boolean);
    for (const name of untracked) if (!entries.has(name)) entries.set(name, {});
  }

  for (const [name, info] of entries) {
    report(name, pathIssues(name));
    if (info.stage && info.stage !== '0') { report(name, ['unmerged-index']); continue; }
    if (info.fileMode === '160000') { report(name, ['git-link']); continue; }
    if (info.fileMode === '120000') { report(name, ['filesystem-link']); continue; }
    let bytes;
    try {
      if (staged && info.oid) {
        bytes = git(['cat-file', 'blob', info.oid]);
      } else {
        const full = join(root, name);
        const stat = lstatSync(full);
        if (stat.isSymbolicLink()) { report(name, ['filesystem-link']); continue; }
        if (!stat.isFile()) continue;
        if (stat.size > MAX_BYTES && !BINARY_FILE.test(name)) { report(name, ['oversize']); continue; }
        bytes = readFileSync(full);
      }
    } catch (error) {
      if (error.code === 'ENOENT') continue; // deleted in the working tree
      throw error;
    }
    report(name, contentIssues(name, bytes));
  }
  return findings;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args[0] && args[0] !== '--staged')) {
    console.error('사용법: node scripts/check-repo.mjs [--staged]');
    process.exitCode = 1;
  } else {
    try {
      const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
      const findings = scanRepository(root, args[0] ? 'staged' : 'worktree');
      for (const finding of findings) console.error(`${JSON.stringify(finding.path)}: ${finding.rule}`);
      console.log(`저장소 검사: ${findings.length === 0 ? '통과' : `${findings.length}건 차단`}`);
      process.exitCode = findings.length ? 1 : 0;
    } catch {
      // Git and filesystem errors can embed local paths, so the original message is not printed.
      console.error('검사를 완료하지 못했습니다. Git 상태와 파일 접근 권한을 확인하세요.');
      process.exitCode = 1;
    }
  }
}
