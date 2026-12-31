import { describe, expect, it, vi } from 'vitest';
import { JsonRpcGatewayError, type ServerRequest } from '../../../../../vendor/hermes-shared/src/json-rpc-channel';
import { normalizeCanonicalPrompt } from '../../../../../src/shared/canonical-protocol';
import { RequestBook } from './request-book';
import { readMobileScheduleSelection, toggleMobileScheduleJob } from './schedule-selection';
import { canonicalPromptWireId, parseServerRequest, parsedRequestFromCanonicalPrompt, type ParsedRequest } from './server-request';

const approvalParams = (sessionId: string, requestId: string) => ({
  session_id: sessionId,
  request_id: requestId,
  choices: ['once', 'deny'],
  command: 'npm test',
});

const clarifyParams = (sessionId: string) => ({
  session_id: sessionId,
  questions: [{ qid: 'q1', question: '어떤 파일?', choices: [], multi_select: false }],
});

function makeRequest(id: string, method: string, params: Record<string, unknown>) {
  const request: ServerRequest = {
    id,
    method,
    params,
    respond: vi.fn(),
    fail: vi.fn(),
  };
  const parsed = parseServerRequest(id, method, params) as ParsedRequest;
  return { request, parsed };
}

function setup(now = 1000) {
  let clock = now;
  const changed = vi.fn();
  const book = new RequestBook({ now: () => clock, changed });
  return {
    book,
    changed,
    tick(ms = 1) {
      clock += ms;
    },
  };
}

describe('RequestBook.add', () => {
  it('처음 보는 요청을 seq 순서대로 목록에 넣고 changed를 한 번 부른다', () => {
    const { book, changed } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    const b = makeRequest('w2', 'clarify', clarifyParams('rt-1'));

    expect(book.add(a.request, a.parsed, 1)).toBe(true);
    expect(book.add(b.request, b.parsed, 1)).toBe(true);

    const list = book.list();
    expect(list.map((entry) => entry.wireId)).toEqual(['w1', 'w2']);
    expect(list[0]).toMatchObject({ seq: 1, generation: 1, stale: false, sending: false, receivedAt: 1000 });
    expect(list[1].seq).toBe(2);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('같은 wire id 재전달은 seq와 receivedAt을 유지하고 stale을 푼다', () => {
    const { book, tick } = setup();
    const first = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    book.add(first.request, first.parsed, 1);
    book.newGeneration(2);
    tick(500);

    const again = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    book.add(again.request, again.parsed, 2);

    const [entry] = book.list();
    expect(entry).toMatchObject({ seq: 1, receivedAt: 1000, generation: 2, stale: false });
  });

  it('응답한 뒤 같은 세대에 같은 wire id가 다시 와도 무시한다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    book.add(a.request, a.parsed, 1);
    book.respond('w1', { choice: 'once', all: false }, 1, true);

    const again = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    expect(book.add(again.request, again.parsed, 1)).toBe(false);
    expect(book.list()).toHaveLength(0);
  });

  it('새 세대 뒤 재전달은 다시 추가한다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    book.add(a.request, a.parsed, 1);
    book.respond('w1', { choice: 'once', all: false }, 1, true);
    book.newGeneration(2);

    const again = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    expect(book.add(again.request, again.parsed, 2)).toBe(true);
    expect(book.list()).toHaveLength(1);
  });
});

describe('RequestBook.cancel', () => {
  it('method 또는 session이 맞지 않으면 무시한다', () => {
    const { book, changed } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    book.add(a.request, a.parsed, 1);
    changed.mockClear();

    expect(book.cancel('w1', 'clarify', 'rt-1')).toBeUndefined();
    expect(book.cancel('w1', 'approval', 'rt-2')).toBeUndefined();
    expect(book.cancel('w1', 'other', 'rt-1')).toBeUndefined();
    expect(book.list()).toHaveLength(1);
    expect(changed).not.toHaveBeenCalled();
  });

  it('맞으면 그 요청만 내리고 내린 항목을 돌려준다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    const b = makeRequest('w2', 'clarify', clarifyParams('rt-1'));
    book.add(a.request, a.parsed, 1);
    book.add(b.request, b.parsed, 1);

    expect(book.cancel('w1', 'approval', 'rt-1')).toMatchObject({ wireId: 'w1', kind: 'approval' });
    expect(book.list().map((entry) => entry.wireId)).toEqual(['w2']);
  });

  it('목록에 없어도 기억해서 같은 세대의 뒤늦은 복사본을 무시한다', () => {
    const { book } = setup();
    expect(book.cancel('w9', 'approval', 'rt-1')).toBeUndefined();

    const late = makeRequest('w9', 'approval', approvalParams('rt-1', 'r9'));
    expect(book.add(late.request, late.parsed, 1)).toBe(false);
    expect(book.list()).toHaveLength(0);
  });
});

