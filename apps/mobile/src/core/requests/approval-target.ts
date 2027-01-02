import {
  approvalContext,
  approvalNamesNothing,
  approvalTarget,
  escapeMultilineWireText,
  formatApprovalBoundaryRows,
  formatApprovalEffectRows,
  hasMalformedApprovalJobs,
  normalizeApprovalInclude,
  parseApprovalBoundary,
  parseApprovalEffect,
  parseApprovalJobs,
  parseApprovalKind,
  parseRawApprovalJobs,
  type ApprovalBoundary,
  type ApprovalContext,
  type ApprovalEffect,
  type ApprovalJob,
  type ApprovalKind,
  type ApprovalTarget,
} from '../../../../../src/shared/approval-target';

export {
  approvalContext,
  approvalNamesNothing,
  approvalTarget,
  escapeMultilineWireText,
  formatApprovalBoundaryRows,
  formatApprovalEffectRows,
  hasMalformedApprovalJobs,
  normalizeApprovalInclude,
  parseApprovalBoundary,
  parseApprovalEffect,
  parseApprovalJobs,
  parseApprovalKind,
  parseRawApprovalJobs,
  type ApprovalBoundary,
  type ApprovalContext,
  type ApprovalEffect,
  type ApprovalJob,
  type ApprovalKind,
  type ApprovalTarget,
};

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

/** 승인 카드 종류별 문구. 대상이나 예약·유료 작업 종류가 없으면 명령 카드다(데스크톱 `approvalCopy`와 같은 제목). */
export function approvalCopy(target?: ApprovalTarget, approvalKind?: ApprovalKind): ApprovalCopy {
  if (target?.kind === 'access') return { title: '폴더 접근을 허용할까요?', subject: '요청', detail: `폴더 접근: ${target.path}`, pending: '폴더 접근 허용이 필요해요' };
  if (target?.kind === 'network') return { title: '사이트 접속을 허용할까요?', subject: '요청', detail: `사이트 접속: ${target.host}`, pending: '사이트 접속 허용이 필요해요' };
  if (approvalKind === 'schedule') return { title: '예약 작업을 등록할까요?', subject: '예약 요청', detail: '예약 작업 등록 확인', pending: '예약 작업 등록 확인이 필요해요' };
  if (approvalKind === 'schedule_edit') return { title: '예약 작업을 변경할까요?', subject: '예약 변경 요청', detail: '예약 작업 변경 확인', pending: '예약 작업 변경 확인이 필요해요' };
  if (approvalKind === 'spend') return { title: '유료 작업을 시작할까요?', subject: '유료 작업 요청', detail: '유료 작업 시작 확인', pending: '유료 작업 시작 확인이 필요해요' };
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
