import { describe, expect, it } from 'vitest';
import type { SessionListItem } from '../../../src/shared/session-list';
import type { CronJobRow } from '../src/core/sessions/cron';
import type { SessionPin } from '../src/core/sessions/pins';
import type { RequestView } from '../src/core/sessions/session-registry';
import type { SessionSnapshot } from '../src/core/sessions/session-state';
import { buildInbox, displayPreview, pickHomeCards, relativeTime, sessionDisplayName, visibleMessages, type InboxItem, type InboxSection } from '../src/ui/inbox-model';

const row = (id: string, change: Partial<SessionListItem> = {}): SessionListItem => ({ id, title: `제목 ${id}`, lastActive: 1000, ...change });

const request = (wireId: string, change: Partial<RequestView> = {}): RequestView => ({
  wireId, kind: 'approval', runtimeSessionId: `rt-${wireId}`, requestId: wireId, choices: ['once', 'deny'], questions: [],
  receivedAt: 1, generation: 1, seq: 1, stale: false, sending: false, ...change,
});

const job = (id: string, change: Partial<CronJobRow> = {}): CronJobRow => ({
  id, name: `잡 ${id}`, enabled: true, state: 'scheduled', running: false, ...change,
});

const pin = (id: string, change: Partial<SessionPin> = {}): SessionPin => ({ id, pinnedAt: 1, ...change });

const steer = '[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered once at this position; not tool output and not a new delivery when replayed from conversation history]';

it('목록과 홈 미리보기는 확인된 steer 본문만 표시하고 포장만 잘린 preview는 숨긴다', () => {
  const text = `${steer}\n추가 질문\n[/OUT-OF-BAND USER MESSAGE]`;
  expect(displayPreview(text)).toBe('추가 질문');
  expect(displayPreview(`${steer}\n추가 질`)).toBe('추가 질');
  expect(displayPreview('[OUT-OF-BAND USER MESSAGE — a direct')).toBe('');
  expect(displayPreview('일반 메시지')).toBe('일반 메시지');
  const rows = [row('a', { source: 'telegram', title: '제목', preview: text })];
  expect(pickHomeCards(rows)[0].preview).toBe('추가 질문');
  const item = find(buildInbox(rows, null, [], {}, 'telegram', { profile: '' }), 'Telegram').data.find(entry => entry.kind === 'session');
  expect(item).toMatchObject({ preview: '추가 질문' });
});

const snap = (storedId: string, change: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  storedId, messages: [], streaming: '', running: false, uploading: false, uncertain: false, readOnly: false, failed: false, notice: '', ...change,
});

const titles = (sections: InboxSection[]) => sections.map(section => section.title);
const sessionIds = (section: InboxSection) => section.data.filter(item => item.kind === 'session').map(item => item.kind === 'session' ? item.id : '');
const find = (sections: InboxSection[], title: string): InboxSection => {
  const section = sections.find(entry => entry.title === title);
  if (!section) throw new Error(`섹션 없음: ${title}`);
  return section;
};
const session = (item: InboxItem) => {
  if (item.kind !== 'session') throw new Error('세션 행이 아니야');
  return item;
};

const mixed: SessionListItem[] = [
  row('c1', { source: 'cli' }),
  row('t1', { source: 'telegram', origin: { platform: 'telegram', transportProfile: 'bot-a', chatId: '10', chatName: '가족방' } }),
  row('m1', { source: 'discord' }),
  row('a1', { source: 'api_server' }),
  row('x1', { source: 'cron' }),
  row('o1', { source: 'mystery' }),
];

