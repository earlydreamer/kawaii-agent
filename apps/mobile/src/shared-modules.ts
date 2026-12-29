// 모바일 앱이 저장소 루트 src/shared/에서 직접 가져와 쓰는 순수 TS 모듈 이름 목록이다.
// 새 모듈을 import하기 전에 여기에 먼저 추가하고, test/shared-boundary.test.ts가 경계를 검사한다.
export const MOBILE_SHARED_ENTRIES: readonly string[] = [
  'session-groups',
  'session-list',
  'cron-run',
  'stream-segments',
  'session-history',
  'protocol',
  'session-file-links',
  'user-message-text',
  'image-references',
  'canonical-protocol',
  'approval-target',
  'session-display',
  'tailnet-discovery',
];
