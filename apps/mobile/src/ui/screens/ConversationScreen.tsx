import { useNavigation, useRoute, type NavigationProp, type RouteProp } from '@react-navigation/native';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View, useColorScheme, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CharacterStage } from '../components/CharacterStage';
import { KeyboardAvoidingScreen } from '../components/KeyboardAvoidingScreen';
import { RequestCard, useTapLock } from '../components/RequestCard';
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
  const { snap, scope, list, stageTick, send, interrupt, leave, inflightDrafts, respondApproval, respondClarify } = useHermes();
  const session = snap.sessions[storedId];
  const [localText, setLocalText] = useState('');
  const pending = useSyncExternalStore(inflightDrafts.subscribe, () => inflightDrafts.get(storedId));
  const text = pending?.text ?? localText;
  const setText = (value: string) => {
    if (inflightDrafts.get(storedId)) inflightDrafts.updateText(storedId, value);
    else setLocalText(value);
  };
  const listRef = useRef<FlatList<VisibleMessage>>(null);
  const sendingRef = useRef<object | null>(null);

  useEffect(() => { setLocalText(''); sendingRef.current = null; }, [scope, storedId]);
  useEffect(() => {
    if (!pending || pending.sending) return;
    const latest = inflightDrafts.consume(storedId, pending.token);
    if (latest !== undefined) setLocalText(latest);
  }, [pending, inflightDrafts, storedId]);

  // 화면을 떠나면 이 세션의 추적을 놓는다. 실행 중이면 registry가 계속 추적한다.
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  useEffect(() => () => leaveRef.current(storedId), [storedId]);

  useEffect(() => {
    navigation.setOptions({ title: session?.title?.trim() || '대화' });
  }, [navigation, session?.title]);

  const messages = useMemo(() => visibleMessages(session?.messages ?? []), [session?.messages]);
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

  const canSend = !session.readOnly && !!session.runtimeId && !session.running && !pending?.sending && !!text.trim();
  const notice = session.notice || (session.uncertain ? UNCERTAIN_TEXT : session.failed ? FAILED_TEXT : '');

  const submit = async () => {
    const draft = text;
    const body = draft.trim();
    if (!body || !canSend || sendingRef.current) return;
    const token = inflightDrafts.begin(scope, storedId, draft);
    if (!token) return;
    sendingRef.current = token;
    await finishDraftSend(inflightDrafts, storedId, token, () => send(storedId, body));
    if (sendingRef.current === token) sendingRef.current = null;
  };

  const bubble = (role: 'user' | 'assistant', body: string, key?: string) => <View key={key}
    style={[styles.bubble, role === 'user' ? styles.user : styles.assistant,
      { backgroundColor: role === 'user' ? palette.bubbleUser : palette.bubbleAi }]}>
    <Text selectable style={[typography.body, { color: palette.ink1 }]}>{body}</Text>
  </View>;

  return <KeyboardAvoidingScreen style={[styles.screen, { backgroundColor: palette.canvas }]}>
    <View style={[styles.stage, { borderBottomColor: palette.surface2 }]}>
      <CharacterStage compact face={stage.face} line={stage.line} />
    </View>
    {!!notice && <Text accessibilityRole="alert" style={[typography.secondary, styles.notice, { color: session.failed || session.uncertain ? palette.warn : palette.ink2 }]}>{notice}</Text>}
    <FlatList
      ref={listRef}
      data={messages}
      keyExtractor={item => item.key}
      renderItem={({ item }) => bubble(item.role, item.text)}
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
        : <View style={styles.inputRow}>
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
        </View>}
    </View>
  </KeyboardAvoidingScreen>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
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
  action: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, minHeight: 44, justifyContent: 'center' },
  disabled: { opacity: 0.5 },
});
