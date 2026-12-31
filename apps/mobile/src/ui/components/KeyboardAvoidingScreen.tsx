import { useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { KeyboardAvoidingView, View, type StyleProp, type ViewStyle } from 'react-native';

/**
 * 키보드가 올라오면 화면 아래쪽에 키보드 높이만큼 여백을 줘서 입력칸과 버튼이 가려지지 않게 한다.
 *
 * Android도 `padding`이다. 이 앱은 targetSdk 36이라 RN이 edge-to-edge를 켜고(Android 10 포함),
 * 그때는 `adjustResize`가 창 크기를 줄이지 않아 키보드가 화면 아래를 그대로 덮는다.
 * 창이 줄지 않으므로 여백을 직접 줘도 이중으로 밀리지 않는다.
 *
 * KeyboardAvoidingView는 부모 기준 y만 알아서 네이티브 헤더(대화 화면)가 있으면 그만큼 여백이 모자라다.
 * 그래서 이 화면이 창에서 시작하는 y를 재서 keyboardVerticalOffset으로 넘긴다(헤더 없는 탭 화면은 0).
 */
export function KeyboardAvoidingScreen({ style, children }: { style?: StyleProp<ViewStyle>; children: ReactNode }) {
  const wrapper = useRef<ComponentRef<typeof View>>(null);
  const [offset, setOffset] = useState(0);
  return <View ref={wrapper} style={{ flex: 1 }}
    onLayout={() => wrapper.current?.measureInWindow((_x, y) => setOffset(previous => (previous === y ? previous : y)))}>
    <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={offset} style={[{ flex: 1 }, style]}>
      {/* 절대 배치한 시트는 부모의 padding을 빼지 않으므로, 키보드 여백을 뺀 영역을 기준으로 삼을 안쪽 View가 필요하다. */}
      <View style={{ flex: 1 }}>{children}</View>
    </KeyboardAvoidingView>
  </View>;
}
