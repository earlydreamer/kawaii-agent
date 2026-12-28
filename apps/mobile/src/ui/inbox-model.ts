/**
 * 대화함·홈 카드·대화 화면이 쓰는 순수 모델. 화면은 이 결과를 그대로 그린다.
 * 분류는 데스크톱과 같은 `session-groups`를 쓰고, 서버가 준 값만 보인다(읽음 수치나 진행률은 만들지 않는다).
 */
import { isSyntheticCronOutput } from '../../../../src/shared/cron-run';
import { extractImageRefs } from '../../../../src/shared/image-references';
import { sessionFileLinks, type SessionFileLink } from '../../../../src/shared/session-file-links';
import { groupTelegramSessions, sessionArea, sessionSourceLabel, sortByActivity, splitSessionsByArea } from '../../../../src/shared/session-groups';
import type { SessionListItem } from '../../../../src/shared/session-list';
import type { CronJobRow } from '../core/sessions/cron';
import type { SessionPin } from '../core/sessions/pins';
import type { RequestView } from '../core/sessions/session-registry';
import { approvalCopy } from '../core/requests/approval-target';
import type { SessionSnapshot } from '../core/sessions/session-state';

export type InboxFilter = 'all' | 'conversation' | 'telegram' | 'messaging' | 'api' | 'cron' | 'other';
export type InboxSort = 'recent' | 'oldest' | 'title';

export const inboxFilters: { value: InboxFilter; label: string }[] = [
  { value: 'all', label: '전체' },
  { value: 'conversation', label: '내 대화' },
  { value: 'telegram', label: 'Telegram' },
  { value: 'cron', label: '자동' },
  { value: 'messaging', label: '그 외 메신저' },
  { value: 'api', label: 'API' },
  { value: 'other', label: '기타' },
];

export const inboxSorts: { value: InboxSort; label: string }[] = [
  { value: 'recent', label: '최근 활동순' },
  { value: 'oldest', label: '오래된 활동순' },
  { value: 'title', label: '이름순' },
];

export const CRON_PROFILE_NOTICE = '현재 프로필을 확인하지 못했어요. 다시 확인하거나 설정에서 프로필을 직접 입력해주세요.';
const UNTITLED = '제목 없는 대화';
const UNKNOWN_SESSION = '알 수 없는 세션';

interface ItemBase { key: string; depth: number }
export interface SessionItem extends ItemBase {
  kind: 'session';
  id: string;
  title: string;
  preview?: string;
  source?: string;
  sourceLabel?: string;
  lastActive?: number;
  badges: string[];
  pinned: boolean;
  missing: boolean;
  cron: boolean;
  /** false면 눌러도 열지 않는다(backing session이 없는 cron_output, 찾을 수 없는 고정). */
  pressable: boolean;
  /** false면 길게 눌러도 고정을 바꾸지 않는다(cron_output은 고정할 수 없다). */
  pinnable: boolean;
}
export interface HeaderItem extends ItemBase { kind: 'header'; title: string }
export interface CronJobItem extends ItemBase {
  kind: 'cronJob';
  jobId: string;
  title: string;
  schedule?: string;
  lastRunAt?: string;
  badges: string[];
  deliver?: string;
  failureDeliver?: string;
}
export interface NoticeItem extends ItemBase { kind: 'notice'; text: string }
export type InboxItem = SessionItem | HeaderItem | CronJobItem | NoticeItem;
export interface InboxSection { key: string; title: string; data: InboxItem[] }

export interface InboxOptions {
  profile: string;
  sort?: InboxSort;
  /** 검색 결과에서는 잡에 이미 매핑된 실행도 별도 결과 행으로 보인다. */
  showMatchedRuns?: boolean;
  watchId?: string;
  /** 잡 아래에서 이미 읽은 실행 id. 이 행은 최근 실행 세션에서 뺀다. */
  loadedRunIds?: Set<string>;
  /** 대기 중인 허용·질문 요청. storedId가 맞는 stale 아닌 요청만 행 배지로 쓴다. */
  requests?: RequestView[];
}

type BadgeLookup = (id: string) => string[];

/** registry가 추적하는 세션의 상태를 배지로 옮긴다. 허용 대기는 실행 중보다 앞에 둔다. */
function registryBadges(snapshot: SessionSnapshot | undefined, waiting: boolean): string[] {
  const badges: string[] = [];
  if (waiting) badges.push('허용 대기');
  if (!snapshot) return badges;
  if (snapshot.running) badges.push('실행 중');
  if (snapshot.failed) badges.push('실패');
  if (snapshot.uncertain) badges.push('전송 확인 필요');
  return badges;
}

