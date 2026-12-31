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
import { CompactNoticeBar, NoticeSheet } from '../components/CompactNotice';
import { HistoryImage } from '../components/HistoryImage';
import { ActivityLink, CompactRequestBar, RequestSheet } from '../components/DockedRequest';
import { FileLinkChips } from '../components/FileLinkChips';
import { FilePreviewSheet } from '../components/FilePreviewSheet';
import { CheckIcon, ChevronIcon, CloseIcon, DotIcon, PlusIcon, SendIcon, StopIcon } from '../components/Icons';
import { KeyboardAvoidingScreen } from '../components/KeyboardAvoidingScreen';
import { AppButton, faceTone, IconButton, mono, NoticeBanner, StatePill } from '../components/Primitives';
import { ThemedInput } from '../components/ThemedInput';
import { MarkdownMessage } from '../components/MarkdownMessage';
import { REQUEST_CARD_CHROME, RequestCard, useTapLock } from '../components/RequestCard';
import { applyPick, canAttach, canSend as canSendNow, compactNoticeBarHeight, compactRequestBarHeight, conversationLimits, remainingSlots } from '../composer-model';
import { useHermes } from '../hermes-provider';
import { finishDraftSend } from '../inflight-drafts';
import { sessionDisplayName } from '../inbox-model';
import { conversationRows, groupConversationRows, invertedConversationItems, isNearConversationBottom, type ConversationItem } from '../transcript-model';
import type { RootStackParamList } from '../navigation';
import { keepLive, requestIdentity, requestKey, sameRequest, savedRequestError, type AnswerDraft, type OpenRequest, type RequestErrorEntry, type RequestIdentity } from '../request-lifecycle';
import { deriveStage } from '../stage-status';
import { radii, spacing, typography } from '../theme';
import { useAppTheme } from '../theme-context';
import { useKeyboardVisible } from '../use-keyboard-visible';

const READ_ONLY_TEXT = '자동 실행 결과는 읽기만 할 수 있어요.';
const UNCERTAIN_TEXT = '전송 결과를 확인하지 못했어요. 이미 접수됐을 수 있으니 대화 기록을 먼저 확인해주세요. 자동으로 재전송하지 않아요.';
const FAILED_TEXT = '이번 응답은 오류로 끝났어요.';
const HISTORY_FAILED_TEXT = '대화를 불러오지 못했어요.';
const TAIL_STALE_TEXT = 'Telegram의 최신 이력을 확인하지 못했어요. 이전에 불러온 내용을 보여주고 있어요.';
// 글자 크기와 무관한 여백 합: 컴포저는 위 여백 8 + 카드 보더 2 + 카드 여백 12, 도킹은 보더 1 + 위 여백 8이다.
const COMPOSER_CHROME = 22;
const DOCK_CHROME = 9;
type ToolStatus = Extract<ConversationItem, { kind: 'toolGroup' }>['tools'][number]['status'];

