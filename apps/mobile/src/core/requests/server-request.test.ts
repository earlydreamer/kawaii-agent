import { describe, expect, it } from 'vitest';
import {
  approvalLabel,
  approvalResult,
  canonicalClarifyAnswer,
  canonicalPromptWireId,
  clarifyResult,
  parseServerRequest,
  parsedRequestFromCanonicalPrompt,
  type ClarifyQuestionView,
} from './server-request';
import { normalizeCanonicalPrompt } from '../../../../../src/shared/canonical-protocol';

const approval = (extra: Record<string, unknown> = {}) => ({
  session_id: 'rt-1',
  request_id: 'req-1',
  choices: ['once', 'session', 'always', 'deny'],
  command: 'npm test',
  description: '테스트 실행',
  ...extra,
});

const clarify = (questions: unknown, extra: Record<string, unknown> = {}) => ({
  session_id: 'rt-2',
  questions,
  ...extra,
});

describe('parseServerRequest', () => {
  it('정상 approval을 표시 id와 함께 파싱한다', () => {
    expect(parseServerRequest('wire-1', 'approval', approval())).toEqual({
      wireId: 'wire-1',
      kind: 'approval',
      runtimeSessionId: 'rt-1',
      requestId: 'req-1',
      command: 'npm test',
      description: '테스트 실행',
      choices: ['once', 'session', 'always', 'deny'],
      questions: [],
    });
  });

  it('정상 clarify는 표시 id를 wire id로 쓴다', () => {
    const parsed = parseServerRequest('wire-2', 'clarify', clarify([{ qid: 'q1', question: '어느 쪽?', choices: ['A', 'B'] }]));
    expect(parsed).toEqual({
      wireId: 'wire-2',
      kind: 'clarify',
      runtimeSessionId: 'rt-2',
      requestId: 'wire-2',
      choices: [],
      questions: [{ qid: 'q1', question: '어느 쪽?', choices: ['A', 'B'], multiSelect: false }],
    });
  });

  it('지원하지 않는 method는 undefined다', () => {
    expect(parseServerRequest('w', 'sudo', approval())).toBeUndefined();
  });

  it('id가 빈 문자열이거나 session_id가 없으면 undefined다', () => {
    expect(parseServerRequest('', 'approval', approval())).toBeUndefined();
    expect(parseServerRequest('w', 'approval', approval({ session_id: '' }))).toBeUndefined();
    expect(parseServerRequest('w', 'approval', approval({ session_id: 3 }))).toBeUndefined();
    expect(parseServerRequest('w', 'clarify', { questions: [] })).toBeUndefined();
  });

  it('approval의 request_id가 빈 문자열이거나 없으면 undefined다', () => {
    expect(parseServerRequest('w', 'approval', approval({ request_id: '' }))).toBeUndefined();
    expect(parseServerRequest('w', 'approval', approval({ request_id: undefined }))).toBeUndefined();
  });

  it('approval의 choices가 배열이 아니거나 비어 있으면 undefined다', () => {
    expect(parseServerRequest('w', 'approval', approval({ choices: 'once' }))).toBeUndefined();
    expect(parseServerRequest('w', 'approval', approval({ choices: undefined }))).toBeUndefined();
    expect(parseServerRequest('w', 'approval', approval({ choices: [] }))).toBeUndefined();
  });

  it('알 수 없는 선택지만 있는 approval은 undefined다', () => {
    expect(parseServerRequest('w', 'approval', approval({ choices: ['maybe', 'later'] }))).toBeUndefined();
  });

  it('알려진 값과 섞인 choices는 알려진 값만 서버 순서대로 남긴다', () => {
    const parsed = parseServerRequest('w', 'approval', approval({ choices: ['deny', 'x', 'once', 1] }));
    expect(parsed?.choices).toEqual(['deny', 'once']);
  });

  it('command와 description은 문자열일 때만 넣는다', () => {
    const parsed = parseServerRequest('w', 'approval', approval({ command: 7, description: null }));
    expect(parsed).toBeDefined();
    expect(parsed).not.toHaveProperty('command');
    expect(parsed).not.toHaveProperty('description');
  });

  it('폴더·사이트 approval은 대상을 담고, 명령 approval에는 target이 없다', () => {
    expect(parseServerRequest('w', 'approval', approval({ command: '', kind: 'access', path: '/srv', access: 'read', risk: '읽기만 해' })))
      .toMatchObject({ kind: 'approval', target: { kind: 'access', path: '/srv', access: 'read', risk: '읽기만 해' } });
    expect(parseServerRequest('w', 'approval', approval({ kind: 'network', host: 'api.example.com', label: 'Web' })))
      .toMatchObject({ target: { kind: 'network', host: 'api.example.com', label: 'Web' } });
    expect(parseServerRequest('w', 'approval', approval({ kind: 'command' }))).not.toHaveProperty('target');
    expect(parseServerRequest('w', 'approval', approval())).not.toHaveProperty('target');
  });

  it('대상을 밝히지 않은 폴더·사이트 approval은 undefined다', () => {
    expect(parseServerRequest('w', 'approval', approval({ kind: 'access' }))).toBeUndefined();
    expect(parseServerRequest('w', 'approval', approval({ kind: 'access', path: '   ' }))).toBeUndefined();
    expect(parseServerRequest('w', 'approval', approval({ kind: 'network', path: '/srv' }))).toBeUndefined();
    expect(parseServerRequest('w', 'approval', approval({ approval_kind: 'access', path: '' }))).toBeUndefined();
  });

  it('배치 예약 approval의 approvalKind·jobs·why·optional을 보존한다', () => {
    expect(parseServerRequest('w', 'approval', approval({
      command: '',
      approval_kind: 'schedule',
      jobs: [{ index: 2, name: '주간 보고', summary: '월요일' }],
      why: '자동 제안',
      optional: true,
    }))).toMatchObject({
      approvalKind: 'schedule',
      jobs: [{ index: 2, name: '주간 보고', summary: '월요일' }],
      why: '자동 제안',
      optional: true,
    });
  });

  it('clarify의 questions가 배열이 아니면 undefined다', () => {
    expect(parseServerRequest('w', 'clarify', clarify('q1'))).toBeUndefined();
    expect(parseServerRequest('w', 'clarify', clarify(undefined))).toBeUndefined();
  });

  it('qid가 없거나 빈 문자열인 질문이 하나라도 있으면 undefined다', () => {
    expect(parseServerRequest('w', 'clarify', clarify([{ question: '없음' }]))).toBeUndefined();
    expect(parseServerRequest('w', 'clarify', clarify([{ qid: '', question: '빈 값' }]))).toBeUndefined();
    expect(parseServerRequest('w', 'clarify', clarify([{ qid: 'a', question: 'ok' }, { qid: 3 }]))).toBeUndefined();
    expect(parseServerRequest('w', 'clarify', clarify(['bad']))).toBeUndefined();
  });

  it('clarify 선택지는 문자열만 남기고 multi_select는 true일 때만 켠다', () => {
    const parsed = parseServerRequest('w', 'clarify', clarify([
      { qid: 'q', question: '고르기', choices: ['a', 2, 'b'], multi_select: true },
    ]));
    expect(parsed?.questions[0]).toEqual({ qid: 'q', question: '고르기', choices: ['a', 'b'], multiSelect: true });
    const single = parseServerRequest('w', 'clarify', clarify([{ qid: 'q', question: 'x', multi_select: 'yes' }]));
    expect(single?.questions[0].multiSelect).toBe(false);
  });

  it('잠긴 답 문자열과 null은 보존하고 그 밖의 답 값은 버린다', () => {
    const parsed = parseServerRequest('w', 'clarify', clarify([
      { qid: 'a', question: 'A' },
      { qid: 'b', question: 'B' },
      { qid: 'c', question: 'C' },
      { qid: 'd', question: 'D' },
    ], { answers: { a: 'x', b: null, c: 5 } }));
    const byId = Object.fromEntries((parsed?.questions ?? []).map((q) => [q.qid, q.answer]));
    expect(byId).toEqual({ a: 'x', b: null, c: undefined, d: undefined });
    expect(parsed?.questions[2]).not.toHaveProperty('answer');
    expect(parsed?.questions[3]).not.toHaveProperty('answer');
  });

  it('answers가 객체가 아니면 잠긴 답 없이 파싱한다', () => {
    const parsed = parseServerRequest('w', 'clarify', clarify([{ qid: 'a', question: 'A' }], { answers: 'nope' }));
    expect(parsed?.questions[0]).not.toHaveProperty('answer');
  });
});

