import { useNavigation, type NavigationProp } from '@react-navigation/native';
import { Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { initialView } from '../../core/conversation/conversation';
import { CharacterStage } from '../components/CharacterStage';
import { homeStatus } from '../home-status';
import type { RootStackParamList } from '../navigation';
import { palettes, themeFor, typography } from '../theme';

// Task 6에서 실제 대화 상태를 연결한다. 지금은 초기 뷰의 상태를 정적으로 보인다.
export function HomeScreen() {
  const palette = palettes[themeFor(useColorScheme())];
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const { face, line } = homeStatus(initialView);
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
