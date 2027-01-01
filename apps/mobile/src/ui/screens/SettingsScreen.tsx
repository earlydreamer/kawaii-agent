import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { parseExtraPortsInput } from '../../../../../src/shared/tailnet-discovery';
import { appRuntime } from '../../core/app-runtime';
import { HttpError } from '../../core/auth/auth-owner';
import { parseProfileNames, parseServedProfiles } from '../../core/sessions/profile-resolve';
import { useHermes } from '../hermes-provider';
import { CheckIcon, SpinnerIcon } from '../components/Icons';
import { NotificationSettings } from '../components/NotificationSettings';
import { AppButton, faceTone, Field, FilterChip, NoticeBanner, SectionCard, StatePill, StatusBadge } from '../components/Primitives';
import { WatchSettings } from '../components/WatchSettings';
import { KeyboardAvoidingScreen } from '../components/KeyboardAvoidingScreen';
import { ThemedInput } from '../components/ThemedInput';
import { normalizeServerWithManualPort } from '../server-input';
import { probeMobileServerPorts, type ProbedMobileServer } from '../server-probe';
import { radii, spacing, typography } from '../theme';
import { useAppTheme } from '../theme-context';

const debugAuth = process.env.EXPO_PUBLIC_DEBUG_AUTH === '1';

async function readServedProfiles(): Promise<string[] | null> {
  const [status, active] = await Promise.all([
    appRuntime.registry.messagingRequest('/api/status'), appRuntime.registry.messagingRequest('/api/profiles/active'),
  ]);
  return parseServedProfiles(status, active);
}

