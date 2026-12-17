import { MAX_ATTACHMENTS } from '../../../../src/shared/protocol';
import { addAttachment, type Attachment } from '../core/attachments/attachment';
import type { PickResult } from './attachments/picker-convert';

export interface ComposerState {
  readOnly: boolean;
  runtimeReady: boolean;
  running: boolean;
  uploading: boolean;
}

/** 첨부를 붙이거나 빼도 되는 때. 읽기 전용·런타임 없음·실행 중·업로드 중에는 막는다. */
export function canAttach(state: ComposerState): boolean {
  return !state.readOnly && state.runtimeReady && !state.running && !state.uploading;
}

/** 글이나 첨부가 하나라도 있고 `canAttach` 조건이 맞을 때만 보낼 수 있다. */
export function canSend(state: ComposerState & { text: string; attachmentCount: number }): boolean {
  return canAttach(state) && (!!state.text.trim() || state.attachmentCount > 0);
}

export type SendOutcome = 'sent' | 'not-sent' | 'rejected' | 'uncertain';

/** 키보드가 열린 뒤 남은 화면의 일부를 입력칸에 배정한다. 긴 초안은 입력칸 안에서 스크롤한다. */
export function composerInputMaxHeight(visibleHeight: number): number {
  if (!Number.isFinite(visibleHeight) || visibleHeight <= 0) return 44;
  return Math.max(44, Math.min(160, Math.floor(visibleHeight * 0.4)));
}

/** 안내와 첨부가 입력·전송 줄을 밀어내지 않게 보조 영역 높이를 제한한다. */
export function composerAccessoryMaxHeight(visibleHeight: number): number {
  if (!Number.isFinite(visibleHeight) || visibleHeight <= 0) return 44;
  return Math.max(44, Math.min(120, Math.floor(visibleHeight * 0.22)));
}

/** 새 대화 생성이 끝났을 때 시작한 연결이 여전히 현재 연결인지 확인한다. */
export function currentHomeScope(start: object | null, current: object | null, authenticated: boolean): boolean {
  return start !== null && start === current && authenticated;
}

/** 즉시 비운 글이 실패하면 이후 쓴 글도 보존한다. */
export function restoreDraft(draft: string, current: string): string {
  return current ? `${draft}\n\n${current}` : draft;
}

/** 선택기 결과를 트레이에 합친다. 첨부 규칙(개수·합계·중복)에 걸리면 거기서 멈추고 그 사유를 오류로 알린다. */
export function applyPick(tray: Attachment[], result: PickResult): { tray: Attachment[]; message: string; error: boolean } {
  if (result.status === 'cancelled') return { tray, message: '', error: false };
  if (result.status === 'error') return { tray, message: result.message, error: true };
  let next = tray;
  for (const attachment of result.attachments) {
    const added = addAttachment(next, attachment);
    if (!added.ok) {
      return { tray: next, message: [result.warning, added.message].filter(Boolean).join('\n'), error: true };
    }
    next = added.list;
  }
  return { tray: next, message: result.warning ?? '', error: false };
}

/** 칩에 보일 크기. 1MB 미만은 KB, 그 이상은 MB로 소수 첫째 자리까지 보인다. */
export function formatSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)}KB` : `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/** 더 붙일 수 있는 개수. */
export function remainingSlots(tray: Attachment[]): number {
  return Math.max(0, MAX_ATTACHMENTS - tray.length);
}