describe('RequestBook.cancelApprovals', () => {
  it('같은 세션의 approval만, request_id가 맞는 것만 내린다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    const b = makeRequest('w2', 'approval', approvalParams('rt-1', 'r2'));
    const c = makeRequest('w3', 'approval', approvalParams('rt-2', 'r1'));
    const d = makeRequest('w4', 'clarify', clarifyParams('rt-1'));
    for (const x of [a, b, c, d]) book.add(x.request, x.parsed, 1);

    const removed = book.cancelApprovals('rt-1', ['r1', 'w4']);

    expect(removed.map((entry) => entry.wireId)).toEqual(['w1']);
    expect(book.list().map((entry) => entry.wireId)).toEqual(['w2', 'w3', 'w4']);
  });
});

describe('RequestBook.reconcile', () => {
  it('mark 이전에 받았고 open_requests에 없는 요청만 내린다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    const b = makeRequest('w2', 'approval', approvalParams('rt-1', 'r2'));
    book.add(a.request, a.parsed, 1);
    book.add(b.request, b.parsed, 1);
    const mark = book.mark();
    const c = makeRequest('w3', 'approval', approvalParams('rt-1', 'r3'));
    book.add(c.request, c.parsed, 1);

    const removed = book.reconcile('rt-1', ['w1'], mark);

    expect(removed.map((entry) => entry.wireId)).toEqual(['w2']);
    expect(book.list().map((entry) => entry.wireId)).toEqual(['w1', 'w3']);
  });

  it('openIds가 undefined면 아무것도 바꾸지 않는다', () => {
    const { book, changed } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    book.add(a.request, a.parsed, 1);
    changed.mockClear();

    expect(book.reconcile('rt-1', undefined, book.mark())).toEqual([]);
    expect(book.list()).toHaveLength(1);
    expect(changed).not.toHaveBeenCalled();
  });

  it('재연결 뒤 재전달되지 않은 stale 요청을 그 세션에서 내린다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    const b = makeRequest('w2', 'approval', approvalParams('rt-2', 'r2'));
    book.add(a.request, a.parsed, 1);
    book.add(b.request, b.parsed, 1);
    book.newGeneration(2);

    const removed = book.reconcile('rt-1', [], book.mark());

    expect(removed.map((entry) => entry.wireId)).toEqual(['w1']);
    expect(book.list().map((entry) => entry.wireId)).toEqual(['w2']);
  });
});

