import { describe, expect, it, vi } from 'vitest';
import { HttpError } from '../auth/auth-owner';
import { CronAuthority, CronAuthorityFailure, ReadOnlyCronError } from './cron-authority';

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  getRandomBytesAsync: async (length: number) => new Uint8Array(length),
  randomUUID: () => 'state-part',
  digestStringAsync: async () => 'digest',
}));

const PROFILE = 'p1';
/** 일반 대화 세션 id. cron 실행 id 패턴이 아니다. */
const CHAT_ID = 'chat-1';
/** 스케줄러가 만든 저장 id. 목록 힌트 없이도 cron으로 판정된다. */
const RUN_ID = 'cron_daily_20260101_120000';
const NOW_MS = 1_700_000_000_000;
const NOW_SEC = NOW_MS / 1000;

const READ_ONLY_MESSAGE = '이 예약 실행은 읽기 전용이야. 스케줄러 소유나 정상 종료를 확인하지 못했어. 작업 이력에서 내용을 확인해줘.';
const AUTH_MESSAGE = '예약 실행 상태를 읽을 권한이 없어. 로그인을 확인해줘.';
const INVALID_MESSAGE = '예약 실행 응답의 대상과 형식을 확인하지 못했어. 다시 불러와줘.';
const CONNECTION_MESSAGE = '예약 실행 상태를 확인하는 동안 연결이 바뀌었어. 다시 확인해줘.';
const SUPERSEDED_MESSAGE = '더 최근 예약 실행 상태가 확인됐어. 입력을 확인하고 다시 보내줘.';

/** 데스크톱 row처럼 id와 profile을 가진 단건 응답. */
const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, profile: PROFILE, ...extra });

function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** 세대 값은 테스트가 바꿀 수 있게 클로저로 둔다. */
function setup(detail: (id: string, profile: string) => Promise<unknown>) {
  const state = { generation: 1 };
  const detailSpy = vi.fn(detail);
  const authority = new CronAuthority({ detail: detailSpy, generation: () => state.generation, now: () => NOW_MS });
  return { authority, detailSpy, state };
}

/** 같은 id를 먼저 cron으로 확인해 이후 호출이 게이트되게 한다. */
async function observeWritable(authority: CronAuthority, id: string) {
  await authority.requireWritable(id, PROFILE, 1, {});
}

describe('CronAuthority.isKnownCron', () => {
  it('cron 실행 id 패턴이면 cron으로 본다', () => {
    const { authority } = setup(async () => row(RUN_ID));
    expect(authority.isKnownCron(RUN_ID, {})).toBe(true);
    expect(authority.isKnownCron(CHAT_ID, {})).toBe(false);
  });

  it('목록 또는 저장소 힌트가 cron이면 cron으로 본다', () => {
    const { authority } = setup(async () => row(CHAT_ID));
    expect(authority.isKnownCron(CHAT_ID, { listedSource: 'cron' })).toBe(true);
    expect(authority.isKnownCron(CHAT_ID, { storedSource: 'cron' })).toBe(true);
    expect(authority.isKnownCron('chat-2', { listedSource: 'cli', storedSource: 'cli' })).toBe(false);
  });

  it('목록에서 cron으로 기억된 id는 힌트 없이도 cron이다', () => {
    const { authority } = setup(async () => row(CHAT_ID));
    authority.isKnownCron(CHAT_ID, { listedSource: 'cron' });
    expect(authority.isKnownCron(CHAT_ID, {})).toBe(true);
  });

  it('이전에 row source가 cron으로 확인된 id는 힌트 없이도 cron이다', async () => {
    const { authority } = setup(async () => row(CHAT_ID, { source: 'cron', scheduler_owned: true }));
    authority.isKnownCron(CHAT_ID, { listedSource: 'cron' });
    await observeWritable(authority, CHAT_ID);
    expect(authority.isKnownCron(CHAT_ID, {})).toBe(true);
  });
});

