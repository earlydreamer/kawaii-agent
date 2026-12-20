import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commitMessageIssues, titleIssues } from './check-commit-msg.mjs';

const issues = (message) => commitMessageIssues(message);

test('accepts the documented subject forms', () => {
  assert.deepEqual(issues('기능: 활성 Hermes 프로필 연결 지원\n'), []);
  assert.deepEqual(issues('수정(모바일): 첨부 저장 경로 보정\n'), []);
  assert.deepEqual(issues('문서: 기여 안내 보강\n\n이유를 두 줄로 적는다.\n'), []);
});

test('skips generated messages', () => {
  assert.deepEqual(issues('Merge pull request #1 from a/b\n'), []);
  assert.deepEqual(issues('Revert "기능: 되돌림"\n'), []);
});

test('rejects wrong type, empty and overlong subjects', () => {
  assert.deepEqual(issues('feat: add thing\n'), ['subject-format']);
  assert.deepEqual(issues('기능 설명만 있음\n'), ['subject-format']);
  assert.deepEqual(commitMessageIssues('# comment only\n', { stripComments: true }), ['empty-message']);
  const long = `기능: ${'가'.repeat(70)}`;
  assert.deepEqual(issues(`${long}\n`), ['subject-too-long']);
});

test('requires a blank line before the body and limits its size', () => {
  assert.deepEqual(issues('수정: 제목\n본문이 바로 붙음\n'), ['missing-blank-line']);
  const body = Array.from({ length: 9 }, (_, i) => `줄 ${i}`).join('\n');
  assert.deepEqual(issues(`수정: 제목\n\n${body}\n`), ['body-too-long']);
});

test('rejects agent trailers and signatures', () => {
  assert.deepEqual(issues('수정: 제목\n\nCo-Authored-By: Claude <noreply@example.com>\n'), ['agent-trailer']);
  assert.deepEqual(issues('수정: 제목\n\n🤖 Generated with a tool\n'), ['agent-signature']);
  assert.deepEqual(issues('수정: 제목\n\nCo-authored-by: Dev Person <dev@example.com>\n'), []);
});

test('reuses the repository leak rules for the body', () => {
  const host = ['device', 'ts', 'net'].join('.');
  assert.deepEqual(issues(`수정: 제목\n\n연결 대상 ${host}\n`), ['internal-host']);
});

test('keeps comment-prefixed lines in committed messages so leaks cannot hide there', () => {
  const host = ['device', 'ts', 'net'].join('.');
  assert.deepEqual(issues(`수정: 제목\n\n# ${host}\n`), ['internal-host']);
  assert.deepEqual(commitMessageIssues(`수정: 제목\n\n# ${host}\n`, { stripComments: true }), []);
});

test('pull request titles follow the subject rules', () => {
  assert.deepEqual(titleIssues('문서: 기여 안내 보강'), []);
  assert.deepEqual(titleIssues('[모바일] 첨부 저장 경로 보정'), ['subject-format']);
  const planCode = ['H', '10-2'].join('');
  assert.deepEqual(titleIssues(`기능: ${planCode} 모바일 갱신`), ['internal-marker']);
});

test('commit subjects are checked with repository leak rules', () => {
  const revise = ['[', 'REVISE]'].join('');
  const planCode = ['H', '10-1'].join('');
  const host = ['device', 'ts', 'net'].join('.');
  const doc = ['AGENTS', 'md'].join('.');
  assert.deepEqual(issues(`수정: ${revise} 계약 정리\n`), ['internal-marker']);
  assert.deepEqual(issues(`수정: ${planCode} 테스트\n`), ['internal-marker']);
  assert.deepEqual(issues(`수정: ${host} 연결\n`), ['internal-host']);
  assert.deepEqual(issues(`문서: ${doc} 수정\n`), ['internal-doc-reference']);
});

test('comment stripping applies to agent trailers and signatures in hook mode only', () => {
  const trailer = `Co-Authored-By: ${['Claude', '<noreply@example.com>'].join(' ')}`;
  assert.deepEqual(commitMessageIssues(`수정: 정상 제목\n# ${trailer}\n`, { stripComments: true }), []);
  assert.deepEqual(commitMessageIssues(`수정: 정상 제목\n\n# ${trailer}\n`), ['agent-trailer']);
});
