import { useNavigation, useRoute, type NavigationProp, type RouteProp } from '@react-navigation/native';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FlatList, Keyboard, Pressable, StyleSheet, Text, TextInput, View, useColorScheme, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Attachment } from '../../core/attachments/attachment';
import type { FileAccess } from '../../core/attachments/file-preview';
import type { SessionFileLink } from '../../../../../src/shared/session-file-links';
import { createImageLimiter, createImageLoader } from '../../core/attachments/history-images';
import { pickFile, pickImages, takePhoto } from '../attachments/pickers';
import { AttachSheet, type AttachKind } from '../components/AttachSheet';
import { AttachmentTray } from '../components/AttachmentTray';
import { CharacterStage } from '../components/CharacterStage';
import { HistoryImage } from '../components/HistoryImage';
import { FileLinkChips } from '../components/FileLinkChips';
import { FilePreviewSheet } from '../components/FilePreviewSheet';
import { KeyboardAvoidingScreen } from '../components/KeyboardAvoidingScreen';
import { RequestCard, useTapLock } from '../components/RequestCard';
import { applyPick, canAttach, canSend as canSendNow, remainingSlots } from '../composer-model';
import { useHermes } from '../hermes-provider';
import { finishDraftSend } from '../inflight-drafts';
import { sessionDisplayName, visibleMessages, type VisibleMessage } from '../inbox-model';
import type { RootStackParamList } from '../navigation';
import { deriveStage } from '../stage-status';
import { palettes, themeFor, typography } from '../theme';

const READ_ONLY_TEXT = '자동 실행 결과는 읽기만 할 수 있어.';
const UNCERTAIN_TEXT = '전송 결과를 확인하지 못했어. 이미 접수됐을 수 있으니 대화 기록을 먼저 확인해줘. 자동으로 재전송하지 않아.';
const FAILED_TEXT = '이번 응답은 오류로 끝났어.';

