import { useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, useColorScheme } from 'react-native';
import { useHermes } from '../hermes-provider';
import { homeStatus } from '../home-status';
import { normalizeServerInput } from '../server-input';
import { palettes, themeFor, typography, type Palette } from '../theme';

const debugAuth = process.env.EXPO_PUBLIC_DEBUG_AUTH === '1';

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
  const palette = palettes[themeFor(useColorScheme())];
  const { view, busy, error, signIn, cancelLogin, logout, reconnect, debugAuth: debugAuthAction } = useHermes();
  const [server, setServer] = useState(process.env.EXPO_PUBLIC_GATEWAY_URL || '');
  const [profile, setProfile] = useState('');
  const [serverError, setServerError] = useState('');
  const { line } = homeStatus(view);
  const editable = !busy && !view.authenticated;

  // 서버 주소가 잘못되면 로그인 호출 없이 입력칸 아래에 이유를 보인다.
  const login = (saved: boolean) => {
    const result = normalizeServerInput(server);
    if (!result.ok) { setServerError(result.message); return; }
    setServerError('');
    void signIn(result.url, profile.trim(), saved);
  };

  return <ScrollView style={{ backgroundColor: palette.canvas }} contentContainerStyle={styles.content}
    keyboardShouldPersistTaps="handled">
    <Text style={[typography.title, { color: palette.ink1 }]}>{line}</Text>
    {!!view.notice && <Text style={[typography.secondary, { color: palette.ink2 }]}>{view.notice}</Text>}
    {view.warning && <Text style={[typography.secondary, { color: palette.warn }]}>5분 넘게 다시 연결하지 못하고 있어. 네트워크와 VPN을 확인해줘.</Text>}
    {!!error && <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.error }]}>{error}</Text>}

    <Field palette={palette} label="서버 주소">
      <TextInput accessibilityLabel="서버 주소" value={server} editable={editable}
        onChangeText={value => { setServer(value); setServerError(''); }}
        autoCapitalize="none" autoCorrect={false} placeholder="https://서버"
        placeholderTextColor={palette.ink3} style={[styles.input, { color: palette.ink1, backgroundColor: palette.surface3, borderColor: palette.surface2 }]} />
      {!!serverError && <Text accessibilityRole="alert" style={[typography.caption, { color: palette.error }]}>{serverError}</Text>}
    </Field>

    <Field palette={palette} label="프로필">
      <TextInput accessibilityLabel="프로필" value={profile} editable={editable}
        onChangeText={setProfile} autoCapitalize="none" autoCorrect={false}
        placeholder="비우면 서버 기본값" placeholderTextColor={palette.ink3}
        style={[styles.input, { color: palette.ink1, backgroundColor: palette.surface3, borderColor: palette.surface2 }]} />
    </Field>

    {!view.authenticated && <View style={styles.actions}>
      <ActionButton palette={palette} label="로그인" disabled={busy} onPress={() => login(false)} />
      <ActionButton palette={palette} label="저장된 로그인으로 연결" disabled={busy} onPress={() => login(true)} />
    </View>}
    {view.signingIn && <View style={styles.actions}>
      <ActionButton palette={palette} label="로그인 취소" onPress={cancelLogin} />
    </View>}
    {view.authenticated && <View style={styles.actions}>
      <ActionButton palette={palette} label="다시 연결" disabled={busy} onPress={() => void reconnect()} />
      <ActionButton palette={palette} label="로그아웃" disabled={busy} onPress={() => void logout()} />
      {debugAuth && <ActionButton palette={palette} label="[검증] 강제 refresh" disabled={busy} onPress={() => void debugAuthAction('refresh')} />}
      {debugAuth && <ActionButton palette={palette} label="[검증] refresh token 무효화" disabled={busy} onPress={() => void debugAuthAction('corrupt')} />}
    </View>}
  </ScrollView>;
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 16 },
  field: { gap: 8 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  actions: { gap: 8 },
  button: { borderWidth: 1, borderRadius: 8, paddingVertical: 12, paddingHorizontal: 14, alignItems: 'center' },
  disabled: { opacity: 0.5 },
});