describe('RequestBook.respond', () => {
  it('연결이 닫혀 있으면 보내지 않고 거절하며 목록에 남긴다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    book.add(a.request, a.parsed, 1);

    expect(() => book.respond('w1', { choice: 'once', all: false }, 1, false)).toThrow(
      '연결이 바뀌어 답을 보내지 못했어요. 다시 연결되면 요청을 다시 확인해주세요.',
    );
    expect(a.request.respond).not.toHaveBeenCalled();
    expect(book.list()).toHaveLength(1);
  });

  it('세대가 다르면 거절한다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    book.add(a.request, a.parsed, 1);

    expect(() => book.respond('w1', { choice: 'once', all: false }, 2, true)).toThrow(
      '연결이 바뀌어 답을 보내지 못했어요. 다시 연결되면 요청을 다시 확인해주세요.',
    );
  });

  it('stale 요청은 답할 수 없다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    book.add(a.request, a.parsed, 1);
    book.newGeneration(2);

    expect(() => book.respond('w1', { choice: 'once', all: false }, 1, true)).toThrow(
      '연결이 바뀌어 답을 보내지 못했어요. 다시 연결되면 요청을 다시 확인해주세요.',
    );
  });

  it('전송 중에는 두 번 보내지 않는다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    book.add(a.request, a.parsed, 1);
    let nested: unknown;
    vi.mocked(a.request.respond).mockImplementation(() => {
      try {
        book.respond('w1', { choice: 'deny', all: false }, 1, true);
      } catch (error) {
        nested = error;
      }
    });

    book.respond('w1', { choice: 'once', all: false }, 1, true);

    expect(a.request.respond).toHaveBeenCalledTimes(1);
    expect((nested as Error).message).toBe('응답을 보내는 중이에요.');
    expect(book.list()).toHaveLength(0);
  });

  it('모르는 wire id면 이미 처리된 요청으로 거절한다', () => {
    const { book } = setup();
    expect(() => book.respond('nope', { choice: 'once', all: false }, 1, true)).toThrow('이미 처리된 요청이에요.');
  });

  it('request.respond가 던지면 항목을 남기고 전송 표시를 되돌린 뒤 다시 던진다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    vi.mocked(a.request.respond).mockImplementation(() => {
      throw new Error('boom');
    });
    book.add(a.request, a.parsed, 1);

    expect(() => book.respond('w1', { choice: 'once', all: false }, 1, true)).toThrow('boom');
    const [entry] = book.list();
    expect(entry).toMatchObject({ wireId: 'w1', sending: false });

    vi.mocked(a.request.respond).mockImplementation(() => undefined);
    book.respond('w1', { choice: 'once', all: false }, 1, true);
    expect(book.list()).toHaveLength(0);
  });
});

describe('RequestBook.dropStale', () => {
  it('stale이고 유지 세션에 없는 요청만 내린다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    const b = makeRequest('w2', 'approval', approvalParams('rt-2', 'r2'));
    book.add(a.request, a.parsed, 1);
    book.add(b.request, b.parsed, 1);
    book.newGeneration(2);
    const again = makeRequest('w3', 'approval', approvalParams('rt-3', 'r3'));
    book.add(again.request, again.parsed, 2);

    const removed = book.dropStale(new Set(['rt-1']));

    expect(removed.map((entry) => entry.wireId)).toEqual(['w2']);
    expect(book.list().map((entry) => entry.wireId)).toEqual(['w1', 'w3']);
  });
});

describe('대조로 내린 요청의 재전달', () => {
  it('reconcile로 내린 wire id는 같은 세대에서 다시 add하면 받는다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    book.add(a.request, a.parsed, 1);
    book.reconcile('rt-1', [], book.mark());
    expect(book.list()).toEqual([]);

    expect(book.add(a.request, a.parsed, 1)).toBe(true);
    expect(book.list().map((entry) => entry.wireId)).toEqual(['w1']);
  });

  it('dropStale로 내린 wire id는 같은 세대에서 다시 add하면 받는다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    book.add(a.request, a.parsed, 1);
    book.newGeneration(2);
    book.dropStale(new Set());
    expect(book.list()).toEqual([]);

    expect(book.add(a.request, a.parsed, 2)).toBe(true);
    expect(book.list().map((entry) => entry.wireId)).toEqual(['w1']);
  });

  it('cancelApprovals로 내린 wire id는 계속 무시한다', () => {
    const { book } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    book.add(a.request, a.parsed, 1);
    book.cancelApprovals('rt-1', ['r1']);

    expect(book.add(a.request, a.parsed, 1)).toBe(false);
  });
});