describe('approvalResult', () => {
  it('선택을 { choice, all: false } 형태로 만든다', () => {
    expect(approvalResult('session')).toEqual({ choice: 'session', all: false });
    expect(approvalResult('once', [1, 3])).toEqual({ choice: 'once', all: false, include: [1, 3] });
    expect(approvalResult('deny', [1])).toEqual({ choice: 'deny', all: false });
    expect(approvalResult('once', [])).toEqual({ choice: 'once', all: false });
  });
});

describe('clarifyResult', () => {
  const single: ClarifyQuestionView = { qid: 'a', question: 'A', choices: [], multiSelect: false };
  const multi: ClarifyQuestionView = { qid: 'm', question: 'M', choices: ['x', 'y'], multiSelect: true };

  it('답을 qid 키로 담는다', () => {
    expect(clarifyResult([single], { a: '좋아' })).toEqual({ answers: { a: '좋아' } });
  });

  it('다중 선택 답은 줄바꿈으로 나눠 JSON 문자열로 직렬화한다', () => {
    expect(clarifyResult([multi], { m: 'x\n\ny' })).toEqual({ answers: { m: '["x","y"]' } });
  });

  it('이미 잠긴 질문은 응답에서 뺀다', () => {
    const locked: ClarifyQuestionView = { ...single, qid: 'l', answer: 'x' };
    const nullLocked: ClarifyQuestionView = { ...single, qid: 'n', answer: null };
    expect(clarifyResult([locked, nullLocked, single], { a: '새 답' })).toEqual({ answers: { a: '새 답' } });
  });

  it('하나라도 답이 비면 거절한다', () => {
    const message = '각 질문의 답을 입력해주세요.';
    expect(() => clarifyResult([single], { a: '' })).toThrow(message);
    expect(() => clarifyResult([single], { a: '   ' })).toThrow(message);
    expect(() => clarifyResult([single], {})).toThrow(message);
    expect(() => clarifyResult([single, multi], { a: '좋아' })).toThrow(message);
  });

  it('잠긴 질문의 빈 답은 거절 사유가 아니다', () => {
    const locked: ClarifyQuestionView = { ...single, answer: 'x' };
    expect(clarifyResult([locked], {})).toEqual({ answers: {} });
  });
});

