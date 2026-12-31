import { useNavigation, type NavigationProp } from '@react-navigation/native';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { appRuntime } from '../../core/app-runtime';
import { CharacterStage } from '../components/CharacterStage';
import { ChevronIcon, SendIcon, SettingsIcon } from '../components/Icons';
import { KeyboardAvoidingScreen } from '../components/KeyboardAvoidingScreen';
import { IconButton, NoticeBanner, StatusBadge } from '../components/Primitives';
import { ThemedInput } from '../components/ThemedInput';
import { composerInputMaxHeight, currentHomeScope } from '../composer-model';
import { toUserMessage } from '../error-message';
import { useHermes } from '../hermes-provider';
import { finishDraftSend } from '../inflight-drafts';
import { pickHomeCards, relativeTime, type HomeCard } from '../inbox-model';
import type { RootStackParamList } from '../navigation';
import { cardShadow, quietSurface, radii, spacing, surfaces, typography } from '../theme';
import { useAppTheme } from '../theme-context';

// 무대의 표정과 한 줄 상태는 HermesProvider가 여러 세션에서 계산한 값이다.
// 카드는 서버가 준 목록으로만 만든다. 읽음 정보가 없으므로 "최근"으로만 보인다.
export function HomeScreen() {
  const { palette, theme } = useAppTheme();
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [contentHeight, setContentHeight] = useState(windowHeight);
  const { snap, scope, profile, busy, stage, list, open, create, send, inflightDrafts } = useHermes();
  const savedText = useSyncExternalStore(inflightDrafts.subscribe, inflightDrafts.getHome);
  const text = snap.auth.authenticated && !busy ? savedText : '';
  const setText = (value: string) => inflightDrafts.setHome(value);
  const [sending, setSending] = useState(false);
  const creatingRef = useRef(false);
  const [error, setError] = useState('');
  const [focused, setFocused] = useState(false);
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
      {snap.auth.authenticated && <View style={[styles.headerPill, styles.nameChip, { backgroundColor: surfaces[theme].pillBg, borderColor: palette.hairline }]}>
        <Text numberOfLines={1} style={[typography.captionStrong, { color: palette.ink2 }]}>{scope?.profile || profile || 'Hermes'}</Text>
      </View>}
      <View style={styles.spacer} />
      <Pressable accessibilityRole="button" accessibilityLabel="설정" hitSlop={4} onPress={() => navigation.navigate('Settings')}
        style={({ pressed }) => [styles.headerPill, styles.settings, { backgroundColor: pressed ? palette.accentTint : quietSurface(theme, true), borderColor: palette.hairline }]}>
        <SettingsIcon size={18} color={palette.ink2} />
        <Text style={[typography.secondaryStrong, { color: palette.ink1 }]}>설정</Text>
      </Pressable>
    </View>
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
    <View style={styles.stage}>
      <CharacterStage face={stage.face} line={stage.line} />
    </View>
    <Text style={[typography.title, styles.greeting, { color: palette.ink1 }]}>안녕하세요! 오늘은 무엇부터 시작할까요?</Text>
    {cards.length > 0 && <View style={styles.cards}>
      {cards.map(card => <Pressable key={card.kind === 'request' ? `request:${card.wireId}` : card.kind} accessibilityRole="button"
        accessibilityLabel={[card.heading, card.title, card.preview, relativeTime(card.lastActive, nowMs)].filter(Boolean).join(', ')}
        onPress={() => openCard(card)}
        style={({ pressed }) => [styles.card, cardShadow(theme), { backgroundColor: pressed ? palette.accentTint : palette.surface3,
          borderColor: card.kind === 'request' ? surfaces[theme].warnBorder : palette.hairline }]}>
        <View style={styles.cardMeta}>
          {card.kind === 'request' ? <StatusBadge label={card.heading} />
            : <Text style={[typography.captionStrong, styles.cardHeading, { color: palette.ink3 }]}>{card.heading}</Text>}
          <View style={styles.spacer} />
          {card.lastActive !== undefined && <Text style={[typography.caption, typography.tabularNums, { color: palette.ink3 }]}>{relativeTime(card.lastActive, nowMs)}</Text>}
          <ChevronIcon direction="right" size={14} color={palette.ink3} />
        </View>
        <Text numberOfLines={1} style={[typography.cardTitle, { color: palette.ink1 }]}>{card.title}</Text>
        {!!card.preview && <Text numberOfLines={1} style={[typography.secondary, { color: palette.ink2 }]}>{card.preview}</Text>}
      </Pressable>)}
    </View>}
    {!!error && <View style={styles.error}><NoticeBanner tone="error" alert message={error} /></View>}
    </ScrollView>
    <View style={[styles.composer, { backgroundColor: palette.surface1, borderColor: focused ? palette.accent : palette.hairline }]}>
      <ThemedInput bare accessibilityLabel="새 대화 입력" value={text} onChangeText={setText} multiline editable={snap.auth.authenticated && !sending && !busy}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        placeholder={connected ? '새 대화를 시작해보세요' : '서버에 연결하면 입력할 수 있어요'}
        style={[styles.input, { maxHeight: composerInputMaxHeight(contentHeight) }]} />
      <IconButton accessibilityLabel="전송" variant="primary" disabled={!canSend} onPress={() => void submit()} icon={color => <SendIcon color={color} />} />
    </View>
    </View>
  </KeyboardAvoidingScreen>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: spacing.lg },
  content: { flex: 1 },
  header: { flexDirection: 'row', minHeight: 48, alignItems: 'center', gap: spacing.sm },
  headerPill: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: radii.full },
  nameChip: { flexShrink: 1, minHeight: 28, paddingHorizontal: 11 },
  settings: { minHeight: 40, minWidth: 44, gap: 6, paddingHorizontal: 14 },
  spacer: { flexGrow: 1 },
  stage: { flex: 1, justifyContent: 'center' },
  scroll: { flex: 1 },
  scrollContent: { flexGrow: 1 },
  greeting: { textAlign: 'center', paddingTop: spacing.md, paddingBottom: spacing.lg },
  cards: { gap: spacing.sm, paddingBottom: spacing.md },
  card: { borderWidth: 1, borderRadius: radii.md, paddingHorizontal: 14, paddingVertical: 10, gap: 2 },
  cardMeta: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 20 },
  cardHeading: { flexShrink: 1 },
  error: { paddingBottom: spacing.sm },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.xs, borderWidth: 1, borderRadius: radii.lg, padding: 6, marginVertical: spacing.sm },
  input: { flex: 1, minWidth: 0, textAlignVertical: 'top' },
});
