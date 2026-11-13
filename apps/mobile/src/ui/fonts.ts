// Pretendard 정적 OTF를 패키지에서 직접 읽는다. 폰트 파일을 저장소에 복사하지 않는다(OFL-1.1, 패키지에 라이선스 포함).
// 키는 theme.ts의 typography가 쓰는 fontFamily 이름과 같아야 한다.
export const fontAssets: Record<string, number> = {
  'Pretendard-Regular': require('pretendard/dist/public/static/Pretendard-Regular.otf'),
  'Pretendard-SemiBold': require('pretendard/dist/public/static/Pretendard-SemiBold.otf'),
  'Pretendard-Bold': require('pretendard/dist/public/static/Pretendard-Bold.otf'),
};
