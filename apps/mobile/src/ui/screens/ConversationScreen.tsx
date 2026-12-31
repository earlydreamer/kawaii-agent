import { StackActions, useFocusEffect, useNavigation, useRoute, type NavigationProp, type RouteProp } from '@react-navigation/native';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FlatList, Keyboard, Linking, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Attachment } from '../../core/attachments/attachment';
import type { FileAccess } from '../../core/attachments/file-preview';
import type { SessionFileLink } from '../../../../../src/shared/session-file-links';
import { sessionArea, sessionSourceLabel } from '../../../../../src/shared/session-groups';
import { createImageLimiter, createImageLoader } from '../../core/attachments/history-images';
import { pickFile, pickImages, takePhoto } from '../attachments/pickers';
import { AttachSheet, type AttachKind } from '../components/AttachSheet';
import { AttachmentTray } from '../components/AttachmentTray';
import { CharacterStage } from '../components/CharacterStage';
import { HistoryImage } from '../components/HistoryImage';
import { FileLinkChips } from '../components/FileLinkChips';
import { FilePreviewSheet } from '../components/FilePreviewSheet';
import { KeyboardAvoidingScreen } from '../components/KeyboardAvoidingScreen';
import { ThemedInput } from '../components/ThemedInput';
import { MarkdownMessage } from '../components/MarkdownMessage';
import { RequestCard, useTapLock } from '../components/RequestCard';
import { applyPick, canAttach, canSend as canSendNow, composerAccessoryMaxHeight, composerInputMaxHeight, remainingSlots } from '../composer-model';
import { useHermes } from '../hermes-provider';
import { finishDraftSend } from '../inflight-drafts';
import { sessionDisplayName } from '../inbox-model';
import { conversationRows, groupConversationRows, invertedConversationItems, isNearConversationBottom, type ConversationItem } from '../transcript-model';
import type { RootStackParamList } from '../navigation';
import { deriveStage } from '../stage-status';
import { accentForeground, typography } from '../theme';
import { useAppTheme } from '../theme-context';

const READ_ONLY_TEXT = '자동 실행 결과는 읽기만 할 수 있어요.';
const UNCERTAIN_TEXT = '전송 결과를 확인하지 못했어요. 이미 접수됐을 수 있으니 대화 기록을 먼저 확인해주세요. 자동으로 재전송하지 않아요.';
const FAILED_TEXT = '이번 응답은 오류로 끝났어요.';