describe('approvalLabel', () => {
  it('데스크톱과 같은 선택지 문구를 쓴다', () => {
    expect(approvalLabel).toEqual({
      once: '이번 한 번 허용',
      session: '이 세션 동안 허용',
      always: '항상 허용',
      deny: '거부',
    });
  });
});

describe('canonical prompt 변환', () => {
  it('canonical approval과 clarify를 source·promptId·executionGeneration과 함께 변환한다', () => {
    const approvalPrompt = normalizeCanonicalPrompt('approval', 'rt-1', {
      prompt_id: 'ap-1',
      execution_generation: 3,
      command: 'ls',
      choices: ['once', 'deny'],
    })!;
    expect(parsedRequestFromCanonicalPrompt(approvalPrompt)).toEqual({
      wireId: canonicalPromptWireId('approval', 'ap-1'),
      kind: 'approval',
      runtimeSessionId: 'rt-1',
      requestId: 'ap-1',
      command: 'ls',
      choices: ['once', 'deny'],
      questions: [],
      source: 'canonical-prompt',
      promptId: 'ap-1',
      executionGeneration: 3,
    });

    const clarifyPrompt = normalizeCanonicalPrompt('clarify', 'rt-2', {
      prompt_id: 'cl-1',
      execution_generation: 4,
      question: '어느 쪽?',
      choices: ['A', 'B'],
    })!;
    expect(parsedRequestFromCanonicalPrompt(clarifyPrompt)).toMatchObject({
      wireId: 'canonical:clarify:cl-1',
      kind: 'clarify',
      source: 'canonical-prompt',
      promptId: 'cl-1',
      executionGeneration: 4,
      questions: [{ qid: 'cl-1', question: '어느 쪽?', choices: ['A', 'B'], multiSelect: false }],
    });

    const restoredClarify = normalizeCanonicalPrompt('clarify', 'rt-2', {
      prompt_id: 'cl-restored',
      execution_generation: 4,
      question: '이어서 답할까요?',
      choices: ['예', '아니오'],
      created_at: 10,
      deadline_at: 70,
      remaining_s: 35.5,
      restored: true,
    })!;
    expect(parsedRequestFromCanonicalPrompt(restoredClarify)).toMatchObject({
      createdAt: 10,
      deadlineAt: 70,
      remainingS: 35.5,
      restored: true,
    });
    const plain = parsedRequestFromCanonicalPrompt(clarifyPrompt)!;
    expect(plain).not.toHaveProperty('createdAt');
    expect(plain).not.toHaveProperty('deadlineAt');
    expect(plain).not.toHaveProperty('remainingS');
    expect(plain).not.toHaveProperty('restored');
  });

  it('canonicalClarifyAnswer는 단일·다중 선택 답을 문자열로 직렬화하고 열린 질문이 2개면 거절한다', () => {
    const single: ClarifyQuestionView = { qid: 'q1', question: 'Q', choices: [], multiSelect: false };
    const multi: ClarifyQuestionView = { qid: 'q2', question: 'M', choices: ['a', 'b'], multiSelect: true };
    expect(canonicalClarifyAnswer([single], { q1: '답변' })).toBe('답변');
    expect(canonicalClarifyAnswer([multi], { q2: 'a\n\nb' })).toBe('["a","b"]');
    expect(() => canonicalClarifyAnswer([single, multi], { q1: 'a', q2: 'b' }))
      .toThrow('이 질문 형식은 응답할 수 없어요. 다시 연결해 확인해주세요.');
  });

  it('canonical 프롬프트와 server-request에서 runsOn, boundary, effect, malformedJobs를 보존한다', () => {
    const boundary = {
      host: 'device' as const,
      availability: 'verified' as const,
      mounts: { scope: 'listed' as const, source: 'configured' as const, paths: ['/work'] },
      network: { policy: 'off' as const, source: 'verified' as const },
    };
    const effect = { action: 'send' as const, recipients: ['ops@example.com'], reversible: null, unreadable: [] };
    const malformedJobs = [{ index: 0, name: 'bad' }];

    const server = parseServerRequest('wire-ctx', 'approval', approval({
      kind: 'schedule',
      runs_on: 'user device',
      boundary,
      effect,
      jobs: malformedJobs,
    }));
    expect(server).toMatchObject({
      runsOn: 'user device',
      boundary,
      effect,
      malformedJobs: true,
    });

    const prompt = normalizeCanonicalPrompt('approval', 'rt-1', {
      prompt_id: 'ap-ctx',
      execution_generation: 4,
      approval_kind: 'schedule',
      command: '',
      runs_on: 'user device',
      boundary,
      effect,
      jobs: malformedJobs,
      choices: ['once', 'deny'],
    })!;
    expect(parsedRequestFromCanonicalPrompt(prompt)).toMatchObject({
      wireId: 'canonical:approval:ap-ctx',
      runsOn: 'user device',
      boundary,
      effect,
      malformedJobs: true,
    });
  });

  it('server-request와 canonical 프롬프트에서 spend 승인 종류를 보존한다', () => {
    const server = parseServerRequest('wire-spend', 'approval', approval({
      command: 'paid_video',
      approval_kind: 'spend',
      description: '5초 영상 생성 · 예상 $0.40',
      choices: ['once', 'deny'],
    }));
    expect(server).toMatchObject({
      wireId: 'wire-spend',
      approvalKind: 'spend',
      command: 'paid_video',
      description: '5초 영상 생성 · 예상 $0.40',
      choices: ['once', 'deny'],
    });

    const prompt = normalizeCanonicalPrompt('approval', 'rt-1', {
      prompt_id: 'ap-spend',
      execution_generation: 5,
      kind: 'spend',
      command: 'paid_video',
      description: '5초 영상 생성 · 예상 $0.40',
      choices: ['once', 'deny'],
    })!;
    expect(parsedRequestFromCanonicalPrompt(prompt)).toMatchObject({
      wireId: 'canonical:approval:ap-spend',
      approvalKind: 'spend',
      command: 'paid_video',
      description: '5초 영상 생성 · 예상 $0.40',
      choices: ['once', 'deny'],
    });
  });
});
