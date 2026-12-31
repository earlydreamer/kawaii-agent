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

/** 도킹 카드가 명령을 읽을 만하다고 보는 본문의 최소 높이. 이보다 좁으면 요청 바로 접는다. */
export const MIN_INLINE_REQUEST_BODY = 56;
/** 위 여백 8을 뺀 60dp에 안내 한 줄과 여백이 들어간다. 이보다 좁으면 안내 바로 접는다. */
export const MIN_INLINE_NOTICE = 68;
/** 첨부 칩과 버튼을 누를 수 있는 최소 높이. */
export const MIN_ACCESSORY = 44;
/** 어떤 배치에서도 메시지 목록에 남기는 최소 높이. */
export const MIN_MESSAGE_LIST = 64;
/** 좁은 자리에 들어가는 요청 바와 안내 바의 글자 확대 상한. 전체 내용은 시트에서 확대된 크기 그대로 읽는다. */
export const COMPACT_BAR_FONT_SCALE = 1.3;

const compactScale = (fontScale: number) => Math.min(fontScale, COMPACT_BAR_FONT_SCALE);

/** 요청 바의 높이: 도킹 보더 1 + 위 여백 8 + 바 보더 2 + 바 여백 12 + 제목 두 줄이나 버튼 중 큰 쪽. */
export function compactRequestBarHeight(fontScale: number): number {
  return 23 + Math.ceil(Math.max(44, 40 * compactScale(fontScale), 18 + 20 * compactScale(fontScale)));
}

/** 안내 바의 높이: 위 여백 4 + 바 보더 2 + 한 줄 제목이나 버튼 중 큰 쪽. */
export function compactNoticeBarHeight(fontScale: number): number {
  return 6 + Math.ceil(Math.max(44, 18 + 20 * compactScale(fontScale)));
}

export interface ConversationSpace {
  /** 키보드를 뺀 화면 높이. */
  contentHeight: number;
  /** 무대 줄의 실제 높이. 숨겼으면 0. */
  stage: number;
  /** 입력 행과 첨부를 뺀 컴포저의 여백 합. */
  composerChrome: number;
  /** 글자 확대를 반영한 입력 행의 최소 높이. */
  inputMin: number;
  /** 도킹된 요청이 있을 때 스크롤 본문을 뺀 카드 높이와, 접었을 때의 요청 바 높이. */
  dock?: { inlineChrome: number; compactHeight: number };
  /** 안내가 있을 때 접은 안내 바의 높이. */
  notice?: { compactHeight: number };
  hasAccessory: boolean;
}

export interface ConversationLimits {
  input: number;
  requestBody: number;
  /** 카드 본문을 읽을 만큼 줄 수 없어 요청 바로 접어야 한다. */
  compactDock: boolean;
  accessory: number;
  notice: number;
  /** 안내를 읽고 누를 만큼 줄 수 없어 안내 바로 접어야 한다. */
  compactNotice: boolean;
  /**
   * 바로 접어도 다 들어가지 않는다. 입력 행만 고정하고 나머지는 온전한 크기로 메시지 목록 안에서 스크롤한다.
   * 이때 accessory와 notice는 상한이 아니라 그 영역의 최소 높이다.
   */
  overflow: boolean;
}

/**
 * 메시지 목록을 뺀 대화 화면 영역의 높이 상한을 한 예산에서 나눈다. 상한을 따로 정하면 작은 화면에서 합계가 넘쳐
 * 입력 행이 화면 밖으로 밀린다. 어떤 영역도 누를 수 없는 크기로 줄이지 않고, 메시지 목록 몫도 처음부터 떼어 둔다.
 * 자리가 모자라면 도킹 카드, 안내 순으로 바로 접고, 그래도 모자라면 목록 안으로 옮긴다. 남는 높이는 요청 본문,
 * 넓은 화면의 추가 목록 몫, 나머지 순으로 준다.
 */