export function ConversationScreen() {
  const { palette, theme } = useAppTheme();
  const { storedId } = useRoute<RouteProp<RootStackParamList, 'Conversation'>>().params;
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const { height: windowHeight, fontScale } = useWindowDimensions();
  const lock = useTapLock();
  const { snap, scope, profile, list, stageTick, open, send, inflightDrafts, readHistoryImage, sessionFileAccess, interrupt, leave, retrySession, retryTelegramTail, respondApproval, respondClarify } = useHermes();
  const session = snap.sessions[storedId];
  const [localText, setLocalText] = useState('');
  const [localTray, setLocalTray] = useState<Attachment[]>([]);
  const pending = useSyncExternalStore(inflightDrafts.subscribe, () => inflightDrafts.get(storedId));
  const text = pending?.text ?? localText;
  const tray = pending?.tray ?? localTray;
  const setText = (value: string) => {
    if (inflightDrafts.get(storedId)) inflightDrafts.updateText(storedId, value);
    else { setLocalText(value); inflightDrafts.save(storedId, value, trayRef.current); }
  };
  const setTray = (value: Attachment[] | ((current: Attachment[]) => Attachment[])) => {
    if (inflightDrafts.get(storedId)) inflightDrafts.updateTray(storedId, value);
    else {
      const next = typeof value === 'function' ? value(trayRef.current) : value;
      setLocalTray(next); inflightDrafts.save(storedId, text, next);
    }
  };
  const [sheetOpen, setSheetOpen] = useState(false);
  const [activeFile, setActiveFile] = useState<{ link: SessionFileLink; access: FileAccess; scope: typeof scope; storedId: string }>();
  const [fileError, setFileError] = useState('');
  const closeFile = useCallback(() => setActiveFile(undefined), []);
  const [pickNote, setPickNote] = useState({ message: '', error: false });
  const [cameraDenied, setCameraDenied] = useState(false);
  const [openTools, setOpenTools] = useState<Set<string>>(new Set());
  const [contentHeight, setContentHeight] = useState(windowHeight);
  const [keyboardVisible, setKeyboardVisible] = useState(() => Keyboard.isVisible());
  // 보내는 동안(업로드 시작 전과 제출 대기 포함) 첨부를 바꾸거나 두 번째로 보내지 못하게 한다.
  const [picking, setPicking] = useState(false);
  const sendingRef = useRef<object | null>(null);
  const pickingRef = useRef(false);
  const live = useRef(true);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const openedScope = useRef(scope);
  const firstFocus = useRef(true);
  const storedIdRef = useRef(storedId);
  storedIdRef.current = storedId;
  const trayRef = useRef(tray);
  trayRef.current = tray;
  const savedDraft = useMemo(() => ({ text: '', tray: [] as Attachment[] }), [storedId, scope]);
  savedDraft.text = text;
  savedDraft.tray = tray;
  const listRef = useRef<FlatList<ConversationItem>>(null);
  const nearBottom = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboardVisible(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  useEffect(() => {
    setLocalText('');
    setLocalTray([]);
    setSheetOpen(false);
    setActiveFile(undefined);
    setFileError('');
    setPickNote({ message: '', error: false });
    setCameraDenied(false);
    sendingRef.current = null;
  }, [scope, storedId]);
  useEffect(() => () => {
    if (scopeRef.current === scope) inflightDrafts.save(storedId, savedDraft.text, savedDraft.tray);
  }, [scope, storedId, savedDraft, inflightDrafts]);
  useEffect(() => {
    setOpenTools(new Set());
    nearBottom.current = true;
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [storedId, scope]);
  // 다른 대화 뒤에서 되돌아온 화면도 다시 선택한다. 실행 중이면 blur 중에도 registry가 추적한다.
  useFocusEffect(useCallback(() => {
    if (firstFocus.current) firstFocus.current = false;
    else if (scopeRef.current === openedScope.current) void open(storedId).catch(() => undefined);
    return () => leave(storedId);
  }, [storedId, open, leave]));

  useEffect(() => {
    const listed = list.sessions.find(item => item.id === storedId);
    const source = listed && sessionArea(listed) === 'telegram' ? 'Telegram' : sessionSourceLabel(session?.source);
    navigation.setOptions({ title: [source, session?.title?.trim() || '대화'].filter(Boolean).join(' · ') });
  }, [navigation, session?.title, session?.source, list.sessions, storedId]);

  const allMessages = useMemo(() => conversationRows(session?.messages ?? []), [session?.messages]);
  const messages = useMemo(() => groupConversationRows(allMessages), [allMessages]);
  const invertedMessages = useMemo(() => invertedConversationItems(messages), [messages]);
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
      <Text style={[typography.secondary, { color: palette.ink3 }]}>이 대화를 찾을 수 없어요.</Text>
    </View>;
  }

  const uploading = session.uploading || !!pending?.sending || picking;
  const gate = { readOnly: session.readOnly, runtimeReady: session.sendReady === true && snap.auth.authenticated && snap.connection === 'open', running: session.running, uploading };
  const canSend = canSendNow({ ...gate, text, attachmentCount: tray.length });
  const attachable = canAttach(gate);
  const notice = session.notice || (session.uncertain ? UNCERTAIN_TEXT : session.failed ? FAILED_TEXT : '');
  // 일시적인 참조 재확인은 시트를 내리지 않는다. 다른 로그인·대화로 바뀌면 즉시 닫는다.
  const fileOpen = !!activeFile && activeFile.scope === scope && activeFile.storedId === storedId && snap.auth.authenticated;
  const compactSpace = keyboardVisible || contentHeight < 500 || (fontScale > 1.3 && contentHeight < 650);
  const hasContent = invertedMessages.length > 0 || !!session.streaming;

  const submit = async () => {
    const draft = text;
    const body = draft.trim();
    const sent = trayRef.current;
    if (!canSend || sendingRef.current || pickingRef.current) return;
    let token: object;
    try {
      token = inflightDrafts.begin(storedId, draft, sent);
    } catch {
      return;
    }
    sendingRef.current = token;
    nearBottom.current = true;
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
    setLocalText('');
    setLocalTray([]);
    setPickNote({ message: '', error: false });
    setCameraDenied(false);
    await finishDraftSend(inflightDrafts, storedId, token, () => send(storedId, body, sent));
    if (sendingRef.current === token) sendingRef.current = null;
  };

  const pick = async (kind: AttachKind) => {
    if (pickingRef.current || sendingRef.current) return;
    pickingRef.current = true;
    setPicking(true);
    const pickScope = scopeRef.current;
    const pickStoredId = storedId;
    const remaining = remainingSlots(trayRef.current);
    const result = kind === 'images' ? await pickImages(remaining) : kind === 'camera' ? await takePhoto(remaining) : await pickFile(remaining);
    pickingRef.current = false;
    if (!live.current) return;
    setPicking(false);
    if (scopeRef.current !== pickScope || storedIdRef.current !== pickStoredId) return;
    const applied = applyPick(trayRef.current, result);
    setTray(applied.tray);
    setPickNote({ message: applied.message, error: applied.error });
    setCameraDenied(result.status === 'error' && result.cameraPermissionDenied === true);
  };

  const openFile = (link: SessionFileLink) => {
    try {
      Keyboard.dismiss();
      setFileError('');
      setActiveFile({ link, access: sessionFileAccess(storedId, link.path), scope, storedId });
    } catch { setFileError('현재 대화의 파일을 열지 못했어요.'); }
  };
  const bubble = (role: 'user' | 'assistant', body: string, images: string[] = [], files: SessionFileLink[] = [], key?: string) => <View key={key}
    style={[styles.bubble, role === 'user' ? styles.user : styles.assistant,
      { backgroundColor: role === 'user' ? palette.bubbleUser : palette.bubbleAi }]}>
    {!!body && (role === 'assistant' ? <MarkdownMessage text={body} /> : <Text selectable style={[typography.body, { color: palette.ink1 }]}>{body}</Text>)}
    {images.map((path, index) => <HistoryImage key={`${path}:${index}`} path={path} loader={imageLoader} />)}
    {!!files.length && <FileLinkChips links={files} onOpen={openFile} />}
  </View>;

  return <KeyboardAvoidingScreen style={[styles.screen, { backgroundColor: palette.canvas }]}>
    <View style={styles.content} onLayout={event => setContentHeight(event.nativeEvent.layout.height)}
      importantForAccessibility={sheetOpen || fileOpen ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={sheetOpen || fileOpen}>
    <View style={[styles.stage, { borderBottomColor: palette.surface2 }]}>
      {compactSpace ? <Text style={[typography.secondary, { color: palette.ink2 }]}>{stage.line}</Text>
        : <CharacterStage compact face={stage.face} line={stage.line} />}
    </View>
    {(!!notice || session.historyState === 'failed' || session.telegramTailStale || !!fileError) &&
      <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: Math.max(44, Math.min(120, contentHeight * 0.2)) }}>
        {!!notice && <Text accessibilityRole="alert" style={[typography.secondary, styles.notice, { color: session.failed || session.uncertain || session.noticeTone === 'warn' ? palette.warn : palette.ink2 }]}>{notice}</Text>}
        {session.historyState === 'failed' && <Pressable accessibilityRole="button" onPress={() => void retrySession(storedId)} style={styles.retry}>
          <Text style={[typography.secondary, { color: palette.accentText }]}>대화 다시 불러오기</Text>
        </Pressable>}
        {session.telegramTailStale && <View style={styles.tailNotice}>
          <Text accessibilityRole="alert" style={[typography.caption, { color: palette.warn, flex: 1 }]}>Telegram의 최신 이력을 확인하지 못했어요. 이전에 불러온 내용을 보여주고 있어요.</Text>
          <Pressable accessibilityRole="button" onPress={() => retryTelegramTail(storedId)} style={styles.retry}>
            <Text style={[typography.caption, { color: palette.accentText }]}>다시 확인</Text>
          </Pressable>
        </View>}
        {!!fileError && <Text accessibilityRole="alert" style={[typography.secondary, styles.notice, { color: palette.error }]}>{fileError}</Text>}
      </ScrollView>}
    <FlatList
      ref={listRef}
      data={invertedMessages}
      inverted={hasContent}
      style={styles.messageList}
      keyExtractor={item => item.key}
      renderItem={({ item }) => {
        if (item.kind === 'message') return bubble(item.role, item.text, item.imagePaths, item.fileLinks);
        const expanded = openTools.has(item.key);
        const errors = item.tools.filter(tool => tool.status === '오류').length;
        const label = `도구 기록 ${item.tools.length}개${errors ? ` · 오류 ${errors}개` : ''}`;
        return <View style={[styles.tool, { backgroundColor: palette.surface1, borderColor: palette.surface2 }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded }}
            onPress={() => setOpenTools(previous => { const next = new Set(previous); if (expanded) next.delete(item.key); else next.add(item.key); return next; })}
            style={styles.toolToggle}>
            <Text style={[typography.caption, { color: errors ? palette.error : palette.accentText }]}>{label} {expanded ? '▴' : '▾'}</Text>
          </Pressable>
          {expanded && item.tools.map(tool => <Text key={tool.key} style={[typography.caption, styles.toolDetail,
            { color: tool.status === '오류' ? palette.error : palette.ink2 }]}>{tool.name} · {tool.status}</Text>)}
        </View>;
      }}
      // In an inverted FlatList, ListHeaderComponent renders visually at the bottom (latest turn).
      ListHeaderComponent={session.streaming ? bubble('assistant', session.streaming) : undefined}
      ListEmptyComponent={!session.streaming && session.historyState !== 'failed' ? <Text style={[typography.secondary, { color: palette.ink3 }]}>
        {session.historyState === 'ready' ? '아직 표시할 메시지가 없어요.'
          : snap.connection === 'open' ? '대화를 불러오는 중이에요.' : '서버 연결을 기다리는 중이에요.'}
      </Text> : undefined}
      contentContainerStyle={[styles.messages, hasContent && styles.messagesInverted]}
      onContentSizeChange={() => { if (hasContent && nearBottom.current) listRef.current?.scrollToOffset({ offset: 0, animated: false }); }}
      onScroll={event => {
        nearBottom.current = isNearConversationBottom(event.nativeEvent.contentOffset.y);
      }}
      scrollEventThrottle={100}
      keyboardShouldPersistTaps="handled"
    />
    {docked && <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled"
      style={[styles.dock, { maxHeight: Math.max(72, Math.min(260, contentHeight * (compactSpace ? 0.27 : 0.42))) }]}>
      <RequestCard key={docked.wireId} lock={lock} request={docked} maxBodyHeight={Math.max(72, Math.round(Math.min(windowHeight * 0.35, contentHeight * 0.3)))} sessionName={sessionDisplayName(storedId, session.title, list.sessions)}
        respondApproval={respondApproval} respondClarify={respondClarify} />
      <Pressable accessibilityRole="button" onPress={() => navigation.dispatch(StackActions.popTo('Tabs', { screen: 'Activity' }))} style={styles.more}>
        <Text style={[typography.secondary, { color: palette.accentText }]}>{mine.length > 1 ? `외 ${mine.length - 1}건 · 활동 탭에서 보기` : '활동 탭에서 보기'}</Text>
      </Pressable>
    </ScrollView>}
    <View style={[styles.composer, { borderTopColor: palette.surface2, backgroundColor: palette.surface3, paddingBottom: keyboardVisible ? 8 : Math.max(insets.bottom, 8) }]}>
      {session.readOnly
        ? <Text style={[typography.secondary, { color: palette.ink3 }]}>{session.source === 'cron' ? READ_ONLY_TEXT : '이 대화는 지금 읽기만 가능해요.'}</Text>
        : <>
          {(session.uploading || !!pickNote.message || cameraDenied || tray.length > 0) &&
            <ScrollView nestedScrollEnabled persistentScrollbar keyboardShouldPersistTaps="handled"
              style={[styles.accessories, { maxHeight: composerAccessoryMaxHeight(contentHeight) }]}>
              {session.uploading && <Text accessibilityLiveRegion="polite" style={[typography.secondary, styles.status, { color: palette.ink2 }]}>첨부를 올리는 중이에요.</Text>}
              {!!pickNote.message && <Text accessibilityRole="alert" style={[typography.secondary, styles.status, { color: pickNote.error ? palette.error : palette.ink2 }]}>{pickNote.message}</Text>}
              {cameraDenied && <Pressable accessibilityRole="button" onPress={() => {
                void Linking.openSettings().catch(() => setPickNote({ message: '설정을 열지 못했어요. 기기 설정에서 카메라 권한을 확인해주세요.', error: true }));
              }} style={styles.retry}>
                <Text style={[typography.secondary, { color: palette.accentText }]}>앱 설정 열기</Text>
              </Pressable>}
              {tray.length > 0 && <AttachmentTray attachments={tray} disabled={!attachable} compact={compactSpace}
                onRemove={id => setTray(current => current.filter(item => item.id !== id))} />}
            </ScrollView>}
          <View style={styles.inputRow}>
            <Pressable accessibilityRole="button" accessibilityLabel="첨부" accessibilityState={{ disabled: !attachable }}
              disabled={!attachable} onPress={() => { Keyboard.dismiss(); setPickNote({ message: '', error: false }); setCameraDenied(false); setSheetOpen(true); }}
              style={[styles.attach, { backgroundColor: palette.surface1, borderColor: palette.surface2 }, !attachable && styles.disabled]}>
              <Text style={[typography.body, { color: palette.ink1 }]}>+</Text>
            </Pressable>
            <ThemedInput accessibilityLabel="메시지 입력" value={text} onChangeText={setText} multiline
              placeholder="메시지를 입력해주세요"
              style={[styles.input, { color: palette.ink1, backgroundColor: palette.canvas, borderColor: palette.surface2,
                maxHeight: composerInputMaxHeight(contentHeight) }]} />
            {session.running
              ? <Pressable accessibilityRole="button" accessibilityLabel="중단" onPress={() => void interrupt(storedId)}
                style={[styles.action, { backgroundColor: palette.surface1, borderColor: palette.surface2 }]}>
                <Text style={[typography.secondary, { color: palette.error }]}>중단</Text>
              </Pressable>
              : <Pressable accessibilityRole="button" accessibilityLabel="전송" accessibilityState={{ disabled: !canSend }}
                disabled={!canSend} onPress={() => void submit()}
                style={[styles.action, { backgroundColor: palette.accentFill, borderColor: palette.accentFill }, !canSend && styles.disabled]}>
                <Text style={[typography.secondary, { color: accentForeground(theme) }]}>전송</Text>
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
  messageList: { flex: 1, minHeight: 24 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  stage: { paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  notice: { paddingHorizontal: 16, paddingVertical: 8 },
  retry: { minHeight: 44, paddingHorizontal: 16, justifyContent: 'center' },
  tailNotice: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16 },
  messages: { padding: 16, gap: 8 },
  messagesInverted: { flexGrow: 1, justifyContent: 'flex-end' },
  bubble: { borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, maxWidth: '85%' },
  user: { alignSelf: 'flex-end' },
  assistant: { alignSelf: 'flex-start' },
  tool: { alignSelf: 'flex-start', borderWidth: 1, borderRadius: 8, maxWidth: '100%' },
  toolToggle: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center' },
  toolDetail: { paddingHorizontal: 12, paddingBottom: 6 },
  dock: { paddingHorizontal: 12, paddingTop: 8, gap: 4 },
  more: { minHeight: 44, justifyContent: 'center' },
  composer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingTop: 8 },
  accessories: { flexGrow: 0 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 16, textAlignVertical: 'top' },
  status: { paddingBottom: 4 },
  attach: { borderWidth: 1, borderRadius: 8, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  action: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, minHeight: 44, justifyContent: 'center' },
  disabled: { opacity: 0.5 },
});
