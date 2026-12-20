import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commitMessageIssues } from './check-commit-msg.mjs';

const issues = (message) => commitMessageIssues(message);

test('allows free-form subjects and long bodies without enforcing style', () => {
  assert.deepEqual(issues('기능: 활성 Hermes 프로필 연결 지원\n'), []);
  assert.deepEqual(issues('fix: typo in readme\n'), []);
  const long = `기능: ${'가'.repeat(90)}`;
  const body = Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n');
  assert.deepEqual(issues(`${long}\nwithout blank line\n${body}\n`), []);
});

test('skips generated messages and rejects empty ones', () => {
  assert.deepEqual(issues('Merge pull request #1 from a/b\n'), []);
  assert.deepEqual(issues('Revert "기능: 되돌림"\n'), []);
  assert.deepEqual(commitMessageIssues('# comment only\n', { stripComments: true }), ['empty-message']);
});

test('rejects agent trailers and signatures', () => {
  assert.deepEqual(issues('수정: 제목\n\nCo-Authored-By: Claude <noreply@example.com>\n'), ['agent-trailer']);
  assert.deepEqual(issues('수정: 제목\n\n🤖 Generated with a tool\n'), ['agent-signature']);
  assert.deepEqual(issues('수정: 제목\n\nCo-authored-by: Dev Person <dev@example.com>\n'), []);
});

test('reuses the repository leak rules across both subject and body', () => {
  const host = ['device', 'ts', 'net'].join('.');
  const doc = ['AGENTS', 'md'].join('.');
  const winPath = ['C:', 'Users', 'someone'].join('\\');
  assert.deepEqual(issues(`수정: ${host} 연결\n`), ['internal-host']);
  assert.deepEqual(issues(`문서: ${doc} 수정\n`), ['internal-doc-reference']);
  assert.deepEqual(issues(`수정: 제목\n\n로컬 경로 ${winPath}\n`), ['absolute-path']);
});

test('keeps comment-prefixed lines in committed messages so leaks and trailers cannot hide there', () => {
  const host = ['device', 'ts', 'net'].join('.');
  const trailer = `Co-Authored-By: ${['Claude', '<noreply@example.com>'].join(' ')}`;
  assert.deepEqual(issues(`수정: 제목\n\n# ${host}\n`), ['internal-host']);
  assert.deepEqual(commitMessageIssues(`수정: 제목\n\n# ${host}\n`, { stripComments: true }), []);
  assert.deepEqual(issues(`수정: 정상 제목\n\n# ${trailer}\n`), ['agent-trailer']);
  assert.deepEqual(commitMessageIssues(`수정: 정상 제목\n# ${trailer}\n`, { stripComments: true }), []);
});