export function conversationLimits(space: ConversationSpace): ConversationLimits {
  const { contentHeight, stage, composerChrome, inputMin, dock, notice, hasAccessory } = space;
  const accessoryMin = hasAccessory ? MIN_ACCESSORY : 0;
  const budget = contentHeight - stage - composerChrome - inputMin - accessoryMin - MIN_MESSAGE_LIST;
  const inlineNotice = notice ? MIN_INLINE_NOTICE : 0;
  const compactNoticeHeight = notice?.compactHeight ?? 0;
  const inlineDock = dock ? dock.inlineChrome + MIN_INLINE_REQUEST_BODY : 0;
  const compactDockHeight = dock?.compactHeight ?? 0;
  const inputWant = composerInputMaxHeight(contentHeight);

  const compactDock = !!dock && budget < inlineNotice + inlineDock;
  const dockMin = compactDock ? compactDockHeight : inlineDock;
  const compactNotice = !!notice && budget < inlineNotice + dockMin;
  const noticeMin = compactNotice ? compactNoticeHeight : inlineNotice;
  if (budget < noticeMin + dockMin) {
    return {
      input: Math.max(inputMin, Math.floor(Math.min(inputWant, contentHeight - composerChrome - MIN_MESSAGE_LIST))),
      requestBody: 0, compactDock: !!dock, accessory: accessoryMin, notice: compactNoticeHeight, compactNotice: !!notice, overflow: true,
    };
  }

  const extra = budget - noticeMin - dockMin;
  const bodyMore = dock && !compactDock ? Math.min(extra, Math.max(0, Math.min(200, contentHeight * 0.3) - MIN_INLINE_REQUEST_BODY)) : 0;
  const listMore = Math.max(0, Math.ceil(contentHeight * 0.2) - MIN_MESSAGE_LIST);
  const free = Math.max(0, extra - bodyMore - listMore);
  const inputMore = Math.max(0, inputWant - inputMin);
  const accessoryMore = hasAccessory ? composerAccessoryMaxHeight(contentHeight) - accessoryMin : 0;
  const noticeMore = notice && !compactNotice ? Math.max(0, Math.min(120, contentHeight * 0.2) - noticeMin) : 0;
  const wanted = inputMore + accessoryMore + noticeMore;
  const share = wanted > 0 ? Math.min(1, free / wanted) : 0;
  return {
    input: Math.floor(inputMin + inputMore * share),
    requestBody: dock && !compactDock ? Math.floor(MIN_INLINE_REQUEST_BODY + bodyMore) : 0,
    compactDock,
    accessory: Math.floor(accessoryMin + accessoryMore * share),
    notice: Math.floor(noticeMin + noticeMore * share),
    compactNotice,
    overflow: false,
  };
}

/** 시트에서 버튼 행을 고정할 만한 본문의 최소 높이. 제목 아래로 명령이나 질문이 몇 줄 보이는 높이다. */
const MIN_FIXED_SHEET_BODY = 120;

/**
 * 시트에서 버튼 행을 고정하고 남는 본문 높이. 시트는 화면의 88%까지 커지고, 보더 1 + 위 여백 10 + 손잡이 12 + 아래 여백 8을 뺀다.
 * 읽을 만한 높이가 남지 않으면 undefined이고, 이때는 버튼 행까지 시트 전체를 스크롤한다.
 */
export function pinnedSheetBodyHeight(space: { contentHeight: number; bottomInset: number; pinned: number }): number | undefined {
  const room = Math.floor(space.contentHeight * 0.88 - 31 - space.bottomInset - space.pinned);
  return room >= MIN_FIXED_SHEET_BODY ? room : undefined;
}

/** 요청 시트에서 카드 본문의 상한. 카드 여백 38, 버튼 행, 링크 줄과 그 간격 8이 본문 밖에 놓인다. */
export function requestSheetBodyHeight(space: { contentHeight: number; bottomInset: number; footer: number; links: number }): number | undefined {
  return pinnedSheetBodyHeight({ ...space, pinned: 38 + 8 + space.footer + space.links });
}

/** 펼친 영역이 보이도록 옮길 스크롤 위치. 이미 다 보이면 움직이지 않고, 화면보다 크면 위쪽을 맞춘다. */
export function revealRangeScrollY(currentY: number, viewportHeight: number, top: number, height: number): number {
  if (height >= viewportHeight || top < currentY) return Math.max(0, top);
  return top + height > currentY + viewportHeight ? Math.max(0, top + height - viewportHeight) : currentY;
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