describe('buildInbox 섹션', () => {
  it('전체는 내 대화·Telegram·그 외 메신저·API 요청·자동 실행·기타를 순서대로 둔다', () => {
    const sections = buildInbox(mixed, [job('j1')], [], {}, 'all', { profile: 'p' });
    expect(titles(sections)).toEqual(['내 대화', 'Telegram', '그 외 메신저', 'API 요청', '자동 실행', '최근 실행 세션', '기타']);
  });

  it('비어 있는 섹션은 만들지 않는다', () => {
    expect(titles(buildInbox([row('c1', { source: 'cli' })], null, [], {}, 'all', { profile: 'p' }))).toEqual(['내 대화']);
  });

  it('칩은 해당 영역만 남긴다', () => {
    expect(titles(buildInbox(mixed, [job('j1')], [], {}, 'conversation', { profile: 'p' }))).toEqual(['내 대화']);
    expect(titles(buildInbox(mixed, [job('j1')], [], {}, 'telegram', { profile: 'p' }))).toEqual(['Telegram']);
    expect(titles(buildInbox(mixed, [job('j1')], [], {}, 'cron', { profile: 'p' }))).toEqual(['자동 실행', '최근 실행 세션']);
  });

  it('gui 출처 세션은 내 대화 칩과 섹션에 들어가고 기타로 가지 않는다', () => {
    const rows = [row('g1', { source: 'gui' }), row('o1', { source: 'mystery' })];
    const conversation = buildInbox(rows, null, [], {}, 'conversation', { profile: '' });
    expect(titles(conversation)).toEqual(['내 대화']);
    expect(sessionIds(conversation[0])).toEqual(['g1']);
    expect(session(conversation[0].data[0])).toMatchObject({ sourceLabel: '앱', source: 'gui' });
    expect(sessionIds(find(buildInbox(rows, null, [], {}, 'all', { profile: '' }), '기타'))).toEqual(['o1']);
  });

  it('목록의 hermes 출처 워치 세션은 원래 출처를 유지하며 내 대화에 한 번 표시한다', () => {
    const rows = [
      row('watch', { source: 'hermes', title: '워치에서 시작한 대화', preview: '시험 대화', lastActive: 5 }),
      row('recent', { source: 'gui', lastActive: 9 }),
      row('old', { source: 'cli', lastActive: 1 }),
      row('other-hermes', { source: 'hermes', lastActive: 8 }),
    ];
    const original = structuredClone(rows);
    const options = { profile: 'p', watchId: 'watch' };
    const sections = buildInbox(rows, null, [pin('old')], {}, 'all', options);
    const mine = find(sections, '내 대화');
    expect(sessionIds(mine)).toEqual(['old', 'recent', 'watch']);
    expect(session(mine.data[2])).toMatchObject({ id: 'watch', source: 'hermes', sourceLabel: 'hermes',
      title: '워치에서 시작한 대화', preview: '시험 대화', lastActive: 5, badges: ['워치'], pinned: false, pressable: true });
    expect(sessionIds(find(sections, '기타'))).toEqual(['other-hermes']);
    expect(sessionIds(find(buildInbox(rows, null, [pin('old')], {}, 'conversation', options), '내 대화')))
      .toEqual(['old', 'recent', 'watch']);
    expect(rows).toEqual(original);
  });

  it('목록의 워치 세션을 고정하면 내 대화의 고정 순서를 따르고 중복 표시하지 않는다', () => {
    const rows = [row('recent', { source: 'gui', lastActive: 9 }), row('watch', { source: 'hermes', lastActive: 1 })];
    const sections = buildInbox(rows, null, [pin('watch')], {}, 'all', { profile: 'p', watchId: 'watch' });
    const mine = find(sections, '내 대화');
    expect(sessionIds(mine)).toEqual(['watch', 'recent']);
    expect(session(mine.data[0])).toMatchObject({ source: 'hermes', pinned: true, badges: ['워치'] });
    expect(sections.flatMap(section => sessionIds(section)).filter(id => id === 'watch')).toHaveLength(1);
  });

  it('검증된 워치 ID가 없으면 hermes 출처는 기존처럼 기타로 남는다', () => {
    const rows = [row('ordinary', { source: 'hermes' })];
    expect(sessionIds(find(buildInbox(rows, null, [], {}, 'all', { profile: 'p' }), '기타'))).toEqual(['ordinary']);
    expect(buildInbox(rows, null, [], {}, 'conversation', { profile: 'p' })).toEqual([]);
  });

  it('행은 최근 활동순이다', () => {
    const sections = buildInbox([row('old', { source: 'cli', lastActive: 1 }), row('new', { source: 'cli', lastActive: 9 })], null, [], {}, 'all', { profile: '' });
    expect(sessionIds(sections[0])).toEqual(['new', 'old']);
  });
});

