// 데스크톱 캐릭터 표정 이름이다. 이미지 require는 character-images.ts에 있어 이 모듈은 테스트에서 가져올 수 있다.
export type Face = 'idle' | 'thinking' | 'speaking' | 'working' | 'awaiting' | 'done' | 'error' | 'tool-error' | 'ok' | 'greeting' | 'sleepy';

export const FACES: readonly Face[] = ['idle', 'thinking', 'speaking', 'working', 'awaiting', 'done', 'error', 'tool-error', 'ok', 'greeting', 'sleepy'];
