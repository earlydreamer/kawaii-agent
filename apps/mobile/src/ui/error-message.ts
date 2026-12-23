// 화면에 보일 오류 문구를 만든다. RN fetch의 네트워크 실패와 시간 초과는
// 영어 원문 대신 사용자가 할 일을 알려 주는 한국어 문구로 바꾼다.
export function toUserMessage(error: unknown): string {
  if (error instanceof TypeError) return '서버에 연결하지 못했어요. 주소와 네트워크(VPN)를 확인해주세요.';
  if (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError') {
    return '서버 응답이 너무 늦어요. 잠시 뒤에 다시 시도해주세요.';
  }
  const message = typeof error === 'string' ? error :
    typeof error === 'object' && error !== null ? (error as { message?: unknown }).message : undefined;
  const rpcError = typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'JsonRpcGatewayError';
  if (!rpcError && typeof message === 'string' && /^fetch failed: java\.net\.ConnectException(?::|$)/.test(message)) {
    return '서버에 연결하지 못했어요. 주소와 네트워크(VPN)를 확인해주세요.';
  }
  if (error instanceof Error) return error.message;
  return '요청에 실패했어요.';
}