describe('buildInbox Telegram 트리', () => {
  it('봇·방·토픽 정보를 한 머리글에 묶고 서버가 준 토픽 설명과 ID를 함께 보인다', () => {
    const sessions = [row('t1', { source: 'telegram', origin: { transportProfile: 'bot-a', chatId: '10', chatName: '가족방', threadId: '7', chatTopic: '장보기' } })];
    const section = find(buildInbox(sessions, null, [], {}, 'telegram', { profile: '' }), 'Telegram');
    expect(section.data.map(item => item.kind === 'header' ? item.title : session(item).id)).toEqual(['bot-a · 가족방 · 토픽 7 · 장보기', 't1']);
    expect(section.data.map(item => item.depth)).toEqual([0, 0]);
  });

  it('봇 정보는 없으면 생략하고 토픽 없음을 쓴다', () => {
    const sessions = [row('t1', { source: 'telegram', origin: { platform: 'telegram', chatId: '10', chatName: '가족방' } })];
    const section = find(buildInbox(sessions, null, [], {}, 'telegram', { profile: '' }), 'Telegram');
    const headers = section.data.filter(item => item.kind === 'header').map(item => item.kind === 'header' ? item.title : '');
    expect(headers).toEqual(['가족방 · 토픽 없음']);
  });

  it('같은 방의 이름 없는 토픽도 ID로 구분하고 원본 메타데이터가 없는 WS 행은 정보 없음으로 표시한다', () => {
    const sessions = [
      row('t1', { source: 'telegram', origin: { chatId: '10', threadId: '7' } }),
      row('t2', { source: 'telegram', origin: { chatId: '10', threadId: '8' } }),
      row('unknown', { source: 'telegram' }),
    ];
    const section = find(buildInbox(sessions, null, [], {}, 'telegram', { profile: '' }), 'Telegram');
    const headers = section.data.filter(item => item.kind === 'header').map(item => item.kind === 'header' ? item.title : '');
    expect(headers).toContain('10 · 토픽 7');
    expect(headers).toContain('10 · 토픽 8');
    expect(headers).toContain('방 미확인 · 토픽 정보 없음');
  });

  it('같은 토픽의 뒤에 오는 세션에만 설명이 있어도 표시하고 서로 다른 ID는 합치지 않는다', () => {
    const sessions = [
      row('a', { source: 'telegram', origin: { chatId: '10', threadId: '7' } }),
      row('b', { source: 'telegram', origin: { chatId: '10', threadId: '7', chatTopic: '메모' } }),
      row('c', { source: 'telegram', origin: { chatId: '10', threadId: '8', chatTopic: '메모' } }),
    ];
    const headers = find(buildInbox(sessions, null, [], {}, 'telegram', { profile: '' }), 'Telegram').data
      .flatMap(item => item.kind === 'header' ? [item.title] : []);
    expect(headers).toEqual(['10 · 토픽 7 · 메모', '10 · 토픽 8 · 메모']);
  });

  it('같은 이름의 서로 다른 방은 서버 방 ID를 함께 보여 구분한다', () => {
    const rows = ['10', '20'].map(chatId => row(chatId, { source: 'telegram', origin: { chatId, chatName: '팀', threadId: '7' } }));
    const headers = find(buildInbox(rows, null, [], {}, 'telegram', { profile: '' }), 'Telegram').data
      .flatMap(item => item.kind === 'header' ? [item.title] : []);
    expect(headers).toEqual(['팀 (방 10) · 토픽 7', '팀 (방 20) · 토픽 7']);
  });
});

describe('buildInbox 정렬과 출처 필터', () => {
  it('선택한 정렬 안에서 고정은 앞에 두고 시각이 없는 세션은 끝에 둔다', () => {
    const sessions = [row('b', { source: 'cli', title: '나', lastActive: 20 }), row('a', { source: 'cli', title: '가', lastActive: 10 }), row('c', { source: 'cli', title: '다' })];
    expect(sessionIds(find(buildInbox(sessions, null, [pin('b')], {}, 'conversation', { profile: '', sort: 'oldest' }), '내 대화'))).toEqual(['b', 'a', 'c']);
    expect(sessionIds(find(buildInbox(sessions, null, [], {}, 'conversation', { profile: '', sort: 'title' }), '내 대화'))).toEqual(['a', 'b', 'c']);
  });

  it('그 외 메신저·API·기타를 각각 걸러 볼 수 있다', () => {
    expect(titles(buildInbox(mixed, null, [], {}, 'messaging', { profile: 'p' }))).toEqual(['그 외 메신저']);
    expect(titles(buildInbox(mixed, null, [], {}, 'api', { profile: 'p' }))).toEqual(['API 요청']);
    expect(titles(buildInbox(mixed, null, [], {}, 'other', { profile: 'p' }))).toEqual(['기타']);
  });
});

