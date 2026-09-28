/**
 * 승인·질문 요청이 들어왔을 때 별도 조치 창을 띄울지 판정한다.
 * 캐릭터 창이 보이고 요청이 현재 세션의 것이면 대화 안 도킹 카드가 대신 받는다.
 * 캐릭터 창이 숨겨졌거나, 요청 세션을 확인할 수 없거나, 다른 세션의 요청이면 조치 창을 띄운다.
 */
export function needsActionWindow(
  characterWindowVisible: boolean,
  requestSessionId: string | undefined,
  currentSessionId: string | undefined,
): boolean {
  return !(
    characterWindowVisible &&
    requestSessionId !== undefined &&
    requestSessionId === currentSessionId
  );
}
