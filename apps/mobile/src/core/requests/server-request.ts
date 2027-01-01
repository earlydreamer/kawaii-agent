/**
 * 서버 허용(approval)·질문(clarify) 요청의 형태 검증과 응답 만들기.
 * 형태 검증은 데스크톱 gateway-rpc.ts serverRequestEvent와 같고, 응답 형태는 데스크톱 respondClarify와 같다.
 * 화면·연결·전송은 이 모듈을 쓰는 쪽이 맡고, 여기서는 순수 변환만 한다.
 */
import { type CanonicalPrompt } from '../../../../../src/shared/canonical-protocol';
import {
  approvalContext,
  approvalNamesNothing,
  approvalTarget,
  escapeMultilineWireText,
  hasMalformedApprovalJobs,
  parseApprovalJobs,
  parseApprovalKind,
  type ApprovalBoundary,
  type ApprovalEffect,
  type ApprovalJob,
  type ApprovalKind,
  type ApprovalTarget,
} from './approval-target';

export type ApprovalChoice = 'once' | 'session' | 'always' | 'deny';

export interface ClarifyQuestionView {
  qid: string;
  question: string;
  choices: string[];
  multiSelect: boolean;
  /** 재전달된 params.answers에 이미 잠긴 답. 없으면 undefined. */
  answer?: string | null;
}

export interface ParsedRequest {
  wireId: string;
  kind: 'approval' | 'clarify';
  runtimeSessionId: string;
  /** approval: params.request_id, clarify: wireId */
  requestId: string;
  command?: string;
  description?: string;
  /** approval만. 폴더(`access`)·사이트(`network`) 요청의 대상. 없으면 명령/예약 카드다. */
  target?: ApprovalTarget;
  approvalKind?: ApprovalKind;
  jobs?: ApprovalJob[];
  malformedJobs?: boolean;
  why?: string;
  optional?: boolean;
  runsOn?: string;
  boundary?: ApprovalBoundary;
  effect?: ApprovalEffect;
  /** approval만. 알려진 값만, 서버 순서 유지. clarify는 []. */
  choices: ApprovalChoice[];
  /** clarify만. approval은 []. */
  questions: ClarifyQuestionView[];
  source?: 'server-request' | 'canonical-prompt';
  promptId?: string;
  executionGeneration?: number;
  createdAt?: number;
  deadlineAt?: number;
  remainingS?: number;
  restored?: boolean;
}

const APPROVAL_CHOICES: readonly ApprovalChoice[] = ['once', 'session', 'always', 'deny'];

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value !== '';

function parseApprovalChoices(value: unknown): ApprovalChoice[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const known = value.filter((choice): choice is ApprovalChoice => APPROVAL_CHOICES.includes(choice));
  return known.length > 0 ? known : undefined;
}

function parseClarifyQuestions(value: unknown, answers: unknown): ClarifyQuestionView[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const locked = answers && typeof answers === 'object' ? answers as Record<string, unknown> : {};
  const questions: ClarifyQuestionView[] = [];
  for (const row of value) {
    if (!row || typeof row !== 'object') return undefined;
    const item = row as Record<string, unknown>;
    if (!isNonEmptyString(item.qid)) return undefined;
    const qid = item.qid;
    const view: ClarifyQuestionView = {
      qid,
      question: typeof item.question === 'string' ? item.question : '',
      choices: Array.isArray(item.choices) ? item.choices.filter((choice): choice is string => typeof choice === 'string') : [],
      multiSelect: item.multi_select === true,
    };
    if (Object.hasOwn(locked, qid) && (typeof locked[qid] === 'string' || locked[qid] === null)) {
      view.answer = locked[qid] as string | null;
    }
    questions.push(view);
  }
  return questions;
}

/**
 * 서버 요청 프레임 하나를 목록용 형태로 바꾼다. 형태가 틀리면 undefined를 돌려주고,
 * 호출하는 쪽이 request.fail(-32602)로 답한다.
 */