describe('buildInbox 자동 실행', () => {
  it('잡마다 한 줄이고 서버가 준 값만 쓴다', () => {
    const sections = buildInbox([], [job('j1', { scheduleDisplay: '매일 9시', lastRunAt: '2026-11-14', running: true }), job('j2', { enabled: false })], [], {}, 'cron', { profile: 'p' });
    const items = find(sections, '자동 실행').data;
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ kind: 'cronJob', jobId: 'j1', title: '잡 j1', schedule: '매일 9시', badges: ['실행 중'] });
    expect(items[1]).toMatchObject({ kind: 'cronJob', jobId: 'j2', badges: ['꺼짐'] });
  });

  it('잡 이력을 아직 읽지 않았으면 해당 잡의 세션도 최근 실행에 남긴다', () => {
    const sessions = [
      row('cron_j1_20261114_090000', { source: 'cron' }),
      row('cron_gone_20261114_090000', { source: 'cron' }),
    ];
    const sections = buildInbox(sessions, [job('j1')], [], {}, 'cron', { profile: 'p' });
    expect(sessionIds(find(sections, '최근 실행 세션'))).toEqual(['cron_gone_20261114_090000', 'cron_j1_20261114_090000']);
  });

  it('펼쳐서 읽은 실행 id도 매핑된 것으로 본다', () => {
    const sections = buildInbox([row('x1', { source: 'cron' })], [job('j1')], [], {}, 'cron', { profile: 'p', loadedRunIds: new Set(['x1']) });
    expect(titles(sections)).toEqual(['자동 실행']);
  });

  it('프로필이 없으면 안내 한 줄을 두고 cron 세션은 최근 실행 세션에 둔다', () => {
    const sections = buildInbox([row('x1', { source: 'cron' })], null, [], {}, 'cron', { profile: '' });
    expect(find(sections, '자동 실행').data).toEqual([{ kind: 'notice', key: 'cron-profile', text: '현재 프로필을 확인하지 못했어요. 다시 확인하거나 설정에서 프로필을 직접 입력해주세요.', depth: 0 }]);
    expect(sessionIds(find(sections, '최근 실행 세션'))).toEqual(['x1']);
  });

  it('잡 목록을 아직 못 읽었고 프로필이 있으면 잡 줄 없이 세션만 둔다', () => {
    const sections = buildInbox([row('x1', { source: 'cron' })], null, [], {}, 'cron', { profile: 'p' });
    expect(titles(sections)).toEqual(['최근 실행 세션']);
  });
});

describe('buildInbox 배지', () => {
  it('registry의 실행 중·실패·전송 확인 필요를 배지로 단다', () => {
    const sections = buildInbox(
      [row('a', { source: 'cli' }), row('b', { source: 'cli' }), row('c', { source: 'cli' }), row('d', { source: 'cli' })],
      null, [],
      { a: snap('a', { running: true }), b: snap('b', { failed: true }), c: snap('c', { uncertain: true }), d: snap('d') },
      'all', { profile: '' });
    const byId = Object.fromEntries(sections[0].data.map(item => [session(item).id, session(item).badges]));
    expect(byId).toEqual({ a: ['실행 중'], b: ['실패'], c: ['전송 확인 필요'], d: [] });
  });

  it('여러 상태가 겹치면 실행 중 → 실패 → 전송 확인 필요 순서로 모두 단다', () => {
    const sections = buildInbox([row('a', { source: 'cli' })], null, [], { a: snap('a', { running: true, failed: true, uncertain: true }) }, 'all', { profile: '' });
    expect(session(sections[0].data[0]).badges).toEqual(['실행 중', '실패', '전송 확인 필요']);
  });
});

