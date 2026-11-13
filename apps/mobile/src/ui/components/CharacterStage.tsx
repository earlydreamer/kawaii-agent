import { Image, StyleSheet, Text, View, useColorScheme } from 'react-native';
import type { Face } from '../character';
import { faceImage } from '../character-images';
import { palettes, themeFor, typography } from '../theme';

// 홈 무대: accentTint 원형 오라 위에 표정 PNG를 두고 아래에 상태 한 줄을 보인다.
export function CharacterStage({ face, line }: { face: Face; line: string }) {
  const palette = palettes[themeFor(useColorScheme())];
  return <View style={styles.stage}>
    <View style={[styles.aura, { backgroundColor: palette.accentTint }]}>
      <Image source={faceImage[face]} style={styles.image} resizeMode="contain" />
    </View>
    <Text style={[typography.secondary, { color: palette.ink2 }]}>{line}</Text>
  </View>;
}

const styles = StyleSheet.create({
  stage: { alignItems: 'center', gap: 16 },
  aura: { width: 200, height: 200, borderRadius: 100, alignItems: 'center', justifyContent: 'center' },
  image: { width: 168, height: 168 },
});
