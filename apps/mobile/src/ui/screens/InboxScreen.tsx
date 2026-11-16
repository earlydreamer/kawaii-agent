import { useNavigation, useRoute, type NavigationProp, type RouteProp } from '@react-navigation/native';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { appRuntime } from '../../core/app-runtime';
import { Pressable, RefreshControl, SectionList, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { CronRunRow } from '../../core/sessions/cron';
import { useHermes } from '../hermes-provider';
import { buildInbox, inboxFilters, relativeTime, type CronJobItem, type InboxFilter, type InboxItem, type SessionItem } from '../inbox-model';
import type { RootStackParamList, TabParamList } from '../navigation';
import { palettes, themeFor, typography, type Palette } from '../theme';

function Badge({ palette, label }: { palette: Palette; label: string }) {
  const color = label === '실패' ? palette.error : label === '전송 확인 필요' || label === '찾을 수 없음' ? palette.warn
    : label === '실행 중' ? palette.accentText : palette.ink3;
  return <View style={[styles.badge, { borderColor: color }]}>
    <Text style={[typography.caption, { color }]}>{label}</Text>
  </View>;
}

function Meta({ palette, parts }: { palette: Palette; parts: (string | undefined)[] }) {
  const text = parts.filter(Boolean).join(' · ');
  return text ? <Text style={[typography.caption, { color: palette.ink3 }]}>{text}</Text> : null;
}

export function InboxScreen() {
  const palette = palettes[themeFor(useColorScheme())];
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<TabParamList, 'Inbox'>>();
  const insets = useSafeAreaInsets();
  const { snap, scope, list, cron, pins, profile, actionError, open, togglePin, refreshList, loadMoreList, refreshCron, loadRuns } = useHermes();
  const watch = useSyncExternalStore(appRuntime.subscribeMode, appRuntime.getWatchSettings);
  const selectedScope = appRuntime.getScope();
  const watchId = snap.auth.authenticated && selectedScope && selectedScope.baseUrl === scope?.baseUrl && selectedScope.profile === profile
    && selectedScope.owner === appRuntime.registry.notificationOwner && appRuntime.watch.hasScope(selectedScope) ? watch.sessionId : undefined;
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  useEffect(() => { if (route.params?.initialFilter === 'cron') setFilter('cron'); }, [route.params?.initialFilter, route.params?.noticeId]);
  const nowMs = Date.now();

  const loadedRunIds = useMemo(
    () => new Set(Object.values(cron.runs).flatMap(state => state.list?.map(run => run.id) ?? [])),
    [cron.runs]);
  const sections = useMemo(
    () => buildInbox(list.sessions, cron.jobs, pins, snap.sessions, filter, { profile, loadedRunIds, requests: snap.requests, watchId }),
    [list.sessions, cron.jobs, pins, snap.sessions, snap.requests, filter, profile, loadedRunIds, watchId]);

  // 펼친 잡의 실행 이력은 목록이 새로 바뀌어 비워졌을 때만 다시 읽는다.
  useEffect(() => {
    for (const jobId of expanded) if (!cron.runs[jobId]) void loadRuns(jobId);
  }, [expanded, cron.runs, loadRuns]);

  const openSession = useCallback((id: string, source?: string, title?: string) => {
    // 열기는 기다리지 않는다. 실패와 읽기 전용 판정은 대화 화면이 그 세션의 안내로 보인다.
    void open(id, { ...(source ? { listedSource: source } : {}), ...(title ? { title } : {}) }).catch(() => undefined);
    navigation.navigate('Conversation', { storedId: id });
  }, [open, navigation]);

  const toggleJob = useCallback((jobId: string) => {
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(jobId)) next.delete(jobId); else next.add(jobId);
      return next;
    });
  }, []);

  if (!snap.auth.authenticated) {
    return <View style={[styles.empty, { backgroundColor: palette.canvas, paddingTop: insets.top }]}>
      <Text style={[typography.secondary, { color: palette.ink3 }]}>서버에 연결하면 대화가 여기에 모여.</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="설정 열기" hitSlop={12} onPress={() => navigation.navigate('Settings')}>
        <Text style={[typography.secondary, { color: palette.accentText }]}>설정 열기</Text>
      </Pressable>
    </View>;
  }

  const sessionRow = (item: SessionItem) => {
    const label = item.pinned ? `${item.title}, 고정됨` : item.title;
    return <Pressable
      accessibilityRole="button" accessibilityLabel={label}
      accessibilityHint={item.pressable ? (item.pinnable ? '누르면 열고 길게 누르면 고정을 바꿔.' : '누르면 열어.') : undefined}
      accessibilityState={{ disabled: !item.pressable }}
      disabled={!item.pressable && !item.pinnable}
      onPress={item.pressable ? () => openSession(item.id, item.source, item.title) : undefined}
      onLongPress={item.pinnable ? () => void togglePin({ id: item.id, source: item.source, title: item.title, preview: item.preview }, !item.pinned) : undefined}
      style={({ pressed }) => [styles.row, { marginLeft: item.depth * 12, backgroundColor: pressed ? palette.accentTint : palette.surface3, borderColor: palette.surface2 }]}>
      <View style={styles.rowTop}>
        <Text numberOfLines={1} style={[typography.body, styles.title, { color: palette.ink1 }]}>{item.title}</Text>
        {item.pinned && <Badge palette={palette} label="고정" />}
        {item.badges.map(badge => <Badge key={badge} palette={palette} label={badge} />)}
      </View>
      {!!item.preview && <Text numberOfLines={1} style={[typography.secondary, { color: palette.ink2 }]}>{item.preview}</Text>}
      <Meta palette={palette} parts={[item.sourceLabel, relativeTime(item.lastActive, nowMs)]} />
    </Pressable>;
  };

  const runRow = (run: CronRunRow) => <Pressable
    key={run.id}
    accessibilityRole={run.output ? 'text' : 'button'}
    accessibilityLabel={run.title ?? run.preview ?? '실행'}
    disabled={run.output}
    onPress={run.output ? undefined : () => openSession(run.id, 'cron')}
    style={({ pressed }) => [styles.run, { backgroundColor: pressed ? palette.accentTint : palette.surface1, borderColor: palette.surface2 }]}>
    <Text numberOfLines={run.output ? 3 : 1} style={[typography.secondary, { color: palette.ink1 }]}>{run.title ?? run.preview ?? '실행'}</Text>
    {!!run.title && !!run.preview && <Text numberOfLines={run.output ? 3 : 1} style={[typography.caption, { color: palette.ink2 }]}>{run.preview}</Text>}
    <Meta palette={palette} parts={[run.output ? '출력 미리보기' : run.readOnly ? '읽기만 가능' : undefined, relativeTime(run.startedAtMs, nowMs)]} />
  </Pressable>;

  const jobRow = (item: CronJobItem) => {
    const isOpen = expanded.has(item.jobId);
    const state = cron.runs[item.jobId];
    return <View>
      <Pressable accessibilityRole="button" accessibilityLabel={`${item.title} 실행 이력`}
        accessibilityState={{ expanded: isOpen }} onPress={() => toggleJob(item.jobId)}
        style={({ pressed }) => [styles.row, { backgroundColor: pressed ? palette.accentTint : palette.surface3, borderColor: palette.surface2 }]}>
        <View style={styles.rowTop}>
          <Text numberOfLines={1} style={[typography.body, styles.title, { color: palette.ink1 }]}>{item.title}</Text>
          {item.badges.map(badge => <Badge key={badge} palette={palette} label={badge} />)}
        </View>
        <Meta palette={palette} parts={[item.schedule, item.lastRunAt ? `마지막 실행 ${item.lastRunAt}` : undefined]} />
        {!!item.deliver && <Text style={[typography.caption, { color: palette.ink3 }]}>배달: {item.deliver}</Text>}
        {!!item.failureDeliver && <Text style={[typography.caption, { color: palette.ink3 }]}>실패 배달: {item.failureDeliver}</Text>}
      </Pressable>
      {isOpen && <View style={styles.runs}>
        {state?.loading && !state.list && <Text style={[typography.caption, { color: palette.ink3 }]}>불러오는 중이야.</Text>}
        {!!state?.error && <Text accessibilityRole="alert" style={[typography.caption, { color: palette.error }]}>{state.error}</Text>}
        {state?.list?.length === 0 && <Text style={[typography.caption, { color: palette.ink3 }]}>실행 이력이 없어.</Text>}
        {state?.list?.map(runRow)}
      </View>}
    </View>;
  };

  const renderItem = ({ item }: { item: InboxItem }) => {
    if (item.kind === 'session') return sessionRow(item);
    if (item.kind === 'cronJob') return jobRow(item);
    if (item.kind === 'notice') return <Text style={[typography.secondary, { color: palette.ink3 }]}>{item.text}</Text>;
    return <Text style={[typography.eyebrow, { color: palette.ink2, marginLeft: item.depth * 12 }]}>{item.title}</Text>;
  };

  const empty = list.loaded && !list.loading && !sections.length;

  return <View style={[styles.screen, { backgroundColor: palette.canvas, paddingTop: insets.top }]}>
    <View style={styles.chips}>
      {inboxFilters.map(chip => {
        const selected = chip.value === filter;
        return <Pressable key={chip.value} accessibilityRole="button" accessibilityLabel={chip.label}
          accessibilityState={{ selected }} hitSlop={6} onPress={() => setFilter(chip.value)}
          style={[styles.chip, { backgroundColor: selected ? palette.accentTint : palette.surface3, borderColor: selected ? palette.accent : palette.surface2 }]}>
          <Text style={[typography.secondary, { color: selected ? palette.accentText : palette.ink2 }]}>{chip.label}</Text>
        </Pressable>;
      })}
    </View>
    {!!list.error && <Text accessibilityRole="alert" style={[typography.secondary, styles.banner, { color: palette.error }]}>{list.error}</Text>}
    {!!cron.error && <Text accessibilityRole="alert" style={[typography.secondary, styles.banner, { color: palette.error }]}>{cron.error}</Text>}
    {!!actionError && <Text accessibilityRole="alert" style={[typography.secondary, styles.banner, { color: palette.error }]}>{actionError}</Text>}
    <SectionList
      sections={sections}
      keyExtractor={item => item.key}
      renderItem={renderItem}
      renderSectionHeader={({ section }) => <Text accessibilityRole="header" style={[typography.eyebrow, styles.sectionTitle, { color: palette.ink3, backgroundColor: palette.canvas }]}>{section.title}</Text>}
      stickySectionHeadersEnabled
      ItemSeparatorComponent={() => <View style={styles.separator} />}
      refreshControl={<RefreshControl refreshing={list.loading} tintColor={palette.accentText}
        onRefresh={() => { void refreshList(); void refreshCron(); }} />}
      contentContainerStyle={styles.content}
      ListEmptyComponent={empty ? <Text style={[typography.secondary, { color: palette.ink3 }]}>여기에는 아직 보여 줄 대화가 없어.</Text> : undefined}
      ListFooterComponent={<View style={styles.footer}>
        {list.canLoadMore && <Pressable accessibilityRole="button" accessibilityLabel="더 불러오기" accessibilityState={{ disabled: list.loading }}
          disabled={list.loading} onPress={() => void loadMoreList()}
          style={[styles.more, { backgroundColor: palette.surface3, borderColor: palette.surface2 }, list.loading && styles.disabled]}>
          <Text style={[typography.secondary, { color: palette.accentText }]}>더 불러오기</Text>
        </Pressable>}
        {list.serverCapped && <Text style={[typography.caption, { color: palette.ink3 }]}>서버가 한 번에 줄 수 있는 목록의 끝이야.</Text>}
      </View>}
    />
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16, gap: 12 },
  chips: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingVertical: 12 },
  chip: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 12, minHeight: 36, justifyContent: 'center' },
  banner: { paddingHorizontal: 16, paddingBottom: 8 },
  content: { paddingHorizontal: 16, paddingBottom: 32 },
  sectionTitle: { paddingTop: 12, paddingBottom: 6 },
  separator: { height: 8 },
  row: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, gap: 2, minHeight: 44 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { flexShrink: 1 },
  badge: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 6 },
  runs: { paddingLeft: 12, paddingTop: 8, gap: 8 },
  run: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, gap: 2 },
  footer: { paddingTop: 16, gap: 8, alignItems: 'center' },
  more: { borderWidth: 1, borderRadius: 8, paddingVertical: 12, paddingHorizontal: 16, alignItems: 'center' },
  disabled: { opacity: 0.5 },
});
