import { useEffect, useRef, useState } from 'react';
import { AppState, Button, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Conversation, initialView, type ConversationView } from './src/core/conversation/conversation';

const debugAuth = process.env.EXPO_PUBLIC_DEBUG_AUTH === '1';
export default function App() {
  const [view, setView] = useState<ConversationView>(initialView);
  const [server, setServer] = useState(process.env.EXPO_PUBLIC_GATEWAY_URL || '');
  const [profile, setProfile] = useState('');
  const [text, setText] = useState('도구를 사용하지 말고 RN 연결 확인이라고만 답해줘.');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const probe = useRef<Conversation | null>(null);
  if (!probe.current) probe.current = new Conversation(setView);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void probe.current!.foreground().catch(() => setError('앱 복귀 후 다시 연결하지 못했어. 다시 연결해줘.'));
      else if (state === 'background') probe.current!.suspend();
    });
    return () => { subscription.remove(); probe.current!.suspend(false); };
  }, []);
  const run = async (operation: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await operation(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '요청에 실패했어.'); }
    finally { setBusy(false); }
  };
  const canSend = !busy && view.phase === '준비' && view.connection === 'open' && view.session && !view.running;
  return <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.title}>Hermes client · {Platform.OS === 'ios' ? 'iOS' : 'Android'} 검증</Text>
      <Text>공식 v0.22.2 client 무수정 소비 · 로그인 / 대화 / 앱 복귀</Text>
      <Text style={styles.metrics}>source {process.env.EXPO_PUBLIC_PROBE_SOURCE || 'local working tree'}</Text>
      <TextInput accessibilityLabel="서버 주소" style={styles.input} value={server} onChangeText={setServer}
        editable={!busy && !view.authenticated} autoCapitalize="none" autoCorrect={false} placeholder="https://서버" />
      <TextInput accessibilityLabel="프로필" style={styles.input} value={profile} onChangeText={setProfile}
        editable={!busy && !view.authenticated} autoCapitalize="none" placeholder="프로필 (비우면 서버 기본값)" />
      {!view.authenticated && <View style={styles.actions}>
        <Button title="공식 로그인" disabled={busy} onPress={() => void run(() => probe.current!.signIn(server, profile, false))} />
        <Button title="저장 로그인으로 연결" disabled={busy} onPress={() => void run(() => probe.current!.signIn(server, profile, true))} />
        {view.signingIn && <Button title="로그인 취소" onPress={() => probe.current!.cancelLogin()} />}
      </View>}
      <Text accessibilityLabel="연결 상태">{view.phase} · WS {view.connection}{view.running ? ' · 실행 중' : ''}</Text>
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {!!view.notice && <Text style={styles.notice}>{view.notice}</Text>}
      {view.warning && <Text style={styles.notice}>5분 넘게 다시 연결하지 못하고 있어. 네트워크와 VPN을 확인해줘. 대화 내용은 그대로야.</Text>}
      {view.authenticated && <View style={styles.actions}>
        <Button title="새 검증 대화" disabled={busy || !['준비', '복원 실패'].includes(view.phase) || view.running}
          onPress={() => void run(() => probe.current!.createSession())} />
        <Button title="다시 연결·복원" disabled={busy} onPress={() => void run(() => probe.current!.resume())} />
        <Button title="로컬 로그아웃" disabled={busy} onPress={() => void run(() => probe.current!.logout())} />
        {debugAuth && <Button title="[검증] 강제 refresh" disabled={busy} onPress={() => void run(() => probe.current!.debugAuth('refresh'))} />}
        {debugAuth && <Button title="[검증] refresh token 무효화" disabled={busy} onPress={() => void run(() => probe.current!.debugAuth('corrupt'))} />}
      </View>}
      {view.messages.filter(message => message.display_kind !== 'hidden' && ['user', 'assistant'].includes(message.role))
        .map((message, index) => <View key={`${message.row_id ?? index}-${message.role}`} style={styles.message}>
          <Text style={styles.role}>{message.role === 'user' ? '나' : 'Hermes'}</Text>
          <Text selectable>{message.text || (typeof message.content === 'string' ? message.content : '')}</Text>
        </View>)}
      {!!view.streaming && <View style={styles.message}><Text style={styles.role}>Hermes · 수신 중</Text><Text>{view.streaming}</Text></View>}
      <TextInput testID="probe-composer" accessibilityLabel="검증 메시지" style={[styles.input, styles.composer]} value={text} onChangeText={setText}
        multiline editable={!busy} placeholder="검증 메시지" />
      <Button title="메시지 전송" disabled={!canSend || !text.trim()}
        onPress={() => void run(async () => { await probe.current!.send(text); setText(''); })} />
      <Text testID="probe-metrics" style={styles.metrics}>WS 열림 {view.stats.opens} · resume {view.stats.resumes} · replay {view.stats.replayed}{'\n'}
        delta {view.stats.deltas} · 완료 {view.stats.completions} · background {view.stats.background}{'\n'}
        범위 밖 요청 {view.stats.unknownRequests} · TextDecoder {typeof TextDecoder}</Text>
    </ScrollView>
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f7f7fb' },
  content: { padding: 20, paddingTop: 56, paddingBottom: 40, gap: 14 },
  title: { fontSize: 23, fontWeight: '700', color: '#252b44' },
  input: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#cbd1df', borderRadius: 8, padding: 12, color: '#17213a' },
  composer: { minHeight: 78, textAlignVertical: 'top' },
  actions: { gap: 8 },
  message: { padding: 14, backgroundColor: '#fff', borderRadius: 9, gap: 6 },
  role: { fontWeight: '700', color: '#535b83' },
  error: { color: '#9b183a' },
  notice: { color: '#78551c' },
  metrics: { color: '#56617a', fontSize: 12, lineHeight: 20 },
});