describe('RequestBook.newGeneration', () => {
  it('이전 세대 요청을 stale로 표시하고 changed를 한 번 부른다', () => {
    const { book, changed } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    book.add(a.request, a.parsed, 1);
    changed.mockClear();

    book.newGeneration(2);

    expect(book.list()[0].stale).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

describe('RequestBook.forSession and clear', () => {
  it('세션별로 거르고 clear는 모두 비운다', () => {
    const { book, changed } = setup();
    const a = makeRequest('w1', 'approval', approvalParams('rt-1', 'r1'));
    const b = makeRequest('w2', 'approval', approvalParams('rt-2', 'r2'));
    book.add(a.request, a.parsed, 1);
    book.add(b.request, b.parsed, 1);

    expect(book.forSession('rt-2').map((entry) => entry.wireId)).toEqual(['w2']);

    changed.mockClear();
    book.clear();
    expect(book.list()).toHaveLength(0);
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

describe('RequestBook canonical prompts', () => {
  function makeCanonicalApproval(sessionId: string, promptId: string, generation = 2) {
    const prompt = normalizeCanonicalPrompt('approval', sessionId, {
      prompt_id: promptId,
      execution_generation: generation,
      command: 'echo hi',
      choices: ['once', 'deny'],
    })!;
    return parsedRequestFromCanonicalPrompt(prompt)!;
  }

  it('legacy reconcile는 canonical 프롬프트를 내리지 않고 reconcilePrompts는 누락 항목을 정리한다', () => {
    const { book } = setup();
    const srv = makeRequest('srv-1', 'approval', approvalParams('rt-1', 'r1'));
    const p1 = makeCanonicalApproval('rt-1', 'ap-1');
    const p2 = makeCanonicalApproval('rt-1', 'ap-2');
    book.add(srv.request, srv.parsed, 1);
    book.addPrompt(p1, 1);
    book.addPrompt(p2, 1);

    book.reconcile('rt-1', [], book.mark());
    expect(book.list().map(entry => entry.wireId)).toEqual([p1.wireId, p2.wireId]);

    const removed = book.reconcilePrompts('rt-1', [p2], 1);
    expect(removed.map(entry => entry.wireId)).toEqual([p1.wireId]);
    expect(book.list().map(entry => entry.wireId)).toEqual([p2.wireId]);
  });

  it('settlePrompt는 canonical 항목만 정리하고 같은 세대 재등록을 막는다', () => {
    const { book } = setup();
    const srv = makeRequest(canonicalPromptWireId('approval', 'ap-1'), 'approval', approvalParams('rt-1', 'ap-1'));
    book.add(srv.request, srv.parsed, 1);
    expect(book.settlePrompt(srv.parsed.wireId, 'approval', 'rt-1')).toBeUndefined();
    expect(book.list()).toHaveLength(1);

    book.clear();
    const p1 = makeCanonicalApproval('rt-1', 'ap-1');
    book.addPrompt(p1, 1);
    expect(book.settlePrompt(p1.wireId, 'approval', 'rt-1')).toMatchObject({ wireId: p1.wireId });
    expect(book.addPrompt(p1, 1)).toBe(false);
  });

  it('canonical respond는 성공 시 제거하고, 4001 만료 시 카드 제거 후 안내하며, 일반 오류 시 sending을 푼다', async () => {
    const { book } = setup();
    const p1 = makeCanonicalApproval('rt-1', 'ap-1');
    book.addPrompt(p1, 1);
    await book.respond(p1.wireId, {}, 1, true, async () => ({ ok: true }));
    expect(book.list()).toHaveLength(0);

    const p2 = makeCanonicalApproval('rt-1', 'ap-2');
    book.addPrompt(p2, 1);
    await expect(book.respond(p2.wireId, {}, 1, true, async () => {
      throw new JsonRpcGatewayError('expired', { code: 4001, data: { reason: 'approval_not_pending' } });
    })).rejects.toThrow('이 요청은 이미 만료됐어요. 다시 연결해 상태를 확인해주세요.');
    expect(book.list()).toHaveLength(0);

    const pEpoch = makeCanonicalApproval('rt-1', 'ap-epoch');
    book.addPrompt(pEpoch, 1);
    await expect(book.respond(pEpoch.wireId, {}, 1, true, async () => {
      throw new JsonRpcGatewayError('stale epoch', { code: 4001, data: { reason: 'stale_epoch' } });
    })).rejects.toThrow('이 요청은 이미 만료됐어요. 다시 연결해 상태를 확인해주세요.');
    expect(book.list()).toHaveLength(0);

    const p3 = makeCanonicalApproval('rt-1', 'ap-3');
    book.addPrompt(p3, 1);
    await expect(book.respond(p3.wireId, {}, 1, true, async () => {
      throw new Error('network');
    })).rejects.toThrow('network');
    expect(book.list()[0]).toMatchObject({ wireId: p3.wireId, sending: false });
  });
});

describe('RequestBook 전송 실패와 권위 있는 재전달', () => {
  it('respond()가 false를 반환하면 카드를 유지하고 sending을 풀어 다시 시도할 수 있게 한다', async () => {
    const { book } = setup();
    const first = makeRequest('w-send', 'approval', approvalParams('rt-1', 'r-send'));
    vi.mocked(first.request.respond).mockReturnValueOnce(false).mockReturnValueOnce(true);
    book.add(first.request, first.parsed, 1);

    expect(() => book.respond('w-send', { choice: 'once', all: false }, 1, true))
      .toThrow('응답을 보내지 못했어요.');
    expect(book.list()[0]).toMatchObject({ wireId: 'w-send', sending: false });

    await book.respond('w-send', { choice: 'once', all: false }, 1, true);
    expect(book.list()).toHaveLength(0);
  });

  it('응답 후 일반 중복은 무시하지만 replayed: true 재전달은 다시 열고 cancel된 요청은 막는다', async () => {
    const { book } = setup();
    const req = makeRequest('w-replay', 'approval', approvalParams('rt-1', 'r-replay'));
    book.add(req.request, req.parsed, 1);
    await book.respond('w-replay', { choice: 'once', all: false }, 1, true);

    expect(book.add(req.request, req.parsed, 1)).toBe(false);
    expect(book.add({ ...req.request, replayed: true }, req.parsed, 1)).toBe(true);
    expect(book.list().map((entry) => entry.wireId)).toEqual(['w-replay']);

    book.cancel('w-replay', 'approval', 'rt-1');
    expect(book.add({ ...req.request, replayed: true }, req.parsed, 1)).toBe(false);
    expect(book.list()).toHaveLength(0);
  });

  it('replayed 재전달 시 이전 배치 선택을 보존하고 reconcile·clear(빈 상태 포함)에서 비운다', async () => {
    const { book } = setup();
    const jobs = [
      { index: 1, name: '아침', summary: '매일' },
      { index: 2, name: '저녁', summary: '매일' },
    ];
    const req = makeRequest('w-sel', 'approval', { ...approvalParams('rt-1', 'r-sel'), kind: 'schedule', jobs });
    book.add(req.request, req.parsed, 1);
    toggleMobileScheduleJob('w-sel', jobs, 2);
    expect(readMobileScheduleSelection('w-sel', jobs)).toEqual([1]);

    await book.respond('w-sel', { choice: 'once', all: false, include: [1] }, 1, true);
    expect(book.add({ ...req.request, replayed: true }, req.parsed, 1)).toBe(true);
    expect(readMobileScheduleSelection('w-sel', jobs)).toEqual([1]);

    book.reconcile('rt-1', [], book.mark());
    expect(readMobileScheduleSelection('w-sel', jobs)).toEqual([1, 2]);

    book.add(req.request, req.parsed, 1);
    toggleMobileScheduleJob('w-sel', jobs, 1);
    book.reconcile('rt-1', [], book.mark());
    toggleMobileScheduleJob('w-orphan', jobs, 2);
    expect(readMobileScheduleSelection('w-orphan', jobs)).toEqual([1]);
    book.clear();
    expect(readMobileScheduleSelection('w-orphan', jobs)).toEqual([1, 2]);
  });

  it('응답 후 재전달 없이 reconcile되거나 새 세대 dropStale로 내려가면 선택을 정리하고, 새 세대 재전달은 보존한다', async () => {
    const { book } = setup();
    const jobs = [
      { index: 1, name: '아침', summary: '매일' },
      { index: 2, name: '저녁', summary: '매일' },
    ];
    const req1 = makeRequest('w-no-replay', 'approval', { ...approvalParams('rt-1', 'r-1'), kind: 'schedule', jobs });
    book.add(req1.request, req1.parsed, 1);
    toggleMobileScheduleJob('w-no-replay', jobs, 2);
    await book.respond('w-no-replay', { choice: 'once', all: false, include: [1] }, 1, true);
    book.reconcile('rt-1', [], book.mark());
    expect(readMobileScheduleSelection('w-no-replay', jobs)).toEqual([1, 2]);

    const req2 = makeRequest('w-stale-drop', 'approval', { ...approvalParams('rt-1', 'r-2'), kind: 'schedule', jobs });
    book.add(req2.request, req2.parsed, 1);
    toggleMobileScheduleJob('w-stale-drop', jobs, 2);
    await book.respond('w-stale-drop', { choice: 'once', all: false, include: [1] }, 1, true);
    book.newGeneration(2);
    book.dropStale(new Set());
    expect(readMobileScheduleSelection('w-stale-drop', jobs)).toEqual([1, 2]);

    const req3 = makeRequest('w-gen-replay', 'approval', { ...approvalParams('rt-1', 'r-3'), kind: 'schedule', jobs });
    book.add(req3.request, req3.parsed, 1);
    toggleMobileScheduleJob('w-gen-replay', jobs, 2);
    await book.respond('w-gen-replay', { choice: 'once', all: false, include: [1] }, 1, true);
    book.newGeneration(2);
    expect(readMobileScheduleSelection('w-gen-replay', jobs)).toEqual([1]);
    expect(book.add(req3.request, req3.parsed, 2)).toBe(true);
    expect(readMobileScheduleSelection('w-gen-replay', jobs)).toEqual([1]);
    book.reconcile('rt-1', [], book.mark());
    expect(readMobileScheduleSelection('w-gen-replay', jobs)).toEqual([1, 2]);
  });

  it('응답 후 같은 세대 reconcile은 선택을 지우되 replayed 재전달을 허용하고, 새 세대 approval.cancelled도 정리·차단한다', async () => {
    const { book } = setup();
    const jobs = [
      { index: 1, name: '아침', summary: '매일' },
      { index: 2, name: '저녁', summary: '매일' },
    ];
    const req1 = makeRequest('w-rec-replay', 'approval', { ...approvalParams('rt-1', 'r-rr'), kind: 'schedule', jobs });
    book.add(req1.request, req1.parsed, 1);
    toggleMobileScheduleJob('w-rec-replay', jobs, 2);
    await book.respond('w-rec-replay', { choice: 'once', all: false, include: [1] }, 1, true);
    book.reconcile('rt-1', [], book.mark());
    expect(readMobileScheduleSelection('w-rec-replay', jobs)).toEqual([1, 2]);
    expect(book.add(req1.request, req1.parsed, 1)).toBe(false);
    expect(book.add({ ...req1.request, replayed: true }, req1.parsed, 1)).toBe(true);
    expect(book.list().map((item) => item.wireId)).toEqual(['w-rec-replay']);

    // R4-04: cancelApprovals after newGeneration clears held selection and blocks replay (both alone and after open reconcile).
    const req2 = makeRequest('w-gen-cancel', 'approval', { ...approvalParams('rt-1', 'r-gc'), kind: 'schedule', jobs });
    book.add(req2.request, req2.parsed, 1);
    toggleMobileScheduleJob('w-gen-cancel', jobs, 2);
    await book.respond('w-gen-cancel', { choice: 'once', all: false, include: [1] }, 1, true);
    book.newGeneration(2);
    book.cancelApprovals('rt-1', ['r-gc']);
    expect(readMobileScheduleSelection('w-gen-cancel', jobs)).toEqual([1, 2]);
    expect(book.add({ ...req2.request, replayed: true }, req2.parsed, 2)).toBe(false);

    const req3 = makeRequest('w-gen-open-cancel', 'approval', { ...approvalParams('rt-1', 'r-goc'), kind: 'schedule', jobs });
    book.add(req3.request, req3.parsed, 1);
    toggleMobileScheduleJob('w-gen-open-cancel', jobs, 2);
    await book.respond('w-gen-open-cancel', { choice: 'once', all: false, include: [1] }, 1, true);
    book.newGeneration(2);
    book.reconcile('rt-1', ['w-gen-open-cancel'], book.mark());
    expect(readMobileScheduleSelection('w-gen-open-cancel', jobs)).toEqual([1]);
    book.cancelApprovals('rt-1', ['r-goc']);
    expect(readMobileScheduleSelection('w-gen-open-cancel', jobs)).toEqual([1, 2]);
    expect(book.add({ ...req3.request, replayed: true }, req3.parsed, 2)).toBe(false);
  });

  it('빈 reconcile과 세대 교체를 거쳐도 후속 approval.cancelled가 재등록을 차단하고 선택을 정리한다', async () => {
    const { book } = setup();
    const jobs = [
      { index: 1, name: '아침', summary: '매일' },
      { index: 2, name: '저녁', summary: '매일' },
    ];

    // Order 1: newGeneration -> empty reconcile -> cancelApprovals -> replayed add blocked.
    const req1 = makeRequest('w-gen-empty-cancel', 'approval', { ...approvalParams('rt-1', 'r-gec'), kind: 'schedule', jobs });
    book.add(req1.request, req1.parsed, 1);
    toggleMobileScheduleJob('w-gen-empty-cancel', jobs, 2);
    await book.respond('w-gen-empty-cancel', { choice: 'once', all: false, include: [1] }, 1, true);
    book.newGeneration(2);
    book.reconcile('rt-1', [], book.mark());
    expect(readMobileScheduleSelection('w-gen-empty-cancel', jobs)).toEqual([1, 2]);
    book.cancelApprovals('rt-1', ['r-gec']);
    expect(book.add({ ...req1.request, replayed: true }, req1.parsed, 2)).toBe(false);

    // Order 2: empty reconcile -> newGeneration -> cancelApprovals -> replayed add blocked.
    const req2 = makeRequest('w-empty-gen-cancel', 'approval', { ...approvalParams('rt-1', 'r-egc'), kind: 'schedule', jobs });
    book.add(req2.request, req2.parsed, 1);
    toggleMobileScheduleJob('w-empty-gen-cancel', jobs, 2);
    await book.respond('w-empty-gen-cancel', { choice: 'once', all: false, include: [1] }, 1, true);
    book.reconcile('rt-1', [], book.mark());
    expect(readMobileScheduleSelection('w-empty-gen-cancel', jobs)).toEqual([1, 2]);
    book.newGeneration(2);
    book.cancelApprovals('rt-1', ['r-egc']);
    expect(book.add({ ...req2.request, replayed: true }, req2.parsed, 2)).toBe(false);
  });

  it('expectedSeq가 맞지 않으면 같은 wireId로 재등록된 요청에 응답하지 않는다', async () => {
    const { book } = setup();
    const first = makeRequest('w-seq', 'approval', approvalParams('rt-1', 'r-seq-1'));
    book.add(first.request, first.parsed, 1);
    const seq1 = book.list()[0].seq;
    await book.respond('w-seq', { choice: 'once', all: false }, 1, true, undefined, seq1);
    book.add({ ...first.request, replayed: true }, first.parsed, 1);
    const seq2 = book.list()[0].seq;
    expect(seq2).not.toBe(seq1);
    expect(() => book.respond('w-seq', { choice: 'deny', all: false }, 1, true, undefined, seq1)).toThrow('이미 처리된 요청이에요.');
    expect(book.list()[0].seq).toBe(seq2);
  });

  it('canonical respond 시작과 일반 실패 복구 시 changed()를 호출해 sending 상태를 발행한다', async () => {
    const { book, changed } = setup();
    book.addPrompt({
      wireId: 'canonical:approval:p1',
      kind: 'approval',
      source: 'canonical-prompt',
      runtimeSessionId: 'rt-1',
      requestId: 'p1',
      promptId: 'p1',
      executionGeneration: 1,
      choices: ['once', 'deny'],
      questions: [],
    }, 1);
    changed.mockClear();
    let rejectSend: (reason: Error) => void = () => undefined;
    const sending = book.respond(
      'canonical:approval:p1',
      {},
      1,
      true,
      () => new Promise((_resolve, reject) => { rejectSend = reject; }),
    );
    expect(book.list()[0].sending).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    rejectSend(new Error('temporary failure'));
    await expect(sending).rejects.toThrow('temporary failure');
    expect(book.list()[0].sending).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
  });
});
