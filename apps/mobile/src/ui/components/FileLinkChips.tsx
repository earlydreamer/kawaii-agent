import { Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import type { SessionFileLink } from '../../../../../src/shared/session-file-links';
import { palettes, themeFor, typography } from '../theme';

export function FileLinkChips({ links, onOpen }: { links: SessionFileLink[]; onOpen(link: SessionFileLink): void }) {
  const palette = palettes[themeFor(useColorScheme())];
  return <View style={styles.links}>{links.map(link => <Pressable key={link.path} accessibilityRole="button"
    accessibilityLabel={`${link.name} 미리보기`} onPress={() => onOpen(link)}
    style={[styles.chip, { borderColor: palette.surface2, backgroundColor: palette.surface3 }]}>
    <Text numberOfLines={1} style={[typography.secondary, { color: palette.accentText }]}>{link.name}</Text>
  </Pressable>)}</View>;
}
const styles = StyleSheet.create({ links: { gap: 4 }, chip: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderRadius: 8, paddingHorizontal: 10 } });
