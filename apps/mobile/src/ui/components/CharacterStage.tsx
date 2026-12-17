import { Image, StyleSheet, Text, View } from 'react-native';
import type { Face } from '../character';
import { faceImage } from '../character-images';
import { typography } from '../theme';
import { useAppTheme } from '../theme-context';

// 무대: accentTint 원형 오라 위에 표정 PNG를 두고 상태 한 줄을 보인다. compact는 대화 화면 위쪽의 작은 가로 배치다.
export function CharacterStage({ face, line, compact }: { face: Face; line: string; compact?: boolean }) {
  const { palette } = useAppTheme();
  return <View style={compact ? styles.compactStage : styles.stage}>
    <View style={[compact ? styles.compactAura : styles.aura, { backgroundColor: palette.accentTint }]}>
      <Image source={faceImage[face]} style={compact ? styles.compactImage : styles.image} resizeMode="contain" />
    </View>
    <Text accessibilityRole="text" style={[typography.secondary, compact && styles.compactLine, { color: palette.ink2 }]}>{line}</Text>
  </View>;
}

const styles = StyleSheet.create({
  stage: { alignItems: 'center', gap: 16 },
  aura: { width: 200, height: 200, borderRadius: 100, alignItems: 'center', justifyContent: 'center' },
  image: { width: 168, height: 168 },
  compactStage: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  compactAura: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center' },
  compactImage: { width: 46, height: 46 },
  compactLine: { flexShrink: 1 },
});
