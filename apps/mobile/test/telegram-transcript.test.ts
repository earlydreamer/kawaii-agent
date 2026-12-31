import { describe, expect, it } from 'vitest';
import { concatTelegramPages, mergeTelegramTail, replaceStoredTelegramTail, TELEGRAM_TAIL_LIMIT, telegramTranscript } from '../src/core/sessions/telegram-transcript';
import { conversationRows, groupConversationRows, invertedConversationItems, isNearConversationBottom, visibleConversationRows } from '../src/ui/transcript-model';

const page = (messages: unknown[], extra: Record<string, unknown> = {}) => ({
  session_id: 'stored', profile: 'p', messages,
  pagination: { limit: TELEGRAM_TAIL_LIMIT, offset: 0, order: 'latest', returned: messages.length }, ...extra,
});

describe('Telegram 저장 대화 이력', () => {
  it('전체 표시 본문과 첨부를 유지하고 tool 인자·결과 및 숨김 행은 내보내지 않는다', () => {
    const longText = '본문'.repeat(250);
    const rows = telegramTranscript(page([
      { id: 1, role: 'user', content: '원문 wrapper', display_content: '[Image attached at: /server/p.png]\n[screenshot]' },
      { id: 2, role: 'assistant', content: longText, tool_calls: [{ id: 'call-1', function: { name: 'terminal', arguments: '비밀 인자' } }] },
      { id: 3, role: 'tool', tool_call_id: 'call-1', tool_name: 'terminal', content: '{"is_error":true,"error":"비밀 결과"}' },
      { id: 4, role: 'assistant', content: '원문 숨김', display_content: '' },
      { id: 5, role: 'user', content: '숨겨진 본문', display_kind: 'hidden' },
      { id: 6, role: 'assistant', content: '모델 전용 본문', display_metadata: '{"model_only":true}' },
      { id: 7, role: 'user', content: '내부 알림', display_kind: 'internal_notification' },
      { id: 8, role: 'user', content: '[Background process test heartbeat #1 내용]' },
      { id: 9, role: 'user', content: '[System: 모델 전용 공지]', display_kind: 'model_switch' },
      { id: 10, role: 'user', content: '[IMPORTANT: The user has invoked the "work" skill, indicating they want you to follow its instructions. The full skill content is loaded below.]\n비밀 skill 본문\nThe user has provided the following instruction alongside the skill invocation: 제목을 고쳐줘' },
    ]), 'stored', 'p');
    expect(rows.map(row => row.row_id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(rows[1].text).toBe(longText);
    expect(rows[3].text).toBe('');
    const rendered = conversationRows(rows);
    expect(rendered[0]).toMatchObject({ kind: 'message', imagePaths: ['/server/p.png'] });
    expect(rendered).toContainEqual({ kind: 'tool', key: 'row:2:tool:0', name: 'terminal', status: '오류' });
    expect(rendered).toContainEqual({ kind: 'message', key: 'row:10', role: 'user', text: '/work 제목을 고쳐줘' });
    const all = JSON.stringify({ rows, rendered });
    for (const forbidden of ['원문 wrapper', '비밀 인자', '비밀 결과', '원문 숨김', '숨겨진 본문', '모델 전용 본문', '내부 알림', '모델 전용 공지', '비밀 skill 본문']) {
      expect(all).not.toContain(forbidden);
    }
  });

  it('최신 페이지와 저장 id·프로필·행 id가 확인되지 않으면 거절한다', () => {
    const messages = [{ id: 1, role: 'user', content: 'hello' }];
    expect(() => telegramTranscript(page(messages, { session_id: 'different' }), 'stored', 'p')).toThrow();
    expect(() => telegramTranscript(page(messages, { profile: 'other' }), 'stored', 'p')).toThrow();
    expect(() => telegramTranscript(page(messages, { pagination: undefined }), 'stored', 'p')).toThrow();
    expect(() => telegramTranscript(page(messages, { pagination: { order: 'oldest' } }), 'stored', 'p')).toThrow();
    expect(() => telegramTranscript(page(messages, { pagination: { order: 'latest', offset: 120 } }), 'stored', 'p')).toThrow();
    expect(() => telegramTranscript(page([...messages, ...messages]), 'stored', 'p')).toThrow();
  });

  it('안정된 행 번호로 겹친 부분만 갱신하고 앞쪽·로컬 행을 보존한다', () => {
    const before = [{ role: 'user', row_id: 1, text: '오래된 질문' }, { role: 'assistant', row_id: 2, text: '이전 답' },
      { role: 'assistant', text: '아직 저장되지 않은 행' }];
    const latest = [{ role: 'assistant', row_id: 2, text: '갱신된 답' }, { role: 'user', row_id: 3, text: '새 질문' }];
    const merged = mergeTelegramTail(before, latest);
    expect(merged).toEqual([before[0], latest[0], latest[1], before[2]]);
    expect(mergeTelegramTail(merged, latest)).toEqual(merged);
    expect(mergeTelegramTail(before, [])).toBe(before);
    expect(conversationRows(merged).map(row => row.key)).toEqual(['row:1', 'row:2', 'row:3', 'local:3']);
  });

  it('최신 구간의 사라진 행과 WS의 번호 없는 동일 도구 결과를 중복하지 않는다', () => {
    const previous = [
      { role: 'user', row_id: 1, text: '질문' },
      { role: 'assistant', row_id: 2, text: '호출' },
      { role: 'tool', name: 'terminal', tool_call_id: 'call', content: '비공개' },
      { role: 'assistant', row_id: 4, text: '오래된 답' },
      { role: 'assistant', row_id: 5, text: '서버에서 사라진 행' },
      { role: 'assistant', row_id: 8, text: '더 최신 행' },
    ];
    const latest = [
      { role: 'assistant', row_id: 2, text: '호출' },
      { role: 'tool', row_id: 3, name: 'terminal', tool_call_id: 'call', text: '' },
      { role: 'assistant', row_id: 4, text: '갱신된 답' },
      { role: 'assistant', row_id: 6, text: '새 답' },
    ];
    const merged = mergeTelegramTail(previous, latest);
    expect(merged.map(row => row.row_id)).toEqual([1, 2, 3, 4, 6, 8]);
    expect(JSON.stringify(merged)).not.toContain('비공개');
    expect(JSON.stringify(merged)).not.toContain('서버에서 사라진 행');
  });

  it('REST 캐시는 최신 페이지 이후의 되감긴 행을 내리고 더 새로운 WS 행은 보존한다', () => {
    const old = [{ role: 'user', row_id: 1, text: '이전' }, { role: 'assistant', row_id: 2, text: '옛 답' },
      { role: 'assistant', row_id: 9, text: '되감겨 사라진 행' }];
    const next = [{ role: 'assistant', row_id: 2, text: '새 답' }, { role: 'user', row_id: 3, text: '새 질문' }];
    const stored = replaceStoredTelegramTail(old, next);
    expect(stored).toEqual([old[0], ...next]);
    const ws = [{ role: 'assistant', row_id: 12, text: 'WS의 새 행' }];
    expect(mergeTelegramTail(ws, stored)).toEqual([...stored, ...ws]);
    expect(replaceStoredTelegramTail(old, [])).toBe(old);
  });

  it('같은 호출 id가 다른 턴에서 재사용돼도 각 결과를 자기 호출에 한 번만 연결한다', () => {
    const rows = conversationRows([
      { role: 'user', row_id: 1, text: '첫 요청' },
      { role: 'assistant', row_id: 2, tool_calls: [{ id: 'same', function: { name: 'first' } }] },
      { role: 'tool', row_id: 3, name: 'first', tool_call_id: 'same' },
      { role: 'user', row_id: 4, text: '다음 요청' },
      { role: 'assistant', row_id: 5, tool_calls: [{ id: 'same', function: { name: 'second' } }] },
      { role: 'tool', row_id: 6, name: 'second', tool_call_id: 'same', is_error: true },
    ]);
    expect(rows.filter(row => row.kind === 'tool')).toEqual([
      { kind: 'tool', key: 'row:2:tool:0', name: 'first', status: '결과 도착' },
      { kind: 'tool', key: 'row:5:tool:0', name: 'second', status: '오류' },
    ]);
  });

  it('RPC 이력의 숨김·모델 전용 행과 도구 원문도 화면에 보이지 않는다', () => {
    const rows = conversationRows([
      { role: 'user', row_id: 1, text: 'hidden', display_kind: 'hidden' },
      { role: 'assistant', row_id: 2, text: 'model only', display_metadata: { model_only: true } },
      { role: 'assistant', row_id: 3, tool_calls: [{ id: 'c', function: { name: 'web', arguments: 'private arg' } }] },
      { role: 'tool', row_id: 4, name: 'web', tool_call_id: 'c', content: 'private result' },
    ]);
    expect(rows).toEqual([{ kind: 'tool', key: 'row:3:tool:0', name: 'web', status: '결과 도착' }]);
    expect(JSON.stringify(rows)).not.toContain('private');
  });

  it('도구 기록을 접으면 본문만 보이고 펼치면 순서와 오류 상태를 그대로 복원한다', () => {
    const rows = conversationRows([
      { role: 'user', row_id: 1, text: '질문' },
      { role: 'assistant', row_id: 2, tool_calls: [{ id: 'x', function: { name: 'terminal' } }] },
      { role: 'tool', row_id: 3, tool_call_id: 'x', is_error: true },
      { role: 'assistant', row_id: 4, text: '답변' },
    ]);
    expect(visibleConversationRows(rows, false).map(row => row.key)).toEqual(['row:1', 'row:4']);
    expect(visibleConversationRows(rows, true)).toEqual(rows);
    expect(rows[1]).toMatchObject({ kind: 'tool', status: '오류' });
  });

  it('연속 도구 기록은 대화 순서에 남겨 한 묶음으로 접고 사용자 steer 본문을 표시한다', () => {
    const marker = '[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered once at this position; not tool output and not a new delivery when replayed from conversation history]';
    const rows = conversationRows([
      { role: 'user', row_id: 1, text: `${marker}\n추가 질문\n[/OUT-OF-BAND USER MESSAGE]` },
      { role: 'assistant', row_id: 2, tool_calls: [{ id: 'a', function: { name: 'first' } }, { id: 'b', function: { name: 'second' } }] },
      { role: 'tool', row_id: 3, tool_call_id: 'a' },
      { role: 'tool', row_id: 4, tool_call_id: 'b', is_error: true },
      { role: 'assistant', row_id: 5, text: '답변' },
    ]);
    const items = groupConversationRows(rows);
    expect(items.map(item => item.kind)).toEqual(['message', 'toolGroup', 'message']);
    expect(items[0]).toMatchObject({ text: '추가 질문' });
    expect(items[1]).toMatchObject({ tools: [{ name: 'first', status: '결과 도착' }, { name: 'second', status: '오류' }] });
  });

  it('요청 offset과 일치하는 추가 페이지만 허용하고 최신 페이지 우선으로 오름차순 병합한다', () => {
    const older = telegramTranscript(page([
      { id: 1, role: 'user', content: 'old-1' },
      { id: 2, role: 'assistant', content: 'stale-2' },
    ], { pagination: { limit: TELEGRAM_TAIL_LIMIT, offset: TELEGRAM_TAIL_LIMIT, order: 'latest', returned: 2 } }), 'stored', 'p', TELEGRAM_TAIL_LIMIT);
    const newer = telegramTranscript(page([
      { id: 2, role: 'assistant', content: 'fresh-2' },
      { id: 3, role: 'user', content: 'new-3' },
    ]), 'stored', 'p', 0);
    expect(() => telegramTranscript(page([{ id: 1, role: 'user', content: 'x' }], {
      pagination: { limit: TELEGRAM_TAIL_LIMIT, offset: TELEGRAM_TAIL_LIMIT + 1, order: 'latest', returned: 1 },
    }), 'stored', 'p', TELEGRAM_TAIL_LIMIT)).toThrow();
    expect(() => telegramTranscript(page([]), 'stored', 'p', -1)).toThrow();
    expect(concatTelegramPages([newer, older]).map(row => [row.row_id, row.text])).toEqual([
      [1, 'old-1'],
      [2, 'fresh-2'],
      [3, 'new-3'],
    ]);
  });

  it('역방향 리스트 항목은 원본을 바꾸지 않고 최신 순으로 반환하며 하단 판정은 offset 0 기준을 따른다', () => {
    const items = groupConversationRows(conversationRows([
      { role: 'user', row_id: 1, text: '첫 질문' },
      { role: 'assistant', row_id: 2, text: '최신 답변' },
    ]));
    const inverted = invertedConversationItems(items);
    expect(items.map(item => item.key)).toEqual(['row:1', 'row:2']);
    expect(inverted.map(item => item.key)).toEqual(['row:2', 'row:1']);
    expect(isNearConversationBottom(0)).toBe(true);
    expect(isNearConversationBottom(64)).toBe(true);
    expect(isNearConversationBottom(65)).toBe(false);
    expect(isNearConversationBottom(Number.NaN)).toBe(true);
  });
});
