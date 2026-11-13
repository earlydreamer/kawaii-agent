import { StyleSheet, Text, View, useColorScheme } from 'react-native';
import { palettes, themeFor, typography } from '../theme';

// 대화함은 다음 단계에서 연다. 지금은 빈 상태 문구만 둔다.
export function InboxScreen() {
  const palette = palettes[themeFor(useColorScheme())];
  return <View style={[styles.screen, { backgroundColor: palette.canvas }]}>
    <Text style={[typography.secondary, { color: palette.ink3 }]}>대화함은 다음 단계에서 열려.</Text>
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
});
