import { useNavigation, useRoute, type NavigationProp, type RouteProp } from '@react-navigation/native';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ActivityEntry } from '../../core/activity/activity-log';
import type { CronJobRow } from '../../core/sessions/cron';
import { ActivityIcon, CheckIcon, ChevronIcon, CloseIcon, DotIcon, SpinnerIcon } from '../components/Icons';
import { AppButton, EmptyState, mono, NoticeBanner, SectionCard, SectionHeading, StatusBadge } from '../components/Primitives';
import { RequestCard, useTapLock } from '../components/RequestCard';
import { KeyboardAvoidingScreen } from '../components/KeyboardAvoidingScreen';
import { useHermes } from '../hermes-provider';
import { activityMarks, type ActivityMark } from '../activity-model';
import { CRON_PROFILE_NOTICE, relativeTime, sessionDisplayName } from '../inbox-model';
import type { RootStackParamList, TabParamList } from '../navigation';
import { matchesNoticeRequest } from '../notification-routing';
import { requestIdentity, requestKey, requestOwner } from '../request-lifecycle';
import { spacing, typography } from '../theme';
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
  const { snap, scope, list, cron, profile, open, refreshData, respondApproval, respondClarify } = useHermes();
  const nowMs = Date.now();
  const lock = useTapLock(scope);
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

  // 대화함처럼 연결을 먼저 안내한다. 로그인이 만료된 뒤 남은 요청·활동이 있으면 아래 목록을 그대로 보인다.
  if (!snap.auth.authenticated && requests.length === 0 && snap.activity.length === 0) {
    return <EmptyState topInset={insets.top} icon={color => <ActivityIcon size={28} color={color} />} message="서버에 연결하면 요청과 활동이 여기에 모여요."
      actionLabel="설정 열기" onAction={() => navigation.navigate('Settings')} />;
  }

  const muted = (text: string) => <Text style={[typography.secondary, { color: palette.ink3 }]}>{text}</Text>;
  const marks = activityMarks(
    snap.activity,
    new Map(Object.values(snap.sessions).flatMap(session => session.running && session.runtimeId ? [[session.runtimeId, session.activityTurn] as const] : [])),
  );
  const markIcon = (mark?: ActivityMark) => {
    switch (mark) {
      case 'failed': return <CloseIcon size={16} color={palette.error} />;
      case 'running': return <SpinnerIcon size={16} color={palette.accent} />;
      case 'ok': return <CheckIcon size={16} color={palette.success} />;
      default: return <DotIcon size={16} color={palette.ink3} />;
    }
  };
  const divider = (index: number) => index > 0 && [styles.divided, { borderTopColor: palette.hairline }];

  return <KeyboardAvoidingScreen style={{ backgroundColor: palette.canvas }}><ScrollView style={{ backgroundColor: palette.canvas }}
    contentContainerStyle={[styles.content, { paddingTop: insets.top + spacing.md }]} keyboardShouldPersistTaps="handled">
    <Text accessibilityRole="header" style={[typography.title, { color: palette.ink1 }]}>활동</Text>
    <Text style={[typography.caption, { color: palette.ink3 }]}>{ACTIVITY_NOTICE}</Text>

    <SectionHeading style={styles.heading}>대기 중인 요청</SectionHeading>
    {requested && !requests.some(matches) && <NoticeBanner message="알림의 요청이 끝났거나 다시 확인 중이에요." />}
    {requests.length === 0
      ? <SectionCard>{muted(snap.connection === 'open' && snap.auth.phase === '준비' ? '대기 중인 요청이 없어요.' : '연결과 요청을 확인한 뒤 보여드릴게요.')}</SectionCard>
      : requests.map(request => {
        const name = sessionDisplayName(request.storedId, request.title, list.sessions);
        const identity = requestIdentity(scope, requestOwner(request), request);
        return <View key={requestKey(identity)}>
          {request.storedId
            ? <Pressable accessibilityRole="button" accessibilityLabel={`${name} 대화 열기`}
              onPress={() => openConversation(request.storedId!, request.title)} style={styles.sessionName}>
              <Text numberOfLines={1} style={[typography.secondaryStrong, styles.shrink, { color: palette.accentText }]}>{name}</Text>
              <ChevronIcon direction="right" size={14} color={palette.accentText} />
            </Pressable>
            : <View style={styles.sessionName}>
              <Text numberOfLines={1} style={[typography.secondaryStrong, styles.shrink, { color: palette.ink3 }]}>{name}</Text>
            </View>}
          <RequestCard key={requestKey(identity)} identity={identity} lock={lock} request={request} sessionName={name}
            respondApproval={respondApproval} respondClarify={respondClarify} />
        </View>;
      })}

    <SectionHeading style={styles.heading}>자동 실행</SectionHeading>
    {!!cron.error && <NoticeBanner tone="error" alert message={cron.error} />}
    {!hasProfile && <SectionCard>
      {muted(CRON_PROFILE_NOTICE)}
      <AppButton label="다시 확인" accessibilityLabel="프로필 다시 확인" onPress={() => void refreshData()} style={styles.start} />
    </SectionCard>}
    {hasProfile && jobs.length > 0 && <SectionCard style={styles.list}>
      {jobs.map((job, index) => {
        const ms = runMs(job);
        const status = lastRunLabel(job.lastStatus);
        return <View key={job.id} style={[styles.row, divider(index)]}>
          <Text numberOfLines={1} style={[typography.bodyStrong, { color: palette.ink1 }]}>{job.name}</Text>
          {(ms !== undefined || !!status) && <View style={styles.meta}>
            {!!status && <StatusBadge label={status} tone={job.lastStatus === 'ok' ? 'success' : job.lastStatus === 'error' ? 'error' : 'neutral'} />}
            {ms !== undefined && <Text style={[typography.caption, typography.tabularNums, { color: palette.ink3 }]}>{relativeTime(ms, nowMs)}</Text>}
          </View>}
        </View>;
      })}
    </SectionCard>}
    {hasProfile && cron.jobs?.length === 0 && <SectionCard>{muted('등록된 자동 실행이 없어요.')}</SectionCard>}

    <SectionHeading style={styles.heading}>최근 활동</SectionHeading>
    {snap.activity.length === 0 && <SectionCard>{muted('아직 기록된 활동이 없어요.')}</SectionCard>}
    {snap.activity.length > 0 && <SectionCard style={styles.list}>
      {snap.activity.map((entry, index) => <View key={entry.key} style={[styles.row, styles.entry, divider(index)]}>
        <View style={styles.entryIcon}>{markIcon(marks.get(entry.key))}</View>
        <View style={styles.entryText}>
          <Text style={[typography.secondaryStrong, { color: palette.ink1 }]}>
            {[kindLabel(entry), entry.tool].filter(Boolean).join(' · ')}
          </Text>
          <Text style={[typography.caption, typography.tabularNums, { color: palette.ink3 }]}>
            {[sessionNameByRuntime(entry.runtimeSessionId), relativeTime(entry.at, nowMs),
              entry.durationS !== undefined ? `${entry.durationS.toFixed(1)}초` : ''].filter(Boolean).join(' · ')}
          </Text>
          {!!entry.detail && <Text numberOfLines={2} style={[entry.kind === 'tool.start' ? [mono, styles.detail] : typography.caption, { color: palette.ink2 }]}>{entry.detail}</Text>}
        </View>
      </View>)}
    </SectionCard>}
  </ScrollView></KeyboardAvoidingScreen>;
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: spacing.lg, paddingBottom: 32, gap: spacing.sm },
  heading: { marginTop: spacing.lg },
  sessionName: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: 44 },
  shrink: { flexShrink: 1 },
  start: { alignSelf: 'flex-start' },
  list: { paddingVertical: spacing.xs, gap: 0 },
  row: { gap: spacing.xs, paddingVertical: 10 },
  divided: { borderTopWidth: 1 },
  meta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  entry: { flexDirection: 'row', gap: 10 },
  entryIcon: { paddingTop: 2 },
  entryText: { flex: 1, minWidth: 0, gap: 1 },
  detail: { fontSize: 12, lineHeight: 18 },
});