const STEER_OPEN = '[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered once at this position; not tool output and not a new delivery when replayed from conversation history]';
const STEER_CLOSE = '[/OUT-OF-BAND USER MESSAGE]';

/** 서버가 잘라 보낸 preview에서는 프레임만 남을 수 있다. 확인된 본문만 표시한다. */
export function displayPreview(value?: string | null): string {
  const text = value?.trim() ?? '';
  if (!text.startsWith('[OUT-OF-BAND USER MESSAGE')) return text;
  if (!text.startsWith(STEER_OPEN)) return '';
  const body = text.slice(STEER_OPEN.length).trimStart();
  const end = body.indexOf(STEER_CLOSE);
  return (end < 0 ? body : body.slice(0, end)).trim();
}

const titleOf = (item: SessionListItem): string => displayPreview(item.title) || displayPreview(item.preview) || UNTITLED;

/**
 * 요청 카드·활동 항목·도킹 카드가 쓰는 세션 이름. 세션을 알면(storedId 있음) 제목이 없어도 대화함과 같은 `제목 없는 대화`이고,
 * 세션을 모를 때만 `알 수 없는 세션`이다. 열 때 넘긴 자리표시 제목은 제목이 아니므로, 목록이 나중에 준 제목·미리보기가 있으면 그것을 쓴다.
 */
export function sessionDisplayName(storedId: string | undefined, title: string | null | undefined, list: readonly SessionListItem[] = []): string {
  const own = displayPreview(title);
  if (own && own !== UNTITLED) return own;
  if (!storedId) return UNKNOWN_SESSION;
  const listed = list.find(item => item.id === storedId);
  return displayPreview(listed?.title) || displayPreview(listed?.preview) || UNTITLED;
}

function listedRow(item: SessionListItem, pinned: boolean, badgesFor: BadgeLookup, depth: number): SessionItem {
  const output = isSyntheticCronOutput(item.id, item.source);
  const title = displayPreview(item.title);
  const preview = displayPreview(item.preview);
  return {
    kind: 'session', key: `session:${item.id}`, depth,
    id: item.id,
    title: titleOf(item),
    ...(title && preview ? { preview } : {}),
    ...(item.source ? { source: item.source } : {}),
    ...(sessionSourceLabel(item.source) ? { sourceLabel: sessionSourceLabel(item.source) } : {}),
    ...((item.lastActive ?? item.startedAt) !== undefined ? { lastActive: item.lastActive ?? item.startedAt } : {}),
    badges: badgesFor(item.id),
    pinned, missing: false, cron: item.source === 'cron',
    pressable: !output, pinnable: !output,
  };
}

function unlistedPinRow(pin: SessionPin, badgesFor: BadgeLookup): SessionItem {
  const output = isSyntheticCronOutput(pin.id, pin.source);
  const badges = [...badgesFor(pin.id)];
  if (pin.missing) badges.push('찾을 수 없음');
  return {
    kind: 'session', key: `pin:${pin.id}`, depth: 0,
    id: pin.id,
    title: displayPreview(pin.title) || displayPreview(pin.preview) || UNTITLED,
    ...(displayPreview(pin.title) && displayPreview(pin.preview) ? { preview: displayPreview(pin.preview) } : {}),
    ...(pin.source ? { source: pin.source, sourceLabel: sessionSourceLabel(pin.source) } : {}),
    badges, pinned: true, missing: !!pin.missing, cron: pin.source === 'cron',
    pressable: !pin.missing && !output, pinnable: !output,
  };
}

function compareText(a: string, b: string): number { return a.localeCompare(b, 'ko'); }

function compareTime(a: number | undefined, b: number | undefined, sort: InboxSort): number {
  if (a === undefined) return b === undefined ? 0 : 1;
  if (b === undefined) return -1;
  return sort === 'oldest' ? a - b : b - a;
}

function compareSessions(sort: InboxSort) {
  return (a: SessionListItem, b: SessionListItem) => sort === 'title'
    ? compareText(titleOf(a), titleOf(b)) || compareText(a.id, b.id)
    : compareTime(a.lastActive ?? a.startedAt, b.lastActive ?? b.startedAt, sort) || compareText(a.id, b.id);
}

