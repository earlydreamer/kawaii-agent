import { useNavigation, useRoute, type NavigationProp, type RouteProp } from '@react-navigation/native';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ActivityEntry } from '../../core/activity/activity-log';
import type { CronJobRow } from '../../core/sessions/cron';
import { RequestCard, useTapLock } from '../components/RequestCard';
import { KeyboardAvoidingScreen } from '../components/KeyboardAvoidingScreen';
import { useHermes } from '../hermes-provider';
import { CRON_PROFILE_NOTICE, relativeTime, sessionDisplayName } from '../inbox-model';
import type { RootStackParamList, TabParamList } from '../navigation';
import { matchesNoticeRequest } from '../notification-routing';
import { typography } from '../theme';
import { useAppTheme } from '../theme-context';

const ACTIVITY_NOTICE = '앱이 연결된 동안 받은 활동만 보여요.';
const MAX_JOBS = 5;

function kindLabel(entry: ActivityEntry): string {
  switch (entry.kind) {
    case 'tool.start': return '도구 시작';
    case 'tool.complete': return entry.failed ? '도구 완료 · 오류' : '도구 완료';
    case 'turn': return entry.status === 'complete' ? '턴 완료' : entry.status === 'interrupted' ? '턴 중단' : entry.status === 'error' ? '턴 실패' : entry.status ? `턴 상태: ${entry.status}` : '턴';
    case 'error': return '서버 오류';
    case 'request.answered': return '응답 보냄';
    case 'request.ended': return '요청 종료';
  }
}

function lastRunLabel(status?: string): string {
  if (!status) return '';
  if (status === 'ok') return '실행 성공';
  if (status === 'error') return '실행 실패';
  return `실행 상태: ${status}`;
}

// 서버 cron 잡의 lastRunAt 문자열을 ms로 바꾼다. 읽지 못하면 없는 값으로 본다.
const runMs = (job: CronJobRow): number | undefined => {
  if (!job.lastRunAt) return undefined;
  const ms = Date.parse(job.lastRunAt);
  return Number.isNaN(ms) ? undefined : ms;
};

