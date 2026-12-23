import { useNavigation, type NavigationProp } from '@react-navigation/native';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { appRuntime } from '../../core/app-runtime';
import { CharacterStage } from '../components/CharacterStage';
import { KeyboardAvoidingScreen } from '../components/KeyboardAvoidingScreen';
import { ThemedInput } from '../components/ThemedInput';
import { composerInputMaxHeight, currentHomeScope } from '../composer-model';
import { toUserMessage } from '../error-message';
import { useHermes } from '../hermes-provider';
import { finishDraftSend } from '../inflight-drafts';
import { pickHomeCards, relativeTime, type HomeCard } from '../inbox-model';
import type { RootStackParamList } from '../navigation';
import { accentForeground, typography } from '../theme';
import { useAppTheme } from '../theme-context';

// 무대의 표정과 한 줄 상태는 HermesProvider가 여러 세션에서 계산한 값이다.
// 카드는 서버가 준 목록으로만 만든다. 읽음 정보가 없으므로 "최근"으로만 보인다.
export function HomeScreen() {
  const { palette, theme } = useAppTheme();
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [contentHeight, setContentHeight] = useState(windowHeight);
  const { snap, scope, busy, stage, list, open, create, send, inflightDrafts } = useHermes();
  const savedText = useSyncExternalStore(inflightDrafts.subscribe, inflightDrafts.getHome);
  const text = snap.auth.authenticated && !busy ? savedText : '';
  const setText = (value: string) => inflightDrafts.setHome(value);
  const [sending, setSending] = useState(false);
  const creatingRef = useRef(false);
  const [error, setError] = useState('');
  const authenticatedRef = useRef(snap.auth.authenticated);
  authenticatedRef.current = snap.auth.authenticated;
  useEffect(() => { setSending(false); setError(''); }, [scope, snap.auth.authenticated]);
  const connected = snap.auth.authenticated && snap.connection === 'open' && !busy;
  const cards = useMemo(() => (snap.auth.authenticated ? pickHomeCards(list.sessions, snap.requests) : []), [snap.auth.authenticated, list.sessions, snap.requests]);
  const nowMs = Date.now();

  const openCard = (card: HomeCard) => {
    // 요청 카드의 id는 비어 있을 수 있어 대화를 열지 않고 활동 탭으로 보낸다.
    if (card.kind === 'request') { navigation.navigate('Tabs', { screen: 'Activity' }); return; }
    void open(card.id, { ...(card.source ? { listedSource: card.source } : {}), title: card.title,
      telegram: card.kind === 'telegram' }).catch(() => undefined);
    navigation.navigate('Conversation', { storedId: card.id });
  };

  // 새 세션을 만들고 입력한 문장을 한 번만 보낸다. 자동 재전송은 하지 않는다.
  const submit = async () => {
    const draft = text;
    const body = draft.trim();
    const sendScope = appRuntime.loginScope;
    if (!body || sending || creatingRef.current || !connected) return;
    creatingRef.current = true;
    setSending(true);
    setError('');
    let storedId: string;
    try {
      storedId = await create();
    } catch (failure) {
      // 생성에 실패하면 문장은 입력칸에 남긴다.
      creatingRef.current = false;
      if (currentHomeScope(sendScope, appRuntime.loginScope, appRuntime.getSnapshot().auth.authenticated) && authenticatedRef.current) {
        setError(toUserMessage(failure));
        setSending(false);
      }
      return;
    }
    creatingRef.current = false;
    if (!currentHomeScope(sendScope, appRuntime.loginScope, appRuntime.getSnapshot().auth.authenticated) || !authenticatedRef.current) return;
    let token: object;
    try {
      token = inflightDrafts.begin(storedId, draft, []);
    } catch {
      setError('연결이 바뀌어 메시지를 보내지 못했어요. 입력을 확인해주세요.');
      setSending(false);
      return;
    }
    setText('');
    setSending(false);
    // 화면 전환 뒤의 거절·미전송도 해당 대화의 초안으로 돌려준다.
    void finishDraftSend(inflightDrafts, storedId, token, () => send(storedId, body));
    navigation.navigate('Conversation', { storedId });
  };

  const canSend = connected && !sending && !!text.trim();

  return <KeyboardAvoidingScreen style={[styles.screen, { backgroundColor: palette.canvas, paddingTop: insets.top }]}>
    <View style={styles.content} onLayout={event => setContentHeight(event.nativeEvent.layout.height)}>
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel="설정" style={styles.settingsButton}
        onPress={() => navigation.navigate('Settings')}>
        <Text style={[typography.secondary, { color: palette.accentText }]}>설정</Text>
      </Pressable>
    </View>
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
    <View style={styles.stage}>
      <CharacterStage face={stage.face} line={stage.line} />
    </View>
    <Text style={[typography.body, styles.greeting, { color: palette.ink1 }]}>안녕하세요! 오늘은 무엇부터 시작할까요?</Text>
    {cards.length > 0 && <View style={styles.cards}>
      {cards.map(card => <Pressable key={card.kind === 'request' ? `request:${card.wireId}` : card.kind} accessibilityRole="button"
        accessibilityLabel={[card.heading, card.title, card.preview, relativeTime(card.lastActive, nowMs)].filter(Boolean).join(', ')}
        onPress={() => openCard(card)}
        style={({ pressed }) => [styles.card, { backgroundColor: pressed ? palette.accentTint : palette.surface3, borderColor: palette.surface2 }]}>
        <View style={styles.cardMeta}>
          <Text style={[typography.eyebrow, styles.cardHeading, { color: palette.ink3 }]}>{card.heading}</Text>
          {card.lastActive !== undefined && <Text style={[typography.caption, { color: palette.ink3 }]}>{relativeTime(card.lastActive, nowMs)}</Text>}
        </View>
        <Text numberOfLines={1} style={[typography.body, { color: palette.ink1 }]}>{card.title}</Text>
        {!!card.preview && <Text numberOfLines={1} style={[typography.secondary, { color: palette.ink2 }]}>{card.preview}</Text>}
      </Pressable>)}
    </View>}
    {!!error && <Text accessibilityRole="alert" style={[typography.secondary, styles.error, { color: palette.error }]}>{error}</Text>}
    </ScrollView>
    <View style={styles.composer}>
      <ThemedInput accessibilityLabel="새 대화 입력" value={text} onChangeText={setText} multiline editable={snap.auth.authenticated && !sending && !busy}
        placeholder={connected ? '새 대화를 시작해보세요' : '서버에 연결하면 입력할 수 있어요'}
        style={[styles.input, { color: palette.ink1, backgroundColor: palette.surface3, borderColor: palette.surface2,
          maxHeight: composerInputMaxHeight(contentHeight) }]} />
      <Pressable accessibilityRole="button" accessibilityLabel="전송" accessibilityState={{ disabled: !canSend }}
        disabled={!canSend} onPress={() => void submit()}
        style={[styles.send, { backgroundColor: palette.accentFill }, !canSend && styles.disabled]}>
        <Text style={[typography.secondary, { color: accentForeground(theme) }]}>전송</Text>
      </Pressable>
    </View>
    </View>
  </KeyboardAvoidingScreen>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 16 },
  content: { flex: 1 },
  header: { flexDirection: 'row', justifyContent: 'flex-end', minHeight: 44, alignItems: 'center' },
  settingsButton: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  stage: { flex: 1, justifyContent: 'center' },
  scroll: { flex: 1 },
  scrollContent: { flexGrow: 1 },
  greeting: { textAlign: 'center', paddingVertical: 12 },
  cards: { gap: 8, paddingBottom: 12 },
  card: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, gap: 2 },
  cardMeta: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardHeading: { flex: 1 },
  error: { paddingBottom: 8 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingTop: 8, paddingBottom: 8 },
  input: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 16, textAlignVertical: 'top' },
  send: { borderRadius: 8, paddingHorizontal: 14, minHeight: 44, justifyContent: 'center' },
  disabled: { opacity: 0.5 },
});
