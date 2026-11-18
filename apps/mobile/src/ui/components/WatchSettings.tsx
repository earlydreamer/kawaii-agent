import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View, useColorScheme } from 'react-native';
import { appRuntime } from '../../core/app-runtime';
import { service } from '../../core/notifications/native-service';
import { useHermes } from '../hermes-provider';
import { palettes, themeFor, typography } from '../theme';

export function WatchSettings() {
  const palette = palettes[themeFor(useColorScheme())];
  const { snap, scope, profile } = useHermes();
  const mode = useSyncExternalStore(appRuntime.subscribeMode, appRuntime.getMode);
  const settings = useSyncExternalStore(appRuntime.subscribeMode, appRuntime.getWatchSettings);
  const delivery = useSyncExternalStore(appRuntime.subscribeMode, appRuntime.getWatchDelivery);
  const [hints, setHints] = useState('');
  const [dictionary, setDictionary] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const owner = appRuntime.registry.notificationOwner;
  const key = scope && profile && snap.auth.authenticated && owner ? `${scope.baseUrl}\n${profile}\n${owner}` : '';
  const selectedScope = appRuntime.getScope();
  const matches = !!key && !!selectedScope && selectedScope.baseUrl === scope?.baseUrl && selectedScope.profile === profile
    && selectedScope.owner === owner && appRuntime.watch.hasScope(selectedScope);
  const keyRef = useRef(key);
  keyRef.current = key;
  useEffect(() => {
    setHints(matches ? settings.hints : ''); setDictionary(matches ? settings.dictionary.join('\n') : ''); setMessage(''); setBusy(false);
  }, [key, matches, settings]);
  if (Platform.OS !== 'android') return null;

  const run = async (action: () => Promise<void>) => {
    if (busy || !matches) return;
    const before = key;
    setBusy(true); setMessage('');
    try { await action(); }
    catch (error) { if (before === keyRef.current) setMessage(error instanceof Error ? error.message : '워치 설정을 처리하지 못했어.'); }
    finally { if (before === keyRef.current) setBusy(false); }
  };
  const button = (label: string, onPress: () => void, disabled = false) => <Pressable accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{ disabled: disabled || busy }} disabled={disabled || busy} onPress={onPress}
    style={[styles.button, { borderColor: palette.surface2, backgroundColor: palette.surface3 }, (disabled || busy) && styles.disabled]}>
    <Text style={[typography.secondary, { color: palette.accentText }]}>{label}</Text>
  </Pressable>;
  return <View style={styles.section}>
    <Text accessibilityRole="header" style={[typography.body, { color: palette.ink1 }]}>워치</Text>
    <Text style={[typography.secondary, { color: palette.ink2 }]}>{mode.watch ? '워치 연결 켜짐' : '워치 연결 꺼짐'}</Text>
    {!key && <Text style={[typography.secondary, { color: palette.ink3 }]}>서버에 로그인하고 프로필을 확인하면 설정할 수 있어.</Text>}
    {!!key && !matches && <Text style={[typography.secondary, { color: palette.ink3 }]}>워치 설정을 불러오는 중이거나 읽지 못했어.</Text>}
    {mode.watch
      ? button('워치 연결 끄기', () => void run(() => appRuntime.stopWatch()))
      : button('워치 연결 켜기', () => void run(() => appRuntime.startWatch()), !matches || !service.available || mode.mode === 'starting' || mode.mode === 'stopping')}
    <Text style={[typography.eyebrow, { color: palette.ink3 }]}>음성 인식 힌트</Text>
    <TextInput accessibilityLabel="음성 인식 힌트" multiline value={matches ? hints : ''} onChangeText={setHints} editable={matches && !busy}
      style={[styles.input, { color: palette.ink1, borderColor: palette.surface2, backgroundColor: palette.surface3 }]} />
    <Text style={[typography.eyebrow, { color: palette.ink3 }]}>음성 인식 사전 (한 줄에 하나)</Text>
    <TextInput accessibilityLabel="음성 인식 사전" multiline value={matches ? dictionary : ''} onChangeText={setDictionary} editable={matches && !busy}
      style={[styles.input, { color: palette.ink1, borderColor: palette.surface2, backgroundColor: palette.surface3 }]} />
    {button('음성 설정 저장', () => void run(async () => {
      const selected = appRuntime.getScope();
      if (!selected || selected.baseUrl !== scope?.baseUrl || selected.profile !== profile || selected.owner !== owner) throw new Error('연결 범위가 바뀌었어.');
      await appRuntime.watch.saveSpeech(selected, hints, dictionary.split(/\r?\n/));
      if (keyRef.current === key) setMessage('음성 설정을 폰에 저장했어.');
    }), !matches)}
    <Text style={[typography.caption, { color: palette.ink3 }]}>힌트와 사전만 워치로 보내. 음성 서비스 키는 워치에서 관리해.</Text>
    {mode.watch && <Text style={[typography.caption, { color: delivery === 'failed' ? palette.error : palette.ink3 }]}>
      {delivery === 'failed' ? '폰에 저장했지만 워치 설정 전송 요청에 실패했어.' : delivery === 'accepted' ? '폰에서 전송을 요청했어. 워치 수신은 아직 확인하지 못했어.' : '워치 설정 전송을 요청하는 중이야.'}
    </Text>}
    {!!message && <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.error }]}>{message}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: 8, paddingTop: 8 },
  input: { minHeight: 60, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, textAlignVertical: 'top' },
  button: { borderWidth: 1, borderRadius: 8, paddingVertical: 12, paddingHorizontal: 14, alignItems: 'center' },
  disabled: { opacity: 0.5 },
});
