import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { SessionFileLink } from '../../../../../src/shared/session-file-links';
import { quietSurface, radii, spacing, typography } from '../theme';
import { useAppTheme } from '../theme-context';
import { ChevronIcon, DocumentIcon } from './Icons';

export function FileLinkChips({ links, onOpen }: { links: SessionFileLink[]; onOpen(link: SessionFileLink): void }) {
  const { palette, theme } = useAppTheme();
  return <View style={styles.links}>{links.map(link => <Pressable key={link.path} accessibilityRole="button"
    accessibilityLabel={`${link.name} 미리보기`} onPress={() => onOpen(link)}
    style={({ pressed }) => [styles.chip, { borderColor: palette.hairline, backgroundColor: pressed ? palette.accentTint : quietSurface(theme, true) }]}>
    <DocumentIcon size={18} color={palette.accentText} />
    <Text numberOfLines={1} style={[typography.secondaryStrong, styles.name, { color: palette.accentText }]}>{link.name}</Text>
    <ChevronIcon direction="right" size={14} color={palette.ink3} />
  </Pressable>)}</View>;
}

const styles = StyleSheet.create({
  links: { gap: spacing.xs },
  chip: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, borderWidth: 1, borderRadius: radii.sm, paddingHorizontal: 10 },
  name: { flexShrink: 1, flexGrow: 1 },
});
