import {
  escapeMultilineWireText,
  normalizeApprovalInclude,
  parseApprovalJobs,
  parseApprovalKind,
  parseRawApprovalJobs,
  type ApprovalJob,
  type ApprovalKind,
} from '../../../../../src/shared/approval-target';

export {
  escapeMultilineWireText,
  normalizeApprovalInclude,
  parseApprovalJobs,
  parseApprovalKind,
  parseRawApprovalJobs,
  type ApprovalJob,
  type ApprovalKind,
};

/**
 * 승인 요청이 명령이 아니라 폴더(`access`)나 사이트(`network`)를 묻는 경우의 대상.
 * 공식 v0.23.4 `ApprovalRequestParams.kind`와 Desktop `store/prompts.ts`의 `approvalKindFields`를 따른다.
 * 데스크톱 `src/shared/approval-target.ts`와 같은 규칙이다. `kind`가 없거나 알 수 없는 값이면 명령 카드로 읽는다.
 */
export type ApprovalTarget =
  | { kind: 'access'; path: string; access?: 'read' | 'read_write'; risk?: string }
  | { kind: 'network'; host: string; label?: string; risk?: string };

// 그려지지 않거나 줄을 끝내거나 주변 글자 순서를 바꾸는 코드 포인트. 공식 Desktop처럼 escape로 보여 준다.
const HIDDEN_CHARS = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;
// U+0020이 아닌 공백류와 U+2423은 이름 안에서 escape로 보여, 공백만 다른 두 이름이 같아 보이지 않게 한다.
const LOOKALIKE_SPACES = /(?! )[\p{Zs}␣]/gu;

function escapeHiddenChar(char: string): string {
  const code = char.codePointAt(0) ?? 0;
  const hex = code.toString(16);
  return code < 0x100 ? `\\x${hex.padStart(2, '0')}` : code < 0x10000 ? `\\u${hex.padStart(4, '0')}` : `\\U${hex.padStart(8, '0')}`;
}

/** 보낸 쪽의 설명 문장: 앞뒤 공백을 자르고 숨은 문자를 보이게 한다. */
function wireText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().replace(HIDDEN_CHARS, escapeHiddenChar) : undefined;
}

/** 폴더·사이트·라벨 이름: 자르지 않고, 양끝 공백은 "␣"로 보여 준다. 공백뿐인 이름은 이름이 아니다. */
function nameText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim()
    ? value.replace(HIDDEN_CHARS, escapeHiddenChar).replace(LOOKALIKE_SPACES, escapeHiddenChar)
      .replace(/^ +| +$/g, (spaces) => '␣'.repeat(spaces.length))
    : undefined;
}

function isTargetKind(kind: unknown): kind is 'access' | 'network' {
  return kind === 'access' || kind === 'network';
}

export function approvalTarget(payload: Record<string, unknown>): ApprovalTarget | undefined {
  if (!isTargetKind(payload.kind)) return undefined;
  const risk = wireText(payload.risk);
  if (payload.kind === 'access') {
    const path = nameText(payload.path);
    if (!path) return undefined;
    const access = payload.access === 'read' || payload.access === 'read_write' ? payload.access : undefined;
    return { kind: 'access', path, ...(access ? { access } : {}), ...(risk ? { risk } : {}) };
  }
  const host = nameText(payload.host);
  if (!host) return undefined;
  const label = nameText(payload.label);
  return { kind: 'network', host, ...(label ? { label } : {}), ...(risk ? { risk } : {}) };
}

/** 폴더·사이트 요청인데 대상을 밝히지 않은 경우. 공식 계약상 카드 없이 오류로 거절한다. */
export function approvalNamesNothing(payload: Record<string, unknown>): boolean {
  return isTargetKind(payload.kind) && !approvalTarget(payload);
}

export interface ApprovalCopy {
  /** 카드 제목 */
  title: string;
  /** 부제의 "'세션' 세션의 …" 뒷말 */
  subject: string;
  /** 활동 기록에 남기는 한 줄 */
  detail: string;
  /** 캐릭터 말풍선의 한 줄 */
  pending: string;
}

/** 승인 카드 종류별 문구. 대상이나 예약 종류가 없으면 명령 카드다(데스크톱 `approvalCopy`와 같은 제목). */
export function approvalCopy(target?: ApprovalTarget, approvalKind?: ApprovalKind): ApprovalCopy {
  if (target?.kind === 'access') return { title: '폴더 접근을 허용할까요?', subject: '요청', detail: `폴더 접근: ${target.path}`, pending: '폴더 접근 허용이 필요해요' };
  if (target?.kind === 'network') return { title: '사이트 접속을 허용할까요?', subject: '요청', detail: `사이트 접속: ${target.host}`, pending: '사이트 접속 허용이 필요해요' };
  if (approvalKind === 'schedule') return { title: '예약 작업을 등록할까요?', subject: '예약 요청', detail: '예약 작업 등록 확인', pending: '예약 작업 등록 확인이 필요해요' };
  if (approvalKind === 'schedule_edit') return { title: '예약 작업을 변경할까요?', subject: '예약 변경 요청', detail: '예약 작업 변경 확인', pending: '예약 작업 변경 확인이 필요해요' };
  return { title: '명령 실행을 허용할까요?', subject: '명령', detail: '명령 실행 허용', pending: '명령 실행 허용이 필요해요' };
}

/** 대상 상자에 그리는 줄. 이름은 escape한 그대로다. */
export function approvalTargetRows(target: ApprovalTarget): { label: string; value: string }[] {
  if (target.kind === 'access') {
    return [
      { label: '폴더', value: target.path },
      ...(target.access ? [{ label: '권한', value: target.access === 'read_write' ? '읽기·쓰기' : '읽기 전용' }] : []),
    ];
  }
  return [{ label: '사이트', value: target.label ? `${target.label} ${target.host}` : target.host }];
}
