import { describe, expect, it } from 'vitest';
import { parseSessionSearch, selectInboxSearch, sessionSearchPath, verifySearchHits } from '../src/core/sessions/session-search';

describe('대화함 검색', () => {
  it('공식 검색 경로에 검색어와 확인된 프로필을 인코딩하고 공란이면 서버 범위를 쓴다', () => {
    expect(sessionSearchPath('a & b', 'p/1')).toBe('/api/sessions/search?q=a%20%26%20b&limit=100&exclude_sources=kanban%2Ctool%2Coneshot&profile=p%2F1');
    expect(sessionSearchPath('hello', '')).toBe('/api/sessions/search?q=hello&limit=100&exclude_sources=kanban%2Ctool%2Coneshot');
  });

  it('서버의 상위 100건 제한을 적용하기 전에 출처 칩을 전달한다', () => {
    expect(sessionSearchPath('x', 'p', 'telegram')).toContain('&sources=telegram');
    expect(sessionSearchPath('x', 'p', 'cron')).toContain('&sources=cron');
    expect(sessionSearchPath('x', 'p', 'conversation')).toContain('&sources=cli%2Ccodex%2Cdesktop%2Cgateway%2Cgui%2Clocal%2Ctui');
    const messagingUrl = sessionSearchPath('x', 'p', 'messaging');
    const messagingSources = decodeURIComponent(messagingUrl.split('&sources=')[1].split('&')[0]).split(',');
    expect(messagingSources).toEqual(expect.arrayContaining(['discord', 'teams', 'line', 'whatsapp_cloud', 'google_chat']));
    const otherUrl = sessionSearchPath('x', 'p', 'other');
    const otherExcluded = decodeURIComponent(otherUrl.split('&exclude_sources=')[1].split('&')[0]).split(',');
    expect(otherExcluded).toEqual(expect.arrayContaining(['telegram', 'teams', 'line', 'whatsapp_cloud', 'google_chat']));
    expect(otherUrl).not.toContain('&sources=');
  });

  it('서버 검색 결과의 tip ID와 시각을 쓰고 다른 프로필·잘못된 행을 거절하며 보관된 행은 뺀다', () => {
    const result = parseSessionSearch({ results: [
      { session_id: 'tip', profile: 'p', title: '제목', source: 'telegram', session_started: 10, last_active: 20, snippet: 'private tool body' },
      { session_id: 'archived', archived: true },
    ] }, 'p');
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: 'tip', title: '제목', source: 'telegram', startedAt: 10000, lastActive: 20000 });
    expect(JSON.stringify(result)).not.toContain('private tool body');
    expect(() => parseSessionSearch({ results: [{ session_id: 'x', profile: 'other' }] }, 'p')).toThrow();
    expect(() => parseSessionSearch({ results: [{}] }, 'p')).toThrow();
  });

  it('목록 밖 결과는 상세의 대상과 숨김·보관·내부 출처를 확인하고 Telegram origin을 복원한다', async () => {
    const hits = ['listed', 'visible', 'hidden', 'archived', 'internal', 'wrong', 'missing', 'offline']
      .map(id => ({ id, source: id === 'internal' ? 'tool' : 'telegram', searchProfile: 'p' }));
    const calls: string[] = [];
    const detail = async (path: string): Promise<unknown> => {
      calls.push(path);
      const id = path.split('/').at(-1)!.split('?')[0];
      if (id === 'offline') throw new Error('offline');
      return { id, profile: id === 'wrong' ? 'other' : 'p', source: id === 'internal' ? 'tool' : 'telegram',
        hidden: id === 'hidden' ? 1 : 0, ...(id === 'missing' ? {} : { archived: id === 'archived' }),
        chat_id: 'room', thread_id: '7', origin_json: JSON.stringify({ platform: 'telegram' }) };
    };
    const result = await verifySearchHits(hits, [{ id: 'listed', source: 'telegram' }], 'p', detail);
    expect(result.listedIds).toEqual(['listed']);
    expect(calls).not.toContain('/api/sessions/listed?profile=p');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ id: 'visible', origin: { chatId: 'room', threadId: '7' } });
    expect(result.failed).toBe(3);
  });

  it('프로필 생략 검색도 서버가 반환한 프로필과 단건 상세가 같아야 한다', async () => {
    const hits = [{ id: 'a', source: 'cli', searchProfile: 'default' }, { id: 'b', source: 'cli' }];
    const result = await verifySearchHits(hits, [], '', async path => {
      expect(path).toBe('/api/sessions/a');
      return { id: 'a', source: 'cli', profile: 'default', hidden: 0, archived: 0 };
    });
    expect(result.rows.map(row => row.id)).toEqual(['a']);
    expect(result.failed).toBe(1);
  });

  it('서버가 본문에서 찾은 목록 밖 세션과 로컬 제목·방 메타데이터 검색을 합친다', () => {
    const selected = selectInboxSearch('장보기', [
      { id: 'telegram', source: 'telegram', origin: { chatName: '가족방', threadId: '7', chatTopic: '장보기' } },
      { id: 'unmatched', title: '다른 대화' },
    ], [{ id: 'job', name: '장보기 요약', enabled: true, state: 'scheduled', running: false }], [
      { id: 'unmatched', pinnedAt: 1, title: '다른 대화' }, { id: 'old', pinnedAt: 2, title: '장보기' },
    ], [{ id: 'older', source: 'cli', title: '다른 제목' }]);
    expect(selected.sessions.map(row => row.id)).toEqual(['telegram', 'older']);
    expect(selected.jobs?.map(row => row.id)).toEqual(['job']);
    expect(selected.pins.map(row => row.id)).toEqual(['old']);
  });
});