/** 고정 행은 선택한 정렬에서도 앞에 둔다. */
function rowsWithPinsFirst(list: SessionListItem[], pinnedIds: Set<string>, badgesFor: BadgeLookup, sort: InboxSort): SessionItem[] {
  const sorted = [...list].sort(compareSessions(sort));
  const pinned = sorted.filter(item => pinnedIds.has(item.id));
  const rest = sorted.filter(item => !pinnedIds.has(item.id));
  return [...pinned, ...rest].map(item => listedRow(item, pinnedIds.has(item.id), badgesFor, 0));
}

function telegramItems(list: SessionListItem[], pinnedIds: Set<string>, badgesFor: BadgeLookup, sort: InboxSort): InboxItem[] {
  const pinned = [...list].filter(item => pinnedIds.has(item.id)).sort(compareSessions(sort)).map(item => {
    const row = listedRow(item, true, badgesFor, 0);
    const origin = item.origin;
    row.sourceLabel = [row.sourceLabel, origin?.transportProfile, origin?.chatName ?? origin?.chatId,
      origin?.chatTopic, origin?.threadId ? `토픽 ${origin.threadId}` : undefined].filter(Boolean).join(' · ');
    return row;
  });
  const items: InboxItem[] = [...pinned];
  const groups = groupTelegramSessions(list.filter(item => !pinnedIds.has(item.id)));
  const compareGroup = (a: { label: string; at?: number }, b: { label: string; at?: number }) => sort === 'title'
    ? compareText(a.label, b.label) : compareTime(a.at, b.at, sort) || compareText(a.label, b.label);
  groups.sort((a, b) => compareGroup({ label: a.transportProfile ?? '', at: a.lastActive }, { label: b.transportProfile ?? '', at: b.lastActive }));
  for (const bot of groups) {
    const botKey = bot.transportProfile ?? '';
    const roomName = (room: typeof bot.rooms[number]) => room.threads.flatMap(thread => thread.sessions)
      .find(item => item.origin?.chatName?.trim())?.origin?.chatName?.trim() || room.label || '방 미확인';
    const names = new Map<string, Set<string>>();
    for (const room of bot.rooms) {
      const name = roomName(room);
      const ids = names.get(name) ?? new Set<string>();
      ids.add(room.chatId ?? '');
      names.set(name, ids);
    }
    bot.rooms.sort((a, b) => compareGroup({ label: a.label, at: a.lastActive }, { label: b.label, at: b.lastActive }));
    for (const room of bot.rooms) {
      const roomKey = `${botKey}/${room.chatId ?? ''}`;
      const name = roomName(room);
      const roomLabel = (names.get(name)?.size ?? 0) > 1 ? `${name} (${room.chatId ? `방 ${room.chatId}` : '방 정보 없음'})` : name;
      room.threads.sort((a, b) => compareGroup(
        { label: a.label ?? a.key, at: a.sessions.reduce<number | undefined>((latest, item) => Math.max(latest ?? 0, item.lastActive ?? item.startedAt ?? 0) || undefined, undefined) },
        { label: b.label ?? b.key, at: b.sessions.reduce<number | undefined>((latest, item) => Math.max(latest ?? 0, item.lastActive ?? item.startedAt ?? 0) || undefined, undefined) },
      ));
      for (const thread of room.threads) {
        const topic = thread.label?.trim() || thread.sessions.find(item => item.origin?.chatTopic?.trim())?.origin?.chatTopic?.trim();
        const topicId = thread.threadId ? `토픽 ${thread.threadId}`
          : thread.sessions.some(item => item.origin?.chatId) ? '토픽 없음' : '토픽 정보 없음';
        items.push({
          kind: 'header', key: `tg-thread:${roomKey}/${thread.key}`, depth: 0,
          title: [bot.transportProfile, roomLabel, topicId, topic].filter(Boolean).join(' · '),
        });
        for (const item of thread.sessions.sort(compareSessions(sort))) items.push(listedRow(item, false, badgesFor, 0));
      }
    }
  }
  return items;
}

/**
 * 대화함 섹션을 만든다. 칩이 정하는 영역만 남기고 비어 있는 섹션은 만들지 않는다.
 * cronJobs가 null이면 아직 읽지 못했거나(프로필 있음) 읽을 수 없는(프로필 없음) 상태다.
 */
