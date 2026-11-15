import type { ImageSourcePropType } from 'react-native';
import type { Face } from './character';

// 데스크톱 PNG를 복사하지 않고 저장소 루트의 원본을 직접 참조한다. apps/mobile/src/ui에서 루트까지 네 단계다.
export const faceImage: Record<Face, ImageSourcePropType> = {
  idle: require('../../../../src/renderer/assets/char/idle.png'),
  thinking: require('../../../../src/renderer/assets/char/thinking.png'),
  speaking: require('../../../../src/renderer/assets/char/speaking.png'),
  working: require('../../../../src/renderer/assets/char/working.png'),
  awaiting: require('../../../../src/renderer/assets/char/awaiting.png'),
  done: require('../../../../src/renderer/assets/char/done.png'),
  error: require('../../../../src/renderer/assets/char/error.png'),
  'tool-error': require('../../../../src/renderer/assets/char/tool-error.png'),
  ok: require('../../../../src/renderer/assets/char/ok.png'),
  greeting: require('../../../../src/renderer/assets/char/greeting.png'),
  sleepy: require('../../../../src/renderer/assets/char/sleepy.png'),
};
