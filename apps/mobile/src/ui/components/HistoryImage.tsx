import { useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import type { HistoryImageLoader, HistoryImageResult } from '../../core/attachments/history-images';
import { radii, spacing, typography } from '../theme';
import { useAppTheme } from '../theme-context';

export function HistoryImage({ path, loader }: { path: string; loader: HistoryImageLoader }) {
  const { palette } = useAppTheme();
  const [loaded, setLoaded] = useState<{ path: string; loader: HistoryImageLoader; result: HistoryImageResult }>();
  useEffect(() => {
    let live = true;
    void loader.load(path).then(result => { if (live) setLoaded({ path, loader, result }); });
    return () => { live = false; };
  }, [path, loader]);
  const result = loaded?.path === path && loaded.loader === loader ? loaded.result : undefined;
  if (result?.status === 'ready') return <Image accessibilityLabel="첨부 이미지" source={{ uri: result.dataUrl }} style={[styles.image, { borderColor: palette.hairline }]}
    onError={() => setLoaded(previous => previous?.path === path && previous.loader === loader
      ? { path, loader, result: { status: 'failed' } } : previous)} />;
  return <View style={[styles.image, styles.placeholder, { backgroundColor: palette.surface2, borderColor: palette.hairline }]}>
    <Text style={[typography.caption, styles.message, { color: palette.ink3 }]}>{result?.status === 'failed' ? '이미지를 불러오지 못했어요.' : '이미지 불러오는 중'}</Text>
  </View>;
}
const styles = StyleSheet.create({
  image: { width: 120, height: 120, borderWidth: 1, borderRadius: radii.sm },
  message: { textAlign: 'center' },
  placeholder: { justifyContent: 'center', alignItems: 'center', padding: spacing.sm },
});