export function buildInbox(
  sessions: SessionListItem[],
  cronJobs: CronJobRow[] | null,
  pins: SessionPin[],
  registry: Record<string, SessionSnapshot>,
  filter: InboxFilter,
  options: InboxOptions,
): InboxSection[] {
  const pinnedIds = new Set(pins.map(pin => pin.id));
  const sort = options.sort ?? 'recent';
  // storedId가 없는 요청은 행과 맞출 수 없으므로 무대에만 쓰고 배지에서는 뺀다.
  const waitingIds = new Set((options.requests ?? []).flatMap(request => !request.stale && request.storedId ? [request.storedId] : []));
  const badgesFor: BadgeLookup = id => [...(id === options.watchId ? ['워치'] : []), ...registryBadges(registry[id], waitingIds.has(id))];
  if (options.watchId && !sessions.some(item => item.id === options.watchId)) {
    sessions = [...sessions, { id: options.watchId, source: 'gui', title: '워치 대화' }];
  }
  const listedIds = new Set(sessions.map(item => item.id));
  const areas = splitSessionsByArea(sessions);
  // 범위가 확인된 워치 대화가 기타 출처로 돌아와도 원본 행을 내 대화에 둔다.
  if (options.watchId) {
    const watchRows = areas.other.filter(item => item.id === options.watchId);
    areas.other = areas.other.filter(item => item.id !== options.watchId);
    areas.conversations.push(...watchRows);
  }
  const show = (area: InboxFilter) => filter === 'all' || filter === area;
  const out: InboxSection[] = [];

  // 목록 밖 고정: 서버 목록에 없어 분류할 source가 없으므로 따로 둔다. cron 고정만 자동 칩에, 나머지는 내 대화 칩에 보인다.
  const orphanPins = pins
    .filter(pin => !listedIds.has(pin.id))
    .filter(pin => filter === 'all' || (pin.source ? sessionArea({ source: pin.source }) : 'conversation') === filter);
  if (orphanPins.length) {
    out.push({ key: 'pins', title: '고정 (목록 밖)', data: orphanPins.map(pin => unlistedPinRow(pin, badgesFor)) });
  }

  if (show('conversation') && areas.conversations.length) {
    out.push({ key: 'conversation', title: '내 대화', data: rowsWithPinsFirst(areas.conversations, pinnedIds, badgesFor, sort) });
  }
  if (show('telegram') && areas.telegram.length) {
    out.push({ key: 'telegram', title: 'Telegram', data: telegramItems(areas.telegram, pinnedIds, badgesFor, sort) });
  }
  if (show('messaging') && areas.messaging.length) out.push({ key: 'messaging', title: '그 외 메신저', data: rowsWithPinsFirst(areas.messaging, pinnedIds, badgesFor, sort) });
  if (show('api') && areas.api.length) out.push({ key: 'api', title: 'API 요청', data: rowsWithPinsFirst(areas.api, pinnedIds, badgesFor, sort) });
  if (show('cron')) {
    const jobItems: InboxItem[] = cronJobs
      ? [...cronJobs].sort((a, b) => sort === 'title' ? compareText(a.name, b.name) : compareTime(
        a.lastRunAt && !Number.isNaN(Date.parse(a.lastRunAt)) ? Date.parse(a.lastRunAt) : undefined,
        b.lastRunAt && !Number.isNaN(Date.parse(b.lastRunAt)) ? Date.parse(b.lastRunAt) : undefined, sort,
      ) || compareText(a.name, b.name)).map(entry => ({
        kind: 'cronJob', key: `job:${entry.id}`, depth: 0, jobId: entry.id, title: entry.name,
        ...(entry.scheduleDisplay ? { schedule: entry.scheduleDisplay } : {}),
        ...(entry.lastRunAt ? { lastRunAt: entry.lastRunAt } : {}),
        ...(entry.deliver ? { deliver: entry.deliver } : {}),
        ...(entry.failureDeliver ? { failureDeliver: entry.failureDeliver } : {}),
        badges: [...(entry.running ? ['실행 중'] : []), ...(entry.enabled ? [] : ['꺼짐'])],
      }))
      : !options.profile ? [{ kind: 'notice', key: 'cron-profile', depth: 0, text: CRON_PROFILE_NOTICE }] : [];
    if (jobItems.length) out.push({ key: 'cron-jobs', title: '자동 실행', data: jobItems });

    const loaded = options.loadedRunIds ?? new Set<string>();
    // 고정한 실행은 잡에 묶여 있어도 눈에 띄게 이 섹션 맨 위에 둔다.
    const unmapped = areas.cron.filter(item => {
      if (pinnedIds.has(item.id) || options.showMatchedRuns) return true;
      return !loaded.has(item.id);
    });
    if (unmapped.length) out.push({ key: 'cron-runs', title: '최근 실행 세션', data: rowsWithPinsFirst(unmapped, pinnedIds, badgesFor, sort) });
  }
  if (show('other') && areas.other.length) {
    out.push({ key: 'other', title: '기타', data: rowsWithPinsFirst(areas.other, pinnedIds, badgesFor, sort) });
  }
  return out;
}

