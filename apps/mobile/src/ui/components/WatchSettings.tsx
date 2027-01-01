import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Platform, StyleSheet, Text } from 'react-native';
import { appRuntime } from '../../core/app-runtime';
import { service } from '../../core/notifications/native-service';
import { useHermes } from '../hermes-provider';
import { typography } from '../theme';
import { useAppTheme } from '../theme-context';
import { AppButton, Field, NoticeBanner, SectionCard, StatePill } from './Primitives';
import { ThemedInput } from './ThemedInput';

export function WatchSettings() {
  const { palette } = useAppTheme();
  const { snap, scope, profile } = useHermes();
  const mode = useSyncExternalStore(appRuntime.subscribeMode, appRuntime.getMode);
  const settings = useSyncExternalStore(appRuntime.subscribeMode, appRuntime.getWatchSettings);
  const delivery = useSyncExternalStore(appRuntime.subscribeMode, appRuntime.getWatchDelivery);
  const [hints, setHints] = useState('');
  const [dictionary, setDictionary] = useState('');
  const [message, setMessage] = useState('');
  const [messageError, setMessageError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [nodes, setNodes] = useState<number | null>(null);
  const [nodesError, setNodesError] = useState(false);
  const [nodesLoading, setNodesLoading] = useState(false);
  const [nodesRetry, setNodesRetry] = useState(0);
  const owner = appRuntime.registry.notificationOwner;
  const key = scope && profile && snap.auth.authenticated && owner ? `${scope.baseUrl}\n${profile}\n${owner}` : '';
  const selectedScope = appRuntime.getScope();
  const matches = !!key && !!selectedScope && selectedScope.baseUrl === scope?.baseUrl && selectedScope.profile === profile
    && selectedScope.owner === owner && appRuntime.watch.hasScope(selectedScope);
  const keyRef = useRef(key);
  keyRef.current = key;
  useEffect(() => {
    setHints(matches ? settings.hints : ''); setDictionary(matches ? settings.dictionary.join('\n') : ''); setMessage(''); setMessageError(false); setBusy(false);
    // 음성 설정 객체의 다른 필드 갱신은 작성 중인 입력을 덮어쓰지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, matches]);
  useEffect(() => {
    let live = true;
    let request = 0;
    if (Platform.OS !== 'android' || !mode.watch) { setNodes(null); setNodesError(false); setNodesLoading(false); return undefined; }
    const refresh = () => {
      const mine = ++request;
      setNodesLoading(true);
      void service.connectedWearNodes().then(count => {
        if (!live || mine !== request) return;
        if (!Number.isSafeInteger(count) || count < 0) throw new Error('invalid node count');
        setNodes(count); setNodesError(false);
      }).catch(() => { if (live && mine === request) { setNodes(null); setNodesError(true); } })
        .finally(() => { if (live && mine === request) setNodesLoading(false); });
    };
    refresh();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => { live = false; subscription.remove(); };
  }, [mode.watch, nodesRetry]);
  if (Platform.OS !== 'android') return null;

  const run = async (action: () => Promise<void>) => {
    if (busy || !matches) return;
    const before = key;
    setBusy(true); setMessage(''); setMessageError(false);
    try { await action(); }
    catch (error) { if (before === keyRef.current) { setMessageError(true); setMessage(error instanceof Error ? error.message : '워치 설정을 처리하지 못했어요.'); } }
    finally { if (before === keyRef.current) setBusy(false); }
  };
  const button = (label: string, onPress: () => void, disabled = false) => <AppButton label={label} onPress={onPress} disabled={disabled || busy} />;
  return <SectionCard title="워치">
    <StatePill tone={mode.watch ? 'ok' : 'idle'} label={mode.watch ? '워치 중계 켜짐' : '워치 중계 꺼짐'} />
    {mode.watch && <>
      <Text style={[typography.caption, { color: palette.ink3 }]}>
        {snap.connection === 'open' && settings.sessionId && appRuntime.registry.watchReady(settings.sessionId)
          ? '폰의 워치 대화가 서버에 연결됐어요.' : '폰의 워치 대화 연결을 확인 중이에요.'}
      </Text>
      <Text style={[typography.secondary, typography.tabularNums, { color: palette.ink2 }]}>
        {nodesLoading ? 'Wear OS 기기 연결을 확인 중이에요.' : nodesError ? 'Wear OS 기기 연결을 확인하지 못했어요.'
          : nodes === 0 ? '마지막 확인에서 연결된 Wear OS 기기가 없었어요.'
            : nodes !== null ? `마지막 확인에서 Wear OS 기기 ${nodes}개가 연결돼 있었어요.` : 'Wear OS 기기 연결은 아직 확인하지 못했어요.'}
      </Text>
      <Text style={[typography.caption, { color: palette.ink3 }]}>기기 연결만 확인해요. 워치 앱의 수신이나 실행은 확인하지 못해요.</Text>
      {button('워치 기기 연결 다시 확인', () => setNodesRetry(value => value + 1), nodesLoading)}
    </>}
    {!key && <NoticeBanner message="서버에 로그인하고 프로필을 확인하면 설정할 수 있어요." />}
    {!!key && !matches && <NoticeBanner message="워치 설정을 불러오는 중이거나 읽지 못했어요." />}
    {!!key && !matches && button('워치 설정 다시 불러오기', () => {
      const before = key;
      setBusy(true); setMessage(''); setMessageError(false);
      void appRuntime.retryWatchSettings().catch(error => {
        if (before === keyRef.current) { setMessageError(true); setMessage(error instanceof Error ? error.message : '워치 설정을 읽지 못했어요.'); }
      }).finally(() => { if (before === keyRef.current) setBusy(false); });
    }, busy)}
    {mode.watch
      ? button('워치 연결 끄기', () => void run(() => appRuntime.stopWatch()))
      : button('워치 연결 켜기', () => void run(() => appRuntime.startWatch()), !matches || !service.available || mode.mode === 'starting' || mode.mode === 'stopping')}
    <Field label="음성 인식 힌트">
      <ThemedInput accessibilityLabel="음성 인식 힌트" multiline value={matches ? hints : ''} onChangeText={setHints} editable={matches && !busy} style={styles.input} />
    </Field>
    <Field label="음성 인식 사전 (한 줄에 하나)">
      <ThemedInput accessibilityLabel="음성 인식 사전" multiline value={matches ? dictionary : ''} onChangeText={setDictionary} editable={matches && !busy} style={styles.input} />
    </Field>
    {button('음성 설정 저장', () => void run(async () => {
      const selected = appRuntime.getScope();
      if (!selected || selected.baseUrl !== scope?.baseUrl || selected.profile !== profile || selected.owner !== owner) throw new Error('연결 범위가 바뀌었어요.');
      await appRuntime.watch.saveSpeech(selected, hints, dictionary.split(/\r?\n/));
      if (keyRef.current === key) setMessage('음성 설정을 폰에 저장했어요.');
    }), !matches)}
    <Text style={[typography.caption, { color: palette.ink3 }]}>힌트와 사전만 워치로 보내요. 음성 서비스 키는 워치에서 관리해요.</Text>
    {mode.watch && delivery === 'failed' && <NoticeBanner tone="error" message="폰에 저장했지만 워치 설정 전송 요청에 실패했어요." />}
    {mode.watch && delivery !== 'failed' && <Text style={[typography.caption, { color: palette.ink3 }]}>
      {delivery === 'accepted' ? '폰에서 전송을 요청했어요. 워치 수신은 아직 확인하지 못했어요.' : '워치 설정 전송을 요청하는 중이에요.'}
    </Text>}
    {!!message && <NoticeBanner tone={messageError ? 'error' : 'neutral'} alert={messageError} message={message} />}
  </SectionCard>;
}

const styles = StyleSheet.create({
  input: { minHeight: 72, textAlignVertical: 'top' },
});
