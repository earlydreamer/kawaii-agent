import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Alert, BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { SessionFileLink, SessionFilePreview } from '../../../../../src/shared/session-file-links';
import { parseFilePreview, type FileAccess } from '../../core/attachments/file-preview';
import { saveSessionFile } from '../attachments/save-file';
import { FileSaveTask } from '../attachments/file-save-task';
import { typography } from '../theme';
import { useAppTheme } from '../theme-context';

export function FilePreviewSheet({ link, access, onClose }: { link: SessionFileLink; access: FileAccess; onClose(): void }) {
  const { palette } = useAppTheme();
  const insets = useSafeAreaInsets();
  const [preview, setPreview] = useState<SessionFilePreview>();
  const [loading, setLoading] = useState(true);
  const [previewError, setPreviewError] = useState('');
  const [readAttempt, setReadAttempt] = useState(0);
  const task = useMemo(() => new FileSaveTask(access, signal => saveSessionFile(access, link.path, signal),
    message => Alert.alert('파일 저장 확인', message)), [access, link.path]);
  const saveState = useSyncExternalStore(task.subscribe, task.getSnapshot);
  const saving = saveState.phase !== 'idle';
  const cancelling = saveState.phase === 'cancelling';
  const available = access.current();

  useEffect(() => {
    let active = true;
    setLoading(true);
    setPreview(undefined);
    setPreviewError('');
    void access.read().then(value => {
      if (!active) return;
      if (!access.current()) { setPreviewError('파일을 읽지 못했어요.'); return; }
      const parsed = parseFilePreview(value);
      if ('error' in parsed) setPreviewError(parsed.error); else setPreview(parsed);
    }).catch(() => { if (active) setPreviewError('파일을 읽지 못했어요.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [access, readAttempt]);

  useEffect(() => {
    const unmount = task.mount();
    const back = BackHandler.addEventListener('hardwareBackPress', () => { if (task.getSnapshot().phase === 'idle') onClose(); return true; });
    return () => { unmount(); back.remove(); };
  }, [onClose, task]);

  useEffect(() => { if (!available) task.invalidate(); }, [available, task]);

  return <View style={styles.overlay} accessibilityViewIsModal>
    <Pressable accessible={false} onPress={() => { if (task.getSnapshot().phase === 'idle') onClose(); }} style={styles.backdrop} />
    <View style={[styles.sheet, { backgroundColor: palette.surface3, paddingBottom: Math.max(insets.bottom, 8) + 8 }]}>
      {available ? <Text numberOfLines={2} style={[typography.body, { color: palette.ink1 }]}>{link.name}</Text>
        : <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.warn }]}>현재 대화의 파일을 다시 확인하지 못했어요. 대화와 연결을 확인해주세요.</Text>}
      {loading && <Text style={[typography.secondary, { color: palette.ink3 }]}>파일을 불러오는 중이에요.</Text>}
      {available && !!previewError && <>
        <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.error }]}>{previewError}</Text>
        <Pressable accessibilityRole="button" onPress={() => setReadAttempt(value => value + 1)} style={styles.button}>
          <Text style={[typography.secondary, { color: palette.accentText }]}>미리보기 다시 불러오기</Text>
        </Pressable>
      </>}
      {!!saveState.message && <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.ink2 }]}>{saveState.message}</Text>}
      {available && preview?.binary && <Text style={[typography.secondary, { color: palette.ink2 }]}>텍스트로 볼 수 없는 파일이에요.</Text>}
      {available && preview && !preview.binary && <>
        {preview.truncated && <Text style={[typography.secondary, { color: palette.ink2 }]}>앞부분만 보여요.</Text>}
        <ScrollView style={styles.preview}><Text selectable style={[typography.body, { color: palette.ink1 }]}>{preview.text}</Text></ScrollView>
      </>}
      <Text style={[typography.caption, { color: palette.ink3 }]}>저장할 폴더를 선택해주세요.</Text>
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: saving || !available }} disabled={saving || !available} onPress={() => void task.start()} style={styles.button}>
          <Text style={[typography.body, { color: palette.accentText }]}>{saving ? '저장 중' : '저장'}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: cancelling }} disabled={cancelling} onPress={() => {
          if (task.getSnapshot().phase !== 'idle') task.cancel(); else onClose();
        }} style={styles.button}><Text style={[typography.body, { color: palette.ink2 }]}>{cancelling ? '취소 중' : saving ? '저장 취소' : '닫기'}</Text></Pressable>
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