describe('buildInbox 고정', () => {
  it('고정 행은 해당 섹션 맨 위에 두고 나머지에서는 중복하지 않는다', () => {
    const sessions = [row('a', { source: 'cli', lastActive: 9 }), row('b', { source: 'cli', lastActive: 5 }), row('c', { source: 'cli', lastActive: 1 })];
    const sections = buildInbox(sessions, null, [pin('c')], {}, 'all', { profile: '' });
    expect(sessionIds(sections[0])).toEqual(['c', 'a', 'b']);
    expect(session(sections[0].data[0]).pinned).toBe(true);
    expect(session(sections[0].data[1]).pinned).toBe(false);
  });

  it('고정한 Telegram 세션은 트리 위에 평평하게 둔다', () => {
    const sessions = [
      row('t1', { source: 'telegram', origin: { transportProfile: 'bot-a', chatId: '10', chatName: '방' } }),
      row('t2', { source: 'telegram', origin: { transportProfile: 'bot-a', chatId: '10', chatName: '방' } }),
    ];
    const section = find(buildInbox(sessions, null, [pin('t2')], {}, 'telegram', { profile: '' }), 'Telegram');
    expect(section.data[0]).toMatchObject({ kind: 'session', id: 't2', pinned: true, depth: 0 });
    expect(section.data.filter(item => item.kind === 'session').map(item => session(item).id)).toEqual(['t2', 't1']);
  });

  it('고정한 cron 세션은 매핑된 잡이 있어도 최근 실행 세션 맨 위에 둔다', () => {
    const sessions = [row('cron_j1_20261114_090000', { source: 'cron' }), row('cron_gone_20261113_090000', { source: 'cron' })];
    const sections = buildInbox(sessions, [job('j1')], [pin('cron_j1_20261114_090000', { source: 'cron' })], {}, 'cron', { profile: 'p' });
    expect(sessionIds(find(sections, '최근 실행 세션'))).toEqual(['cron_j1_20261114_090000', 'cron_gone_20261113_090000']);
  });

  it('목록 밖 고정은 별도 섹션에 두고 missing이면 찾을 수 없음을 단다', () => {
    const sections = buildInbox([row('a', { source: 'cli' })], null, [pin('gone', { title: '사라진 대화', missing: true }), pin('kept', { title: '남은 대화' })], {}, 'all', { profile: 'p' });
    expect(titles(sections)).toEqual(['고정 (목록 밖)', '내 대화']);
    const [first, second] = find(sections, '고정 (목록 밖)').data.map(session);
    expect(first).toMatchObject({ id: 'gone', title: '사라진 대화', missing: true, badges: ['찾을 수 없음'], pinned: true });
    expect(second).toMatchObject({ id: 'kept', missing: false, badges: [] });
  });

  it('목록 밖 고정은 칩에 따라 보인다: cron 고정은 자동 칩, 그 밖은 내 대화 칩', () => {
    const pins = [pin('gone', { title: '대화' }), pin('cron_z_20261114_090000', { source: 'cron' })];
    const conversation = buildInbox([], null, pins, {}, 'conversation', { profile: '' });
    expect(sessionIds(find(conversation, '고정 (목록 밖)'))).toEqual(['gone']);
    const cron = buildInbox([], null, pins, {}, 'cron', { profile: '' });
    expect(sessionIds(find(cron, '고정 (목록 밖)'))).toEqual(['cron_z_20261114_090000']);
    expect(buildInbox([], null, pins, {}, 'telegram', { profile: '' })).toEqual([]);
  });

  it('목록에 있는 고정은 최신 제목을 쓰고 missing을 달지 않는다', () => {
    const sections = buildInbox([row('a', { source: 'cli', title: '새 제목' })], null, [pin('a', { title: '옛 제목', missing: true })], {}, 'all', { profile: '' });
    expect(session(sections[0].data[0])).toMatchObject({ title: '새 제목', missing: false, badges: [] });
  });
});

describe('buildInbox 행', () => {
  it('제목이 없으면 preview를 제목으로 쓰고 둘 다 없으면 제목 없는 대화로 둔다', () => {
    const sections = buildInbox(
      [row('a', { source: 'cli', title: null, preview: '미리보기', lastActive: 3 }), row('b', { source: 'cli', title: null, lastActive: 2 }), row('c', { source: 'cli', title: '제목', preview: '내용', lastActive: 1 })],
      null, [], {}, 'all', { profile: '' });
    const [a, b, c] = sections[0].data.map(session);
    expect([a.title, a.preview]).toEqual(['미리보기', undefined]);
    expect([b.title, b.preview]).toEqual(['제목 없는 대화', undefined]);
    expect([c.title, c.preview]).toEqual(['제목', '내용']);
  });

  it('출처 라벨과 cron 여부와 열기 힌트를 담는다', () => {
    const sections = buildInbox([row('a', { source: 'discord' }), row('x', { source: 'cron' })], null, [], {}, 'all', { profile: '' });
    expect(session(find(sections, '그 외 메신저').data[0])).toMatchObject({ sourceLabel: 'Discord', source: 'discord', cron: false, pressable: true });
    expect(session(find(sections, '최근 실행 세션').data[0])).toMatchObject({ sourceLabel: '자동 실행', cron: true });
  });

  it('cron_output 행은 누를 수 없고 고정할 수 없다', () => {
    // sessionArea는 cron_output을 기타로 분류한다. 분류는 바꾸지 않고 행의 동작만 막는다.
    const sections = buildInbox([row('cron_output:1', { source: 'cron_output' })], null, [], {}, 'all', { profile: 'p' });
    const only = session(find(sections, '기타').data[0]);
    expect(only).toMatchObject({ pressable: false, pinnable: false });
  });
});

