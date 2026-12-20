// Commit message safety check. Used by the commit-msg hook and by CI for pull request ranges.
// Blocks leaked values, local-only references and agent signatures/trailers without enforcing style.
// Usage: node scripts/check-commit-msg.mjs <message-file>
//        node scripts/check-commit-msg.mjs --range <base>..<head>
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contentIssues } from './check-repo.mjs';

const AUTO_GENERATED = /^(?:Merge |Revert |fixup! |squash! )/;
const AGENT_TRAILER = /^(?:#[ \t]*)?Co-authored-by:.*(?:claude|anthropic|codex|openai|chatgpt|gemini|copilot|devin|opencode|cursor|\bai\b)/im;
const AGENT_SIGNATURE = /Generated with|🤖/;

// Only the hook sees editor comment lines. Committed messages keep every line, so a "#" line
// cannot hide a leaked value or trailer from the range check.
export function commitMessageIssues(message, { stripComments = false } = {}) {
  const all = message.split(/\r?\n/);
  const lines = stripComments ? all.filter((line) => !line.startsWith('#')) : all;
  while (lines.length && lines[0].trim() === '') lines.shift();
  const subject = (lines[0] || '').trim();
  if (!subject) return ['empty-message'];
  if (AUTO_GENERATED.test(subject)) return [];

  const issues = [];
  const effectiveText = lines.join('\n');
  if (AGENT_TRAILER.test(effectiveText)) issues.push('agent-trailer');
  if (AGENT_SIGNATURE.test(effectiveText)) issues.push('agent-signature');
  // Reuse the repository leak rules across both subject and body so nothing can slip through the title.
  // Signatures and trailers are already reported above, so that rule is skipped here.
  for (const rule of contentIssues('commit-message.md', Buffer.from(effectiveText, 'utf8'))) {
    if (rule !== 'agent-signature' && !issues.includes(rule)) issues.push(rule);
  }
  return issues;
}

function readRange(range) {
  const out = execFileSync('git', ['log', '--no-merges', '--format=%H%x00%B%x01', range], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return out.split('\x01').map((chunk) => chunk.replace(/^\n/, '')).filter(Boolean).map((chunk) => {
    const [sha, ...rest] = chunk.split('\0');
    return { sha: sha.trim(), message: rest.join('\0') };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let targets;
  try {
    if (args[0] === '--range' && args[1]) targets = readRange(args[1]);
    else if (args.length === 1) targets = [{ sha: 'HEAD', message: readFileSync(args[0], 'utf8'), stripComments: true }];
  } catch {
    console.error('커밋 메시지를 읽지 못했습니다. 인자와 Git 상태를 확인하세요.');
    process.exitCode = 1;
  }
  if (!targets) {
    if (process.exitCode !== 1) {
      console.error('사용법: node scripts/check-commit-msg.mjs <message-file> | --range <base>..<head>');
      process.exitCode = 1;
    }
  } else {
    let failed = 0;
    for (const target of targets) {
      const issues = commitMessageIssues(target.message, { stripComments: target.stripComments });
      if (issues.length) {
        failed += 1;
        console.error(`${target.sha.slice(0, 7)}: ${issues.join(', ')}`);
      }
    }
    console.log(`커밋 메시지 검사: ${failed === 0 ? '통과' : `${failed}건 차단`}`);
    process.exitCode = failed ? 1 : 0;
  }
}