describe('CronAuthority.requireWritable', () => {
  it('목록에서 cron으로 기억된 id가 cron_output이면 실행 id 패턴이 아니어도 읽기 전용이다', async () => {
    const { authority, detailSpy } = setup(async () => row(CHAT_ID, { source: 'cron_output', scheduler_owned: true }));
    authority.isKnownCron(CHAT_ID, { listedSource: 'cron' });
    await expect(authority.requireWritable(CHAT_ID, PROFILE, 1, {})).rejects.toThrow(ReadOnlyCronError);
    expect(detailSpy).toHaveBeenCalledTimes(1);
  });

  it('패턴이 아닌 id도 requireWritable에 전달된 목록 cron 힌트만으로 조회하고 게이트한다', async () => {
    const { authority, detailSpy } = setup(async () => row(CHAT_ID, { source: 'cron_output' }));
    await expect(authority.requireWritable(CHAT_ID, PROFILE, 1, { listedSource: 'cron' })).rejects.toThrow(ReadOnlyCronError);
    expect(detailSpy).toHaveBeenCalledTimes(1);
  });

  it('reset 뒤에도 전달된 저장소 cron 힌트로 다시 조회하고 게이트한다', async () => {
    const { authority, detailSpy } = setup(async () => row(CHAT_ID, { source: 'cron_output' }));
    await expect(authority.requireWritable(CHAT_ID, PROFILE, 1, { storedSource: 'cron' })).rejects.toThrow(ReadOnlyCronError);
    authority.reset();
    await expect(authority.requireWritable(CHAT_ID, PROFILE, 1, { storedSource: 'cron' })).rejects.toThrow(ReadOnlyCronError);
    expect(detailSpy).toHaveBeenCalledTimes(2);
  });

  it('패턴이 아니고 cron 힌트가 없으면 조회 없이 통과한다', async () => {
    const { authority, detailSpy } = setup(async () => row(CHAT_ID, { source: 'cron_output' }));
    await expect(authority.requireWritable(CHAT_ID, PROFILE, 1, { listedSource: 'cli', storedSource: 'cli' })).resolves.toBeUndefined();
    expect(detailSpy).not.toHaveBeenCalled();
  });

  it('cron으로 알려지지 않은 id는 조회 없이 통과한다', async () => {
    const { authority, detailSpy } = setup(async () => row(CHAT_ID));
    await expect(authority.requireWritable(CHAT_ID, PROFILE, 1, {})).resolves.toBeUndefined();
    expect(detailSpy).not.toHaveBeenCalled();
  });

  it('source가 cron_output이면 스케줄러 소유여도 읽기 전용이다', async () => {
    const { authority } = setup(async () => row(RUN_ID, { source: 'cron_output', scheduler_owned: true }));
    await expect(authority.requireWritable(RUN_ID, PROFILE, 1, {})).rejects.toThrow(ReadOnlyCronError);
    await expect(authority.requireWritable(RUN_ID, PROFILE, 1, {})).rejects.toThrow(READ_ONLY_MESSAGE);
    expect(authority.readOnly(RUN_ID)).toBe(true);
  });

  it('source가 cron이고 스케줄러 소유가 아니면 읽기 전용이다', async () => {
    const { authority } = setup(async () => row(RUN_ID, { source: 'cron', scheduler_owned: false }));
    await expect(authority.requireWritable(RUN_ID, PROFILE, 1, {})).rejects.toThrow(ReadOnlyCronError);
    expect(authority.readOnly(RUN_ID)).toBe(true);
  });

  it('source가 cron이고 종료 시각이 있으면 쓰기 가능하다', async () => {
    const { authority } = setup(async () => row(RUN_ID, { source: 'cron', ended_at: NOW_SEC - 5, is_active: false }));
    await expect(authority.requireWritable(RUN_ID, PROFILE, 1, {})).resolves.toBeUndefined();
    expect(authority.readOnly(RUN_ID)).toBe(false);
  });

  it('source가 비었고 판정할 활동 정보가 없으면 읽기 전용이다', async () => {
    const { authority } = setup(async () => row(RUN_ID, { source: '', is_active: false }));
    await expect(authority.requireWritable(RUN_ID, PROFILE, 1, {})).rejects.toThrow(ReadOnlyCronError);
  });

  it('source가 없어도 스케줄러 소유면 쓰기 가능하다', async () => {
    const { authority } = setup(async () => row(RUN_ID, { scheduler_owned: true }));
    await expect(authority.requireWritable(RUN_ID, PROFILE, 1, {})).resolves.toBeUndefined();
  });

  it('source가 cron이 아닌 다른 값이면 쓰기 가능하다', async () => {
    const { authority } = setup(async () => row(RUN_ID, { source: 'cli', is_active: false }));
    await expect(authority.requireWritable(RUN_ID, PROFILE, 1, {})).resolves.toBeUndefined();
    expect(authority.readOnly(RUN_ID)).toBe(false);
  });

  it('최근 활동 시각이 300초 안이면 cron 실행을 쓰기 가능으로 본다', async () => {
    const { authority } = setup(async () => row(RUN_ID, { source: 'cron', last_active: NOW_SEC - 10 }));
    await expect(authority.requireWritable(RUN_ID, PROFILE, 1, {})).resolves.toBeUndefined();
  });

  it('최근 활동 시각이 300초를 넘으면 읽기 전용이다', async () => {
    const { authority } = setup(async () => row(RUN_ID, { source: 'cron', last_active: NOW_SEC - 400 }));
    await expect(authority.requireWritable(RUN_ID, PROFILE, 1, {})).rejects.toThrow(ReadOnlyCronError);
  });

  it('profile이 없으면 조회하지 않고 읽기 전용으로 막는다', async () => {
    const { authority, detailSpy } = setup(async () => row(RUN_ID, { source: 'cron', scheduler_owned: true }));
    await expect(authority.requireWritable(RUN_ID, undefined, 1, {})).rejects.toThrow(ReadOnlyCronError);
    expect(detailSpy).not.toHaveBeenCalled();
  });

  it('처음 보는 id의 일반 읽기 실패는 읽기 전용이다', async () => {
    const { authority, detailSpy } = setup(async () => { throw new Error('network'); });
    await expect(authority.requireWritable(RUN_ID, PROFILE, 1, {})).rejects.toThrow(ReadOnlyCronError);
    expect(detailSpy).toHaveBeenCalledTimes(1);
  });

  it('같은 세대의 이전 쓰기 가능 판정은 일반 읽기 실패 뒤에도 유지된다', async () => {
    let fail = false;
    const { authority } = setup(async () => {
      if (fail) throw new Error('network');
      return row(RUN_ID, { source: 'cron', scheduler_owned: true });
    });
    await authority.requireWritable(RUN_ID, PROFILE, 1, {});
    fail = true;
    await expect(authority.requireWritable(RUN_ID, PROFILE, 1, {})).resolves.toBeUndefined();
    expect(authority.readOnly(RUN_ID)).toBe(false);
  });

  it('같은 세대의 이전 읽기 전용 판정은 일반 읽기 실패 뒤에도 유지된다', async () => {
    let fail = false;
    const { authority } = setup(async () => {
      if (fail) throw new Error('network');
      return row(RUN_ID, { source: 'cron', scheduler_owned: false });
    });
    await expect(authority.requireWritable(RUN_ID, PROFILE, 1, {})).rejects.toThrow(ReadOnlyCronError);
    fail = true;
    await expect(authority.requireWritable(RUN_ID, PROFILE, 1, {})).rejects.toThrow(ReadOnlyCronError);
  });

  it.each([401, 403])('HTTP %i이면 판정을 지우고 auth 실패를 던진다', async (status) => {
    let fail = false;
    const { authority } = setup(async () => {
      if (fail) throw new HttpError(status);
      return row(RUN_ID, { source: 'cron', scheduler_owned: true });
    });
    await authority.requireWritable(RUN_ID, PROFILE, 1, {});
    fail = true;
    const error = await authority.requireWritable(RUN_ID, PROFILE, 1, {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CronAuthorityFailure);
    expect((error as CronAuthorityFailure).kind).toBe('auth');
    expect((error as Error).message).toBe(AUTH_MESSAGE);
    expect(authority.readOnly(RUN_ID)).toBeUndefined();
  });

  it('401·403이 아닌 HTTP 오류는 일반 읽기 실패로 취급한다', async () => {
    const { authority } = setup(async () => { throw new HttpError(500); });
    await expect(authority.requireWritable(RUN_ID, PROFILE, 1, {})).rejects.toThrow(ReadOnlyCronError);
  });

  it.each([
    ['null', null],
    ['배열', []],
    ['문자열', 'row'],
  ])('응답이 객체가 아니면(%s) 판정을 지우고 invalid 실패를 던진다', async (_label, value) => {
    let next: unknown = row(RUN_ID, { source: 'cron', scheduler_owned: true });
    const { authority } = setup(async () => next);
    await authority.requireWritable(RUN_ID, PROFILE, 1, {});
    next = value;
    const error = await authority.requireWritable(RUN_ID, PROFILE, 1, {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CronAuthorityFailure);
    expect((error as CronAuthorityFailure).kind).toBe('invalid');
    expect((error as Error).message).toBe(INVALID_MESSAGE);
    expect(authority.readOnly(RUN_ID)).toBeUndefined();
  });

  it('응답 profile이 요청 profile과 다르면 판정을 지우고 invalid 실패를 던진다', async () => {
    const { authority } = setup(async () => ({ id: RUN_ID, profile: 'other', source: 'cron', scheduler_owned: true }));
    const error = await authority.requireWritable(RUN_ID, PROFILE, 1, {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CronAuthorityFailure);
    expect((error as CronAuthorityFailure).kind).toBe('invalid');
    expect((error as Error).message).toBe(INVALID_MESSAGE);
    expect(authority.readOnly(RUN_ID)).toBeUndefined();
  });

  it('조회 도중 세대가 바뀌면 판정을 저장하지 않고 연결 변경 오류를 던진다', async () => {
    const pending = deferred<unknown>();
    const { authority, state } = setup(() => pending.promise);
    const call = authority.requireWritable(RUN_ID, PROFILE, 1, {});
    state.generation = 2;
    pending.resolve(row(RUN_ID, { source: 'cron', scheduler_owned: true }));
    await expect(call).rejects.toThrow(CONNECTION_MESSAGE);
    expect(authority.readOnly(RUN_ID)).toBeUndefined();
  });

  it('조회 실패와 세대 변경이 겹치면 연결 변경 오류를 우선한다', async () => {
    const pending = deferred<unknown>();
    const { authority, state } = setup(() => pending.promise);
    const call = authority.requireWritable(RUN_ID, PROFILE, 1, {});
    state.generation = 2;
    pending.reject(new HttpError(401));
    await expect(call).rejects.toThrow(CONNECTION_MESSAGE);
  });

  it('같은 id의 더 최근 확인이 끝나면 이전 응답은 무시된다', async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const queue = [first, second];
    const { authority } = setup(() => queue.shift()!.promise);
    const older = authority.requireWritable(RUN_ID, PROFILE, 1, {});
    const newer = authority.requireWritable(RUN_ID, PROFILE, 1, {});
    second.resolve(row(RUN_ID, { source: 'cron', scheduler_owned: true }));
    await expect(newer).resolves.toBeUndefined();
    first.resolve(row(RUN_ID, { source: 'cron', scheduler_owned: false }));
    await expect(older).rejects.toThrow(SUPERSEDED_MESSAGE);
    expect(authority.readOnly(RUN_ID)).toBe(false);
  });

  it('더 최근 확인이 있으면 이전 읽기 실패도 superseded 오류를 던진다', async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const queue = [first, second];
    const { authority } = setup(() => queue.shift()!.promise);
    const older = authority.requireWritable(RUN_ID, PROFILE, 1, {});
    const newer = authority.requireWritable(RUN_ID, PROFILE, 1, {});
    second.resolve(row(RUN_ID, { source: 'cron', scheduler_owned: true }));
    await newer;
    first.reject(new Error('network'));
    await expect(older).rejects.toThrow(SUPERSEDED_MESSAGE);
  });
});

describe('CronAuthority.reset', () => {
  it('판정과 cron id 기억을 모두 지운다', async () => {
    const { authority } = setup(async () => row(CHAT_ID, { source: 'cron', scheduler_owned: false }));
    authority.isKnownCron(CHAT_ID, { storedSource: 'cron' });
    await expect(authority.requireWritable(CHAT_ID, PROFILE, 1, {})).rejects.toThrow(ReadOnlyCronError);
    expect(authority.readOnly(CHAT_ID)).toBe(true);
    expect(authority.isKnownCron(CHAT_ID, {})).toBe(true);

    authority.reset();
    expect(authority.readOnly(CHAT_ID)).toBeUndefined();
    expect(authority.isKnownCron(CHAT_ID, {})).toBe(false);
  });

  it('reset 뒤에도 cron 실행 id 패턴은 여전히 cron이다', () => {
    const { authority } = setup(async () => row(RUN_ID));
    authority.reset();
    expect(authority.isKnownCron(RUN_ID, {})).toBe(true);
  });
});
