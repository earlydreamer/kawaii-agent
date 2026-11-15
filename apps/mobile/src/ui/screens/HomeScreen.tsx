import { useNavigation, type NavigationProp } from '@react-navigation/native';
import { Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CharacterStage } from '../components/CharacterStage';
import { useHermes } from '../hermes-provider';
import { homeStatus } from '../home-status';
import type { RootStackParamList } from '../navigation';
import { palettes, themeFor, typography } from '../theme';

// 무대의 표정과 한 줄 상태는 HermesProvider의 실제 연결 뷰에서 계산한다.
export function HomeScreen() {
  const palette = palettes[themeFor(useColorScheme())];
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const { view } = useHermes();
  const { face, line } = homeStatus(view);
  return <View style={[styles.screen, { backgroundColor: palette.canvas, paddingTop: insets.top }]}>
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel="설정" hitSlop={12}
        onPress={() => navigation.navigate('Settings')}>
        <Text style={[typography.secondary, { color: palette.accentText }]}>설정</Text>
      </Pressable>
    </View>
    <View style={styles.stage}>
      <CharacterStage face={face} line={line} />
    </View>
    <Text style={[typography.body, styles.greeting, { color: palette.ink1 }]}>안녕! 오늘은 뭘 할까?</Text>
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 16 },
  header: { flexDirection: 'row', justifyContent: 'flex-end', minHeight: 44, alignItems: 'center' },
  stage: { flex: 1, justifyContent: 'center' },
  greeting: { textAlign: 'center', paddingBottom: 32 },
});
