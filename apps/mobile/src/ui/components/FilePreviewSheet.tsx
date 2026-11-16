import { useEffect, useRef, useState } from 'react';
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { SessionFileLink, SessionFilePreview } from '../../../../../src/shared/session-file-links';
import { SaveCleanupError, parseFilePreview, type FileAccess } from '../../core/attachments/file-preview';
import { saveSessionFile } from '../attachments/save-file';
import { palettes, themeFor, typography } from '../theme';

export function FilePreviewSheet({ link, access, onClose }: { link: SessionFileLink; access: FileAccess; onClose(): void }) {
  const palette = palettes[themeFor(useColorScheme())];
  const insets = useSafeAreaInsets();
  const [preview, setPreview] = useState<SessionFilePreview>();
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const saveRef = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    let active = true;
    void access.read().then(value => {
      if (!active || !access.current()) return;
      const parsed = parseFilePreview(value);
      if ('error' in parsed) setMessage(parsed.error); else setPreview(parsed);
    }).catch(() => { if (active && access.current()) setMessage('파일을 읽지 못했어.'); })
      .finally(() => { if (active) setLoading(false); });
    const back = BackHandler.addEventListener('hardwareBackPress', () => { onClose(); return true; });
    return () => { active = false; live.current = false; controller.current?.abort(); back.remove(); };
  }, [access, onClose]);

  const save = async () => {
    if (saveRef.current || !access.current()) return;
    saveRef.current = true;
    setSaving(true);
    setMessage('');
    const abort = new AbortController();
    controller.current = abort;
    try {
      const result = await saveSessionFile(access, link.path, abort.signal);
      if (live.current && access.current() && result === 'saved') setMessage('파일을 저장했어.');
    } catch (error) {
      if (live.current && access.current() && !abort.signal.aborted) setMessage(error instanceof SaveCleanupError ? error.message : '파일을 저장하지 못했어. 다시 시도해줘.');
    } finally {
      saveRef.current = false;
      if (controller.current === abort) controller.current = null;
      if (live.current) setSaving(false);
    }
  };

  return <View style={styles.overlay} accessibilityViewIsModal>
    <Pressable accessible={false} onPress={onClose} style={styles.backdrop} />
    <View style={[styles.sheet, { backgroundColor: palette.surface3, paddingBottom: Math.max(insets.bottom, 8) + 8 }]}>
      <Text numberOfLines={2} style={[typography.body, { color: palette.ink1 }]}>{link.name}</Text>
      {loading && <Text style={[typography.secondary, { color: palette.ink3 }]}>파일을 불러오는 중이야.</Text>}
      {!!message && <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.ink2 }]}>{message}</Text>}
      {preview?.binary && <Text style={[typography.secondary, { color: palette.ink2 }]}>텍스트로 볼 수 없는 파일이야.</Text>}
      {preview && !preview.binary && <>
        {preview.truncated && <Text style={[typography.secondary, { color: palette.ink2 }]}>앞부분만 보여.</Text>}
        <ScrollView style={styles.preview}><Text selectable style={[typography.body, { color: palette.ink1 }]}>{preview.text}</Text></ScrollView>
      </>}
      <Text style={[typography.caption, { color: palette.ink3 }]}>저장할 폴더를 선택해줘.</Text>
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: saving }} disabled={saving} onPress={() => void save()} style={styles.button}>
          <Text style={[typography.body, { color: palette.accentText }]}>{saving ? '저장 중' : '저장'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={onClose} style={styles.button}><Text style={[typography.body, { color: palette.ink2 }]}>닫기</Text></Pressable>
      </View>
    </View>
  </View>;
}
const styles = StyleSheet.create({
  overlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 11 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: { maxHeight: '80%', borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 16, gap: 8 },
  preview: { maxHeight: 360 }, actions: { flexDirection: 'row', gap: 16 }, button: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
});