export function parseServerRequest(id: string, method: string, params: Record<string, unknown>): ParsedRequest | undefined {
  if (!isNonEmptyString(id)) return undefined;
  if (method !== 'approval' && method !== 'clarify') return undefined;
  if (!isNonEmptyString(params.session_id)) return undefined;
  const runtimeSessionId = params.session_id;
  const command = typeof params.command === 'string' ? params.command : undefined;
  const description = escapeMultilineWireText(params.description);

  if (method === 'approval') {
    if (!isNonEmptyString(params.request_id)) return undefined;
    const choices = parseApprovalChoices(params.choices);
    if (!choices) return undefined;
    // 대상을 밝히지 않은 폴더·사이트 요청은 카드 없이 거절한다(공식 v0.23.4 계약).
    const approvalKind = parseApprovalKind(params.approval_kind) ?? parseApprovalKind(params.kind);
    const kindCheck = approvalKind ? { ...params, kind: approvalKind } : params;
    if (approvalNamesNothing(kindCheck)) return undefined;
    const target = approvalTarget(kindCheck);
    const jobs = parseApprovalJobs(params.jobs);
    const malformedJobs = hasMalformedApprovalJobs(params.jobs);
    const why = escapeMultilineWireText(params.why);
    const optional = params.optional === true;
    const { runsOn, boundary, effect } = approvalContext(params);
    return {
      wireId: id,
      kind: 'approval',
      runtimeSessionId,
      requestId: params.request_id,
      ...(command !== undefined ? { command } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(target ? { target } : {}),
      ...(approvalKind ? { approvalKind } : {}),
      ...(jobs ? { jobs } : {}),
      ...(malformedJobs ? { malformedJobs: true } : {}),
      ...(why ? { why } : {}),
      ...(optional ? { optional: true } : {}),
      ...(runsOn ? { runsOn } : {}),
      ...(boundary ? { boundary } : {}),
      ...(effect ? { effect } : {}),
      choices,
      questions: [],
    };
  }

  const questions = parseClarifyQuestions(params.questions, params.answers);
  if (!questions) return undefined;
  return {
    wireId: id,
    kind: 'clarify',
    runtimeSessionId,
    requestId: id,
    ...(command !== undefined ? { command } : {}),
    ...(description !== undefined ? { description } : {}),
    choices: [],
    questions,
  };
}

export function approvalResult(choice: ApprovalChoice, include?: readonly number[]): { choice: ApprovalChoice; all: false; include?: number[] } {
  return { choice, all: false, ...(include && include.length > 0 && choice !== 'deny' ? { include: [...include] } : {}) };
}

/**
 * 잠기지 않은 질문의 답만 담는다. 하나라도 비면 보내지 않고 거절한다(데스크톱 respondClarify와 같음).
 * 다중 선택 답은 줄바꿈으로 나눈 비어 있지 않은 항목 배열을 JSON 문자열로 만든다.
 */
export function clarifyResult(questions: ClarifyQuestionView[], answers: Record<string, string>): { answers: Record<string, string> } {
  const open = questions.filter((question) => question.answer === undefined);
  if (open.some((question) => typeof answers[question.qid] !== 'string' || !answers[question.qid].trim())) {
    throw new Error('각 질문의 답을 입력해주세요.');
  }
  return {
    answers: Object.fromEntries(open.map((question) => [
      question.qid,
      question.multiSelect ? JSON.stringify(answers[question.qid].split('\n').filter(Boolean)) : answers[question.qid],
    ])),
  };
}

export function canonicalPromptWireId(kind: 'approval' | 'clarify', promptId: string): string {
  return `canonical:${kind}:${promptId}`;
}

export function parsedRequestFromCanonicalPrompt(prompt: CanonicalPrompt): ParsedRequest | undefined {
  const parsed = parseServerRequest(canonicalPromptWireId(prompt.kind, prompt.prompt_id), prompt.kind, prompt.params);
  if (!parsed) return undefined;
  return {
    ...parsed,
    source: 'canonical-prompt',
    promptId: prompt.prompt_id,
    executionGeneration: prompt.execution_generation,
    ...(prompt.createdAt !== undefined ? { createdAt: prompt.createdAt } : {}),
    ...(prompt.deadlineAt !== undefined ? { deadlineAt: prompt.deadlineAt } : {}),
    ...(prompt.remainingS !== undefined ? { remainingS: prompt.remainingS } : {}),
    ...(prompt.restored !== undefined ? { restored: prompt.restored } : {}),
  };
}

export function canonicalClarifyAnswer(questions: ClarifyQuestionView[], answers: Record<string, string>): string {
  const open = questions.filter((question) => question.answer === undefined);
  if (open.length !== 1) throw new Error('이 질문 형식은 응답할 수 없어요. 다시 연결해 확인해주세요.');
  return clarifyResult(questions, answers).answers[open[0].qid];
}

export const approvalLabel: Record<ApprovalChoice, string> = {
  once: '이번 한 번 허용',
  session: '이 세션 동안 허용',
  always: '항상 허용',
  deny: '거부',
};