export function ActivityScreen() {
  const { palette } = useAppTheme();
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<TabParamList, 'Activity'>>();
  const insets = useSafeAreaInsets();
  const { snap, list, cron, profile, open, refreshData, respondApproval, respondClarify } = useHermes();
  const nowMs = Date.now();
  const lock = useTapLock();
  const requested = route.params?.wireId;
  const matches = (request: typeof snap.requests[number]) => matchesNoticeRequest(request, route.params ?? {}, snap);
  const requests = requested ? [...snap.requests].sort((a, b) => Number(matches(b)) - Number(matches(a))) : snap.requests;

  const sessionNameByRuntime = (runtimeId?: string) => {
    const session = runtimeId ? Object.values(snap.sessions).find(candidate => candidate.runtimeId === runtimeId) : undefined;
    return sessionDisplayName(session?.storedId, session?.title, list.sessions);
  };

  const openConversation = (storedId: string, title?: string) => {
    void open(storedId, title ? { title } : undefined).catch(() => undefined);
    navigation.navigate('Conversation', { storedId });
  };

  const jobs = [...(cron.jobs ?? [])]
    .sort((a, b) => (runMs(b) ?? -Infinity) - (runMs(a) ?? -Infinity))
    .slice(0, MAX_JOBS);
  const hasProfile = !!profile;

  const heading = (text: string) => <Text accessibilityRole="header" style={[typography.body, styles.heading, { color: palette.ink1 }]}>{text}</Text>;

  // 대화함처럼 연결을 먼저 안내한다. 로그인이 만료된 뒤 남은 요청·활동이 있으면 아래 목록을 그대로 보인다.
  if (!snap.auth.authenticated && requests.length === 0 && snap.activity.length === 0) {
    return <View style={[styles.empty, { backgroundColor: palette.canvas, paddingTop: insets.top }]}>
      <Text style={[typography.secondary, { color: palette.ink3 }]}>서버에 연결하면 요청과 활동이 여기에 모여요.</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="설정 열기" hitSlop={12} onPress={() => navigation.navigate('Settings')}>
        <Text style={[typography.secondary, { color: palette.accentText }]}>설정 열기</Text>
      </Pressable>
    </View>;
  }

  return <KeyboardAvoidingScreen style={{ backgroundColor: palette.canvas }}><ScrollView style={{ backgroundColor: palette.canvas }}
    contentContainerStyle={[styles.content, { paddingTop: insets.top + 16 }]} keyboardShouldPersistTaps="handled">
    <Text accessibilityRole="header" style={[typography.title, { color: palette.ink1 }]}>활동</Text>
    {heading('대기 중인 요청')}
    {requested && !requests.some(matches) && <Text style={[typography.secondary, { color: palette.ink3 }]}>알림의 요청이 끝났거나 다시 확인 중이에요.</Text>}
    {requests.length === 0
      ? <Text style={[typography.secondary, { color: palette.ink3 }]}>{snap.connection === 'open' && snap.auth.phase === '준비' ? '대기 중인 요청이 없어요.' : '연결과 요청을 확인한 뒤 보여드릴게요.'}</Text>
      : requests.map(request => {
        const name = sessionDisplayName(request.storedId, request.title, list.sessions);
        return <View key={request.wireId} style={styles.request}>
          {request.storedId
            ? <Pressable accessibilityRole="button" accessibilityLabel={`${name} 대화 열기`}
              onPress={() => openConversation(request.storedId!, request.title)} style={styles.sessionName}>
              <Text numberOfLines={1} style={[typography.secondary, { color: palette.accentText }]}>{name}</Text>
            </Pressable>
            : <View style={styles.sessionName}>
              <Text numberOfLines={1} style={[typography.secondary, { color: palette.ink3 }]}>{name}</Text>
            </View>}
          <RequestCard key={request.wireId} lock={lock} request={request} sessionName={name}
            respondApproval={respondApproval} respondClarify={respondClarify} />
        </View>;
      })}

    {heading('자동 실행')}
    {!!cron.error && <Text accessibilityRole="alert" style={[typography.secondary, { color: palette.error }]}>{cron.error}</Text>}
    {!hasProfile
      ? <View>
        <Text style={[typography.secondary, { color: palette.ink3 }]}>{CRON_PROFILE_NOTICE}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="프로필 다시 확인" onPress={() => void refreshData()} style={styles.sessionName}>
          <Text style={[typography.secondary, { color: palette.accentText }]}>다시 확인</Text>
        </Pressable>
      </View>
      : jobs.map(job => {
        const ms = runMs(job);
        return <View key={job.id} style={[styles.row, { borderBottomColor: palette.surface2 }]}>
          <Text numberOfLines={1} style={[typography.body, { color: palette.ink1 }]}>{job.name}</Text>
          <Text style={[typography.caption, { color: palette.ink3 }]}>
            {[ms !== undefined ? relativeTime(ms, nowMs) : '', lastRunLabel(job.lastStatus)].filter(Boolean).join(' · ')}
          </Text>
        </View>;
      })}
    {hasProfile && cron.jobs?.length === 0 && <Text style={[typography.secondary, { color: palette.ink3 }]}>등록된 자동 실행이 없어요.</Text>}

    {heading('최근 활동')}
    <Text style={[typography.caption, { color: palette.ink3 }]}>{ACTIVITY_NOTICE}</Text>
    {snap.activity.length === 0 && <Text style={[typography.secondary, { color: palette.ink3 }]}>아직 기록된 활동이 없어요.</Text>}
    {snap.activity.map(entry => <View key={entry.key} style={[styles.row, { borderBottomColor: palette.surface2 }]}>
      <Text style={[typography.secondary, { color: entry.failed || entry.kind === 'error' ? palette.error : palette.ink1 }]}>
        {[kindLabel(entry), entry.tool].filter(Boolean).join(' · ')}
      </Text>
      <Text style={[typography.caption, { color: palette.ink3 }]}>
        {[sessionNameByRuntime(entry.runtimeSessionId), relativeTime(entry.at, nowMs),
          entry.durationS !== undefined ? `${entry.durationS.toFixed(1)}초` : ''].filter(Boolean).join(' · ')}
      </Text>
      {!!entry.detail && <Text numberOfLines={2} style={[typography.caption, { color: palette.ink2 }]}>{entry.detail}</Text>}
    </View>)}
  </ScrollView></KeyboardAvoidingScreen>;
}

const styles = StyleSheet.create({
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16, gap: 12 },
  content: { paddingHorizontal: 16, paddingBottom: 32, gap: 8 },
  heading: { marginTop: 16, fontFamily: typography.eyebrow.fontFamily },
  request: { gap: 4 },
  sessionName: { minHeight: 44, justifyContent: 'center' },
  row: { gap: 2, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
});
