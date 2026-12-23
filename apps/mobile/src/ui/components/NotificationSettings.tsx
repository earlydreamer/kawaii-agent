import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { appRuntime } from '../../core/app-runtime';
import { disableMessaging, readMessaging, testMessaging, writeMessaging, type MessagingPlatform } from '../../core/notifications/messaging';
import { service } from '../../core/notifications/native-service';
import { selectNtfyConfig } from '../../core/notifications/ntfy';
import { loadNtfyConfig, saveNtfyConfig, type NotificationScope } from '../../core/notifications/secure-config';
import { useHermes } from '../hermes-provider';
import { typography } from '../theme';
import { useAppTheme } from '../theme-context';
import { ThemedInput } from './ThemedInput';

export function NotificationSettings() {
  const { palette } = useAppTheme();
  const { snap, scope, profile } = useHermes();
  const mode = useSyncExternalStore(appRuntime.subscribeMode, appRuntime.getMode);
  const [server, setServer] = useState('');
  const [topic, setTopic] = useState('');
  const [inboundTopic, setInboundTopic] = useState('');
  const [token, setToken] = useState('');
  const [savedToken, setSavedToken] = useState('');
  const [savedServer, setSavedServer] = useState('');
  const [clearToken, setClearToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadedKey, setLoadedKey] = useState('');
  const [loadRetry, setLoadRetry] = useState(0);
  const [message, setMessage] = useState('');
  const [platform, setPlatform] = useState<MessagingPlatform>();
  const version = useRef(0);
  const owner = appRuntime.registry.notificationOwner;
  const key = scope && profile && snap.auth.authenticated && owner ? `${scope.baseUrl}\n${profile}\n${owner}` : '';
  const keyRef = useRef(key);
  keyRef.current = key;

  useEffect(() => {
    const mine = ++version.current;
    setLoadedKey('');
    setServer(''); setTopic(''); setInboundTopic(''); setToken(''); setSavedToken(''); setSavedServer(''); setClearToken(false); setPlatform(undefined); setMessage(''); setBusy(false);
    if (!scope || !profile || !snap.auth.authenticated || !owner) { setLoading(false); return undefined; }
    setLoading(true);
    const current: NotificationScope = { baseUrl: scope.baseUrl, profile, owner };
    void loadNtfyConfig(current).then(saved => {
      if (mine !== version.current) return;
      if (saved) { setServer(saved.server); setTopic(saved.topic); setSavedToken(saved.token); setSavedServer(saved.server); }
      setLoadedKey(key);
    }).catch(() => { if (mine === version.current) setMessage('폰에 저장된 ntfy 설정을 읽지 못했어요. 다시 불러와주세요.'); })
      .finally(() => { if (mine === version.current) setLoading(false); });
    return () => { version.current++; };
  }, [scope, profile, snap.auth.authenticated, owner, key, loadRetry]);

  if (Platform.OS !== 'android') return null;
  const configReady = !!key && loadedKey === key;
  const target = (): NotificationScope => {
    const selected = appRuntime.getScope();
    if (!scope || !profile || !snap.auth.authenticated || !selected || selected.baseUrl !== scope.baseUrl || selected.profile !== profile || selected.owner !== owner) {
      throw new Error('서버와 프로필을 확인한 뒤 다시 시도해주세요.');
    }
    return selected;
  };
  const config = () => selectNtfyConfig({ server, topic, token }, savedServer ? { server: savedServer, topic, token: savedToken } : null, clearToken);
  const run = async (operation: (sc: NotificationScope, current: () => boolean) => Promise<void>) => {
    if (busy) return;
    const atStart = key;
    setBusy(true); setMessage('');
    const current = () => keyRef.current === atStart && atStart !== '';
    try { await operation(target(), current); }
    catch (error) { if (current()) setMessage(error instanceof Error ? error.message : '알림 설정을 처리하지 못했어요.'); }
    finally { if (current()) setBusy(false); }
  };
  const request = async (path: string, init?: RequestInit) => appRuntime.registry.messagingRequest(path, init);
  const button = (label: string, onPress: () => void, disabled = false) => <Pressable accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{ disabled: disabled || busy || loading }} disabled={disabled || busy || loading} onPress={onPress}
    style={[styles.button, { borderColor: palette.surface2, backgroundColor: palette.surface3 }, (disabled || busy || loading) && styles.disabled]}>
    <Text style={[typography.secondary, { color: palette.accentText }]}>{label}</Text>
  </Pressable>;
  const field = (label: string, value: string, onChange: (value: string) => void, placeholder: string, secret = false) => <View style={styles.field}>
    <Text style={[typography.eyebrow, { color: palette.ink3 }]}>{label}</Text>
    <ThemedInput accessibilityLabel={label} value={value} onChangeText={onChange} editable={configReady && !busy && !loading}
      secureTextEntry={secret} autoCapitalize="none" autoCorrect={false} placeholder={placeholder}
      style={[styles.input, { color: palette.ink1, borderColor: palette.surface2, backgroundColor: palette.surface3 }]} />
  </View>;
  const label = mode.mode === 'on' ? (mode.notifications ? `상시 연결 켜짐 · ntfy ${mode.ntfy === 'connected' ? '연결됨' : mode.ntfy === 'reconnecting' ? '다시 연결 중' : '연결 중'}` : '워치를 위해 상시 연결 중')
    : mode.mode === 'starting' ? '상시 연결 시작 중' : mode.mode === 'stopping' ? '상시 연결 중지 중' : '일반 모드';

  return <View style={styles.section}>
    <Text accessibilityRole="header" style={[typography.body, { color: palette.ink1 }]}>알림</Text>
    <Text style={[typography.secondary, { color: palette.ink2 }]}>{label}</Text>
    {!!mode.message && <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.error }]}>{mode.message}</Text>}
    {mode.permissionDenied && button('알림 권한 설정 열기', () => {
      void Linking.openSettings().catch(() => setMessage('설정을 열지 못했어요. 기기 설정에서 알림 권한을 확인해주세요.'));
    })}
    {!service.available && <Text style={[typography.secondary, { color: palette.ink3 }]}>이 빌드에서는 상시 알림을 지원하지 않아요.</Text>}
    {!key && <Text style={[typography.secondary, { color: palette.ink3 }]}>서버에 로그인하고 프로필을 확인하면 설정할 수 있어요.</Text>}
    {!!key && loading && <Text style={[typography.caption, { color: palette.ink3 }]}>폰 설정을 불러오는 중이에요.</Text>}
    {!!key && !loading && !configReady && button('폰 설정 다시 불러오기', () => setLoadRetry(value => value + 1))}
    {field('ntfy 서버 주소', server, setServer, 'https://ntfy 서버')}
    {field('받을 ntfy 토픽', topic, setTopic, '추측하기 어려운 토픽')}
    {field('폰 ntfy 토큰', token, value => { setToken(value); if (value) setClearToken(false); }, savedToken && !clearToken ? '폰에 저장된 토큰 유지' : '토큰이 필요하면 입력해주세요', true)}
    <Text style={[typography.caption, { color: palette.ink3 }]}>토픽을 아는 사람은 내용을 읽을 수 있어요. 추측하기 어려운 이름과 서버 접근 권한을 사용해주세요.</Text>
    <Text style={[typography.caption, { color: palette.ink3 }]}>폰 수신 설정을 바꾸면 상시 알림을 껐다 다시 켜주세요. Hermes의 ntfy 서버 주소와 인증은 Hermes 설정에서 관리해요.</Text>
    <Text style={[typography.caption, { color: palette.ink3 }]}>토큰 연결에는 HTTPS가 필요해요. 인증 없는 HTTP는 기기 네트워크 정책에 따라 연결되지 않을 수 있어요.</Text>
    <View style={styles.actions}>
      {button(clearToken ? '폰 토큰 지우기 취소' : '폰에 저장한 토큰 지우기', () => { setClearToken(!clearToken); setToken(''); }, !key || !savedToken)}
      {button('폰 설정 저장', () => void run(async (sc, current) => {
        const value = config(); await saveNtfyConfig(sc, value); if (!current()) return;
        setSavedToken(value.token); setSavedServer(value.server); setToken(''); setClearToken(false); setMessage('폰에 ntfy 설정을 저장했어요.');
      }), !configReady)}
      {mode.notifications
        ? button('상시 알림 끄기', () => void run(async (_sc, current) => { await appRuntime.stopNotifications(); if (current()) setMessage('상시 알림을 껐어요.'); }))
        : button('상시 알림 켜기', () => void run(async (_sc, current) => {
          const value = config(); await appRuntime.startNotifications(value); if (!current()) return;
          setSavedToken(value.token); setSavedServer(value.server); setToken(''); setClearToken(false);
        }), !configReady || !service.available || mode.mode === 'starting' || mode.mode === 'stopping')}
    </View>
    <Text style={[typography.caption, { color: palette.ink3 }]}>배터리 최적화나 기기 절전으로 연결이 끊길 수 있어요. 필요하면 기기 설정에서 이 앱의 배터리 제한을 확인해주세요.</Text>
    {button('배터리 설정 열기', () => { void service.openBatterySettings().catch(() => setMessage('배터리 설정을 열지 못했어요. 기기 설정에서 확인해주세요.')); }, !service.available)}
    <Text style={[typography.body, { color: palette.ink1 }]}>Hermes 메시징 Gateway</Text>
    {field('Hermes 수신 토픽 변경 (선택)', inboundTopic, setInboundTopic, '비우면 서버의 기존 수신 토픽 유지')}
    {platform && <Text style={[typography.secondary, { color: palette.ink2 }]}>
      {platform.enabled ? 'ntfy 켜짐' : 'ntfy 꺼짐'} · {platform.configured ? '서버 설정됨' : '서버 설정 필요'} · {platform.gatewayRunning ? `Gateway ${platform.state}` : 'Gateway 중지됨'}
    </Text>}
    {platform?.homeChannel && platform.homeChannel !== topic && <Text style={[typography.caption, { color: palette.warn }]}>자동 실행 기본 배달 토픽이 폰의 수신 토픽과 달라요.</Text>}
    <Text style={[typography.caption, { color: palette.ink3 }]}>Hermes 수신 토픽은 폰이 받을 토픽과 별도예요. 토픽을 입력하지 않으면 기존 설정을 유지해요. 서버의 발신 토픽이나 자동 실행의 배달 대상이 폰 수신 토픽과 다르면 알림이 오지 않아요. Telegram과 자동 실행 설정은 여기서 바꾸지 않아요.</Text>
    <View style={styles.actions}>
      {button('서버 설정 읽기', () => void run(async (sc, current) => {
        const result = await readMessaging(request, sc.profile); if (current()) setPlatform(result);
      }), !key)}
      {button('Hermes에 ntfy 저장', () => void run(async (sc, current) => {
        const result = await writeMessaging(request, sc.profile, inboundTopic);
        if (!current()) return;
        const applied = result.hotServed ? '서버에 저장했고 적용 요청을 보냈어요.' : '서버에 저장했어요. 일반 Gateway는 다시 시작해야 적용돼요.';
        setMessage(`${applied} 서버 주소와 인증은 기존 Hermes 설정을 사용해요.`);
        const next = await readMessaging(request, sc.profile); if (current()) setPlatform(next);
      }), !key)}
      {button('Hermes ntfy 끄기', () => void run(async (sc, current) => {
        const result = await disableMessaging(request, sc.profile);
        if (!current()) return;
        setMessage(result.hotServed ? '서버에 저장했고 적용 요청을 보냈어요.' : '서버에 저장했어요. 일반 Gateway는 다시 시작해야 적용돼요.');
        const next = await readMessaging(request, sc.profile); if (current()) setPlatform(next);
      }), !key)}
      {button('서버 상태 확인', () => void run(async (sc, current) => {
        const result = await testMessaging(request, sc.profile);
        if (current()) setMessage(result.ok ? '서버의 ntfy 연결 상태를 확인했어요. 폰 수신 시험은 아니에요.' : `서버의 ntfy 상태: ${result.state}. 폰 수신 시험은 아니에요.`);
      }), !key)}
    </View>
    {!!message && <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.ink2 }]}>{message}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: 8, paddingTop: 8 }, field: { gap: 6 }, actions: { gap: 8 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  button: { borderWidth: 1, borderRadius: 8, paddingVertical: 12, paddingHorizontal: 14, alignItems: 'center' },
  disabled: { opacity: 0.5 },
});
