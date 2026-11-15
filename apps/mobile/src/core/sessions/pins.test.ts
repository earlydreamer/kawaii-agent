import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../auth/auth-owner';
import { hydratePins, loadPins, mergePinsWithList, pinScope, savePins, togglePin, type SessionPin } from './pins';

const store = vi.hoisted(() => new Map<string, string>());

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  getItemAsync: async (key: string) => store.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { store.set(key, value); },
  deleteItemAsync: async (key: string) => { store.delete(key); },
}));
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  getRandomBytesAsync: async (length: number) => new Uint8Array(length),
  randomUUID: () => 'state-part',
  digestStringAsync: async () => 'digest',
}));

const KEY = 'kawaii-hermes-pins';
const A = pinScope('https://a.example', 'p1');
const B = pinScope('https://b.example', 'p1');

beforeEach(() => { store.clear(); });

describe('스코프별 저장', () => {
  it('스코프마다 고정 목록이 분리된다', async () => {
    await togglePin(A, { id: 's1' }, true, 1);
    await togglePin(B, { id: 's2' }, true, 2);

    expect((await loadPins(A)).map(pin => pin.id)).toEqual(['s1']);
    expect((await loadPins(B)).map(pin => pin.id)).toEqual(['s2']);
  });

  it('고정하면 pinnedAt과 제목·미리보기를 저장하고 빈 값은 빼며, cron 실행 ID는 source를 cron으로 저장한다', async () => {
    const pins = await togglePin(A, { id: 'cron_job_20261115_093000', title: ' 제목 ', preview: '  ' }, true, 42);

    expect(pins).toEqual([{ id: 'cron_job_20261115_093000', source: 'cron', title: '제목', pinnedAt: 42 }]);
    expect(await loadPins(A)).toEqual(pins);
  });

  it('source가 cron으로 명시되면 cron으로 저장한다', async () => {
    const pins = await togglePin(A, { id: 'x', source: 'cron' }, true, 1);
    expect(pins[0].source).toBe('cron');
  });

  it('이미 고정된 세션을 다시 고정해도 목록이 바뀌지 않는다', async () => {
    await togglePin(A, { id: 's1' }, true, 1);
    const pins = await togglePin(A, { id: 's1' }, true, 99);

    expect(pins).toEqual([{ id: 's1', pinnedAt: 1 }]);
  });

  it('해제하면 항목을 지우고, 스코프가 비면 스코프 키를 지우며, 전체가 비면 저장 항목을 지운다', async () => {
    await togglePin(A, { id: 's1' }, true, 1);
    await togglePin(B, { id: 's2' }, true, 2);

    await togglePin(A, { id: 's1' }, false);
    expect(await loadPins(A)).toEqual([]);
    expect(JSON.parse(store.get(KEY) ?? '{}')).toEqual({ [B]: [{ id: 's2', pinnedAt: 2 }] });

    await togglePin(B, { id: 's2' }, false);
    expect(store.has(KEY)).toBe(false);
  });

  it('손상된 JSON은 빈 목록으로 읽는다', async () => {
    store.set(KEY, '{not json');
    expect(await loadPins(A)).toEqual([]);
  });

  it('스코프당 50개를 넘기면 거부하고 저장하지 않는다', async () => {
    const full: SessionPin[] = Array.from({ length: 50 }, (_, i) => ({ id: `s${i}`, pinnedAt: i }));
    await savePins(A, full);

    await expect(togglePin(A, { id: 'extra' }, true, 1))
      .rejects.toThrow('고정은 스코프당 50개까지야. 먼저 다른 고정을 해제해 줘.');
    expect(await loadPins(A)).toHaveLength(50);
  });

  it('자동 실행 출력(cron_output)은 고정할 수 없다', async () => {
    await expect(togglePin(A, { id: 'cron_output:abc', source: 'cron_output' }, true, 1))
      .rejects.toThrow('자동 실행 출력은 고정할 수 없어.');
    expect(await loadPins(A)).toEqual([]);
  });
});

