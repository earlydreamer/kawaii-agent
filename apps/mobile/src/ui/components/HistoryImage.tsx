import { useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View, useColorScheme } from 'react-native';
import type { HistoryImageLoader, HistoryImageResult } from '../../core/attachments/history-images';
import { palettes, themeFor, typography } from '../theme';

export function HistoryImage({ path, loader }: { path: string; loader: HistoryImageLoader }) {
  const palette = palettes[themeFor(useColorScheme())];
  const [loaded, setLoaded] = useState<{ path: string; loader: HistoryImageLoader; result: HistoryImageResult }>();
  useEffect(() => {
    let live = true;
    void loader.load(path).then(result => { if (live) setLoaded({ path, loader, result }); });
    return () => { live = false; };
  }, [path, loader]);
  const result = loaded?.path === path && loaded.loader === loader ? loaded.result : undefined;
  if (result?.status === 'ready') return <Image accessibilityLabel="첨부 이미지" source={{ uri: result.dataUrl }} style={styles.image}
    onError={() => setLoaded(previous => previous?.path === path && previous.loader === loader
      ? { path, loader, result: { status: 'failed' } } : previous)} />;
  return <View style={[styles.image, styles.placeholder, { backgroundColor: palette.surface2 }]}>
    <Text style={[typography.caption, { color: palette.ink3 }]}>{result?.status === 'failed' ? '이미지를 불러오지 못했어.' : '이미지 불러오는 중'}</Text>
  </View>;
}
const styles = StyleSheet.create({
  image: { width: 120, height: 120, borderRadius: 8 },
  placeholder: { justifyContent: 'center', alignItems: 'center', padding: 8 },
});