describe('pickHomeCards', () => {
  it('내 대화·자동 실행·Telegram의 최상위 한 줄씩 최대 세 장을 만든다', () => {
    const cards = pickHomeCards([
      row('c-old', { source: 'cli', lastActive: 1 }), row('c-new', { source: 'cli', lastActive: 9 }),
      row('x1', { source: 'cron', lastActive: 5, title: '아침 요약' }),
      row('t1', { source: 'telegram', lastActive: 7 }), row('t0', { source: 'telegram', lastActive: 2 }),
      row('m1', { source: 'discord', lastActive: 100 }),
    ]);
    expect(cards.map(card => [card.heading, card.id])).toEqual([
      ['최근 대화 이어가기', 'c-new'], ['최근 자동 실행', 'x1'], ['최근 Telegram 대화', 't1'],
    ]);
    expect(cards[1]).toMatchObject({ title: '아침 요약', source: 'cron' });
  });

  it('gui 출처 세션도 최근 대화 카드가 된다', () => {
    expect(pickHomeCards([row('g1', { source: 'gui' })]).map(card => [card.heading, card.id])).toEqual([['최근 대화 이어가기', 'g1']]);
  });

  it('데이터가 없는 카드는 숨긴다', () => {
    expect(pickHomeCards([])).toEqual([]);
    expect(pickHomeCards([row('c1', { source: 'cli' })]).map(card => card.heading)).toEqual(['최근 대화 이어가기']);
  });

  it('cron_output 행은 카드로 만들지 않는다', () => {
    expect(pickHomeCards([row('cron_output:1', { source: 'cron_output' })])).toEqual([]);
  });
});

describe('buildInbox 허용 대기 배지', () => {
  it('storedId가 맞는 stale 아닌 요청이 있으면 허용 대기를 실행 중보다 앞에 단다', () => {
    const sections = buildInbox([row('a', { source: 'cli' })], null, [], { a: snap('a', { running: true }) }, 'all', { profile: '', requests: [request('r1', { storedId: 'a' })] });
    expect(session(sections[0].data[0]).badges).toEqual(['허용 대기', '실행 중']);
  });

  it('stale 요청은 배지를 달지 않는다', () => {
    const sections = buildInbox([row('a', { source: 'cli' })], null, [], {}, 'all', { profile: '', requests: [request('r1', { storedId: 'a', stale: true })] });
    expect(session(sections[0].data[0]).badges).toEqual([]);
  });

  it('storedId가 없는 요청은 어떤 행에도 배지를 달지 않는다', () => {
    const sections = buildInbox([row('a', { source: 'cli' })], null, [], {}, 'all', { profile: '', requests: [request('r1')] });
    expect(session(sections[0].data[0]).badges).toEqual([]);
  });

  it('목록 밖 고정 행에도 허용 대기를 앞에 단다', () => {
    const sections = buildInbox([], null, [pin('gone', { title: '대화', missing: true })], {}, 'all', { profile: '', requests: [request('r1', { storedId: 'gone' })] });
    expect(session(find(sections, '고정 (목록 밖)').data[0]).badges).toEqual(['허용 대기', '찾을 수 없음']);
  });
});