export function ConversationScreen() {
  const palette = palettes[themeFor(useColorScheme())];
  const { storedId } = useRoute<RouteProp<RootStackParamList, 'Conversation'>>().params;
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const lock = useTapLock();
  const { snap, scope, profile, list, stageTick, send, inflightDrafts, readHistoryImage, sessionFileAccess, interrupt, leave, respondApproval, respondClarify } = useHermes();
  const session = snap.sessions[storedId];
  const [localText, setLocalText] = useState('');
  const [localTray, setLocalTray] = useState<Attachment[]>([]);
  const pending = useSyncExternalStore(inflightDrafts.subscribe, () => inflightDrafts.get(storedId));
  const text = pending?.text ?? localText;
  const tray = pending?.tray ?? localTray;
  const setText = (value: string) => inflightDrafts.get(storedId) ? inflightDrafts.updateText(storedId, value) : setLocalText(value);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [activeFile, setActiveFile] = useState<{ link: SessionFileLink; access: FileAccess; scope: typeof scope; storedId: string }>();
  const [fileError, setFileError] = useState('');
  const closeFile = useCallback(() => setActiveFile(undefined), []);
  const [pickNote, setPickNote] = useState({ message: '', error: false });
  // 보내는 동안(업로드 시작 전과 제출 대기 포함) 첨부를 바꾸거나 두 번째로 보내지 못하게 한다.
  const [picking, setPicking] = useState(false);
  const sendingRef = useRef<object | null>(null);
  const pickingRef = useRef(false);
  const live = useRef(true);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const trayRef = useRef(tray);
  trayRef.current = tray;
  const listRef = useRef<FlatList<VisibleMessage>>(null);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    setLocalText('');
    setLocalTray([]);
    setSheetOpen(false);
    setActiveFile(undefined);
    setFileError('');
    setPickNote({ message: '', error: false });
    sendingRef.current = null;
  }, [scope, storedId]);
  useEffect(() => {
    if (!pending || pending.sending) return;
    const latest = inflightDrafts.consume(storedId, pending.token);
    if (latest) { setLocalText(latest.text); setLocalTray(latest.tray); }
  }, [pending, inflightDrafts, storedId]);

  // 화면을 떠나면 이 세션의 추적을 놓는다. 실행 중이면 registry가 계속 추적한다.
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  useEffect(() => () => leaveRef.current(storedId), [storedId]);

  useEffect(() => {
    navigation.setOptions({ title: session?.title?.trim() || '대화' });
  }, [navigation, session?.title]);

  const messages = useMemo(() => visibleMessages(session?.messages ?? []), [session?.messages]);
  const imageLimiter = useMemo(() => createImageLimiter(3), [storedId]);
  const imageLoader = useMemo(() => createImageLoader({ read: path => readHistoryImage(storedId, path), concurrency: 3, limiter: imageLimiter }),
    [readHistoryImage, storedId, scope, profile, snap.fileProfileRevision, snap.auth.authenticated, snap.generation, imageLimiter]);
  useEffect(() => () => imageLoader.clear(), [imageLoader]);
  // 이 대화의 요청만 무대와 도킹 카드에 반영한다(storedId 또는 runtime id가 같은 것).
  const runtimeId = session?.runtimeId;
  const mine = useMemo(
    () => snap.requests.filter(request => request.storedId === storedId || (!!runtimeId && request.runtimeSessionId === runtimeId)),
    [snap.requests, storedId, runtimeId]);
  const stage = useMemo(
    () => deriveStage({ ...snap, sessions: session ? { [storedId]: session } : {}, requests: mine }, Date.now()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [snap, session, storedId, mine, stageTick]);
  const docked = mine[0];

  if (!session) {
    return <View style={[styles.empty, { backgroundColor: palette.canvas }]}>
      <Text style={[typography.secondary, { color: palette.ink3 }]}>이 대화를 찾을 수 없어.</Text>
    </View>;
  }

  const uploading = session.uploading || !!pending?.sending || picking;
  const gate = { readOnly: session.readOnly, runtimeReady: !!session.runtimeId, running: session.running, uploading };
  const canSend = canSendNow({ ...gate, text, attachmentCount: tray.length });
  const attachable = canAttach(gate);
  const notice = session.notice || (session.uncertain ? UNCERTAIN_TEXT : session.failed ? FAILED_TEXT : '');
  const fileOpen = !!activeFile && activeFile.scope === scope && activeFile.storedId === storedId && snap.auth.authenticated;

  const submit = async () => {
    const draft = text;
    const body = draft.trim();
    const sent = trayRef.current;
    if (!canSend || sendingRef.current || pickingRef.current) return;
    const token = inflightDrafts.begin(scope, storedId, draft, sent);
    if (!token) return;
    sendingRef.current = token;
    setLocalText('');
    setLocalTray([]);
    setPickNote({ message: '', error: false });
    await finishDraftSend(inflightDrafts, storedId, token, () => send(storedId, body, sent));
    if (sendingRef.current === token) sendingRef.current = null;
  };

  const pick = async (kind: AttachKind) => {
    if (pickingRef.current || sendingRef.current) return;
    pickingRef.current = true;
    setPicking(true);
    const pickScope = scopeRef.current;
    const remaining = remainingSlots(trayRef.current);
    const result = kind === 'images' ? await pickImages(remaining) : kind === 'camera' ? await takePhoto(remaining) : await pickFile(remaining);
    pickingRef.current = false;
    if (!live.current) return;
    setPicking(false);
    if (scopeRef.current !== pickScope) return;
    const applied = applyPick(trayRef.current, result);
    setLocalTray(applied.tray);
    setPickNote({ message: applied.message, error: applied.error });
  };

  const openFile = (link: SessionFileLink) => {
    try {
      Keyboard.dismiss();
      setFileError('');
      setActiveFile({ link, access: sessionFileAccess(storedId, link.path), scope, storedId });
    } catch { setFileError('현재 대화의 파일을 열지 못했어.'); }
  };
  const bubble = (role: 'user' | 'assistant', body: string, images: string[] = [], files: SessionFileLink[] = [], key?: string) => <View key={key}
    style={[styles.bubble, role === 'user' ? styles.user : styles.assistant,
      { backgroundColor: role === 'user' ? palette.bubbleUser : palette.bubbleAi }]}>
    {!!body && <Text selectable style={[typography.body, { color: palette.ink1 }]}>{body}</Text>}
    {images.map((path, index) => <HistoryImage key={`${path}:${index}`} path={path} loader={imageLoader} />)}
    {!!files.length && <FileLinkChips links={files} onOpen={openFile} />}
  </View>;

  return <KeyboardAvoidingScreen style={[styles.screen, { backgroundColor: palette.canvas }]}>
    <View style={styles.content} importantForAccessibility={sheetOpen || fileOpen ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={sheetOpen || fileOpen}>
    <View style={[styles.stage, { borderBottomColor: palette.surface2 }]}>
      <CharacterStage compact face={stage.face} line={stage.line} />
    </View>
    {!!notice && <Text accessibilityRole="alert" style={[typography.secondary, styles.notice, { color: session.failed || session.uncertain ? palette.warn : palette.ink2 }]}>{notice}</Text>}
    {!!fileError && <Text accessibilityRole="alert" style={[typography.secondary, styles.notice, { color: palette.error }]}>{fileError}</Text>}
    <FlatList
      ref={listRef}
      data={messages}
      keyExtractor={item => item.key}
      renderItem={({ item }) => bubble(item.role, item.text, item.imagePaths, item.fileLinks)}
      ListFooterComponent={session.streaming ? bubble('assistant', session.streaming) : undefined}
      contentContainerStyle={styles.messages}
      onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: false })}
      keyboardShouldPersistTaps="handled"
    />
    {docked && <View style={styles.dock}>
      <RequestCard key={docked.wireId} lock={lock} request={docked} maxBodyHeight={Math.round(windowHeight * 0.45)} sessionName={sessionDisplayName(storedId, session.title, list.sessions)}
        respondApproval={respondApproval} respondClarify={respondClarify} />
      <Pressable accessibilityRole="button" onPress={() => navigation.navigate('Tabs', { screen: 'Activity' })} style={styles.more}>
        <Text style={[typography.secondary, { color: palette.accentText }]}>{mine.length > 1 ? `외 ${mine.length - 1}건 · 활동 탭에서 보기` : '활동 탭에서 보기'}</Text>
      </Pressable>
    </View>}
    <View style={[styles.composer, { borderTopColor: palette.surface2, backgroundColor: palette.surface3, paddingBottom: Math.max(insets.bottom, 8) }]}>
      {session.readOnly
        ? <Text style={[typography.secondary, { color: palette.ink3 }]}>{READ_ONLY_TEXT}</Text>
        : <>
          {session.uploading && <Text accessibilityLiveRegion="polite" style={[typography.secondary, styles.status, { color: palette.ink2 }]}>첨부를 올리는 중이야.</Text>}
          {!!pickNote.message && <Text accessibilityRole="alert" style={[typography.secondary, styles.status, { color: pickNote.error ? palette.error : palette.ink2 }]}>{pickNote.message}</Text>}
          {tray.length > 0 && <AttachmentTray attachments={tray} disabled={!attachable}
            onRemove={id => setLocalTray(current => current.filter(item => item.id !== id))} />}
          <View style={styles.inputRow}>
            <Pressable accessibilityRole="button" accessibilityLabel="첨부" accessibilityState={{ disabled: !attachable }}
              disabled={!attachable} onPress={() => { Keyboard.dismiss(); setPickNote({ message: '', error: false }); setSheetOpen(true); }}
              style={[styles.attach, { backgroundColor: palette.surface1, borderColor: palette.surface2 }, !attachable && styles.disabled]}>
              <Text style={[typography.body, { color: palette.ink1 }]}>+</Text>
            </Pressable>
            <TextInput accessibilityLabel="메시지 입력" value={text} onChangeText={setText} multiline
              placeholder="메시지를 입력해" placeholderTextColor={palette.ink3}
              style={[styles.input, { color: palette.ink1, backgroundColor: palette.canvas, borderColor: palette.surface2 }]} />
            {session.running
              ? <Pressable accessibilityRole="button" accessibilityLabel="중단" onPress={() => void interrupt(storedId)}
                style={[styles.action, { backgroundColor: palette.surface1, borderColor: palette.surface2 }]}>
                <Text style={[typography.secondary, { color: palette.error }]}>중단</Text>
              </Pressable>
              : <Pressable accessibilityRole="button" accessibilityLabel="전송" accessibilityState={{ disabled: !canSend }}
                disabled={!canSend} onPress={() => void submit()}
                style={[styles.action, { backgroundColor: palette.accentFill, borderColor: palette.accentFill }, !canSend && styles.disabled]}>
                <Text style={[typography.secondary, { color: palette.surface3 }]}>전송</Text>
              </Pressable>}
          </View>
        </>}
    </View>
    </View>
    <AttachSheet visible={sheetOpen} onClose={() => setSheetOpen(false)} onSelect={kind => void pick(kind)} />
    {fileOpen && activeFile && <FilePreviewSheet link={activeFile.link} access={activeFile.access} onClose={closeFile} />}
  </KeyboardAvoidingScreen>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flex: 1 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  stage: { paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  notice: { paddingHorizontal: 16, paddingVertical: 8 },
  messages: { padding: 16, gap: 8 },
  bubble: { borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, maxWidth: '85%' },
  user: { alignSelf: 'flex-end' },
  assistant: { alignSelf: 'flex-start' },
  dock: { paddingHorizontal: 12, paddingTop: 8, gap: 4 },
  more: { minHeight: 44, justifyContent: 'center' },
  composer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingTop: 8 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 16, maxHeight: 120 },
  status: { paddingBottom: 4 },
  attach: { borderWidth: 1, borderRadius: 8, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  action: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, minHeight: 44, justifyContent: 'center' },
  disabled: { opacity: 0.5 },
});
