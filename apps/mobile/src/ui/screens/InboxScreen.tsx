import { useNavigation, useRoute, type NavigationProp, type RouteProp } from '@react-navigation/native';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { appRuntime } from '../../core/app-runtime';
import { Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, Text, View, type SectionListInstance, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { CronRunRow } from '../../core/sessions/cron';
import { parseSessionSearch, selectInboxSearch, sessionSearchPath, verifySearchHits } from '../../core/sessions/session-search';
import { useHermes } from '../hermes-provider';
import { ChevronIcon, CloseIcon, InboxIcon, SearchIcon } from '../components/Icons';
import { KeyboardAvoidingScreen } from '../components/KeyboardAvoidingScreen';
import { AppButton, EmptyState, FilterChip, IconButton, NoticeBanner, SectionHeading, StatusBadge } from '../components/Primitives';
import { ThemedInput } from '../components/ThemedInput';
import { toUserMessage } from '../error-message';
import { sessionArea } from '../../../../../src/shared/session-groups';
import { buildInbox, inboxFilters, inboxSorts, relativeTime, type CronJobItem, type InboxFilter, type InboxItem, type InboxSort, type SessionItem } from '../inbox-model';
import type { SessionListItem } from '../../../../../src/shared/session-list';
import type { RootStackParamList, TabParamList } from '../navigation';
import { cardShadow, quietSurface, radii, spacing, typography, type Palette } from '../theme';
import { useAppTheme } from '../theme-context';
import { useKeyboardVisible } from '../use-keyboard-visible';

function Meta({ palette, parts }: { palette: Palette; parts: (string | undefined)[] }) {
  const text = parts.filter(Boolean).join(' · ');
  return text ? <Text style={[typography.caption, typography.tabularNums, { color: palette.ink3 }]}>{text}</Text> : null;
}

export function InboxScreen() {
  const { palette, theme } = useAppTheme();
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
  const [searchFocused, setSearchFocused] = useState(false);
  const keyboardVisible = useKeyboardVisible();
  const listRef = useRef<SectionListInstance>(null);
  // 목록 끝에서 더 불러오다 실패하면 화면 밖의 머리말 대신 버튼 옆에 알린다. 요청이 끝난 뒤에 켜므로 성공하면 남지 않는다.
  const [askedMore, setAskedMore] = useState(false);
  const moreScope = useRef<object>({});
  useEffect(() => { moreScope.current = {}; setAskedMore(false); }, [filter, scope, profile, snap.auth.authenticated]);
  useEffect(() => { if (askedMore && !list.error) setAskedMore(false); }, [askedMore, list.error]);
  const loadMore = () => {
    const mine = moreScope.current;
    void loadMoreList().finally(() => { if (mine === moreScope.current) setAskedMore(true); });
  };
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
  // 정렬 칩과 안내는 목록 머리말에 있다. 스크롤한 상태에서 열거나 생겨도 보이도록 맨 위로 옮긴다.
  const scrollToTop = useCallback(() => listRef.current?.getScrollResponder()?.scrollTo({ y: 0, animated: false }), []);
  const shown = useRef({ sortOpen, searching: !!term, actionError });
  useEffect(() => {
    const previous = shown.current;
    shown.current = { sortOpen, searching: !!term, actionError };
    if ((sortOpen && !previous.sortOpen) || (!!term && !previous.searching) || (!!actionError && actionError !== previous.actionError)) scrollToTop();
  }, [sortOpen, term, actionError, scrollToTop]);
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
    return <EmptyState topInset={insets.top} icon={color => <InboxIcon size={28} color={color} />} message="서버에 연결하면 대화가 여기에 모여요."
      actionLabel="설정 열기" onAction={() => navigation.navigate('Settings')} />;
  }

  // 들여쓴 행은 왼쪽 가이드 선으로 상위 그룹에 속함을 보인다.
  const indent = (depth: number): ViewStyle | undefined => depth > 0
    ? { marginLeft: depth * 12 - 9, paddingLeft: 8, borderLeftWidth: 1, borderLeftColor: palette.hairlineStrong } : undefined;

  const sessionRow = (item: SessionItem) => {
    const label = [item.title, item.preview, item.sourceLabel, relativeTime(item.lastActive, nowMs), item.pinned ? '고정됨' : '', ...item.badges].filter(Boolean).join(', ');
    const pinLabel = item.pinned ? '고정 해제' : '고정';
    const changePin = () => void togglePin({ id: item.id, source: item.source, title: item.title, preview: item.preview }, !item.pinned);
    return <View style={indent(item.depth)}>
      <View style={[styles.sessionRow, cardShadow(theme), { backgroundColor: palette.surface3, borderColor: palette.hairline }]}>
        <Pressable accessibilityRole={item.pressable ? 'button' : 'text'} accessibilityLabel={label}
          accessibilityHint={item.pressable ? (item.pinnable ? '누르면 열고 길게 누르거나 접근성 동작에서 고정을 바꿔요.' : '누르면 열어요.') : undefined}
          accessibilityState={{ disabled: !item.pressable }} disabled={!item.pressable}
          accessibilityActions={item.pressable && item.pinnable ? [{ name: 'togglePin', label: pinLabel }] : undefined}
          onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'togglePin' && item.pressable && item.pinnable) changePin(); }}
          onPress={item.pressable ? () => openSession(item.id, item.source, item.title) : undefined}
          onLongPress={item.pressable && item.pinnable ? changePin : undefined}
          style={({ pressed }) => [styles.sessionContent, pressed && { backgroundColor: palette.accentTint }]}>
          <View style={styles.rowTop}>
            <Text numberOfLines={1} style={[typography.bodyStrong, styles.title, { color: palette.ink1 }]}>{item.title}</Text>
            {!!relativeTime(item.lastActive, nowMs) && <Text style={[typography.caption, typography.tabularNums, { color: palette.ink3 }]}>{relativeTime(item.lastActive, nowMs)}</Text>}
          </View>
          {!!(item.preview || item.sourceLabel) && <Text numberOfLines={1} style={[typography.secondary, { color: palette.ink2 }]}>{[item.sourceLabel, item.preview].filter(Boolean).join(' · ')}</Text>}
          {(item.pinned || item.badges.length > 0) && <View style={[styles.rowTop, styles.badges]}>
            {item.pinned && <StatusBadge label="고정" />}
            {item.badges.map(badge => <StatusBadge key={badge} label={badge} />)}
          </View>}
        </Pressable>
        {!item.pressable && item.pinnable && <Pressable accessibilityRole="button" accessibilityLabel={`${item.title} ${pinLabel}`} onPress={changePin}
          style={({ pressed }) => [styles.pinAction, { borderLeftColor: palette.hairline }, pressed && { backgroundColor: palette.accentTint }]}>
          <Text style={[typography.secondaryStrong, { color: palette.ink2 }]}>{pinLabel}</Text>
        </Pressable>}
      </View>
    </View>;
  };

  const runRow = (run: CronRunRow) => <Pressable
    key={run.id}
    accessibilityRole={run.output ? 'text' : 'button'}
    accessibilityLabel={run.title ?? run.preview ?? '실행'}
    disabled={run.output}
    onPress={run.output ? undefined : () => openSession(run.id, 'cron')}
    style={({ pressed }) => [styles.run, { backgroundColor: pressed ? palette.accentTint : palette.surface1, borderColor: palette.hairline }]}>
    <Text numberOfLines={run.output ? 3 : 1} style={[typography.secondaryStrong, { color: palette.ink1 }]}>{run.title ?? run.preview ?? '실행'}</Text>
    {!!run.title && !!run.preview && <Text numberOfLines={run.output ? 3 : 1} style={[typography.caption, { color: palette.ink2 }]}>{run.preview}</Text>}
    <Meta palette={palette} parts={[run.output ? '출력 미리보기' : run.readOnly ? '읽기만 가능' : undefined, relativeTime(run.startedAtMs, nowMs)]} />
  </Pressable>;

  const jobRow = (item: CronJobItem) => {
    const isOpen = expanded.has(item.jobId);
    const state = cron.runs[item.jobId];
    return <View>
      <Pressable accessibilityRole="button" accessibilityLabel={`${item.title} 실행 이력`}
        accessibilityState={{ expanded: isOpen }} onPress={() => toggleJob(item.jobId)}
        style={({ pressed }) => [styles.jobRow, cardShadow(theme), { backgroundColor: pressed ? palette.accentTint : palette.surface3, borderColor: palette.hairline }]}>
        <View style={styles.jobContent}>
          <View style={styles.rowTop}>
            <Text numberOfLines={1} style={[typography.bodyStrong, styles.title, { color: palette.ink1 }]}>{item.title}</Text>
            {item.badges.map(badge => <StatusBadge key={badge} label={badge} />)}
          </View>
          <Meta palette={palette} parts={[item.schedule, item.lastRunAt ? `마지막 실행 ${item.lastRunAt}` : undefined]} />
          {!!item.deliver && <Text style={[typography.caption, { color: palette.ink3 }]}>배달: {item.deliver}</Text>}
          {!!item.failureDeliver && <Text style={[typography.caption, { color: palette.ink3 }]}>실패 배달: {item.failureDeliver}</Text>}
        </View>
        <ChevronIcon direction={isOpen ? 'up' : 'down'} color={palette.ink3} />
      </Pressable>
      {isOpen && <View style={[styles.runs, { borderLeftColor: palette.hairlineStrong }]}>
        {state?.loading && <Text style={[typography.caption, { color: palette.ink3 }]}>{state.list ? '이력을 업데이트하는 중이에요.' : '불러오는 중이에요.'}</Text>}
        {!!state?.error && <NoticeBanner tone="error" alert message={state.error} action={{ label: '실행 이력 다시 불러오기', onPress: () => void loadRuns(item.jobId) }} />}
        {state?.list?.length === 0 && <Text style={[typography.caption, { color: palette.ink3 }]}>실행 이력이 없어요.</Text>}
        {state?.list?.map(runRow)}
      </View>}
    </View>;
  };

  const renderItem = ({ item }: { item: InboxItem }) => {
    if (item.kind === 'session') return sessionRow(item);
    if (item.kind === 'cronJob') return jobRow(item);
    if (item.kind === 'notice') return <NoticeBanner message={item.text} />;
    return <Text accessibilityRole="header" numberOfLines={2} style={[typography.sectionHeading, styles.groupTitle, { color: palette.ink2, marginLeft: item.depth * 12 }]}>{item.title}</Text>;
  };

  const empty = list.loaded && !list.loading && !sections.length && !(term && (search.term !== term || search.token !== searchToken || search.loading));
  const currentSearch = !!term && search.term === term && search.token === searchToken;
  const sortLabel = inboxSorts.find(option => option.value === sort)?.label;

  const headerListError = !!list.error && !askedMore;
  // 키보드가 올라온 좁은 화면에서 목록이 사라지지 않도록 검색 행만 고정하고 나머지는 함께 스크롤한다.
  const listHeader = <View>
    <ScrollView horizontal style={styles.chipScroll} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.chips}>
      {inboxFilters.map(chip => <FilterChip key={chip.value} label={chip.label} selected={chip.value === filter} onPress={() => setFilter(chip.value)} />)}
    </ScrollView>
    {sortOpen && <ScrollView horizontal style={styles.chipScroll} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sorts}>
      {inboxSorts.map(option => <FilterChip key={option.value} label={option.label} selected={sort === option.value}
        onPress={() => { setSort(option.value); setSortOpen(false); }} />)}
    </ScrollView>}
    {(!!term || headerListError || !!cron.error || !!actionError) && <View style={styles.banners}>
      {!!term && <Text style={[typography.caption, typography.tabularNums, { color: palette.ink3 }]}>
        {search.loading && currentSearch ? '서버에서 검색 중이에요. ' : ''}서버 검색 최대 100개 · 방과 토픽은 불러온 목록에서 검색
      </Text>}
      {currentSearch && !!search.error && <NoticeBanner tone="error" alert message={`서버 검색 실패: ${search.error}`} />}
      {currentSearch && search.failed > 0 && <NoticeBanner tone="warn" alert message={`검색 결과 ${search.failed}개의 상태를 확인하지 못했어요. 확인된 결과만 보여요.`} />}
      {headerListError && <NoticeBanner tone="error" alert message={list.error} />}
      {!!cron.error && <NoticeBanner tone="error" alert message={cron.error} />}
      {!!actionError && <NoticeBanner tone="error" alert message={actionError} />}
    </View>}
  </View>;

  return <KeyboardAvoidingScreen style={[styles.screen, { backgroundColor: palette.canvas, paddingTop: insets.top }]}>
    {!keyboardVisible && <Text accessibilityRole="header" style={[typography.title, styles.screenTitle, { color: palette.ink1 }]}>대화함</Text>}
    <View style={styles.searchRow}>
      <View style={[styles.searchBox, { backgroundColor: palette.surface1, borderColor: searchFocused ? palette.accent : palette.hairline }]}>
        <SearchIcon size={18} color={palette.ink3} />
        <ThemedInput bare accessibilityLabel="대화 검색" value={query} onChangeText={setQuery} placeholder="대화 검색"
          returnKeyType="search" autoCorrect={false} onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)} style={styles.search} />
        {!!query && <IconButton accessibilityLabel="검색 지우기" onPress={() => setQuery('')} icon={color => <CloseIcon size={16} color={color} />} />}
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={`정렬: ${sortLabel}`}
        accessibilityState={{ expanded: sortOpen }} onPress={() => setSortOpen(value => !value)}
        style={({ pressed }) => [styles.sortButton, { borderColor: palette.hairline, backgroundColor: pressed ? palette.accentTint : quietSurface(theme, true) }]}>
        <Text style={[typography.captionStrong, { color: palette.ink1 }]}>{sortLabel}</Text>
        <ChevronIcon direction={sortOpen ? 'up' : 'down'} size={14} color={palette.ink2} />
      </Pressable>
    </View>
    <SectionList
      ref={listRef}
      style={styles.list}
      ListHeaderComponent={listHeader}
      sections={sections}
      keyExtractor={item => item.key}
      renderItem={renderItem}
      renderSectionHeader={({ section }) => <SectionHeading style={[styles.sectionTitle, { backgroundColor: palette.canvas }]}>{section.title}</SectionHeading>}
      stickySectionHeadersEnabled={false}
      keyboardShouldPersistTaps="handled"
      ItemSeparatorComponent={() => <View style={styles.separator} />}
      refreshControl={<RefreshControl refreshing={list.loading} tintColor={palette.accentText}
        onRefresh={() => { setAskedMore(false); setSearchRetry(value => value + 1); void refreshData(); }} />}
      contentContainerStyle={styles.content}
      ListEmptyComponent={empty ? <Text style={[typography.secondary, styles.emptyList, { color: palette.ink3 }]}>{term ? '검색 결과가 없어요.' : '여기에는 아직 보여 줄 대화가 없어요.'}</Text> : undefined}
      ListFooterComponent={<View style={styles.footer}>
        {askedMore && !!list.error && <NoticeBanner tone="error" alert message={list.error} />}
        {list.canLoadMore && <AppButton label="목록 더 불러오기" accessibilityLabel="더 불러오기" raised disabled={list.loading} onPress={loadMore} />}
        {list.serverCapped && <Text style={[typography.caption, { color: palette.ink3 }]}>서버가 한 번에 줄 수 있는 목록의 끝이에요.</Text>}
      </View>}
    />
  </KeyboardAvoidingScreen>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  screenTitle: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  searchRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.sm },
  searchBox: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', minHeight: 46, borderWidth: 1, borderRadius: radii.sm, paddingLeft: spacing.md },
  search: { flex: 1, minWidth: 0, paddingHorizontal: spacing.sm },
  sortButton: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, borderWidth: 1, borderRadius: radii.sm, minHeight: 46, paddingHorizontal: 10 },
  // 칩 줄은 목록의 좌우 여백을 넘어 화면 끝까지 스크롤된다.
  chipScroll: { flexGrow: 0, flexShrink: 0, marginHorizontal: -spacing.lg },
  chips: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: 2, paddingBottom: 10 },
  sorts: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingBottom: 10 },
  banners: { gap: spacing.sm, paddingBottom: spacing.sm },
  content: { paddingHorizontal: spacing.lg, paddingBottom: 32 },
  list: { flex: 1 },
  sectionTitle: { paddingTop: spacing.md, paddingBottom: spacing.sm },
  groupTitle: { paddingTop: 6 },
  separator: { height: spacing.sm },
  sessionRow: { borderWidth: 1, borderRadius: radii.md, flexDirection: 'row', alignItems: 'center', minHeight: 44 },
  sessionContent: { flex: 1, minWidth: 0, minHeight: 44, borderRadius: radii.md - 1, paddingHorizontal: 14, paddingVertical: 10, gap: 2 },
  pinAction: { minWidth: 44, minHeight: 44, paddingHorizontal: spacing.md, borderLeftWidth: 1, alignItems: 'center', justifyContent: 'center' },
  rowTop: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  badges: { paddingTop: spacing.xs },
  title: { flex: 1, minWidth: 0 },
  jobRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderWidth: 1, borderRadius: radii.md, minHeight: 44, paddingHorizontal: 14, paddingVertical: 10 },
  jobContent: { flex: 1, minWidth: 0, gap: 2 },
  runs: { marginLeft: 6, marginTop: spacing.sm, paddingLeft: 10, borderLeftWidth: 1, gap: spacing.sm },
  run: { borderWidth: 1, borderRadius: radii.sm, minHeight: 44, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, gap: 2 },
  emptyList: { textAlign: 'center', paddingVertical: spacing.xxl },
  footer: { paddingTop: spacing.lg, gap: spacing.sm, alignItems: 'center' },
});