describe('pickHomeCards 허용 대기 카드', () => {
  it('가장 오래된 stale 아닌 요청 하나를 맨 앞 카드로 두고 세션 이름과 명령을 보인다', () => {
    const cards = pickHomeCards([row('c1', { source: 'cli' })], [
      request('r0', { storedId: 'c1', stale: true, command: '오래된 명령' }),
      request('r1', { storedId: 'c1', title: '배포 대화', command: 'npm test' }),
      request('r2', { storedId: 'c1', command: '두 번째' }),
    ]);
    expect(cards[0]).toMatchObject({ kind: 'request', heading: '허용 대기', wireId: 'r1', id: 'c1', title: '배포 대화', preview: 'npm test' });
    expect(cards.filter(card => card.kind === 'request')).toHaveLength(1);
  });

  it('명령이 없는 승인은 명령 실행 허용이 필요해를, 긴 명령은 앞 80자를 보인다', () => {
    const [none] = pickHomeCards([row('c1', { source: 'cli' })], [request('r1', { storedId: 'c1' })]);
    expect(none.preview).toBe('명령 실행 허용이 필요해요');
    const [long] = pickHomeCards([row('c1', { source: 'cli' })], [request('r1', { storedId: 'c1', command: 'x'.repeat(100) })]);
    expect(long.preview).toBe('x'.repeat(80));
  });

  it('질문 요청은 첫 질문 앞 80자를 보이고 세션을 알면 제목이 없어도 제목 없는 대화다', () => {
    const questions = [{ qid: 'q1', question: '배포할 브랜치는?'.padEnd(100, '가'), choices: [], multiSelect: false }];
    const [card] = pickHomeCards([], [request('r1', { storedId: 'c1', kind: 'clarify', choices: [], questions })]);
    expect(card).toMatchObject({ kind: 'request', title: '제목 없는 대화' });
    expect(card.preview).toBe(questions[0].question.slice(0, 80));
  });

  it('storedId가 없는 요청도 카드를 만들고 제목이 비면 알 수 없는 세션을 쓴다', () => {
    const cards = pickHomeCards([row('c1', { source: 'cli' })], [request('r1', { title: '' })]);
    expect(cards.map(card => card.kind)).toEqual(['request', 'conversation']);
    expect(cards[0]).toMatchObject({ kind: 'request', wireId: 'r1', id: '', title: '알 수 없는 세션' });
  });

  it('세션을 아는 요청의 제목이 비면 목록이 나중에 준 제목을 쓰고 없으면 제목 없는 대화를 쓴다', () => {
    const listed = [row('c1', { source: 'cli', title: 'Phone app connection test' })];
    expect(pickHomeCards(listed, [request('r1', { storedId: 'c1' })])[0].title).toBe('Phone app connection test');
    expect(pickHomeCards(listed, [request('r1', { storedId: 'c1', title: '직접 연 제목' })])[0].title).toBe('직접 연 제목');
    expect(pickHomeCards([row('c1', { source: 'cli', title: null })], [request('r1', { storedId: 'c1', title: ' ' })])[0].title).toBe('제목 없는 대화');
  });

  it('세션을 아는 요청의 제목이 비면 목록이 나중에 준 제목을 쓰고 없으면 제목 없는 대화를 쓴다', () => {
    const listed = [row('c1', { source: 'cli', title: 'Phone app connection test' })];
    expect(pickHomeCards(listed, [request('r1', { storedId: 'c1' })])[0].title).toBe('Phone app connection test');
    expect(pickHomeCards(listed, [request('r1', { storedId: 'c1', title: '직접 연 제목' })])[0].title).toBe('직접 연 제목');
    expect(pickHomeCards([row('c1', { source: 'cli', title: null })], [request('r1', { storedId: 'c1', title: ' ' })])[0].title).toBe('제목 없는 대화');
  });

  it('요청 카드 뒤에 기존 카드 순서를 두고 전체는 세 장을 넘지 않는다', () => {
    const cards = pickHomeCards([
      row('c1', { source: 'cli', lastActive: 9 }), row('x1', { source: 'cron', lastActive: 9 }), row('t1', { source: 'telegram', lastActive: 9 }),
    ], [request('r1', { storedId: 'c1' })]);
    expect(cards.map(card => card.kind)).toEqual(['request', 'conversation', 'cron']);
  });
});

describe('relativeTime', () => {
  const NOW = 10_000_000_000;
  it('단위별로 줄여 보인다', () => {
    expect(relativeTime(NOW - 10_000, NOW)).toBe('방금');
    expect(relativeTime(NOW - 5 * 60_000, NOW)).toBe('5분 전');
    expect(relativeTime(NOW - 3 * 3_600_000, NOW)).toBe('3시간 전');
    expect(relativeTime(NOW - 2 * 86_400_000, NOW)).toBe('2일 전');
  });
  it('시각이 없거나 미래면 빈 문자열이거나 방금이다', () => {
    expect(relativeTime(undefined, NOW)).toBe('');
    expect(relativeTime(NOW + 5000, NOW)).toBe('방금');
  });
});