export function ConversationScreen() {
  const { palette } = useAppTheme();
  const { storedId } = useRoute<RouteProp<RootStackParamList, 'Conversation'>>().params;
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const { height: windowHeight, fontScale } = useWindowDimensions();
  const { snap, scope, profile, list, stageTick, open, send, inflightDrafts, readHistoryImage, sessionFileAccess, interrupt, leave, retrySession, retryTelegramTail, respondApproval, respondClarify } = useHermes();
  const lock = useTapLock(scope);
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
  const [inputFocused, setInputFocused] = useState(false);
  const [stageHeight, setStageHeight] = useState(65);
  // 접혀 있는 동안에는 잴 수 없으므로 같은 요청에서 잰 값을 계속 쓴다. 다른 요청이면 한 줄로 어림하고 다시 잰다.
  const [measuredDock, setMeasuredDock] = useState<{ key: string; footer?: number; link?: number }>({ key: '' });
  const [openRequest, setOpenRequest] = useState<OpenRequest>();
  const closeRequest = useCallback(() => setOpenRequest(undefined), []);
  const [requestErrors, setRequestErrors] = useState<RequestErrorEntry[]>([]);
  const mineRef = useRef<typeof snap.requests>([]);
  const handleRequestError = useCallback((target: RequestIdentity, message: string) => {
    setRequestErrors(previous => {
      const rest = previous.filter(entry => !sameRequest(entry, target));
      if (!message) return rest.length === previous.length ? previous : rest;
      if (!keepLive(target, scopeRef.current, storedIdRef.current, mineRef.current)) return previous;
      return [...rest, { ...target, message }];
    });
  }, []);
  const answerDraft: AnswerDraft = useRef(null);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const closeNotice = useCallback(() => setNoticeOpen(false), []);
  const [screenFocused, setScreenFocused] = useState(true);
  const keyboardVisible = useKeyboardVisible();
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
  const prevHasContent = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    setLocalText('');
    setLocalTray([]);
    setSheetOpen(false);
    setActiveFile(undefined);
    setOpenRequest(undefined);
    setRequestErrors([]);
    setNoticeOpen(false);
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
    setScreenFocused(true);
    if (firstFocus.current) firstFocus.current = false;
    else if (scopeRef.current === openedScope.current) void open(storedId).catch(() => undefined);
    return () => {
      setScreenFocused(false);
      setSheetOpen(false);
      setOpenRequest(undefined);
      setNoticeOpen(false);
      leave(storedId);
    };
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
  mineRef.current = mine;
  const stage = useMemo(
    () => deriveStage({ ...snap, sessions: session ? { [storedId]: session } : {}, requests: mine }, Date.now()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [snap, session, storedId, mine, stageTick]);
  const docked = mine[0];
  // 요청이 목록에서 사라지거나 다시 열리면 쓰던 답과 열린 시트, 실패 안내를 바로 버린다. 같은 wireId가 돌아와도 되살아나지 않는다.
  useEffect(() => {
    if (!keepLive(answerDraft.current, scope, storedId, mine)) answerDraft.current = null;
    if (openRequest && !keepLive(openRequest, scope, storedId, mine)) setOpenRequest(undefined);
    setRequestErrors(previous => {
      const next = previous.filter(entry => keepLive(entry, scope, storedId, mine));
      return next.length === previous.length ? previous : next;
    });
  }, [mine, scope, storedId, openRequest]);
  const hasContent = invertedMessages.length > 0 || !!session?.streaming;
  // 목록 방향(정방향 빈 overflow ↔ 역방향 대화 목록)이 바뀔 때 양방향 모두 오프셋을 0으로 맞춘다.
  useEffect(() => {
    if (prevHasContent.current === hasContent) return;
    prevHasContent.current = hasContent;
    nearBottom.current = true;
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [hasContent]);
  const notice = session?.notice || (session?.uncertain ? UNCERTAIN_TEXT : session?.failed ? FAILED_TEXT : '');
  const historyFailed = session?.historyState === 'failed';
  const baseHasNotice = !!notice || historyFailed || !!session?.telegramTailStale || !!fileError;
  const dockIdentity = docked && requestIdentity(scope, storedId, docked);
  const dockSharedError = savedRequestError(requestErrors, dockIdentity);
  const hasNotice = baseHasNotice || !!dockSharedError;
  useEffect(() => { if (!hasNotice) setNoticeOpen(false); }, [hasNotice]);

  if (!session) {
    return <View style={[styles.empty, { backgroundColor: palette.canvas }]}>
      <Text style={[typography.secondary, { color: palette.ink3 }]}>이 대화를 찾을 수 없어요.</Text>
    </View>;
  }

  const uploading = session.uploading || !!pending?.sending || picking;
  const gate = { readOnly: session.readOnly, runtimeReady: session.sendReady === true && snap.auth.authenticated && snap.connection === 'open', running: session.running, uploading };
  const canSend = canSendNow({ ...gate, text, attachmentCount: tray.length });
  const attachable = canAttach(gate);
  // 일시적인 참조 재확인은 시트를 내리지 않는다. 다른 로그인·대화로 바뀌면 즉시 닫는다.
  const fileOpen = !!activeFile && activeFile.scope === scope && activeFile.storedId === storedId && snap.auth.authenticated;
  const compactSpace = keyboardVisible || contentHeight < 500 || (fontScale > 1.3 && contentHeight < 650);
  // 좁을 때 도킹 카드가 있으면 무대 줄은 카드 제목과 같은 말이라 숨긴다. 연결에 문제가 있을 때는 다른 말이므로 남긴다.
  const connectionTrouble = !snap.auth.authenticated || snap.connection !== 'open' || snap.warning;
  const showStage = !(docked && compactSpace) || connectionTrouble;
  const hasAccessory = !session.readOnly && (session.uploading || !!pickNote.message || cameraDenied || tray.length > 0);
  const composerBottom = keyboardVisible ? 8 : Math.max(insets.bottom, 8);
  const dockKey = dockIdentity ? requestKey(dockIdentity) : '';
  const dockSize = docked && measuredDock.key === dockKey ? measuredDock : undefined;
  const limits = conversationLimits({
    contentHeight, hasAccessory,
    notice: hasNotice ? { compactHeight: compactNoticeBarHeight(fontScale) } : undefined,
    stage: showStage ? stageHeight : 0,
    composerChrome: COMPOSER_CHROME + composerBottom,
    // 확대한 글자의 한 줄과 위아래 여백.
    inputMin: Math.max(44, Math.ceil(20 + 22 * fontScale)),
    dock: docked && {
      inlineChrome: DOCK_CHROME + REQUEST_CARD_CHROME + (dockSize?.footer ?? Math.max(44, 18 + 20 * fontScale)) + (dockSize?.link ?? Math.max(44, 20 * fontScale)),
      compactHeight: compactRequestBarHeight(fontScale),
    },
  });
  const sheetRequest = openRequest && mine.find(request => sameRequest(openRequest, requestIdentity(scope, storedId, request)));
  const requestOpen = !!sheetRequest;
  const sheetIdentity = sheetRequest && requestIdentity(scope, storedId, sheetRequest);
  const dockNoticeError = !requestOpen && (limits.compactDock || limits.overflow) ? dockSharedError : '';
  const showNoticeArea = baseHasNotice || !!dockNoticeError;
  const showRequest = (qid?: string) => {
    if (!dockIdentity) return;
    Keyboard.dismiss();
    setOpenRequest({ ...dockIdentity, qid });
  };
  const openActivity = () => navigation.dispatch(StackActions.popTo('Tabs', { screen: 'Activity' }));
  const measureDock = (size: { footer?: number; link?: number }) => {
    if (docked) setMeasuredDock(previous => ({ ...(previous.key === dockKey ? previous : {}), ...size, key: dockKey }));
  };
  const modalOpen = sheetOpen || fileOpen || requestOpen || (noticeOpen && showNoticeArea);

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
      { backgroundColor: role === 'user' ? palette.bubbleUser : palette.bubbleAi, borderColor: palette.hairline }]}>
    {!!body && (role === 'assistant' ? <MarkdownMessage text={body} /> : <Text selectable style={[typography.body, { color: palette.ink1 }]}>{body}</Text>)}
    {images.map((path, index) => <HistoryImage key={`${path}:${index}`} path={path} loader={imageLoader} />)}
    {!!files.length && <FileLinkChips links={files} onOpen={openFile} />}
  </View>;
  const toolIcon = (status: ToolStatus) => status === '오류' ? <CloseIcon size={16} color={palette.error} />
    : status === '결과 도착' ? <CheckIcon size={16} color={palette.success} /> : <DotIcon size={16} color={palette.ink3} />;
  const reloadHistory = historyFailed ? { label: '대화 다시 불러오기', onPress: () => void retrySession(storedId) } : undefined;

  const sessionName = sessionDisplayName(storedId, session.title, list.sessions);

  const stageBar = showStage && <View onLayout={event => setStageHeight(event.nativeEvent.layout.height)} style={[styles.stage, compactSpace && styles.compactStage, { borderBottomColor: palette.hairline }]}>
    {compactSpace ? <StatePill tone={faceTone(stage.face)} label={stage.line} />
      : <CharacterStage compact face={stage.face} line={stage.line} />}
  </View>;
  const noticeTone = session.failed || session.uncertain || session.noticeTone === 'warn' ? 'warn' : 'neutral';
  const notices = <>
    {!!notice && <NoticeBanner alert message={notice} action={reloadHistory} tone={noticeTone} />}
    {!notice && reloadHistory && <AppButton label={reloadHistory.label} onPress={reloadHistory.onPress} raised />}
    {session.telegramTailStale && <NoticeBanner tone="warn" alert message={TAIL_STALE_TEXT}
      action={{ label: '다시 확인', onPress: () => retryTelegramTail(storedId) }} />}
    {!!dockNoticeError && <NoticeBanner tone="error" alert message={dockNoticeError} />}
    {!!fileError && <NoticeBanner tone="error" alert message={fileError} />}
  </>;
  // 접은 바에는 사용자가 방금 한 행동의 오류를 먼저, 그다음 대화 상태를 보인다.
  const noticeArea = showNoticeArea && (limits.compactNotice
    ? <CompactNoticeBar message={fileError || dockNoticeError || notice || (historyFailed ? HISTORY_FAILED_TEXT : TAIL_STALE_TEXT)}
      tone={fileError || dockNoticeError ? 'error' : notice ? noticeTone : 'warn'} onOpen={() => { Keyboard.dismiss(); setNoticeOpen(true); }} />
    : <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" contentContainerStyle={styles.notices} style={[styles.noticeScroll, { maxHeight: limits.notice }]}>{notices}</ScrollView>);
  const requestBar = docked && <CompactRequestBar request={docked} count={mine.length} onOpen={() => showRequest()} onActivity={openActivity} />;
  const accessory = <>
    {session.uploading && <Text accessibilityLiveRegion="polite" style={[typography.secondary, { color: palette.ink2 }]}>첨부를 올리는 중이에요.</Text>}
    {!!pickNote.message && <Text accessibilityRole="alert" accessibilityLiveRegion={pickNote.error ? 'assertive' : 'polite'} style={[typography.secondary, { color: pickNote.error ? palette.error : palette.ink2 }]}>{pickNote.message}</Text>}
    {cameraDenied && <AppButton label="앱 설정 열기" raised style={styles.start} onPress={() => {
      void Linking.openSettings().catch(() => setPickNote({ message: '설정을 열지 못했어요. 기기 설정에서 카메라 권한을 확인해주세요.', error: true }));
    }} />}
    {tray.length > 0 && <AttachmentTray attachments={tray} disabled={!attachable} compact={compactSpace}
      onRemove={id => setTray(current => current.filter(item => item.id !== id))} />}
  </>;

  return <KeyboardAvoidingScreen style={[styles.screen, { backgroundColor: palette.canvas }]}>
    <View style={styles.content} onLayout={event => setContentHeight(event.nativeEvent.layout.height)}
      importantForAccessibility={modalOpen ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={modalOpen}>
    {!limits.overflow && stageBar}
    {!limits.overflow && noticeArea}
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
        // 결과를 확인하지 못한 호출이 남아 있으면 성공으로 보이지 않게 한다.
        const overall = errors ? '오류' : item.tools.some(tool => tool.status === '결과 확인 전') ? '결과 확인 전' : '결과 도착';
        return <View style={[styles.tool, { backgroundColor: palette.surface1, borderColor: palette.hairline }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded }}
            onPress={() => setOpenTools(previous => { const next = new Set(previous); if (expanded) next.delete(item.key); else next.add(item.key); return next; })}
            style={styles.toolToggle}>
            {toolIcon(overall)}
            <Text style={[typography.secondary, typography.tabularNums, styles.toolLabel, { color: palette.ink2 }]}>{label}</Text>
            <ChevronIcon direction={expanded ? 'up' : 'down'} color={palette.ink3} />
          </Pressable>
          {expanded && <View style={[styles.toolList, { borderTopColor: palette.hairline }]}>
            {item.tools.map(tool => <View key={tool.key} accessible accessibilityLabel={`${tool.name} · ${tool.status}`} style={styles.toolRow}>
              {toolIcon(tool.status)}
              <Text numberOfLines={1} style={[mono, styles.toolLabel, { color: palette.ink1 }]}>{tool.name}</Text>
              <Text style={[typography.caption, { color: tool.status === '오류' ? palette.error : palette.ink3 }]}>{tool.status}</Text>
            </View>)}
          </View>}
        </View>;
      }}
      // 역방향 목록에서는 ListHeaderComponent가 화면 아래(offset 0, 최신 대화 쪽)에 놓이고, 그 안의 순서는 위에서 아래 그대로다.
      ListHeaderComponent={limits.overflow
        ? <View style={styles.overflowArea}>
          {!!session.streaming && bubble('assistant', session.streaming)}
          {(showStage || showNoticeArea) && <View style={styles.overflowFullWidth}>{stageBar}{noticeArea}</View>}
          {requestBar}
          {hasAccessory && <View style={[styles.overflowAccessory, { backgroundColor: palette.surface1, borderColor: palette.hairline }]}>{accessory}</View>}
        </View>
        : session.streaming ? bubble('assistant', session.streaming) : undefined}
      ListEmptyComponent={!session.streaming && session.historyState !== 'failed' ? <Text style={[typography.secondary, styles.emptyList, { color: palette.ink3 }]}>
        {session.historyState === 'ready' ? '아직 표시할 메시지가 없어요.'
          : snap.connection === 'open' ? '대화를 불러오는 중이에요.' : '서버 연결을 기다리는 중이에요.'}
      </Text> : undefined}
      contentContainerStyle={[styles.messages, hasContent && styles.messagesInverted]}
      onContentSizeChange={() => { if (hasContent && nearBottom.current) listRef.current?.scrollToOffset({ offset: 0, animated: false }); }}
      onScroll={event => {
        nearBottom.current = hasContent ? isNearConversationBottom(event.nativeEvent.contentOffset.y) : true;
      }}
      scrollEventThrottle={100}
      keyboardShouldPersistTaps="handled"
    />
    {docked && !limits.overflow && <View style={[styles.dock, { borderTopColor: palette.hairline }]}>
      {limits.compactDock || requestOpen
        ? requestBar
        : <>
          <RequestCard key={dockKey} lock={lock} request={docked} maxBodyHeight={limits.requestBody} onFooterHeight={footer => measureDock({ footer })}
            sessionName={sessionName} answerDraft={answerDraft} identity={dockIdentity} sharedError={dockSharedError} onErrorChange={handleRequestError}
            onAnswerInput={showRequest} respondApproval={respondApproval} respondClarify={respondClarify} />
          <ActivityLink count={mine.length} onPress={openActivity} onHeight={link => measureDock({ link })} />
        </>}
    </View>}
    <View style={[styles.composer, { paddingBottom: composerBottom }]}>
      {session.readOnly
        ? <View style={[styles.readOnly, { backgroundColor: palette.surface1, borderColor: palette.hairline }]}>
          <Text numberOfLines={limits.input >= 18 + 40 * fontScale ? 2 : 1} style={[typography.secondary, styles.readOnlyText, { color: palette.ink2 }]}>{session.source === 'cron' ? READ_ONLY_TEXT : '이 대화는 지금 읽기만 가능해요.'}</Text>
        </View>
        : <View style={[styles.composerCard, { backgroundColor: palette.surface1, borderColor: inputFocused ? palette.accent : palette.hairline }]}>
          {hasAccessory && !limits.overflow &&
            <ScrollView nestedScrollEnabled persistentScrollbar keyboardShouldPersistTaps="handled" contentContainerStyle={styles.accessoryContent}
              style={[styles.accessories, { maxHeight: limits.accessory }]}>{accessory}</ScrollView>}
          <View style={styles.inputRow}>
            <IconButton accessibilityLabel="첨부" disabled={!attachable} icon={color => <PlusIcon color={color} />}
              onPress={() => { Keyboard.dismiss(); setPickNote({ message: '', error: false }); setCameraDenied(false); setSheetOpen(true); }} />
            <ThemedInput bare accessibilityLabel="메시지 입력" value={text} onChangeText={setText} multiline
              onFocus={() => setInputFocused(true)} onBlur={() => setInputFocused(false)} placeholder="메시지를 입력해주세요"
              style={[styles.input, { maxHeight: limits.input }]} />
            {session.running
              ? <AppButton label="중단" variant="danger-quiet" leading={color => <StopIcon size={16} color={color} />} onPress={() => void interrupt(storedId)} />
              : <IconButton accessibilityLabel="전송" variant="primary" disabled={!canSend} onPress={() => void submit()} icon={color => <SendIcon color={color} />} />}
          </View>
        </View>}
    </View>
    </View>
    <AttachSheet visible={sheetOpen} active={screenFocused} onClose={() => setSheetOpen(false)} onSelect={kind => void pick(kind)} />
    {sheetRequest && sheetIdentity && <RequestSheet request={sheetRequest} identity={sheetIdentity} sessionName={sessionName} contentHeight={contentHeight}
      count={mine.length} lock={lock} answerDraft={answerDraft} sharedError={savedRequestError(requestErrors, sheetIdentity)} onErrorChange={handleRequestError}
      autoFocusQid={openRequest?.qid} active={screenFocused} respondApproval={respondApproval} respondClarify={respondClarify}
      onActivity={openActivity} onClose={closeRequest} />}
    {noticeOpen && showNoticeArea && <NoticeSheet active={screenFocused} onClose={closeNotice}>{notices}</NoticeSheet>}
    {fileOpen && activeFile && <FilePreviewSheet link={activeFile.link} access={activeFile.access} contentHeight={contentHeight} active={screenFocused} onClose={closeFile} />}
  </KeyboardAvoidingScreen>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flex: 1 },
  // 나머지 영역이 정해진 상한(conversationLimits) 안에서 자리를 잡고, 목록은 남은 만큼만 차지한다.
  messageList: { flex: 1, minHeight: 0 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  emptyList: { textAlign: 'center', paddingVertical: spacing.xxl },
  stage: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderBottomWidth: 1 },
  compactStage: { paddingVertical: spacing.xs },
  noticeScroll: { flexGrow: 0 },
  // 목록 여백을 되돌려 밖에 있을 때와 같은 폭으로 그린다. 폭이 달라지면 무대 줄 높이가 바뀌어 배치가 흔들릴 수 있다.
  overflowFullWidth: { marginHorizontal: -spacing.lg },
  overflowArea: { gap: spacing.sm },
  overflowAccessory: { borderWidth: 1, borderRadius: radii.md, padding: spacing.sm, gap: spacing.xs },
  notices: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.sm },
  messages: { padding: spacing.lg, gap: spacing.sm },
  messagesInverted: { flexGrow: 1, justifyContent: 'flex-end' },
  bubble: { borderWidth: 1, borderRadius: radii.md, paddingHorizontal: spacing.md, paddingVertical: 9, maxWidth: '88%', gap: spacing.sm },
  user: { alignSelf: 'flex-end', borderTopRightRadius: radii.fold },
  assistant: { alignSelf: 'flex-start', borderTopLeftRadius: radii.fold },
  tool: { alignSelf: 'stretch', borderWidth: 1, borderRadius: radii.md },
  toolToggle: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, paddingHorizontal: spacing.md },
  toolLabel: { flex: 1, minWidth: 0 },
  toolList: { borderTopWidth: 1, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  toolRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 32 },
  dock: { borderTopWidth: 1, paddingHorizontal: spacing.md, paddingTop: spacing.sm },
  composer: { paddingHorizontal: spacing.md, paddingTop: spacing.sm },
  composerCard: { borderWidth: 1, borderRadius: radii.lg, padding: 6 },
  readOnly: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderRadius: radii.xl, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  readOnlyText: { textAlign: 'center' },
  accessories: { flexGrow: 0 },
  accessoryContent: { gap: spacing.xs, paddingHorizontal: 6, paddingBottom: spacing.xs },
  start: { alignSelf: 'flex-start' },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.xs },
  input: { flex: 1, minWidth: 0, paddingHorizontal: 6, textAlignVertical: 'top' },
});