export function SettingsScreen() {
  const { palette, choice, saving, error: themeError, choose } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { snap, scope, profile: activeProfile, connectionCycle, getConnectionCycle, stage, busy, error, signIn, switchProfile, cancelLogin, logout, reconnect, debugAuth: debugAuthAction,
    serverInput: server, profileInput: profile, setServerInput, setProfileInput } = useHermes();
  const [serverError, setServerError] = useState('');
  const [portInput, setPortInput] = useState('');
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<{ host: string; scannedPorts: number[]; servers: ProbedMobileServer[] } | null>(null);
  const [scanError, setScanError] = useState('');
  const scanRequestRef = useRef(0);
  const scanAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const [profiles, setProfiles] = useState<string[] | null>(null);
  const [profileError, setProfileError] = useState('');
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileRetry, setProfileRetry] = useState(0);
  const [served, setServed] = useState<string[] | null>(null);
  const [checkingProfile, setCheckingProfile] = useState(false);
  const { auth, warning } = snap;
  const editable = !busy && !auth.authenticated;

  useEffect(() => {
    let live = true;
    setProfiles(null); setServed(null); setProfileError(''); setProfileLoading(false); setCheckingProfile(false);
    if (!scope || !snap.auth.authenticated || snap.connection !== 'open') return undefined;
    setProfileLoading(true);
    const valid = () => live && appRuntime.loginScope === scope && getConnectionCycle() === connectionCycle
      && appRuntime.getSnapshot().generation === snap.generation && appRuntime.getSnapshot().connection === 'open'
      && appRuntime.getSnapshot().auth.authenticated;
    void appRuntime.registry.messagingRequest('/api/profiles').then(value => {
      if (valid()) setProfiles(parseProfileNames(value));
    }).catch(failure => {
      if (!valid()) return;
      setProfileError(failure instanceof HttpError && (failure.statusCode === 404 || failure.statusCode === 405)
        ? '이 서버는 프로필 목록을 지원하지 않아요. 이름을 직접 입력할 수 있어요.'
        : failure instanceof HttpError && (failure.statusCode === 401 || failure.statusCode === 403)
          ? '프로필 목록을 읽을 권한이 없어요. 이름을 직접 입력할 수 있어요.'
          : '프로필 목록을 불러오지 못했어요. 다시 시도하거나 이름을 직접 입력해주세요.');
    }).finally(() => { if (valid()) setProfileLoading(false); });
    void readServedProfiles().then(value => { if (valid()) setServed(value); }).catch(() => { if (valid()) setServed(null); });
    return () => { live = false; };
  }, [scope, snap.auth.authenticated, snap.connection, snap.generation, connectionCycle, getConnectionCycle, profileRetry]);

  const cancelPortScan = () => {
    scanRequestRef.current += 1;
    scanAbortRef.current?.abort();
    scanAbortRef.current = null;
    setScanning(false);
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scanRequestRef.current += 1;
      scanAbortRef.current?.abort();
      scanAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (auth.authenticated) {
      cancelPortScan();
      setScanResult(null);
      setScanError('');
    }
  }, [auth.authenticated]);

  const handleScanPorts = async () => {
    const parsed = parseExtraPortsInput(portInput);
    if (!parsed.ok) {
      setScanError(parsed.message);
      setScanResult(null);
      return;
    }
    cancelPortScan();
    const controller = new AbortController();
    scanAbortRef.current = controller;
    const requestId = scanRequestRef.current;
    setScanning(true);
    setScanError('');
    setServerError('');
    try {
      const result = await probeMobileServerPorts({
        serverInput: server,
        manualPorts: parsed.ports,
        signal: controller.signal,
      });
      if (!mountedRef.current || scanRequestRef.current !== requestId) return;
      if (!result.ok) {
        setScanError(result.message);
        setScanResult(null);
        return;
      }
      setScanResult({ host: result.host, scannedPorts: result.scannedPorts, servers: result.servers });
    } catch {
      if (!mountedRef.current || scanRequestRef.current !== requestId) return;
      setScanError('유효 포트를 확인하지 못했어요. 주소와 네트워크를 확인해주세요.');
      setScanResult(null);
    } finally {
      if (scanAbortRef.current === controller) scanAbortRef.current = null;
      if (mountedRef.current && scanRequestRef.current === requestId) {
        setScanning(false);
      }
    }
  };

  // 서버 주소가 잘못되면 로그인 호출 없이 입력칸 아래에 이유를 보인다.
  const login = () => {
    cancelPortScan();
    const result = normalizeServerWithManualPort(server, portInput);
    if (!result.ok) { setServerError(result.message); return; }
    setServerError('');
    if (portInput.trim()) {
      setServerInput(result.url);
      setPortInput('');
    }
    void signIn(result.url, profile.trim(), 'login');
  };

  const normalizedServer = server.trim().replace(/\/+$/, '');

  return <KeyboardAvoidingScreen style={{ backgroundColor: palette.canvas }}><ScrollView style={{ backgroundColor: palette.canvas }} contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 16) }]}
    keyboardShouldPersistTaps="handled">
    <SectionCard>
      <StatePill tone={faceTone(stage.face)} label={stage.line} />
      {!!auth.notice && <NoticeBanner message={auth.notice} />}
      {warning && <NoticeBanner tone="warn" message="5분 넘게 다시 연결하지 못하고 있어요. 네트워크와 VPN을 확인해주세요." />}
      {!!error && <NoticeBanner tone="error" alert message={error} />}
    </SectionCard>

    <SectionCard title="서버 연결">
      <Field label="서버 주소">
        <ThemedInput accessibilityLabel="서버 주소" value={server} editable={editable}
          onChangeText={value => {
            setServerInput(value);
            setServerError('');
            cancelPortScan();
            setScanResult(null);
            setScanError('');
          }}
          autoCapitalize="none" autoCorrect={false} placeholder="https://서버 또는 호스트명" style={typography.tabularNums} />
        {!!serverError && <NoticeBanner tone="error" alert message={serverError} />}
      </Field>

      {!auth.authenticated && <Field label="포트 (선택)">
        <ThemedInput accessibilityLabel="수동 포트" value={portInput} editable={editable && !scanning}
          onChangeText={value => { setPortInput(value); setScanError(''); setServerError(''); }}
          keyboardType="numbers-and-punctuation"
          autoCapitalize="none" autoCorrect={false}
          placeholder="비우면 9120·9119·8443·10000 탐색 (예: 9443)" style={typography.tabularNums} />
        <Text style={[typography.caption, typography.tabularNums, { color: palette.ink3 }]}>
          80·443은 자동으로 넣지 않아요. 포트 찾기는 Hermes 기본 포트(9120·9119)와 8443·10000을 우선 확인하고, 필요하면 포트를 직접 입력할 수 있어요.
        </Text>
        <AppButton label={scanning ? '유효 포트 찾는 중…' : '유효 포트 찾기'} leading={scanning ? color => <SpinnerIcon size={16} color={color} /> : undefined}
          disabled={!editable || scanning} onPress={() => void handleScanPorts()} />
        {!!scanError && <NoticeBanner tone="error" alert message={scanError} />}
        {scanResult && scanResult.servers.length === 0 && <Text style={[typography.caption, typography.tabularNums, { color: palette.ink2 }]}>
          확인한 포트({scanResult.scannedPorts.join(', ')})에서 Hermes 서버를 찾지 못했어요. 다른 포트를 쓰고 있다면 위 포트 칸에 직접 입력해보세요.
        </Text>}
        {scanResult && scanResult.servers.length > 0 && <View style={styles.stack}>
          <Text style={[typography.caption, typography.tabularNums, { color: palette.ink2 }]}>
            유효한 Hermes 서버 {scanResult.servers.length}개를 찾았어요. 선택하면 서버 주소에 채워져요.
          </Text>
          {scanResult.servers.map(item => {
            const selected = normalizedServer === item.baseUrl;
            return <Pressable key={item.baseUrl} accessibilityRole="button"
              accessibilityLabel={`${item.baseUrl}, 포트 ${item.port}`}
              accessibilityState={{ selected }}
              onPress={() => {
                setServerInput(item.baseUrl);
                setPortInput('');
                setServerError('');
              }}
              style={({ pressed }) => [styles.probeItem, {
                backgroundColor: selected || pressed ? palette.accentTint : palette.surface1,
                borderColor: selected ? palette.accent : palette.hairline,
              }]}>
              <View style={styles.probeCheck}>{selected && <CheckIcon size={18} color={palette.accentText} />}</View>
              <View style={styles.probeText}>
                <View style={styles.probeRow}>
                  <Text style={[typography.secondaryStrong, typography.tabularNums, { color: selected ? palette.accentText : palette.ink1 }]}>:{item.port}</Text>
                  {item.version ? <Text style={[typography.caption, typography.tabularNums, { color: palette.ink2 }]}>v{item.version}</Text> : null}
                  <Text style={[typography.caption, { color: palette.ink2 }]}>
                    {item.authRequired ? '로그인 필요' : '토큰'}
                  </Text>
                  {item.gatewayRunning === false ? <StatusBadge label="게이트웨이 중지" tone="warn" /> : null}
                </View>
                <Text style={[typography.caption, typography.tabularNums, { color: palette.ink2 }]}>{item.baseUrl}</Text>
              </View>
            </Pressable>;
          })}
        </View>}
      </Field>}

      <Field label="프로필">
        {auth.authenticated && <Text style={[typography.secondary, { color: palette.ink2 }]}>
          {scope?.profile ? `연결에 지정한 프로필: ${scope.profile}`
            : activeProfile ? `서버 현재 프로필: ${activeProfile}` : '서버의 현재 프로필을 확인하지 못했어요.'}
        </Text>}
        <ThemedInput accessibilityLabel="연결할 프로필" value={profile} editable={!busy && !checkingProfile}
          onChangeText={setProfileInput} autoCapitalize="none" autoCorrect={false}
          placeholder="비우면 서버 기본값" />
        {auth.authenticated && <>
          <Text style={[typography.caption, { color: palette.ink3 }]}>선택은 이 앱의 연결에만 적용돼요. 서버의 기본 프로필은 바꾸지 않아요.</Text>
          {!served && <Text style={[typography.caption, { color: palette.ink3 }]}>이 연결에서 각 프로필을 제공하는지 확인하지 못했어요. 목록은 설치된 프로필이에요.</Text>}
          {profileLoading && <Text style={[typography.caption, { color: palette.ink3 }]}>프로필 목록을 불러오는 중이에요.</Text>}
          {!!profileError && <NoticeBanner tone="error" alert message={profileError} action={{ label: '프로필 목록 다시 불러오기', onPress: () => setProfileRetry(value => value + 1) }} />}
          {profiles?.length === 0 && <Text style={[typography.caption, { color: palette.ink3 }]}>서버가 프로필 목록을 비워서 돌려줬어요.</Text>}
          {!!profiles?.length && <View accessibilityRole="radiogroup" style={styles.chips}>
            {profiles.map(name => {
              const unavailable = !!served && !served.includes(name);
              const disabled = busy || checkingProfile || unavailable;
              return <FilterChip key={name} accessibilityRole="radio" label={unavailable ? `${name} · 제공 안 됨` : name}
                accessibilityLabel={unavailable ? `${name}, 이 연결에서 제공하지 않음` : name}
                accessibilityState={{ checked: profile === name, disabled }} selected={profile === name}
                disabled={disabled} dimmed={unavailable} onPress={() => setProfileInput(name)} />;
            })}
          </View>}
          <AppButton label={checkingProfile ? '프로필 확인 중' : '선택한 프로필로 연결'} disabled={busy || checkingProfile || snap.connection !== 'open' || profile.trim() === (scope?.profile ?? '')}
            onPress={() => {
              if (!scope) return;
              const selected = profile.trim();
              const generation = snap.generation;
              setCheckingProfile(true); setProfileError('');
              void readServedProfiles().catch(() => served).then(available => {
                const current = appRuntime.getSnapshot();
                if (appRuntime.loginScope !== scope || current.generation !== generation || getConnectionCycle() !== connectionCycle || !current.auth.authenticated || current.connection !== 'open') return;
                setServed(available);
                if (selected && available && !available.includes(selected)) {
                  setProfileError('이 연결에서 제공하지 않는 프로필이에요. 해당 서버 주소를 확인해주세요.');
                  return;
                }
                return switchProfile(selected);
              }).finally(() => setCheckingProfile(false));
            }} />
          <Text style={[typography.caption, { color: palette.ink3 }]}>초안은 이 앱을 켜 둔 동안 프로필별로 보관해요. 전환하면 상시 알림과 워치 중계가 꺼지며, 이전 대화 상태는 다시 연결한 뒤 확인할 수 있어요.</Text>
        </>}
      </Field>

      <View style={[styles.actions, { borderTopColor: palette.hairline }]}>
        {!auth.authenticated && <AppButton label="로그인" variant="primary" disabled={busy} onPress={login} />}
        {auth.signingIn && <AppButton label="로그인 취소" tone="ink2" onPress={cancelLogin} />}
        {auth.authenticated && <>
          <AppButton label="다시 연결" disabled={busy} onPress={() => void reconnect()} />
          <AppButton label="로그아웃" tone="ink2" disabled={busy} onPress={() => void logout()} />
          {debugAuth && <AppButton label="[검증] 강제 refresh" disabled={busy} onPress={() => void debugAuthAction('refresh')} />}
          {debugAuth && <AppButton label="[검증] refresh token 무효화" disabled={busy} onPress={() => void debugAuthAction('corrupt')} />}
        </>}
      </View>
    </SectionCard>

    <SectionCard title="화면">
      <View accessibilityRole="radiogroup" style={[styles.segments, { backgroundColor: palette.surface1, borderColor: palette.hairline }]}>
        {([{ value: 'system', label: '시스템' }, { value: 'light', label: '라이트' }, { value: 'dark', label: '다크' }] as const).map(option => {
          const selected = choice === option.value;
          return <Pressable key={option.value} accessibilityRole="radio" accessibilityLabel={option.label}
            accessibilityState={{ checked: selected, disabled: saving }} disabled={saving} onPress={() => void choose(option.value)}
            style={[styles.segment, selected && { backgroundColor: palette.accentTint, borderColor: palette.accent }, saving && styles.disabled]}>
            <Text style={[selected ? typography.secondaryStrong : typography.secondary, { color: selected ? palette.accentText : palette.ink2 }]}>{option.label}</Text>
          </Pressable>;
        })}
      </View>
      {!!themeError && <NoticeBanner tone="error" alert message={themeError} />}
    </SectionCard>
    <NotificationSettings />
    <WatchSettings />
  </ScrollView></KeyboardAvoidingScreen>;
}

const styles = StyleSheet.create({
  content: { padding: spacing.lg, gap: spacing.lg },
  actions: { gap: spacing.sm, borderTopWidth: 1, paddingTop: spacing.md },
  stack: { gap: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  segments: { flexDirection: 'row', gap: spacing.xs, borderWidth: 1, borderRadius: radii.md, padding: 3 },
  segment: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'transparent', borderRadius: radii.sm },
  probeItem: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderWidth: 1, borderRadius: radii.sm, minHeight: 48, paddingHorizontal: spacing.md, paddingVertical: 10 },
  probeCheck: { width: 18 },
  probeText: { flex: 1, minWidth: 0, gap: 2 },
  probeRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  disabled: { opacity: 0.5 },
});
