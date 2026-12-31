import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Alert, BackHandler, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { SessionFileLink, SessionFilePreview } from '../../../../../src/shared/session-file-links';
import { parseFilePreview, type FileAccess } from '../../core/attachments/file-preview';
import { saveSessionFile } from '../attachments/save-file';
import { FileSaveTask } from '../attachments/file-save-task';
import { formatSize, pinnedSheetBodyHeight } from '../composer-model';
import { radii, spacing, surfaces, typography } from '../theme';
import { useAppTheme } from '../theme-context';
import { BottomSheet, useSheetBottomInset } from './BottomSheet';
import { DocumentIcon } from './Icons';
import { AppButton, mono, NoticeBanner } from './Primitives';

/** contentHeight는 시트를 그리는 화면의 높이(키보드 제외)다. */
export function FilePreviewSheet({ link, access, contentHeight, active = true, onClose }: { link: SessionFileLink; access: FileAccess; contentHeight: number; active?: boolean; onClose(): void }) {
  const { palette, theme } = useAppTheme();
  const { fontScale } = useWindowDimensions();
  const bottomInset = useSheetBottomInset();
  const [actionsHeight, setActionsHeight] = useState(Math.max(44, 18 + 20 * fontScale));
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

  useEffect(() => task.mount(), [task]);

  useEffect(() => {
    if (!active) return undefined;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (task.getSnapshot().phase === 'idle') onClose();
      return true;
    });
    return () => back.remove();
  }, [active, onClose, task]);

  useEffect(() => {
    if (!active && saveState.phase === 'idle' && !saveState.message) onClose();
  }, [active, onClose, saveState.message, saveState.phase]);

  useEffect(() => { if (!available) task.invalidate(); }, [available, task]);

  // 본문을 읽을 높이가 남지 않는 작은 화면에서는 버튼 행도 본문과 함께 스크롤한다.
  const pinned = pinnedSheetBodyHeight({ contentHeight, bottomInset, pinned: spacing.md + actionsHeight }) !== undefined;
  const actions = <View onLayout={event => setActionsHeight(event.nativeEvent.layout.height)} style={[styles.actions, pinned && styles.pinnedActions]}>
    <AppButton label={cancelling ? '취소 중' : saving ? '저장 취소' : '닫기'} tone="ink2" disabled={cancelling} style={styles.action} onPress={() => {
      if (task.getSnapshot().phase !== 'idle') task.cancel(); else onClose();
    }} />
    <AppButton label={saving ? '저장 중' : '저장'} variant="primary" disabled={saving || !available} style={styles.action} onPress={() => void task.start()} />
  </View>;
  return <BottomSheet zIndex={11} onBackdropPress={() => { if (task.getSnapshot().phase === 'idle') onClose(); }}>
    <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent} keyboardShouldPersistTaps="handled">
    {available ? <View style={styles.head}>
      <DocumentIcon size={22} color={palette.accentText} />
      <View style={styles.headText}>
        <Text numberOfLines={2} style={[typography.bodyStrong, { color: palette.ink1 }]}>{link.name}</Text>
        <Text style={[typography.caption, typography.tabularNums, { color: palette.ink3 }]}>{preview ? `${formatSize(preview.byteSize)} · 읽기 전용` : '읽기 전용'}</Text>
      </View>
    </View> : <NoticeBanner tone="warn" alert message="현재 대화의 파일을 다시 확인하지 못했어요. 대화와 연결을 확인해주세요." />}
    {loading && <Text style={[typography.secondary, { color: palette.ink3 }]}>파일을 불러오는 중이에요.</Text>}
    {available && !!previewError && <NoticeBanner tone="error" alert message={previewError}
      action={{ label: '미리보기 다시 불러오기', onPress: () => setReadAttempt(value => value + 1) }} />}
    {!!saveState.message && <NoticeBanner alert message={saveState.message} />}
    {available && preview?.binary && <Text style={[typography.secondary, { color: palette.ink2 }]}>텍스트로 볼 수 없는 파일이에요.</Text>}
    {available && preview && !preview.binary && <>
      {preview.truncated && <Text style={[typography.secondary, { color: palette.ink2 }]}>앞부분만 보여요.</Text>}
      <View style={[styles.preview, { backgroundColor: surfaces[theme].codeBg, borderColor: palette.hairline }]}>
        <Text selectable style={[mono, { color: palette.ink1 }]}>{preview.text}</Text>
      </View>
    </>}
    <Text style={[typography.caption, { color: palette.ink3 }]}>저장할 폴더를 선택해주세요.</Text>
    {!pinned && actions}
    </ScrollView>
    {pinned && actions}
  </BottomSheet>;
}

const styles = StyleSheet.create({
  body: { flexGrow: 0, flexShrink: 1 },
  bodyContent: { gap: spacing.sm },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headText: { flex: 1, minWidth: 0 },
  preview: { borderWidth: 1, borderRadius: radii.sm, padding: spacing.md },
  actions: { flexDirection: 'row', gap: spacing.sm },
  pinnedActions: { marginTop: spacing.md },
  action: { flex: 1 },
});
