import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { appRuntime } from '../../core/app-runtime';
import { HttpError } from '../../core/auth/auth-owner';
import { parseProfileNames, parseServedProfiles } from '../../core/sessions/profile-resolve';
import { useHermes } from '../hermes-provider';
import { NotificationSettings } from '../components/NotificationSettings';
import { WatchSettings } from '../components/WatchSettings';
import { KeyboardAvoidingScreen } from '../components/KeyboardAvoidingScreen';
import { ThemedInput } from '../components/ThemedInput';
import { normalizeServerInput } from '../server-input';
import { typography, type Palette } from '../theme';
import { useAppTheme } from '../theme-context';

const debugAuth = process.env.EXPO_PUBLIC_DEBUG_AUTH === '1';

async function readServedProfiles(): Promise<string[] | null> {
  const [status, active] = await Promise.all([
    appRuntime.registry.messagingRequest('/api/status'), appRuntime.registry.messagingRequest('/api/profiles/active'),
  ]);
  return parseServedProfiles(status, active);
}

function ActionButton({ palette, label, disabled, onPress }: { palette: Palette; label: string; disabled?: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }}
    disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, { backgroundColor: palette.surface3, borderColor: palette.surface2 },
      pressed && { backgroundColor: palette.accentTint }, disabled && styles.disabled]}>
    <Text style={[typography.secondary, { color: palette.accentText }]}>{label}</Text>
  </Pressable>;
}

function Field({ palette, label, children }: { palette: Palette; label: string; children: ReactNode }) {
  return <View style={styles.field}>
    <Text style={[typography.eyebrow, { color: palette.ink3 }]}>{label}</Text>
    {children}
  </View>;
}

