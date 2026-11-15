/**
 * 모바일 cron 세션의 쓰기 가능 판정. 데스크톱 `src/main/controller.ts`의 requireCronWritable과
 * isKnownCron을 따른다. 판정은 매 전송 직전 서버의 단건 row로 다시 확인하고, 미확인 cron은 막는다.
 * 서버가 준 source·시각·소유 값만 쓰고, 읽기 가능 여부를 추정해 채우지 않는다.
 */
import { isCronRunSessionId, isResumableCronRun } from '../../../../../src/shared/cron-run';
import { HttpError } from '../auth/auth-owner';

export type CronAuthorityError = 'auth' | 'invalid';

const READ_ONLY_MESSAGE = '이 예약 실행은 읽기 전용이야. 스케줄러 소유나 정상 종료를 확인하지 못했어. 작업 이력에서 내용을 확인해줘.';
const AUTH_MESSAGE = '예약 실행 상태를 읽을 권한이 없어. 로그인을 확인해줘.';
const INVALID_MESSAGE = '예약 실행 응답의 대상과 형식을 확인하지 못했어. 다시 불러와줘.';
const CONNECTION_MESSAGE = '예약 실행 상태를 확인하는 동안 연결이 바뀌었어. 다시 확인해줘.';
const SUPERSEDED_MESSAGE = '더 최근 예약 실행 상태가 확인됐어. 입력을 확인하고 다시 보내줘.';

/** 읽기 전용 cron 실행에 전송하려 할 때 던진다. */
export class ReadOnlyCronError extends Error {
  constructor() {
    super(READ_ONLY_MESSAGE);
    this.name = 'ReadOnlyCronError';
  }
}

/** 판정 자체가 불가능할 때 던진다. kind로 원인(권한·응답 형식)을 구분한다. */
export class CronAuthorityFailure extends Error {
  constructor(readonly kind: CronAuthorityError, message: string) {
    super(message);
    this.name = 'CronAuthorityFailure';
  }
}

export interface CronAuthorityDeps {
  detail(id: string, profile: string): Promise<unknown>;
  generation(): number;
  /** 테스트에서 시각을 고정하려고 주입한다. 기본값은 Date.now다. */
  now?: () => number;
}

/** 공식 Desktop과 같이 epoch 초가 유한한 수일 때만 쓴다. */
const finiteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/**
 * 호출자 계약: 프로필이 바뀌면 generation을 올리고 `reset()`을 호출해야 한다.
 * 그렇지 않으면 이전 프로필의 판정과 cron 기억이 새 프로필에 남는다.
 * `requireWritable`은 매번 호출자가 준 목록·저장소 힌트를 받아 게이트하므로 전송 전 호출 순서에 의존하지 않는다.
 */
export class CronAuthority {
  private readonly verdicts = new Map<string, boolean>();
  private readonly knownCron = new Set<string>();
  private readonly revisions = new Map<string, number>();
  private requestSeq = 0;

  constructor(private readonly deps: CronAuthorityDeps) {}

  /**
   * 세션 id가 cron 실행인지 본다. 부작용이 있다: 힌트가 cron이면 id를 기억해 이후 판정에서도 게이트한다.
   * 목록·저장소 힌트나 이전 관찰도 근거가 된다.
   */
  isKnownCron(id: string, hints: { listedSource?: string; storedSource?: string }): boolean {
    // 목록·저장소가 cron이라고 말한 id는 이후 requireWritable이 게이트하도록 기억한다(fail closed).
    if (hints.listedSource === 'cron' || hints.storedSource === 'cron') this.knownCron.add(id);
    return isCronRunSessionId(id) || hints.listedSource === 'cron' || hints.storedSource === 'cron'
      || this.knownCron.has(id) || this.verdicts.has(id) || this.revisions.has(id);
  }

  /**
   * 쓰기 가능하면 resolve한다. 읽기 전용이면 ReadOnlyCronError, 판정 불가면 CronAuthorityFailure를 던진다.
   * 세대가 바뀌었거나 더 최근 확인이 끝났으면 이 호출의 결과는 버린다.
   */
  async requireWritable(
    id: string,
    profile: string | undefined,
    generation: number,
    hints: { listedSource?: string; storedSource?: string },
  ): Promise<void> {
    if (!this.isKnownCron(id, hints)) return;
    const request = ++this.requestSeq;
    this.revisions.set(id, request);
    const latest = () => this.revisions.get(id) === request;
    const stale = () => this.deps.generation() !== generation;
    let readOnly = this.verdicts.get(id) ?? true;
    let invalid = false;
    try {
      if (!profile) throw new Error('unknown cron profile');
      const value = await this.deps.detail(id, profile);
      if (stale()) throw new Error('stale cron row');
      if (!latest()) throw new Error('superseded cron row');
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        invalid = true;
        throw new Error('invalid cron row');
      }
      const row = value as Record<string, unknown>;
      if (typeof row.profile === 'string' && row.profile !== profile) {
        invalid = true;
        throw new Error('wrong cron profile');
      }
      const source = row.source;
      // 데스크톱과 같다: 비었거나 cron이 아닌 source는 스케줄러 실행이 아니므로 시각·소유 판정을 건너뛴다.
      const foreignSource = typeof source === 'string' && source !== '' && source !== 'cron';
      readOnly = source === 'cron_output' || (!foreignSource && !isResumableCronRun({
        endedAt: finiteNumber(row.ended_at),
        lastActive: finiteNumber(row.last_active),
        schedulerOwned: typeof row.scheduler_owned === 'boolean' ? row.scheduler_owned : undefined,
        isActive: typeof row.is_active === 'boolean' ? row.is_active : undefined,
      }, (this.deps.now ?? Date.now)()));
      if (source === 'cron') this.knownCron.add(id);
      this.verdicts.set(id, readOnly);
    } catch (error) {
      if (stale()) throw new Error(CONNECTION_MESSAGE);
      if (!latest()) throw new Error(SUPERSEDED_MESSAGE);
      if (invalid) {
        this.verdicts.delete(id);
        throw new CronAuthorityFailure('invalid', INVALID_MESSAGE);
      }
      if (error instanceof HttpError && (error.statusCode === 401 || error.statusCode === 403)) {
        this.verdicts.delete(id);
        throw new CronAuthorityFailure('auth', AUTH_MESSAGE);
      }
      // 일반 읽기 실패는 같은 세대의 이전 판정을 유지한다. 판정이 없으면 읽기 전용이다.
    }
    if (readOnly) throw new ReadOnlyCronError();
  }

  /** 마지막 판정. 판정이 없으면 undefined다. */
  readOnly(id: string): boolean | undefined {
    return this.verdicts.get(id);
  }

  /** 연결 세대가 바뀌면 호출한다. 진행 중인 확인은 세대 검사에서 버려진다. */
  reset(): void {
    this.verdicts.clear();
    this.knownCron.clear();
    this.revisions.clear();
  }
}