describe('mergePinsWithList', () => {
  it('목록에 있는 고정은 최신 제목·미리보기로 갱신하고 missing을 지운다', () => {
    const pins: SessionPin[] = [
      { id: 'a', title: '옛 제목', preview: '옛 미리보기', pinnedAt: 1, missing: true },
      { id: 'b', title: '그대로', pinnedAt: 2 },
    ];

    const merged = mergePinsWithList(pins, [{ id: 'a', title: '새 제목', preview: '새 미리보기' }]);

    expect(merged).toEqual([
      { id: 'a', title: '새 제목', preview: '새 미리보기', pinnedAt: 1 },
      { id: 'b', title: '그대로', pinnedAt: 2 },
    ]);
    expect(merged[0]).not.toHaveProperty('missing');
  });

  it('목록 행에 제목이 없으면 기존 제목을 유지한다', () => {
    const merged = mergePinsWithList([{ id: 'a', title: '기존', pinnedAt: 1 }], [{ id: 'a' }]);
    expect(merged[0].title).toBe('기존');
  });
});

describe('hydratePins', () => {
  const profile = 'p1';

  it('목록 밖 고정은 단건 조회로 제목·미리보기를 갱신한다', async () => {
    const detail = vi.fn(async () => ({ id: 'off', profile: 'p1', title: '새 제목', preview: '새 미리보기' }));
    const pins: SessionPin[] = [{ id: 'off', title: '옛', pinnedAt: 5 }];

    const result = await hydratePins(pins, new Set(), detail, profile);

    expect(detail).toHaveBeenCalledWith('off');
    expect(result).toEqual([{ id: 'off', title: '새 제목', preview: '새 미리보기', pinnedAt: 5 }]);
  });

  it('목록에 있는 고정은 단건 조회하지 않는다', async () => {
    const detail = vi.fn(async () => ({}));
    await hydratePins([{ id: 'listed', pinnedAt: 1 }], new Set(['listed']), detail, profile);
    expect(detail).not.toHaveBeenCalled();
  });

  it('응답 id가 다르면(압축 tip) 그 id로 옮기되 pinnedAt은 유지한다', async () => {
    const detail = async () => ({ id: 'tip', profile: 'p1' });
    const result = await hydratePins([{ id: 'old', pinnedAt: 7 }], new Set(), detail, profile);
    expect(result).toEqual([{ id: 'tip', pinnedAt: 7 }]);
  });

  it('이전된 id가 기존 고정과 겹치면 먼저 저장된 항목을 살리고 나머지는 버린다', async () => {
    const detail = async (id: string) => (id === 'old' ? { id: 'tip' } : {});
    const pins: SessionPin[] = [
      { id: 'tip', title: '먼저 저장', pinnedAt: 1 },
      { id: 'old', title: '나중', pinnedAt: 2 },
    ];

    const result = await hydratePins(pins, new Set(['tip']), detail, profile);

    expect(result).toEqual([{ id: 'tip', title: '먼저 저장', pinnedAt: 1 }]);
  });

  it('404·410이면 지우지 않고 missing: true로 표시한다', async () => {
    for (const status of [404, 410]) {
      const detail = async () => { throw new HttpError(status); };
      const result = await hydratePins([{ id: 'gone', pinnedAt: 1 }], new Set(), detail, profile);
      expect(result).toEqual([{ id: 'gone', pinnedAt: 1, missing: true }]);
    }
  });

  it('다른 오류는 고정을 그대로 둔다', async () => {
    const pin: SessionPin = { id: 'x', pinnedAt: 1 };
    const detail = async () => { throw new HttpError(503); };
    expect(await hydratePins([pin], new Set(), detail, profile)).toEqual([pin]);
  });

  it('응답 profile이 다르면 고정을 바꾸지 않는다', async () => {
    const pin: SessionPin = { id: 'x', title: '원래', pinnedAt: 1 };
    const detail = async () => ({ id: 'x', profile: 'other', title: '다른 프로필' });
    expect(await hydratePins([pin], new Set(), detail, profile)).toEqual([pin]);
  });

  it('profile이 없으면 단건 조회 없이 고정을 그대로 돌려준다', async () => {
    const detail = vi.fn(async () => ({}));
    const pins: SessionPin[] = [{ id: 'x', pinnedAt: 1 }];

    expect(await hydratePins(pins, new Set(), detail, undefined)).toEqual(pins);
    expect(detail).not.toHaveBeenCalled();
  });

  it('cron 출처는 단건 응답이나 목록 출처에서 이어받는다', async () => {
    const detail = async () => ({ id: 'job', profile: 'p1', source: 'cron' });
    const result = await hydratePins([{ id: 'job', pinnedAt: 1 }], new Set(), detail, profile);
    expect(result[0].source).toBe('cron');

    const listed = await hydratePins([{ id: 'l', pinnedAt: 1 }], new Set(['l']), async () => ({}), profile, new Map([['l', 'cron']]));
    expect(listed[0].source).toBe('cron');
  });
});
