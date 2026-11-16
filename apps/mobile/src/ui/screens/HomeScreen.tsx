import { useNavigation, type NavigationProp } from '@react-navigation/native';
import { useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, useColorScheme } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SendFailure } from '../../core/sessions/session-state';
import { CharacterStage } from '../components/CharacterStage';
import { KeyboardAvoidingScreen } from '../components/KeyboardAvoidingScreen';
import { restoreDraft } from '../composer-model';
import { toUserMessage } from '../error-message';
import { useHermes } from '../hermes-provider';
import { pickHomeCards, relativeTime, type HomeCard } from '../inbox-model';
import type { RootStackParamList } from '../navigation';
import { palettes, themeFor, typography } from '../theme';

// 무대의 표정과 한 줄 상태는 HermesProvider가 여러 세션에서 계산한 값이다.
// 카드는 서버가 준 목록으로만 만든다. 읽음 정보가 없으므로 "최근"으로만 보인다.
export function HomeScreen() {
  const palette = palettes[themeFor(useColorScheme())];
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const { snap, scope, stage, list, open, create, send } = useHermes();
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const connected = snap.auth.authenticated && snap.connection === 'open';
  const cards = useMemo(() => (snap.auth.authenticated ? pickHomeCards(list.sessions, snap.requests) : []), [snap.auth.authenticated, list.sessions, snap.requests]);
  const nowMs = Date.now();

  const openCard = (card: HomeCard) => {
    // 요청 카드의 id는 비어 있을 수 있어 대화를 열지 않고 활동 탭으로 보낸다.
    if (card.kind === 'request') { navigation.navigate('Tabs', { screen: 'Activity' }); return; }
    void open(card.id, { ...(card.source ? { listedSource: card.source } : {}), title: card.title }).catch(() => undefined);
    navigation.navigate('Conversation', { storedId: card.id });
  };

  // 새 세션을 만들고 입력한 문장을 한 번만 보낸다. 자동 재전송은 하지 않는다.
  const submit = async () => {
    const body = text.trim();
    const draft = text;
    const sendScope = scopeRef.current;
    if (!body || sending || !connected) return;
    setSending(true);
    setError('');
    let storedId: string;
    try {
      storedId = await create();
    } catch (failure) {
      // 생성에 실패하면 문장은 입력칸에 남긴다.
      setError(toUserMessage(failure));
      setSending(false);
      return;
    }
    setText('');
    setSending(false);
    // 전송 결과는 기다리지 않는다. 실패와 불확실은 대화 화면이 그 세션의 안내로 보인다.
    void send(storedId, body).then(result => {
      if (scopeRef.current === sendScope && result === 'not-sent') setText(current => restoreDraft(draft, current));
    }).catch(failure => {
      if (scopeRef.current === sendScope && failure instanceof SendFailure && failure.kind === 'rejected') setText(current => restoreDraft(draft, current));
    });
    navigation.navigate('Conversation', { storedId });
  };

  const canSend = connected && !sending && !!text.trim();

  return <KeyboardAvoidingScreen style={[styles.screen, { backgroundColor: palette.canvas, paddingTop: insets.top }]}>
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel="설정" hitSlop={12}
        onPress={() => navigation.navigate('Settings')}>
        <Text style={[typography.secondary, { color: palette.accentText }]}>설정</Text>
      </Pressable>
    </View>
    <View style={styles.stage}>
      <CharacterStage face={stage.face} line={stage.line} />
    </View>
    <Text style={[typography.body, styles.greeting, { color: palette.ink1 }]}>안녕! 오늘은 뭘 할까?</Text>
    {cards.length > 0 && <View style={styles.cards}>
      {cards.map(card => <Pressable key={card.kind === 'request' ? `request:${card.wireId}` : card.kind} accessibilityRole="button" accessibilityLabel={`${card.heading}, ${card.title}`}
        onPress={() => openCard(card)}
        style={({ pressed }) => [styles.card, { backgroundColor: pressed ? palette.accentTint : palette.surface3, borderColor: palette.surface2 }]}>
        <Text style={[typography.eyebrow, { color: palette.ink3 }]}>{card.heading}</Text>
        <Text numberOfLines={1} style={[typography.body, { color: palette.ink1 }]}>{card.title}</Text>
        {!!card.preview && <Text numberOfLines={1} style={[typography.secondary, { color: palette.ink2 }]}>{card.preview}</Text>}
        {card.lastActive !== undefined && <Text style={[typography.caption, { color: palette.ink3 }]}>{relativeTime(card.lastActive, nowMs)}</Text>}
      </Pressable>)}
    </View>}
    {!!error && <Text accessibilityRole="alert" style={[typography.secondary, styles.error, { color: palette.error }]}>{error}</Text>}
    <View style={[styles.composer, { paddingBottom: Math.max(insets.bottom, 8) }]}>
      <TextInput accessibilityLabel="새 대화 입력" value={text} onChangeText={setText} multiline editable={!sending}
        placeholder={connected ? '새 대화를 시작해' : '서버에 연결하면 쓸 수 있어'} placeholderTextColor={palette.ink3}
        style={[styles.input, { color: palette.ink1, backgroundColor: palette.surface3, borderColor: palette.surface2 }]} />
      <Pressable accessibilityRole="button" accessibilityLabel="전송" accessibilityState={{ disabled: !canSend }}
        disabled={!canSend} onPress={() => void submit()}
        style={[styles.send, { backgroundColor: palette.accentFill }, !canSend && styles.disabled]}>
        <Text style={[typography.secondary, { color: palette.surface3 }]}>전송</Text>
      </Pressable>
    </View>
  </KeyboardAvoidingScreen>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 16 },
  header: { flexDirection: 'row', justifyContent: 'flex-end', minHeight: 44, alignItems: 'center' },
  stage: { flex: 1, justifyContent: 'center' },
  greeting: { textAlign: 'center', paddingVertical: 12 },
  cards: { gap: 8, paddingBottom: 12 },
  card: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, gap: 2 },
  error: { paddingBottom: 8 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, fontSize: 16, maxHeight: 120 },
  send: { borderRadius: 8, paddingHorizontal: 14, minHeight: 44, justifyContent: 'center' },
  disabled: { opacity: 0.5 },
});