export interface HomeCard {
  kind: 'conversation' | 'cron' | 'telegram' | 'request';
  heading: string;
  id: string;
  title: string;
  preview?: string;
  source?: string;
  lastActive?: number;
  /** kind가 request일 때 그 허용·질문 요청의 wire id. 활동 탭으로 보낼 때 쓴다. */
  wireId?: string;
}

/** 허용 대기 카드: 부제는 승인이면 명령(폴더·사이트는 대상), 질문이면 첫 질문의 앞 80자다. storedId가 없으면 id는 빈 문자열이다. */
function requestCard(request: RequestView, list: readonly SessionListItem[]): HomeCard {
  const text = request.kind === 'approval'
    ? (request.target ? approvalCopy(request.target).detail
      : (request.approvalKind === 'schedule' || request.approvalKind === 'schedule_edit')
        ? (request.description || approvalCopy(undefined, request.approvalKind).pending)
        : request.command || approvalCopy().pending)
    : request.questions[0]?.question || '질문에 답해주세요';
  return {
    kind: 'request', heading: '허용 대기', id: request.storedId ?? '', wireId: request.wireId,
    title: sessionDisplayName(request.storedId, request.title, list),
    preview: text.slice(0, 80),
  };
}

function toCard(kind: HomeCard['kind'], heading: string, item: SessionListItem | undefined): HomeCard[] {
  if (!item || isSyntheticCronOutput(item.id, item.source)) return [];
  const title = displayPreview(item.title);
  const preview = displayPreview(item.preview);
  return [{
    kind, heading, id: item.id,
    title: titleOf(item),
    ...(title && preview ? { preview } : {}),
    ...(item.source ? { source: item.source } : {}),
    ...((item.lastActive ?? item.startedAt) !== undefined ? { lastActive: item.lastActive ?? item.startedAt } : {}),
  }];
}

/**
 * 홈 카드: 맨 앞에 가장 오래된 stale 아닌 허용 대기 요청 1장(storedId 유무와 무관), 이어서 영역별 최근 활동 1건씩.
 * 전체는 최대 3장이다. 서버가 읽음 정보를 주지 않으므로 "최근"으로만 표시한다.
 */
export function pickHomeCards(sessions: SessionListItem[], requests: RequestView[] = []): HomeCard[] {
  const areas = splitSessionsByArea(sessions);
  const top = (list: SessionListItem[]) => [...list].sort(sortByActivity)[0];
  const waiting = requests.find(request => !request.stale);
  const cards: HomeCard[] = [
    ...(waiting ? [requestCard(waiting, sessions)] : []),
    ...toCard('conversation', '최근 대화 이어가기', top(areas.conversations)),
    ...toCard('cron', '최근 자동 실행', top(areas.cron)),
    ...toCard('telegram', '최근 Telegram 대화', top(areas.telegram)),
  ];
  return cards.slice(0, 3);
}

/** 목록·카드의 상대 시각. 서버 시각이 없으면 빈 문자열이다. */
export function relativeTime(ms: number | undefined, nowMs: number): string {
  if (ms === undefined) return '';
  const diff = Math.max(0, nowMs - ms);
  if (diff < 60_000) return '방금';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}분 전`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}시간 전`;
  return `${Math.floor(diff / 86_400_000)}일 전`;
}

export interface VisibleMessage { key: string; role: 'user' | 'assistant'; text: string; imagePaths?: string[]; fileLinks?: SessionFileLink[] }

/** 대화 화면에 그릴 메시지: user·assistant의 글자가 있는 것만, 서버 순서 그대로. */
export function visibleMessages(messages: { role: string; text?: string | null; content?: unknown; row_id?: number | null }[]): VisibleMessage[] {
  const out: VisibleMessage[] = [];
  messages.forEach((message, index) => {
    if (message.role !== 'user' && message.role !== 'assistant') return;
    const text = typeof message.text === 'string' && message.text.trim() ? message.text
      : typeof message.content === 'string' && message.content.trim() ? message.content : '';
    if (!text) return;
    const image = message.role === 'user' ? extractImageRefs(text) : undefined;
    const files = message.role === 'assistant' ? sessionFileLinks(text) : [];
    if (image && !image.cleanText && !image.paths.length) return;
    out.push({ key: `${index}-${message.row_id ?? ''}`, role: message.role, text: image?.cleanText ?? text,
      ...(image?.paths.length ? { imagePaths: image.paths } : {}), ...(files.length ? { fileLinks: files } : {}) });
  });
  return out;
}