export function SettingsScreen() {
  const { palette, choice, saving, error: themeError, choose } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { snap, scope, profile: activeProfile, connectionCycle, getConnectionCycle, stage, busy, error, signIn, switchProfile, cancelLogin, logout, reconnect, debugAuth: debugAuthAction,
    serverInput: server, profileInput: profile, setServerInput, setProfileInput } = useHermes();
  const [serverError, setServerError] = useState('');
  const [profiles, setProfiles] = useState<string[] | null>(null);
  const [profileError, setProfileError] = useState('');
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileRetry, setProfileRetry] = useState(0);
  const [served, setServed] = useState<string[] | null>(null);
  const [checkingProfile, setCheckingProfile] = useState(false);
  const { line } = stage;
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

  // 서버 주소가 잘못되면 로그인 호출 없이 입력칸 아래에 이유를 보인다.
  const login = () => {
    const result = normalizeServerInput(server);
    if (!result.ok) { setServerError(result.message); return; }
    setServerError('');
    void signIn(result.url, profile.trim(), 'login');
  };

  return <KeyboardAvoidingScreen style={{ backgroundColor: palette.canvas }}><ScrollView style={{ backgroundColor: palette.canvas }} contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 16) }]}
    keyboardShouldPersistTaps="handled">
    <Text style={[typography.title, { color: palette.ink1 }]}>{line}</Text>
    {!!auth.notice && <Text style={[typography.secondary, { color: palette.ink2 }]}>{auth.notice}</Text>}
    {warning && <Text style={[typography.secondary, { color: palette.warn }]}>5분 넘게 다시 연결하지 못하고 있어요. 네트워크와 VPN을 확인해주세요.</Text>}
    {!!error && <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.error }]}>{error}</Text>}

    <Field palette={palette} label="서버 주소">
      <ThemedInput accessibilityLabel="서버 주소" value={server} editable={editable}
        onChangeText={value => { setServerInput(value); setServerError(''); }}
        autoCapitalize="none" autoCorrect={false} placeholder="https://서버"
        style={[styles.input, { color: palette.ink1, backgroundColor: palette.surface3, borderColor: palette.surface2 }]} />
      {!!serverError && <Text accessibilityRole="alert" style={[typography.caption, { color: palette.error }]}>{serverError}</Text>}
    </Field>

    <Field palette={palette} label="프로필">
      {auth.authenticated && <Text style={[typography.secondary, { color: palette.ink2 }]}>
        {scope?.profile ? `연결에 지정한 프로필: ${scope.profile}`
          : activeProfile ? `서버 현재 프로필: ${activeProfile}` : '서버의 현재 프로필을 확인하지 못했어요.'}
      </Text>}
      <ThemedInput accessibilityLabel="연결할 프로필" value={profile} editable={!busy && !checkingProfile}
        onChangeText={setProfileInput} autoCapitalize="none" autoCorrect={false}
        placeholder="비우면 서버 기본값"
        style={[styles.input, { color: palette.ink1, backgroundColor: palette.surface3, borderColor: palette.surface2 }]} />
      {auth.authenticated && <>
        <Text style={[typography.caption, { color: palette.ink3 }]}>선택은 이 앱의 연결에만 적용돼요. 서버의 기본 프로필은 바꾸지 않아요.</Text>
        {!served && <Text style={[typography.caption, { color: palette.ink3 }]}>이 연결에서 각 프로필을 제공하는지 확인하지 못했어요. 목록은 설치된 프로필이에요.</Text>}
        {profileLoading && <Text style={[typography.caption, { color: palette.ink3 }]}>프로필 목록을 불러오는 중이에요.</Text>}
        {!!profileError && <Text accessibilityRole="alert" style={[typography.caption, { color: palette.error }]}>{profileError}</Text>}
        {!!profileError && <ActionButton palette={palette} label="프로필 목록 다시 불러오기" onPress={() => setProfileRetry(value => value + 1)} />}
        {profiles?.length === 0 && <Text style={[typography.caption, { color: palette.ink3 }]}>서버가 프로필 목록을 비워서 돌려줬어요.</Text>}
        {!!profiles?.length && <View accessibilityRole="radiogroup" style={styles.themeChoices}>
          {profiles.map(name => <Pressable key={name} accessibilityRole="radio" accessibilityLabel={served && !served.includes(name) ? `${name}, 이 연결에서 제공하지 않음` : name}
            accessibilityState={{ checked: profile === name, disabled: busy || checkingProfile || !!served && !served.includes(name) }} disabled={busy || checkingProfile || !!served && !served.includes(name)} onPress={() => setProfileInput(name)}
            style={[styles.themeChoice, { backgroundColor: profile === name ? palette.accentTint : palette.surface3,
              borderColor: profile === name ? palette.accent : palette.surface2 }, !!served && !served.includes(name) && styles.disabled]}>
            <Text style={[typography.secondary, { color: profile === name ? palette.accentText : palette.ink2 }]}>{profile === name ? `✓ ${name}` : name}{served && !served.includes(name) ? ' · 제공 안 됨' : ''}</Text>
          </Pressable>)}
        </View>}
        <ActionButton palette={palette} label={checkingProfile ? '프로필 확인 중' : '선택한 프로필로 연결'} disabled={busy || checkingProfile || snap.connection !== 'open' || profile.trim() === (scope?.profile ?? '')}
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

    {!auth.authenticated && <View style={styles.actions}>
      <ActionButton palette={palette} label="로그인" disabled={busy} onPress={login} />
    </View>}
    {auth.signingIn && <View style={styles.actions}>
      <ActionButton palette={palette} label="로그인 취소" onPress={cancelLogin} />
    </View>}
    {auth.authenticated && <View style={styles.actions}>
      <ActionButton palette={palette} label="다시 연결" disabled={busy} onPress={() => void reconnect()} />
      <ActionButton palette={palette} label="로그아웃" disabled={busy} onPress={() => void logout()} />
      {debugAuth && <ActionButton palette={palette} label="[검증] 강제 refresh" disabled={busy} onPress={() => void debugAuthAction('refresh')} />}
      {debugAuth && <ActionButton palette={palette} label="[검증] refresh token 무효화" disabled={busy} onPress={() => void debugAuthAction('corrupt')} />}
    </View>}
    <View style={styles.field}>
      <Text accessibilityRole="header" style={[typography.body, { color: palette.ink1 }]}>화면</Text>
      <View accessibilityRole="radiogroup" style={styles.themeChoices}>
        {([{ value: 'system', label: '시스템' }, { value: 'light', label: '라이트' }, { value: 'dark', label: '다크' }] as const).map(option => {
          const selected = choice === option.value;
          return <Pressable key={option.value} accessibilityRole="radio" accessibilityLabel={option.label}
            accessibilityState={{ checked: selected, disabled: saving }} disabled={saving} onPress={() => void choose(option.value)}
            style={[styles.themeChoice, { backgroundColor: selected ? palette.accentTint : palette.surface3,
              borderColor: selected ? palette.accent : palette.surface2 }, saving && styles.disabled]}>
            <Text style={[typography.secondary, { color: selected ? palette.accentText : palette.ink2 }]}>{selected ? `✓ ${option.label}` : option.label}</Text>
          </Pressable>;
        })}
      </View>
      {!!themeError && <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.error }]}>{themeError}</Text>}
    </View>
    <NotificationSettings />
    <WatchSettings />
  </ScrollView></KeyboardAvoidingScreen>;
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 16 },
  field: { gap: 8 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  actions: { gap: 8 },
  themeChoices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  themeChoice: { flexGrow: 1, minHeight: 48, minWidth: 72, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
  button: { borderWidth: 1, borderRadius: 8, paddingVertical: 12, paddingHorizontal: 14, alignItems: 'center' },
  disabled: { opacity: 0.5 },
});
