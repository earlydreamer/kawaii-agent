import { useNavigation, useRoute, type NavigationProp, type RouteProp } from '@react-navigation/native';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { appRuntime } from '../../core/app-runtime';
import { Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { CronRunRow } from '../../core/sessions/cron';
import { parseSessionSearch, selectInboxSearch, sessionSearchPath, verifySearchHits } from '../../core/sessions/session-search';
import { useHermes } from '../hermes-provider';
import { KeyboardAvoidingScreen } from '../components/KeyboardAvoidingScreen';
import { ThemedInput } from '../components/ThemedInput';
import { toUserMessage } from '../error-message';
import { sessionArea } from '../../../../../src/shared/session-groups';
import { buildInbox, inboxFilters, inboxSorts, relativeTime, type CronJobItem, type InboxFilter, type InboxItem, type InboxSort, type SessionItem } from '../inbox-model';
import type { SessionListItem } from '../../../../../src/shared/session-list';
import type { RootStackParamList, TabParamList } from '../navigation';
import { typography, type Palette } from '../theme';
import { useAppTheme } from '../theme-context';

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
  const { palette } = useAppTheme();
  const navigation = useNavigation<NavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<TabParamList, 'Inbox'>>();
  const insets = useSafeAreaInsets();
  const { snap, scope, list, cron, pins, profile, connectionCycle, getConnectionCycle, actionError, open, togglePin, refreshData, loadMoreList, loadRuns } = useHermes();
  const watch = useSyncExternalStore(appRuntime.subscribeMode, appRuntime.getWatchSettings);
  const selectedScope = appRuntime.getScope();
  const watchId = snap.auth.authenticated && selectedScope && selectedScope.baseUrl === scope?.baseUrl && selectedScope.profile === profile
    && selectedScope.owner === appRuntime.registry.notificationOwner && appRuntime.watch.hasScope(selectedScope) ? watch.sessionId : undefined;
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [sort, setSort] = useState<InboxSort>('recent');
  const [sortOpen, setSortOpen] = useState(false);
  const [queryDraft, setQueryDraft] = useState({ scope, text: '' });
  const query = snap.auth.authenticated && queryDraft.scope === scope ? queryDraft.text : '';
  const setQuery = (text: string) => setQueryDraft({ scope, text });
  const [searchRetry, setSearchRetry] = useState(0);
  const [search, setSearch] = useState<{ term: string; token: string; results: SessionListItem[]; listedIds: string[]; failed: number; loading: boolean; error: string }>(
    { term: '', token: '', results: [], listedIds: [], failed: 0, loading: false, error: '' });
  const listedRef = useRef(list.sessions);
  listedRef.current = list.sessions;
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const runsContext = useRef({ scope, profile, revision: cron.revision });
  useEffect(() => { setQueryDraft({ scope, text: '' }); }, [scope, snap.auth.authenticated]);
  useEffect(() => { if (route.params?.initialFilter === 'cron') { setFilter('cron'); setQuery(''); } }, [route.params?.initialFilter, route.params?.noticeId]);
  const nowMs = Date.now();
  const term = query.trim();
  const searchToken = JSON.stringify([scope?.baseUrl, scope?.profile, profile, snap.generation, connectionCycle, filter]);

  useEffect(() => {
    if (!term || !scope || !snap.auth.authenticated || snap.connection !== 'open') {
      setSearch({ term, token: searchToken, results: [], listedIds: [], failed: 0, loading: false, error: '' });
      return undefined;
    }
    let live = true;
    const generation = snap.generation;
    const cycle = connectionCycle;
    const isCurrent = () => live && appRuntime.loginScope === scope && appRuntime.effectiveProfile === profile
      && appRuntime.getSnapshot().generation === generation && appRuntime.getSnapshot().auth.authenticated
      && appRuntime.getSnapshot().connection === 'open' && getConnectionCycle() === cycle;
    setSearch({ term, token: searchToken, results: [], listedIds: [], failed: 0, loading: true, error: '' });
    const timer = setTimeout(() => {
      if (!isCurrent()) return;
      void appRuntime.registry.rest(sessionSearchPath(term, profile, filter)).then(async value => {
        if (!isCurrent()) return;
        const verified = await verifySearchHits(parseSessionSearch(value, profile), listedRef.current, profile, path => {
          if (!isCurrent()) return Promise.reject(new Error('연결 범위가 바뀌었어요.'));
          return appRuntime.registry.rest(path);
        });
        if (isCurrent()) setSearch({ term, token: searchToken, results: verified.rows, listedIds: verified.listedIds,
          failed: verified.failed, loading: false, error: '' });
      }).catch(error => {
        if (isCurrent()) setSearch({ term, token: searchToken, results: [], listedIds: [], failed: 0, loading: false, error: toUserMessage(error) });
      });
    }, 350);
    return () => { live = false; clearTimeout(timer); };
  }, [term, scope, profile, filter, snap.auth.authenticated, snap.connection, snap.generation, connectionCycle, getConnectionCycle, searchRetry, searchToken]);

  const results = term && search.term === term && search.token === searchToken
    ? [...search.results, ...list.sessions.filter(item => search.listedIds.includes(item.id))] : [];
  const found = useMemo(() => selectInboxSearch(term, list.sessions, cron.jobs, pins, results),
    [term, list.sessions, cron.jobs, pins, results]);

  const loadedRunIds = useMemo(
    () => new Set(Object.entries(cron.runs).flatMap(([id, state]) => expanded.has(id) ? state.list?.map(run => run.id) ?? [] : [])),
    [cron.runs, expanded]);
  const sections = useMemo(
    () => buildInbox(found.sessions, found.jobs, found.pins, snap.sessions, filter, {
      profile, loadedRunIds, requests: snap.requests, sort, showMatchedRuns: !!term,
      watchId: !term || found.sessions.some(item => item.id === watchId) ? watchId : undefined,
    }),
    [found, snap.sessions, snap.requests, filter, profile, loadedRunIds, watchId, sort, term]);

  // 펼친 이력은 기존 내용을 유지하며 목록 갱신 뒤 다시 읽는다.
  useEffect(() => {
    const previous = runsContext.current;
    runsContext.current = { scope, profile, revision: cron.revision };
    if (previous.scope !== scope || previous.profile !== profile) { setExpanded(new Set()); return; }
    const refreshed = previous.revision !== cron.revision;
    for (const jobId of expanded) if (refreshed || !cron.runs[jobId]) void loadRuns(jobId);
  }, [scope, profile, expanded, cron.revision, cron.runs, loadRuns]);

  const openSession = useCallback((id: string, source?: string, title?: string) => {
    // 열기는 기다리지 않는다. 실패와 읽기 전용 판정은 대화 화면이 그 세션의 안내로 보인다.
    const row = found.sessions.find(item => item.id === id);
    void open(id, { ...(source ? { listedSource: source } : {}), ...(title ? { title } : {}),
      ...(row ? { telegram: sessionArea(row) === 'telegram' } : {}) }).catch(() => undefined);
    navigation.navigate('Conversation', { storedId: id });
  }, [found.sessions, open, navigation]);

  const toggleJob = useCallback((jobId: string) => {
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(jobId)) next.delete(jobId); else next.add(jobId);
      return next;
    });
  }, []);

  if (!snap.auth.authenticated) {
    return <View style={[styles.empty, { backgroundColor: palette.canvas, paddingTop: insets.top }]}>
      <Text style={[typography.secondary, { color: palette.ink3 }]}>서버에 연결하면 대화가 여기에 모여요.</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="설정 열기" hitSlop={12} onPress={() => navigation.navigate('Settings')}>
        <Text style={[typography.secondary, { color: palette.accentText }]}>설정 열기</Text>
      </Pressable>
    </View>;
  }

  const sessionRow = (item: SessionItem) => {
    const label = [item.title, item.preview, item.sourceLabel, relativeTime(item.lastActive, nowMs), item.pinned ? '고정됨' : '', ...item.badges].filter(Boolean).join(', ');
    const pinLabel = item.pinned ? '고정 해제' : '고정';
    const changePin = () => void togglePin({ id: item.id, source: item.source, title: item.title, preview: item.preview }, !item.pinned);
    return <View style={[styles.sessionRow, { marginLeft: item.depth * 12, backgroundColor: palette.surface3, borderColor: palette.surface2 }]}>
      <Pressable accessibilityRole={item.pressable ? 'button' : 'text'} accessibilityLabel={label}
        accessibilityHint={item.pressable ? (item.pinnable ? '누르면 열고 길게 누르거나 접근성 동작에서 고정을 바꿔요.' : '누르면 열어요.') : undefined}
        accessibilityState={{ disabled: !item.pressable }} disabled={!item.pressable}
        accessibilityActions={item.pressable && item.pinnable ? [{ name: 'togglePin', label: pinLabel }] : undefined}
        onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'togglePin' && item.pressable && item.pinnable) changePin(); }}
        onPress={item.pressable ? () => openSession(item.id, item.source, item.title) : undefined}
        onLongPress={item.pressable && item.pinnable ? changePin : undefined}
        style={({ pressed }) => [styles.sessionContent, pressed && { backgroundColor: palette.accentTint }]}>
        <View style={styles.rowTop}>
          <Text numberOfLines={1} style={[typography.body, styles.title, { color: palette.ink1 }]}>{item.title}</Text>
          {!!relativeTime(item.lastActive, nowMs) && <Text style={[typography.caption, { color: palette.ink3 }]}>{relativeTime(item.lastActive, nowMs)}</Text>}
        </View>
        {!!(item.preview || item.sourceLabel) && <Text numberOfLines={1} style={[typography.caption, { color: palette.ink2 }]}>{[item.sourceLabel, item.preview].filter(Boolean).join(' · ')}</Text>}
        {(item.pinned || item.badges.length > 0) && <View style={styles.rowTop}>
          {item.pinned && <Badge palette={palette} label="고정" />}
          {item.badges.map(badge => <Badge key={badge} palette={palette} label={badge} />)}
        </View>}
      </Pressable>
      {!item.pressable && item.pinnable && <Pressable accessibilityRole="button" accessibilityLabel={`${item.title} ${pinLabel}`} onPress={changePin}
        style={({ pressed }) => [styles.pinAction, { borderLeftColor: palette.surface2 }, pressed && { backgroundColor: palette.accentTint }]}>
        <Text style={[typography.secondary, { color: palette.accentText }]}>{pinLabel}</Text>
      </Pressable>}
    </View>;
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
        {state?.loading && <Text style={[typography.caption, { color: palette.ink3 }]}>{state.list ? '이력을 업데이트하는 중이에요.' : '불러오는 중이에요.'}</Text>}
        {!!state?.error && <Text accessibilityRole="alert" style={[typography.caption, { color: palette.error }]}>{state.error}</Text>}
        {!!state?.error && <Pressable accessibilityRole="button" onPress={() => void loadRuns(item.jobId)} style={styles.retry}>
          <Text style={[typography.caption, { color: palette.accentText }]}>실행 이력 다시 불러오기</Text>
        </Pressable>}
        {state?.list?.length === 0 && <Text style={[typography.caption, { color: palette.ink3 }]}>실행 이력이 없어요.</Text>}
        {state?.list?.map(runRow)}
      </View>}
    </View>;
  };

  const renderItem = ({ item }: { item: InboxItem }) => {
    if (item.kind === 'session') return sessionRow(item);
    if (item.kind === 'cronJob') return jobRow(item);
    if (item.kind === 'notice') return <Text style={[typography.secondary, { color: palette.ink3 }]}>{item.text}</Text>;
    return <Text accessibilityRole="header" numberOfLines={2} style={[typography.eyebrow, styles.groupTitle, { color: palette.ink2, marginLeft: item.depth * 12 }]}>{item.title}</Text>;
  };

  const empty = list.loaded && !list.loading && !sections.length && !(term && (search.term !== term || search.token !== searchToken || search.loading));

  return <KeyboardAvoidingScreen style={[styles.screen, { backgroundColor: palette.canvas, paddingTop: insets.top }]}>
    <View style={styles.searchRow}>
      <ThemedInput accessibilityLabel="대화 검색" value={query} onChangeText={setQuery} placeholder="대화 검색"
        returnKeyType="search" autoCorrect={false}
        style={[styles.search, { color: palette.ink1, backgroundColor: palette.surface3, borderColor: palette.surface2 }]} />
      {!!query && <Pressable accessibilityRole="button" accessibilityLabel="검색 지우기" onPress={() => setQuery('')} style={styles.clear}>
        <Text style={[typography.secondary, { color: palette.accentText }]}>지우기</Text>
      </Pressable>}
      <Pressable accessibilityRole="button" accessibilityLabel={`정렬: ${inboxSorts.find(option => option.value === sort)?.label}`}
        accessibilityState={{ expanded: sortOpen }} onPress={() => setSortOpen(value => !value)}
        style={[styles.sortButton, { borderColor: palette.surface2, backgroundColor: palette.surface3 }]}>
        <Text style={[typography.caption, { color: palette.accentText }]}>{inboxSorts.find(option => option.value === sort)?.label} ▾</Text>
      </Pressable>
    </View>
    <ScrollView horizontal style={styles.chipScroll} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.chips}>
      {inboxFilters.map(chip => {
        const selected = chip.value === filter;
        return <Pressable key={chip.value} accessibilityRole="button" accessibilityLabel={chip.label}
          accessibilityState={{ selected }} onPress={() => setFilter(chip.value)}
          style={[styles.chip, { backgroundColor: selected ? palette.accentTint : palette.surface3, borderColor: selected ? palette.accent : palette.surface2 }]}>
          <Text style={[typography.secondary, { color: selected ? palette.accentText : palette.ink2 }]}>{selected ? `✓ ${chip.label}` : chip.label}</Text>
        </Pressable>;
      })}
    </ScrollView>
    {sortOpen && <ScrollView horizontal style={styles.chipScroll} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sorts}>
      {inboxSorts.map(option => <Pressable key={option.value} accessibilityRole="button" accessibilityLabel={option.label}
        accessibilityState={{ selected: sort === option.value }} onPress={() => { setSort(option.value); setSortOpen(false); }}
        style={[styles.chip, { backgroundColor: sort === option.value ? palette.accentTint : palette.surface3, borderColor: sort === option.value ? palette.accent : palette.surface2 }]}>
        <Text style={[typography.caption, { color: sort === option.value ? palette.accentText : palette.ink2 }]}>{sort === option.value ? `✓ ${option.label}` : option.label}</Text>
      </Pressable>)}
    </ScrollView>}
    {!!term && <Text style={[typography.caption, styles.banner, { color: palette.ink3 }]}>
      {search.loading && search.term === term && search.token === searchToken ? '서버에서 검색 중이에요. ' : ''}서버 검색 최대 100개 · 방과 토픽은 불러온 목록에서 검색
    </Text>}
    {!!term && search.term === term && search.token === searchToken && !!search.error && <Text accessibilityRole="alert" style={[typography.secondary, styles.banner, { color: palette.error }]}>서버 검색 실패: {search.error}</Text>}
    {!!term && search.term === term && search.token === searchToken && search.failed > 0 && <Text accessibilityRole="alert" style={[typography.secondary, styles.banner, { color: palette.warn }]}>검색 결과 {search.failed}개의 상태를 확인하지 못했어요. 확인된 결과만 보여요.</Text>}
    {!!list.error && <Text accessibilityRole="alert" style={[typography.secondary, styles.banner, { color: palette.error }]}>{list.error}</Text>}
    {!!cron.error && <Text accessibilityRole="alert" style={[typography.secondary, styles.banner, { color: palette.error }]}>{cron.error}</Text>}
    {!!actionError && <Text accessibilityRole="alert" style={[typography.secondary, styles.banner, { color: palette.error }]}>{actionError}</Text>}
    <SectionList
      style={styles.list}
      sections={sections}
      keyExtractor={item => item.key}
      renderItem={renderItem}
      renderSectionHeader={({ section }) => <Text accessibilityRole="header" style={[typography.eyebrow, styles.sectionTitle, { color: palette.ink3, backgroundColor: palette.canvas }]}>{section.title}</Text>}
      stickySectionHeadersEnabled={false}
      keyboardShouldPersistTaps="handled"
      ItemSeparatorComponent={() => <View style={styles.separator} />}
      refreshControl={<RefreshControl refreshing={list.loading} tintColor={palette.accentText}
        onRefresh={() => { setSearchRetry(value => value + 1); void refreshData(); }} />}
      contentContainerStyle={styles.content}
      ListEmptyComponent={empty ? <Text style={[typography.secondary, { color: palette.ink3 }]}>{term ? '검색 결과가 없어요.' : '여기에는 아직 보여 줄 대화가 없어요.'}</Text> : undefined}
      ListFooterComponent={<View style={styles.footer}>
        {list.canLoadMore && <Pressable accessibilityRole="button" accessibilityLabel="더 불러오기" accessibilityState={{ disabled: list.loading }}
          disabled={list.loading} onPress={() => void loadMoreList()}
          style={[styles.more, { backgroundColor: palette.surface3, borderColor: palette.surface2 }, list.loading && styles.disabled]}>
          <Text style={[typography.secondary, { color: palette.accentText }]}>목록 더 불러오기</Text>
        </Pressable>}
        {list.serverCapped && <Text style={[typography.caption, { color: palette.ink3 }]}>서버가 한 번에 줄 수 있는 목록의 끝이에요.</Text>}
      </View>}
    />
  </KeyboardAvoidingScreen>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16, gap: 12 },
  searchRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 12, gap: 8 },
  search: { flex: 1, borderWidth: 1, borderRadius: 8, minHeight: 44, paddingHorizontal: 12, fontSize: 16 },
  clear: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  sortButton: { borderWidth: 1, borderRadius: 8, minHeight: 44, paddingHorizontal: 9, justifyContent: 'center' },
  chipScroll: { flexGrow: 0, flexShrink: 0 },
  chips: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 6 },
  sorts: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 8 },
  chip: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 12, minHeight: 44, justifyContent: 'center' },
  banner: { paddingHorizontal: 16, paddingBottom: 8 },
  content: { paddingHorizontal: 16, paddingBottom: 32 },
  list: { flex: 1 },
  sectionTitle: { paddingTop: 12, paddingBottom: 6 },
  groupTitle: { paddingTop: 6, paddingBottom: 2 },
  separator: { height: 4 },
  row: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, gap: 2, minHeight: 44 },
  sessionRow: { borderWidth: 1, borderRadius: 8, flexDirection: 'row', alignItems: 'center', minHeight: 44 },
  sessionContent: { flex: 1, minWidth: 0, minHeight: 44, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, gap: 2 },
  pinAction: { minWidth: 44, minHeight: 44, paddingHorizontal: 10, borderLeftWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  rowTop: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  title: { flex: 1, minWidth: 0 },
  badge: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 6 },
  runs: { paddingLeft: 12, paddingTop: 8, gap: 8 },
  retry: { minHeight: 44, justifyContent: 'center' },
  run: { borderWidth: 1, borderRadius: 8, minHeight: 44, paddingHorizontal: 10, paddingVertical: 8, gap: 2 },
  footer: { paddingTop: 16, gap: 8, alignItems: 'center' },
  more: { borderWidth: 1, borderRadius: 8, paddingVertical: 12, paddingHorizontal: 16, alignItems: 'center' },
  disabled: { opacity: 0.5 },
});
