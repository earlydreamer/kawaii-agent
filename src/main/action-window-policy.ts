import type { PendingAction } from "../shared/surface-state";

/**
 * 승인·질문 요청이 들어왔을 때 별도 조치 창을 띄울지 판정한다.
 * 캐릭터 창이 보이고 클릭 가능하며 요청이 현재 세션의 것이면 대화 안 도킹 카드가 대신 받는다.
 * 캐릭터 창이 숨겨졌거나 click-through로 눌러 줄 수 없거나, 요청 세션을 확인할 수 없거나,
 * 다른 세션의 요청이면 조치 창을 띄운다.
 */
export function needsActionWindow(
  characterWindowUsable: boolean,
  requestSessionId: string | undefined,
  currentSessionId: string | undefined,
): boolean {
  return !(
    characterWindowUsable &&
    requestSessionId !== undefined &&
    requestSessionId === currentSessionId
  );
}

/**
 * 선택 세션이 바뀐 뒤 도킹에서 밀려난 대기 요청이 있는지 본다.
 * 세션을 전환하면 이전 세션의 도킹 카드가 사라지므로, 새 세션 것이 아닌 요청은
 * 조치 창으로 다시 보내야 사용자가 트레이까지 찾지 않아도 된다.
 */
export function hasUndockableAction(
  characterWindowUsable: boolean,
  pendingActions: readonly PendingAction[],
  currentSessionId: string | undefined,
): boolean {
  return pendingActions.some((action) => needsActionWindow(characterWindowUsable, action.sessionId, currentSessionId));
}
