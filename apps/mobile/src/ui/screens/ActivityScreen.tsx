import { StyleSheet, Text, View, useColorScheme } from 'react-native';
import { palettes, themeFor, typography } from '../theme';

// 활동 요청은 다음 단계에서 연결한다. 지금은 빈 상태 문구만 둔다.
export function ActivityScreen() {
  const palette = palettes[themeFor(useColorScheme())];
  return <View style={[styles.screen, { backgroundColor: palette.canvas }]}>
    <Text style={[typography.secondary, { color: palette.ink3 }]}>허용·질문 요청이 여기에 모여.</Text>
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
});