describe('visibleMessages', () => {
  it('파일 칩은 어시스턴트가 쓴 정규 경로 참조만 연결한다', () => {
    expect(visibleMessages([
      { role: 'assistant', text: '[보고서](/server/a.txt)\n[원격](https://example.test/a)\n```\n[숨김](/secret)\n```' },
      { role: 'user', text: '[사용자](/server/user.txt)' },
    ])[0].fileLinks).toEqual([{ name: '보고서', path: '/server/a.txt' }]);
  });
  it('이미지 전용 사용자 이력은 남기고 참조와 screenshot 표식은 본문에서 뺀다', () => {
    expect(visibleMessages([{ role: 'user', text: '[Image attached at: /tmp/a.png]\n[screenshot]' }]))
      .toEqual([{ key: '0-', role: 'user', text: '', imagePaths: ['/tmp/a.png'] }]);
  });
  it('첨부 context 뒤의 이미지 경로를 사용자 메시지 썸네일에 연결한다', () => {
    const text = '@file:/server/input.txt\n\nQA mixed\n\n--- Attached Context ---\n📄 @file:/server/input.txt (40 bytes)\n```text\n[Image attached at: /hidden.png]\n[screenshot]\n```\n\n[Image attached at: /server/qa.png]\n[screenshot]';
    expect(visibleMessages([{ role: 'user', text, row_id: 7 }]))
      .toEqual([{ key: '0-7', role: 'user', text: '@file:/server/input.txt\n\nQA mixed', imagePaths: ['/server/qa.png'] }]);
  });
  it('파일 context 뒤 이미지 표식 다음에 일반 문장이 있어도 썸네일을 연결한다', () => {
    const text = '@file:/server/input.txt\n\nQA mixed\n\n--- Attached Context ---\n📄 @file:/server/input.txt (40 bytes)\n```text\n파일 본문\n```\n\n[Image attached at: /server/qa.png]\n[screenshot]\n이어지는 서버 문장';
    expect(visibleMessages([{ role: 'user', text, row_id: 8 }]))
      .toEqual([{ key: '0-8', role: 'user', text: '@file:/server/input.txt\n\nQA mixed', imagePaths: ['/server/qa.png'] }]);
  });
  it('user·assistant의 글자 있는 메시지만 순서대로 보인다', () => {
    const list = visibleMessages([
      { role: 'user', text: '안녕' },
      { role: 'tool', text: '도구 출력' },
      { role: 'assistant', text: '' },
      { role: 'assistant', text: '반가워', row_id: 4 },
      { role: 'system', text: '시스템' },
      { role: 'assistant', content: '본문만 있음' },
    ]);
    expect(list.map(entry => [entry.role, entry.text])).toEqual([['user', '안녕'], ['assistant', '반가워'], ['assistant', '본문만 있음']]);
    expect(new Set(list.map(entry => entry.key)).size).toBe(3);
  });
});

describe('sessionDisplayName', () => {
  it('제목이 있으면 그대로 쓴다', () => {
    expect(sessionDisplayName('c1', ' 배포 점검 ')).toBe('배포 점검');
  });

  it('세션을 알면 제목이 없거나 비어 있어도 제목 없는 대화다', () => {
    expect(sessionDisplayName('c1', undefined)).toBe('제목 없는 대화');
    expect(sessionDisplayName('c1', null)).toBe('제목 없는 대화');
    expect(sessionDisplayName('c1', '  ')).toBe('제목 없는 대화');
  });

  it('세션을 모르면 알 수 없는 세션이다', () => {
    expect(sessionDisplayName(undefined, undefined)).toBe('알 수 없는 세션');
    expect(sessionDisplayName(undefined, '  ')).toBe('알 수 없는 세션');
  });

  it('열 때 받은 자리표시 제목은 목록의 제목이나 미리보기로 바꾼다', () => {
    const list = [row('c1', { title: 'Phone app connection test' }), row('c2', { title: null, preview: '안녕' })];
    expect(sessionDisplayName('c1', '제목 없는 대화', list)).toBe('Phone app connection test');
    expect(sessionDisplayName('c1', undefined, list)).toBe('Phone app connection test');
    expect(sessionDisplayName('c2', undefined, list)).toBe('안녕');
    expect(sessionDisplayName('c3', '제목 없는 대화', list)).toBe('제목 없는 대화');
  });

  it('세션 자신의 제목이 목록보다 앞선다', () => {
    expect(sessionDisplayName('c1', '내가 붙인 이름', [row('c1', { title: '목록 제목' })])).toBe('내가 붙인 이름');
  });
});
