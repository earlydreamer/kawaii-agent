/**
 * 모바일 세션 하나의 상태: 열기(resume 또는 읽기 전용 이력)·이력 재조회·전송·스트리밍.
 * 연결과 인증은 SessionRegistry가 갖고, 이 클래스는 SessionHost를 통해서만 접근한다.
 * 서버가 준 값만 반영하고 성공·진행률을 추정하지 않는다. 전송은 어떤 경우에도 자동 재전송하지 않는다.
 */
import type { GatewayEvent, SessionCreateResult, SessionHistoryResult, SessionResumeResult, TranscriptMessage } from '../../../../../vendor/hermes-shared/src/gateway-events';
import { JsonRpcGatewayError } from '../../../../../vendor/hermes-shared/src/json-rpc-channel';
import type { JsonRpcGatewayClient } from '../../../../../vendor/hermes-shared/src/json-rpc-gateway';
import {
  buildCanonicalResumeParams,
  buildCanonicalSubmitParams,
  classifyCanonicalAdmission,
  normalizeCanonicalPrompt,
  parseCanonicalRefusal,
  synthesizeSnapshotPrompts,
  type CanonicalFenceStore,
  type WireMode,
} from '../../../../../src/shared/canonical-protocol';
import { isSyntheticCronOutput } from '../../../../../src/shared/cron-run';
import { admitSegmentDelta, admitSegmentSeal, segmentStamp, suffixPrefixOverlap, type SegmentCursor } from '../../../../../src/shared/stream-segments';
import { readStableHistory } from '../../protocol';
import type { ActivityEntry } from '../activity/activity-log';
import type { Attachment } from '../attachments/attachment';
import { detachStagedImages, uploadAttachments, type UploadOutcome } from '../attachments/attachment-upload';
import { imageMarkerToken, type ImageJournal, type ImageJournalScope } from '../attachments/image-journal';
import { canonicalPromptWireId, parsedRequestFromCanonicalPrompt, type ParsedRequest } from '../requests/server-request';
import { type CronAuthority, ReadOnlyCronError } from './cron-authority';
import { SendFailure, type SendResult } from './send-result';
import { concatTelegramPages, mergeTelegramTail, replaceStoredTelegramTail, restTranscript, telegramTranscript, TELEGRAM_TAIL_LIMIT, TELEGRAM_TAIL_MAX_PAGES } from './telegram-transcript';

export { SendFailure, type SendResult } from './send-result';

export interface SessionSnapshot {
  storedId: string;
  runtimeId?: string;
  title?: string;
  source?: string;
  messages: TranscriptMessage[];
  streaming: string;
  running: boolean;
  /** 같은 세션의 서로 다른 message.start를 구분하는 로컬 표식이다. */
  turnMarker?: number;
  watchPhase?: 'thinking' | 'speaking' | 'working' | 'tool-error';
  /** 첨부를 서버에 올리는 중이다. 이 동안은 새 전송·중단을 받지 않는다. */
  uploading: boolean;
  uncertain: boolean;
  readOnly: boolean;
  failed: boolean;
  notice: string;
  noticeTone?: 'warn';
  historyState?: 'loading' | 'ready' | 'failed';
  telegramTailStale?: boolean;
  sendReady?: boolean;
  lastDoneAt?: number;
}

export interface SessionHints { listedSource?: string; storedSource?: string; title?: string; telegram?: boolean }

/** endpoint·profile별로 보관하는 미소비 이미지 큐. null은 이미지 ACK가 없어 경로를 모르는 경우다. */
export interface PendingImages { storedId: string; paths: string[] | null; submitUncertain: boolean; token: string }

/** Desktop PROMPT_SUBMIT_REQUEST_TIMEOUT_MS: the ACK of a long turn can take minutes. */
export const promptSubmitTimeoutMs = 1_800_000;
export const CRON_OUTPUT_NOTICE = '이 항목은 대화 세션이 아닌 예약 실행 출력이에요. 실행 이력의 미리보기에서 확인해주세요.';
const RESTORE_FAILED_NOTICE = '복원하지 못했어요. 다시 연결해주세요. 메시지는 자동 재전송하지 않아요.';
const HISTORY_FAILED_NOTICE = '대화 이력을 확인하지 못했어요. 다시 불러와주세요.';
const COMPLETED_HISTORY_FAILED_NOTICE = '완료 이벤트 이후 이력을 확인하지 못했어요. 다시 불러와주세요.';
const SENT_HISTORY_FAILED_NOTICE = '전송은 됐지만 이력을 다시 읽지 못했어요. 다시 불러와주세요.';
const SUBMIT_REJECTED_NOTICE = '서버가 메시지를 받지 않았어요. 입력을 확인하고 다시 시도해주세요.';
const OWNER_UNCONFIRMED_NOTICE = '소유자가 메시지 접수를 확인하지 못했어요. 이미 큐에 들어갔을 수 있으니 대화 기록을 먼저 확인해주세요. 자동으로 재전송하지 않았어요.';
const CAP_NOTICE = '동시에 실행할 수 있는 세션 수를 채웠어요. 다른 세션의 실행이 끝난 뒤 다시 시도해주세요.';
const DETACH_UNCERTAIN_NOTICE = '전송 실패 후 이미지 첨부 해제를 확인하지 못했어요. 다시 연결해주세요.';
const SUBMIT_UNCERTAIN_NOTICE = '전송 결과를 확인하지 못했어요. 자동 재전송하지 않으니 복원 후 이력을 확인해주세요.';
const PENDING_IMAGE_NOTICE = '이전 이미지 첨부 상태가 확인되지 않아 이 대화에 보낼 수 없어요. 서버의 이전 실행과 승인 요청을 확인하고 이전 런타임이 종료된 뒤 대화를 다시 열어주세요. 새 대화에서도 이어갈 수 있어요.';
const IMAGE_STORE_NOTICE = '이전 이미지 전송 상태를 확인하지 못했어요. 기기 저장소를 확인하고 대화를 다시 열어주세요.';
const UNSAVED_TURN_NOTICE = '이번 답변이 서버 대화 기록에 저장되지 않았어요. 다시 연결하거나 대화를 다시 열면 남지 않을 수 있어요.';
const SUBMIT_PRE_ADMISSION_ERRORS = new Set([-32601, -32602, 4000, 4001, 4002, 4004, 4007, 4009, 4090, 5035]);

/** 레지스트리가 세션에 빌려주는 연결·인증 접근. */
export interface SessionHost {
  /** 소켓이 열려 있을 때만 client를 돌려준다. */
  client(): JsonRpcGatewayClient | undefined;
  scope(): { profile?: string };
  generation(): number;
  rest(path: string): Promise<unknown>;
  cron: CronAuthority;
  now(): number;
  sleep(ms: number): Promise<void>;
  changed(): void;
  /** 최근 활동 한 건을 기록한다. 같은 key는 무시된다. changed는 기록 쪽이 맡는다. */
  activity(entry: Omit<ActivityEntry, 'at'>): void;
  /** 실행이 끝났다(목록 갱신 요청·추적 해제 판단). */
  ended(state: SessionState): void;
  /** 지금 화면이 보고 있는 세션. */
  focused(): string | undefined;
  authenticated(): boolean;
  visible(): boolean;
  viewVersion(): number;
  transcriptProfile(): string;
  retained?(storedId: string): boolean;
  /** 허용·질문 대기 요청. resume 대조와 추적 해제 판단에 쓴다. */
  requests: {
    mark(): number;
    reconcile(runtimeId: string, openIds: string[] | undefined, mark: number): void;
    reconcilePrompts?(runtimeId: string, prompts: ParsedRequest[]): void;
    addPrompt?(parsed: ParsedRequest): boolean;
    settlePrompt?(wireId: string, kind: 'approval' | 'clarify', runtimeId: string): void;
    /** 이 runtime id의 요청이 하나라도 있다(stale 포함). */
    has(runtimeId: string): boolean;
  };
  wireMode?(): WireMode;
  waitReady?(): Promise<void>;
  ensureExplicitAttachments?(): Promise<void>;
  fences?: CanonicalFenceStore;
  pendingImages(): Map<string, PendingImages>;
  imageScope(): ImageJournalScope;
  imageJournal: ImageJournal;
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {};

const sameMessages = (left: readonly TranscriptMessage[], right: readonly TranscriptMessage[]): boolean =>
  left === right || (left.length === right.length && JSON.stringify(left) === JSON.stringify(right));

const validRowIds = (rows: readonly TranscriptMessage[]): number[] =>
  rows.flatMap(row => (typeof row.row_id === 'number' && Number.isSafeInteger(row.row_id) ? [row.row_id] : []));

// Match desktop toolCompleteError: SessionRelay emits `is_error` boolean alongside a JSON result string.
function toolCompleteError(payload: Record<string, unknown>): boolean {
  if (typeof payload.is_error === 'boolean') return payload.is_error;
  const direct = record(payload.result);
  if (direct.error === true || Boolean(direct.error)) return true;
  if (typeof payload.result === 'string' && payload.result.trim().startsWith('{')) {
    try {
      const parsed = record(JSON.parse(payload.result));
      return parsed.error === true || Boolean(parsed.error);
    } catch {
      return false;
    }
  }
  return false;
}

export class SessionState {
  private snap: SessionSnapshot;
  private hints: SessionHints;
  private cursor?: SegmentCursor;
  private promptCursor?: { generation: number; epoch: string; sequence: number };
  private replayGapPending = false;
  private streamTurnId = '';
  private turnSerial = 0;
  private revision = 0;
  private resumeRun = 0;
  private authorityRun = 0;
  private sendPending = false;
  private buffered: GatewayEvent[] = [];
  private ready = false;
  private restorePending?: { generation: number; promise: Promise<void> };
  private tailPending?: Promise<void>;
  private tailDirty = false;
  private telegramRows: TranscriptMessage[] = [];
  private telegramInitialBackfillDone = false;
  private unsavedReply = false;
  private unsavedEpoch = 0;
  private turnNotice: 'none' | 'warning' | 'unsaved' = 'none';
  /** resume 중에는 다른 세션 것 포함 모든 이벤트를 버퍼에 둔다. */
  opening = false;
  /** 재연결 복원 대상인가(읽기 전용·거절·열기 실패는 아니다). */
  wantsResume = false;
  refused = false;
  detached = false;

  constructor(storedId: string, private readonly host: SessionHost, hints: SessionHints = {}) {
    this.hints = hints;
    this.snap = { storedId, source: hints.listedSource ?? hints.storedSource, messages: [], streaming: '', running: false,
      uploading: false, uncertain: false, readOnly: false, failed: false, notice: '', historyState: 'loading' };
  }

  get storedId() { return this.snap.storedId; }
  get runtimeId() { return this.snap.runtimeId; }
  get snapshot(): SessionSnapshot { return { ...this.snap, sendReady: this.available && !!this.host.client() }; }
  get sending() { return this.sendPending; }
  get available() { return this.ready && !this.opening && this.wantsResume && !this.detached; }
  get isTelegram() { return this.hints.telegram ?? (this.snap.source?.trim().toLowerCase() === 'telegram'); }
  private get isCanonical() { return this.host.wireMode?.() === 'canonical'; }
  private get profileKey() { return this.host.scope().profile; }

  private adoptFence(sessionId: string, value: Record<string, unknown>) {
    this.host.fences?.adopt(this.profileKey, sessionId, {
      revision: typeof value.revision === 'number' ? value.revision : undefined,
      executionGeneration: typeof value.execution_generation === 'number' ? value.execution_generation : undefined,
      subscriptionId: typeof value.subscription_id === 'string' ? value.subscription_id : undefined,
    });
  }

  private set(patch: Partial<SessionSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    if (!this.detached) this.host.changed();
    if (this.tailDirty) this.pumpTelegramTail();
  }

  /** Telegram은 다른 프로세스가 이력을 쓸 수 있어, 열린 화면에서 저장된 tail을 다시 읽는다. */
  requestTelegramTail() {
    this.tailDirty = true;
    this.pumpTelegramTail();
  }

  private canReadTelegramTail() {
    return !this.detached && this.wantsResume && !this.refused && !this.snap.readOnly
      && this.isTelegram && this.host.focused() === this.storedId
      && this.host.visible() && this.host.authenticated() && !!this.host.client() && !!this.host.transcriptProfile()
      && !this.snap.running && !this.snap.streaming && !this.snap.uploading && !this.sendPending && !this.unsavedReply;
  }

  private pumpTelegramTail() {
    if (!this.tailDirty || this.tailPending || !this.canReadTelegramTail()) return;
    this.tailDirty = false;
    const pending = this.readTelegramTail();
    this.tailPending = pending;
    void pending.finally(() => {
      if (this.tailPending === pending) this.tailPending = undefined;
      if (this.tailDirty) this.pumpTelegramTail();
    });
  }

  private async readTelegramTail() {
    const client = this.host.client();
    const generation = this.host.generation();
    const view = this.host.viewVersion();
    const profile = this.host.transcriptProfile();
    const storedId = this.storedId;
    const runtimeId = this.runtimeId;
    const revision = this.revision;
    const messages = this.snap.messages;
    const current = () => this.canReadTelegramTail() && client === this.host.client()
      && generation === this.host.generation() && view === this.host.viewVersion()
      && profile === this.host.transcriptProfile() && storedId === this.storedId && runtimeId === this.runtimeId
      && revision === this.revision && messages === this.snap.messages;
    try {
      if (runtimeId && (await client?.sessionReplayBarrier(runtimeId)) === false) throw new Error('replay pending');
      if (!current()) return;
      const base = `/api/sessions/${encodeURIComponent(storedId)}/messages?profile=${encodeURIComponent(profile)}&limit=${TELEGRAM_TAIL_LIMIT}`;
      const value = await this.host.rest(`${base}&order=latest&include_compacted=true`);
      if (runtimeId && (await client?.sessionReplayBarrier(runtimeId)) === false) throw new Error('replay pending');
      if (!current()) { this.tailDirty = true; return; }
      const firstRows = telegramTranscript(value, storedId, profile, 0);
      if (this.snap.telegramTailStale) this.set({ telegramTailStale: false });
      if (!firstRows.length) return; // 빈 페이지는 현재 화면을 지우지 않는다.
      const firstIds = validRowIds(firstRows);
      const firstFloor = firstIds.length ? Math.min(...firstIds) : NaN;
      const knownIds = new Set(validRowIds([...this.snap.messages, ...this.telegramRows]));
      const knownBeforeIds = new Set([...knownIds].filter(id => id < firstFloor));
      const anchorId = knownBeforeIds.size ? Math.max(...knownBeforeIds) : undefined;
      // Check actual row_id overlap instead of contiguous ID gaps; stored row IDs can be noncontiguous.
      const initialBackfill = !this.telegramInitialBackfillDone && knownBeforeIds.size === 0;
      const unreadGapBackfill = knownBeforeIds.size > 0 && !knownIds.has(firstFloor);
      const needsBackfill = firstRows.length === TELEGRAM_TAIL_LIMIT
        && Number.isFinite(firstFloor)
        && (initialBackfill || unreadGapBackfill);
      const pages: TranscriptMessage[][] = [firstRows];
      if (needsBackfill) {
        for (let pageIndex = 1; pageIndex < TELEGRAM_TAIL_MAX_PAGES; pageIndex++) {
          if (runtimeId && (await client?.sessionReplayBarrier(runtimeId)) === false) throw new Error('replay pending');
          if (!current()) { this.tailDirty = true; return; }
          const offset = pageIndex * TELEGRAM_TAIL_LIMIT;
          const nextValue = await this.host.rest(`${base}&offset=${offset}&order=latest&include_compacted=true`);
          if (runtimeId && (await client?.sessionReplayBarrier(runtimeId)) === false) throw new Error('replay pending');
          if (!current()) { this.tailDirty = true; return; }
          const pageRows = telegramTranscript(nextValue, storedId, profile, offset);
          if (!pageRows.length) break;
          pages.push(pageRows);
          const pageIds = validRowIds(pageRows);
          const pageFloor = pageIds.length ? Math.min(...pageIds) : NaN;
          if (pageIds.some(id => knownBeforeIds.has(id))
            || (anchorId !== undefined && Number.isFinite(pageFloor) && pageFloor <= anchorId)
            || pageRows.length < TELEGRAM_TAIL_LIMIT) {
            break;
          }
        }
      }
      this.telegramInitialBackfillDone = true;
      const rows = pages.length > 1 ? concatTelegramPages(pages) : firstRows;
      const oldIds = new Set(this.telegramRows.map(row => row.row_id));
      const existing = this.snap.messages.filter(row => row.row_id == null || !oldIds.has(row.row_id));
      this.telegramRows = replaceStoredTelegramTail(this.telegramRows, rows);
      const merged = mergeTelegramTail(existing, this.telegramRows);
      if (!sameMessages(merged, this.snap.messages)) {
        this.set({ messages: merged });
      }
    } catch {
      // 이전 행은 보존하되 최신 이력을 확인하지 못한 상태를 알린다.
      if (current() && !this.snap.telegramTailStale) this.set({ telegramTailStale: true });
    }
  }

  /** 새로 만든 세션: resume 없이 곧바로 준비 상태다. */
  adoptCreated(result: SessionCreateResult) {
    this.wantsResume = true;
    this.ready = true;
    this.cursor = undefined;
    this.promptCursor = undefined;
    this.replayGapPending = false;
    this.streamTurnId = '';
    this.unsavedReply = false;
    this.turnNotice = 'none';
    const row = record(result);
    if (this.isCanonical) {
      this.adoptFence(result.session_id, row);
      if (Array.isArray(row.prompts)) {
        const prompts = synthesizeSnapshotPrompts(result.session_id, row)
          .filter(prompt => !this.host.fences?.isStaleGeneration(this.profileKey, result.session_id, prompt.execution_generation))
          .flatMap(prompt => {
            const parsed = parsedRequestFromCanonicalPrompt(prompt);
            return parsed ? [parsed] : [];
          });
        this.host.requests.reconcilePrompts?.(result.session_id, prompts);
      }
    }
    this.set({ runtimeId: result.session_id, messages: result.messages ?? [], streaming: '', running: false, notice: '', noticeTone: undefined, historyState: 'ready' });
  }

  async open(hints: SessionHints): Promise<void> {
    const authorityRun = ++this.authorityRun;
    this.hints = { listedSource: hints.listedSource ?? this.hints.listedSource, storedSource: hints.storedSource ?? this.hints.storedSource,
      telegram: hints.telegram ?? this.hints.telegram };
    const id = this.storedId;
    const source = this.hints.listedSource ?? this.hints.storedSource;
    const title = hints.title?.trim();
    if ((source && source !== this.snap.source) || (title && title !== this.snap.title)) {
      this.set({ ...(source ? { source } : {}), ...(title ? { title } : {}) });
    }
    if (isSyntheticCronOutput(id, source)) {
      this.blockRuntime();
      this.set({ readOnly: true, notice: CRON_OUTPUT_NOTICE, historyState: 'failed' });
      return;
    }
    const generation = this.host.generation();
    const cronProfile = this.host.transcriptProfile();
    const current = () => !this.detached && generation === this.host.generation() && authorityRun === this.authorityRun
      && cronProfile === this.host.transcriptProfile();
    try {
      await this.host.cron.requireWritable(id, cronProfile || undefined, generation, this.hints);
    } catch (error) {
      if (!current()) return;
      this.blockRuntime();
      if (error instanceof ReadOnlyCronError) {
        this.set({ readOnly: true });
        await this.openReadOnly(generation, current);
      } else {
        // 판정 불가(권한·형식·연결 세대 변경)는 열지 않고 안내만 보인다.
        this.set({ notice: error instanceof Error ? error.message : '예약 실행 상태를 확인하지 못했어요.', historyState: 'failed' });
      }
      return;
    }
    if (!current()) return;
    this.refused = false;
    this.wantsResume = true;
    this.set({ readOnly: false, ...(this.ready && this.turnNotice === 'unsaved' ? {} : { notice: '', noticeTone: undefined }) });
    if (this.ready) return;
    if (this.host.client()) await this.restore();
  }

  /** 판정이 불가능한 이전 런타임은 다시 추적하거나 제어하지 않는다. */
  private blockRuntime() {
    this.refused = true;
    this.release();
    this.set({ runtimeId: undefined, running: false, streaming: '' });
  }

  private async openReadOnly(generation: number, current: () => boolean) {
    this.ready = false;
    this.set({ historyState: 'loading' });
    const profile = this.host.transcriptProfile();
    if (!profile) {
      this.set({ readOnly: true, runtimeId: undefined, running: false, streaming: '', notice: '현재 프로필을 확인하지 못했어요. 대화함에서 다시 확인하거나 설정에서 직접 입력해주세요.', historyState: 'failed' });
      return;
    }
    try {
      const value = await this.host.rest(`/api/sessions/${encodeURIComponent(this.storedId)}/messages?profile=${encodeURIComponent(profile)}&limit=60&order=latest`);
      if (!current() || generation !== this.host.generation() || profile !== this.host.transcriptProfile()) return;
      const body = record(value);
      const pagination = record(body.pagination);
      if ((body.session_id != null && body.session_id !== this.storedId) || (body.profile != null && body.profile !== profile)
        || (pagination.order != null && pagination.order !== 'latest')) throw new Error('메시지 응답의 대상이 달라요.');
      this.set({ readOnly: true, runtimeId: undefined, running: false, streaming: '', messages: restTranscript(value), notice: '', historyState: 'ready' });
    } catch {
      if (current() && generation === this.host.generation() && profile === this.host.transcriptProfile()) {
        this.set({ readOnly: true, notice: '예약 실행 이력을 읽지 못했어요.', historyState: 'failed' });
      }
    }
  }

  /** 영속 표식은 경로를 보관하지 않으므로 재시작하면 모두 unknown으로 취급한다. */
  private async loadImageMarkers(current: () => boolean): Promise<boolean> {
    const pending = this.host.pendingImages();
    const scope = this.host.imageScope();
    try {
      const markers = await this.host.imageJournal.load(scope, this.storedId);
      if (!current()) return false;
      for (const marker of markers) {
        if (!pending.has(marker.runtimeId)) pending.set(marker.runtimeId,
          { storedId: this.storedId, paths: null, submitUncertain: false, token: marker.token });
      }
      return true;
    } catch { return false; }
  }

  /** 정확한 경로만 해제한다. 경로 또는 제출 결과가 불확실하면 다른 기기의 실행을 닫지 않는다. */
  private async recoverImages(client: JsonRpcGatewayClient, current: () => boolean) {
    const pending = this.host.pendingImages();
    const scope = this.host.scope();
    const journalScope = this.host.imageScope();
    for (const [runtimeId, entry] of pending) {
      if (entry.storedId !== this.storedId || !current()) continue;
      if (entry.paths && !entry.submitUncertain) {
        if (this.snap.running || this.hasRequests()) continue;
        const result = await detachStagedImages({ client, runtimeId, scope, stillCurrent: current,
          onDetached: path => { if (pending.get(runtimeId) === entry && entry.paths) entry.paths = entry.paths.filter(item => item !== path); },
        }, entry.paths);
        if (current() && pending.get(runtimeId) === entry && result === 'detached') {
          const cleared = await this.host.imageJournal.clear(journalScope, this.storedId, { runtimeId, token: entry.token }).catch(() => false);
          if (cleared && current() && pending.get(runtimeId) === entry) pending.delete(runtimeId);
        }
      } else {
        try {
          await client.request('session.status', { session_id: runtimeId, ...scope });
        } catch (error) {
          // 4001은 그 runtime 자체가 없다는 서버 응답이다. 그 외 오류나 불확실한 결과는 유지한다.
          if (current() && pending.get(runtimeId) === entry && error instanceof JsonRpcGatewayError && error.code === 4001) {
            const cleared = await this.host.imageJournal.clear(journalScope, this.storedId, { runtimeId, token: entry.token }).catch(() => false);
            if (cleared && current() && pending.get(runtimeId) === entry) pending.delete(runtimeId);
          }
        }
      }
    }
  }

  /** resume(필요하면 replay barrier 뒤)과 이력 재조회. 소켓 재연결·replay_gap·열기에서 쓴다. */
  async restore(): Promise<void> {
    const generation = this.host.generation();
    if (this.restorePending?.generation === generation) return this.restorePending.promise;
    const promise = this.restoreOnce();
    this.restorePending = { generation, promise };
    try { await promise; } finally { if (this.restorePending?.promise === promise) this.restorePending = undefined; }
  }

  /** Defer replay_gap recovery while a canonical send is in flight so it cannot race submit/upload. */
  onReplayGap() {
    if (this.isCanonical && this.sendPending) {
      this.replayGapPending = true;
      return;
    }
    void this.restore();
  }

  private async restoreOnce(): Promise<void> {
    if (!this.wantsResume || this.detached) return;
    const client = this.host.client();
    if (!client) return;
    const run = ++this.resumeRun;
    const generation = this.host.generation();
    const current = () => !this.detached && run === this.resumeRun && generation === this.host.generation() && client === this.host.client();
    this.ready = false;
    this.set({ historyState: 'loading' });
    try {
      await this.host.waitReady?.();
      if (!current()) return;
      const isCanonical = this.isCanonical;
      const journalReady = isCanonical ? true : await this.loadImageMarkers(current);
      if (!isCanonical && journalReady && !this.sendPending) await this.recoverImages(client, current);
      if (!current()) return;
      if (this.snap.runtimeId && (await client.sessionReplayBarrier(this.snap.runtimeId)) === false) throw new Error('replay pending');
      if (!current()) return;
      this.opening = true;
      this.buffered = [];
      const mark = this.host.requests.mark();
      const result = await this.requestResume(client, current, isCanonical);
      if (!current()) return;
      this.applyResume(result, isCanonical);
      if (!isCanonical && !journalReady) this.set({ notice: IMAGE_STORE_NOTICE });
      else if (!isCanonical && !this.sendPending && this.host.pendingImages().has(result.session_id)) this.set({ notice: PENDING_IMAGE_NOTICE });
      // 대조는 이번 resume이 아직 유효할 때만 한다(이전 세대 결과가 요청을 내리면 안 된다).
      const open = (result as { open_requests?: unknown }).open_requests;
      this.host.requests.reconcile(result.session_id, Array.isArray(open)
        ? open.flatMap(entry => (typeof (entry as { id?: unknown } | null)?.id === 'string' ? [(entry as { id: string }).id] : []))
        : undefined, mark);
      const resultRow = record(result);
      const snapshotComplete = Array.isArray(result.messages)
        && resultRow.hydrating !== true
        && resultRow.messages_omitted !== true;
      this.ready = true;
      if (this.unsavedReply) {
        if (current()) this.set({ historyState: 'ready' });
      } else if (snapshotComplete && this.snap.running) {
        // Match Desktop: while a turn is actively running/streaming, live events advance revision
        // continuously; rely on the resume snapshot + inflight and let message.complete refresh history.
        if (current()) this.set({ historyState: 'ready' });
      } else {
        // Unlock sendReady and show resume snapshot immediately while verifying stored history.
        if (snapshotComplete && current()) this.set({ historyState: 'ready' });
        const unsavedEpoch = this.unsavedEpoch;
        const historyReady = await this.refreshHistory(client, generation);
        if (current() && unsavedEpoch === this.unsavedEpoch) {
          if (historyReady || (snapshotComplete && this.snap.running)) {
            if (this.snap.historyState !== 'ready') this.set({ historyState: 'ready' });
          } else {
            this.set({ historyState: 'failed', notice: HISTORY_FAILED_NOTICE });
          }
        }
      }
      // 복원한 세션이 이미 끝났고 화면도 보고 있지 않으면 추적에서 내린다(snapshot은 남는다).
      if (current() && !this.snap.running && !this.sendPending && this.host.focused() !== this.storedId && !this.host.retained?.(this.storedId) && !this.hasRequests()) {
        this.release();
        this.host.changed();
      }
    } catch {
      if (current()) this.set({ notice: RESTORE_FAILED_NOTICE, historyState: 'failed' });
    } finally {
      if (run === this.resumeRun) { this.opening = false; this.buffered = []; }
    }
  }

  /** 데스크톱 resumeConversation: 4009는 총 3번, 4007은 총 2번, 1초 간격. 새 세션 생성으로 대신하지 않는다. */
  private async requestResume(client: JsonRpcGatewayClient, current: () => boolean, isCanonical: boolean): Promise<SessionResumeResult> {
    const params = isCanonical
      ? buildCanonicalResumeParams({ session_id: this.storedId, ...this.host.scope() })
      : { session_id: this.storedId, ...this.host.scope(), source: 'gui', close_on_disconnect: false };
    for (let attempt = 1; ; attempt++) {
      if (!current()) throw new Error('stale resume');
      try {
        return await client.request<SessionResumeResult>('session.resume', params);
      } catch (error) {
        const code = error instanceof JsonRpcGatewayError ? error.code : undefined;
        if (!(code === 4009 ? attempt < 3 : code === 4007 && attempt === 1)) throw error;
        await this.host.sleep(1000);
      }
    }
  }

  private applyResume(result: SessionResumeResult, isCanonical: boolean) {
    const live = result.session_id;
    const resultRow = record(result);
    const info = record(result.info);
    const inflight = record(result.inflight);
    const snapshotText = typeof inflight.assistant === 'string' ? inflight.assistant : '';
    const running = result.running === true || inflight.streaming === true || (isCanonical && info.running === true);
    this.cursor = undefined;
    this.promptCursor = isCanonical
      && typeof resultRow.execution_generation === 'number'
      && typeof resultRow.replay_epoch === 'string'
      && typeof resultRow.last_sequence === 'number'
      ? { generation: resultRow.execution_generation, epoch: resultRow.replay_epoch, sequence: resultRow.last_sequence }
      : undefined;
    if (isCanonical) this.adoptFence(live, resultRow);
    this.streamTurnId = '';
    this.unsavedReply = false;
    this.turnNotice = 'none';
    const omitted = resultRow.hydrating === true || resultRow.messages_omitted === true;
    const nextMessages = !omitted && Array.isArray(result.messages)
      ? (this.isTelegram && this.telegramRows.length ? mergeTelegramTail(result.messages, this.telegramRows) : result.messages)
      : this.snap.messages;
    this.set({
      runtimeId: live,
      messages: sameMessages(this.snap.messages, nextMessages) ? this.snap.messages : nextMessages,
      running,
      turnMarker: undefined,
      watchPhase: running ? (snapshotText ? 'speaking' : 'working') : undefined,
      streaming: snapshotText,
      uncertain: false,
      notice: '',
      noticeTone: undefined,
    });
    if (isCanonical && Array.isArray(resultRow.prompts)) {
      const prompts = synthesizeSnapshotPrompts(live, resultRow)
        .filter(prompt => !this.host.fences?.isStaleGeneration(this.profileKey, live, prompt.execution_generation))
        .flatMap(prompt => {
          const parsed = parsedRequestFromCanonicalPrompt(prompt);
          return parsed ? [parsed] : [];
        });
      this.host.requests.reconcilePrompts?.(live, prompts);
    }
    // resume 중 받은 이벤트: 스냅샷에 이미 들어 있는 delta 앞부분은 잘라 낸다(데스크톱 gateway-conversation.ts와 같음).
    const buffered = this.buffered.filter(event => event.session_id === live);
    this.buffered = [];
    this.opening = false;
    const pendingText = buffered.filter(event => event.type === 'message.delta')
      .map(event => String(record(event.payload).text ?? '')).join('');
    let represented = suffixPrefixOverlap(snapshotText, pendingText);
    for (const event of buffered) {
      if (represented && event.type === 'message.delta') {
        const payload = record(event.payload);
        const text = String(payload.text ?? '');
        const skip = Math.min(represented, text.length);
        represented -= skip;
        if (skip === text.length) continue;
        const offset = payload.offset;
        this.apply({ ...event, payload: { ...payload, text: text.slice(skip),
          ...(typeof offset === 'number' && Number.isInteger(offset) && offset >= 0 ? { offset: offset + skip } : {}) } });
      } else this.apply(event);
    }
  }

  private async refreshHistory(client: JsonRpcGatewayClient, generation: number) {
    const runtimeId = this.snap.runtimeId;
    if (!runtimeId) return false;
    const unsavedEpoch = this.unsavedEpoch;
    const result = await readStableHistory({
      current: () => !this.detached && generation === this.host.generation() && client === this.host.client()
        && runtimeId === this.snap.runtimeId && unsavedEpoch === this.unsavedEpoch,
      revision: () => this.revision,
      barrier: () => client.sessionReplayBarrier(runtimeId),
      read: () => client.request<SessionHistoryResult>('session.history', { session_id: runtimeId, ...this.host.scope() }),
    });
    if (result) {
      const clearNotice = [HISTORY_FAILED_NOTICE, COMPLETED_HISTORY_FAILED_NOTICE, SENT_HISTORY_FAILED_NOTICE].includes(this.snap.notice) || this.turnNotice === 'unsaved';
      this.unsavedReply = false;
      if (this.turnNotice === 'unsaved') this.turnNotice = 'none';
      if (this.isTelegram && !result.messages.length && this.snap.messages.length) {
        this.set({ historyState: 'ready', ...(clearNotice ? { notice: '', noticeTone: undefined } : {}), ...(!this.snap.running && this.snap.streaming ? { streaming: '' } : {}) });
        return true;
      }
      const nextMessages = this.telegramRows.length && this.isTelegram
        ? mergeTelegramTail(result.messages, this.telegramRows) : result.messages;
      this.set({ messages: sameMessages(this.snap.messages, nextMessages) ? this.snap.messages : nextMessages, historyState: 'ready',
      ...(clearNotice ? { notice: '', noticeTone: undefined } : {}), ...(!this.snap.running ? { streaming: '' } : {}) });
      return true;
    }
    return false;
  }

  /** 레지스트리가 모든 이벤트를 넘긴다. resume 중이면 버퍼에, 아니면 이 세션 것만 반영한다. */
  receive(event: GatewayEvent) {
    if (this.opening) { this.buffered.push(event); return; }
    if (this.snap.runtimeId && event.session_id === this.snap.runtimeId) this.apply(event);
  }

  private apply(event: GatewayEvent) {
    this.revision++;
    const payload = record(event.payload);
    if (this.isCanonical) {
      const frame = event as unknown as Record<string, unknown>;
      const eventGen = frame.execution_generation ?? payload.execution_generation;
      const targetSession = event.session_id ?? this.snap.runtimeId ?? '';
      // Skip only fence/prompt bookkeeping on stale stamps so idle events still flow through.
      const stale = targetSession ? (this.host.fences?.isStaleGeneration(this.profileKey, targetSession, eventGen) ?? false) : false;
      if (stale && (event.type === 'approval.request' || event.type === 'clarify.request')) return;
      if (['approval.request', 'clarify.request', 'approval.settled', 'clarify.settled'].includes(event.type)
        && this.promptCursor && typeof eventGen === 'number') {
        const cursor = this.promptCursor;
        if (eventGen < cursor.generation
          || (eventGen === cursor.generation && frame.replay_epoch === cursor.epoch
            && typeof frame.seq === 'number' && frame.seq <= cursor.sequence)) {
          return;
        }
      }
      if (!stale && event.session_id) {
        this.adoptFence(event.session_id, {
          execution_generation: eventGen,
          ...(['session.info', 'session.updated'].includes(event.type) ? { revision: frame.revision ?? payload.revision } : {}),
        });
      }
      if (event.type === 'approval.request' || event.type === 'clarify.request') {
        const kind = event.type === 'approval.request' ? 'approval' : 'clarify';
        const prompt = normalizeCanonicalPrompt(kind, targetSession, payload);
        if (!prompt) return;
        const parsed = parsedRequestFromCanonicalPrompt(prompt);
        if (!parsed) return;
        this.host.requests.addPrompt?.(parsed);
        return;
      }
      if (event.type === 'approval.settled' || event.type === 'clarify.settled') {
        const kind = event.type === 'approval.settled' ? 'approval' : 'clarify';
        const promptId = typeof payload.prompt_id === 'string' ? payload.prompt_id : '';
        if (promptId && event.session_id) {
          this.host.requests.settlePrompt?.(canonicalPromptWireId(kind, promptId), kind, event.session_id);
        }
        return;
      }
    }
    this.logActivity(event, payload);
    if (event.type === 'message.start') {
      // 이미 받은 턴의 start가 다시 오면(재접속 재생) 새 턴이 아니다.
      const turnId = typeof payload.turn_id === 'string' ? payload.turn_id : '';
      if (turnId && turnId === this.streamTurnId) return;
      if (turnId) this.streamTurnId = turnId;
      // 새 턴의 시작: 이전 실패 표시는 지우고, 추적에서 내린 세션이면 다시 추적한다(PC에서 시작한 턴 등).
      if (!this.wantsResume && !this.refused && !this.snap.readOnly) this.wantsResume = true;
      const clearWarning = this.turnNotice === 'warning';
      if (clearWarning) this.turnNotice = 'none';
      this.set({ running: true, turnMarker: ++this.turnSerial, watchPhase: 'thinking', failed: false, ...(clearWarning ? { notice: '', noticeTone: undefined } : {}), ...(!this.snap.running ? { streaming: '' } : {}) });
    } else if (event.type === 'message.delta') {
      // Canonical viewer turns emit { text: null } segment boundaries before tool output.
      if (typeof payload.text !== 'string' || !payload.text) return;
      let text = payload.text;
      const stamp = segmentStamp(payload);
      if (stamp) {
        const admitted = admitSegmentDelta(this.cursor, stamp, text);
        this.cursor = admitted.cursor;
        text = admitted.text;
        if (!text) return;
      }
      this.set({ streaming: this.snap.streaming + text, running: true, watchPhase: 'speaking' });
    } else if (event.type === 'message.interim') {
      const stamp = segmentStamp(payload);
      if (stamp) {
        const admitted = admitSegmentSeal(this.cursor, stamp);
        this.cursor = admitted.cursor;
        if (!admitted.fresh) return; // 이미 봉인한 segment의 재전송
      }
      const text = typeof payload.text === 'string' ? payload.text : '';
      this.set({ streaming: '', running: true, watchPhase: 'speaking', ...(text ? { messages: [...this.snap.messages, { role: 'assistant', text }] } : {}) });
    } else if (event.type === 'thinking.delta' && this.snap.running) {
      this.set({ watchPhase: 'thinking' });
    } else if (event.type === 'tool.start' && this.snap.running) {
      this.set({ watchPhase: 'working' });
    } else if (event.type === 'tool.complete' && this.snap.running) {
      this.set({ watchPhase: toolCompleteError(payload) ? 'tool-error' : 'working' });
    } else if (event.type === 'message.complete') {
      const status = typeof payload.status === 'string' && payload.status ? payload.status : 'complete';
      const warning = typeof payload.warning === 'string' ? payload.warning.trim() : '';
      const unsaved = typeof payload.unsaved === 'string' ? payload.unsaved.trim() !== '' : payload.unsaved === true;
      const finish = () => { if (!this.detached) this.host.ended(this); };
      if (unsaved) {
        const payloadText = typeof payload.text === 'string' ? payload.text : '';
        const streamed = this.snap.streaming;
        const lastMessage = this.snap.messages.at(-1);
        const alreadySealed = !streamed && !!payloadText && lastMessage?.role === 'assistant' && lastMessage.text === payloadText;
        const replyText = streamed || (alreadySealed ? '' : payloadText);
        const nextMessages = replyText ? [...this.snap.messages, { role: 'assistant' as const, text: replyText }] : this.snap.messages;
        this.unsavedReply = true;
        this.unsavedEpoch++;
        this.turnNotice = 'unsaved';
        this.set({
          running: false,
          turnMarker: undefined,
          watchPhase: undefined,
          ...(status === 'complete' ? { lastDoneAt: this.host.now() } : {}),
          failed: status === 'error',
          streaming: '',
          messages: nextMessages,
          notice: warning || UNSAVED_TURN_NOTICE,
          noticeTone: 'warn',
          ...(this.snap.historyState === 'loading' ? { historyState: 'ready' } : {}),
        });
        finish();
        return;
      }
      if (warning) this.turnNotice = 'warning';
      this.set({ running: false, turnMarker: undefined, watchPhase: undefined,
        ...(status === 'complete' ? { lastDoneAt: this.host.now() } : {}),
        // 가장 최근 턴의 결과가 이긴다: error만 실패를 남기고 complete·interrupted는 지운다.
        failed: status === 'error',
        ...(warning ? { notice: warning, noticeTone: 'warn' as const } : {}) });
      const client = this.host.client();
      if (client) {
        const generation = this.host.generation();
        const runtimeId = this.snap.runtimeId;
        const unsavedEpoch = this.unsavedEpoch;
        const failed = () => { if (!this.detached && generation === this.host.generation() && client === this.host.client() && runtimeId === this.snap.runtimeId && unsavedEpoch === this.unsavedEpoch)
          this.set({ notice: COMPLETED_HISTORY_FAILED_NOTICE, noticeTone: undefined, historyState: 'failed' }); };
        void this.refreshHistory(client, generation)
          .then(ready => { if (!ready) failed(); })
          .catch(failed)
          .finally(finish);
      } else finish();
    } else if (event.type === 'error') {
      this.turnNotice = 'none';
      this.set({ notice: '서버 오류 이벤트를 받았어요. 상태를 확인해주세요.', noticeTone: undefined });
    }
  }

  /** 도구·턴·오류 이벤트를 최근 활동에 남긴다. 원문 인자·결과는 담지 않는다. */
  private logActivity(event: GatewayEvent, payload: Record<string, unknown>) {
    const runtimeId = this.snap.runtimeId;
    if (!runtimeId) return;
    if (event.type === 'tool.start' || event.type === 'tool.complete') {
      const toolId = typeof payload.tool_id === 'string' ? payload.tool_id : '';
      if (!toolId) return;
      const tool = typeof payload.name === 'string' ? payload.name : undefined;
      if (event.type === 'tool.start') {
        const context = typeof payload.context === 'string' ? payload.context.slice(0, 120) : '';
        this.host.activity({ key: `${runtimeId}:${toolId}:start`, kind: 'tool.start', runtimeSessionId: runtimeId,
          ...(tool ? { tool } : {}), ...(context ? { detail: context } : {}) });
      } else {
        const durationS = typeof payload.duration_s === 'number' && Number.isFinite(payload.duration_s) ? payload.duration_s : undefined;
        this.host.activity({ key: `${runtimeId}:${toolId}:complete`, kind: 'tool.complete', runtimeSessionId: runtimeId,
          ...(tool ? { tool } : {}), ...(durationS !== undefined ? { durationS } : {}),
          failed: toolCompleteError(payload) });
      }
    } else if (event.type === 'message.complete') {
      const status = typeof payload.status === 'string' && payload.status ? payload.status : 'complete';
      const turnId = typeof payload.turn_id === 'string' ? payload.turn_id : '';
      this.host.activity({ key: `${runtimeId}:${turnId || this.revision}:turn`, kind: 'turn', runtimeSessionId: runtimeId,
        status, failed: status === 'error' });
    } else if (event.type === 'error') {
      const message = typeof payload.message === 'string' ? payload.message.slice(0, 120) : undefined;
      this.host.activity({ key: `${runtimeId}:error:${this.revision}`, kind: 'error', runtimeSessionId: runtimeId,
        failed: true, ...(message !== undefined ? { detail: message } : {}) });
    }
  }

  async send(text: string, attachments: Attachment[] = [], admitted: () => boolean = () => true): Promise<SendResult> {
    // 첫 await 전에 점유한다. 복원·완료 이벤트가 running을 내려도 이 호출이 끝나기 전에는 다시 보내지 않는다.
    if (this.sendPending || this.snap.running || this.snap.uploading || (!text.trim() && attachments.length === 0)) return 'not-sent';
    this.sendPending = true;
    this.revision++;
    try {
      return await this.sendLocked(text, attachments, admitted);
    } finally {
      this.sendPending = false;
      if (this.replayGapPending && !this.detached) {
        this.replayGapPending = false;
        void this.restore();
      } else {
        if (this.tailDirty) this.pumpTelegramTail();
        if (!this.detached && !this.snap.running && this.host.focused() !== this.storedId && !this.host.retained?.(this.storedId) && !this.hasRequests()) {
          this.release();
          this.host.changed();
        }
      }
    }
  }

  private async sendLocked(text: string, attachments: Attachment[], admitted: () => boolean): Promise<SendResult> {
    const client = this.host.client();
    const runtimeId = this.snap.runtimeId;
    // 조용히 버리면 화면이 입력을 지운 채 메시지가 사라진다. 거절을 알리고 prompt.submit은 보내지 않는다.
    if (this.refused && !this.snap.readOnly) return 'not-sent';
    if (this.snap.readOnly) {
      this.set({ notice: '자동 실행 결과는 읽기만 할 수 있어요.' });
      throw new SendFailure('rejected', '읽기 전용 세션');
    }
    if (!client || !runtimeId || !this.ready) {
      this.set({ notice: '아직 대화를 여는 중이에요. 잠시 뒤 다시 보내주세요.' });
      throw new SendFailure('rejected', '세션 준비 전');
    }
    const generation = this.host.generation();
    const scope = this.host.scope();
    const authorityRun = ++this.authorityRun;
    const cronProfile = this.host.transcriptProfile();
    const stillCurrent = () => !this.detached && generation === this.host.generation() && client === this.host.client()
      && runtimeId === this.snap.runtimeId && authorityRun === this.authorityRun && cronProfile === this.host.transcriptProfile();
    await this.host.waitReady?.();
    if (!stillCurrent()) return 'not-sent';
    const isCanonical = this.isCanonical;
    const wireMode: WireMode = isCanonical ? 'canonical' : 'legacy';
    const pendingImages = this.host.pendingImages();
    const journalScope = this.host.imageScope();
    try {
      await this.host.cron.requireWritable(this.storedId, cronProfile || undefined, generation, this.hints);
    } catch (error) {
      if (!stillCurrent()) return 'not-sent';
      this.blockRuntime();
      this.set({ notice: error instanceof Error ? error.message : '이 세션에는 보낼 수 없어요.',
        ...(error instanceof ReadOnlyCronError ? { readOnly: true } : {}) });
      throw new SendFailure('rejected', error instanceof Error ? error.message : '이 세션에는 보낼 수 없어요.');
    }
    if (!isCanonical && !await this.loadImageMarkers(stillCurrent)) {
      if (!stillCurrent()) return 'not-sent';
      this.set({ notice: IMAGE_STORE_NOTICE });
      throw new SendFailure('rejected', IMAGE_STORE_NOTICE);
    }
    // 판정 중 PC가 실행을 시작했거나 연결·세션이 바뀌면 아무 요청도 보내지 않는다.
    if (!stillCurrent() || !admitted() || !this.ready || this.snap.running || this.snap.uploading || this.snap.readOnly || this.refused) return 'not-sent';
    if (!isCanonical && pendingImages.has(runtimeId)) {
      this.set({ notice: PENDING_IMAGE_NOTICE });
      throw new SendFailure('rejected', PENDING_IMAGE_NOTICE);
    }
    let imageToken = '';
    if (!isCanonical && attachments.some(item => item.kind === 'image')) {
      try { imageToken = imageMarkerToken(); }
      catch { this.set({ notice: IMAGE_STORE_NOTICE }); throw new SendFailure('rejected', IMAGE_STORE_NOTICE); }
    }
    const uploading = attachments.length > 0;
    this.unsavedReply = false;
    this.turnNotice = 'none';
    this.set({ running: true, turnMarker: undefined, watchPhase: 'thinking', streaming: '', notice: '', noticeTone: undefined, failed: false, uncertain: false, ...(uploading ? { uploading: true } : {}) });
    let prompt = text;
    let staged: string[] = [];
    const canonicalAttachments: Array<{ path: string; mime: string }> = [];
    let markerAttempted = false;
    const recordImages = (paths: string[] | null, submitUncertain = false) =>
      pendingImages.set(runtimeId, { storedId: this.storedId, paths, submitUncertain, token: imageToken });
    const clearImages = async () => {
      if (isCanonical) return true;
      const entry = pendingImages.get(runtimeId);
      if (!entry || entry.token !== imageToken) return true;
      const cleared = await this.host.imageJournal.clear(journalScope, this.storedId, { runtimeId, token: imageToken }).catch(() => false);
      if (cleared && pendingImages.get(runtimeId) === entry) pendingImages.delete(runtimeId);
      return cleared;
    };
    const onDetached = (path: string) => {
      const entry = pendingImages.get(runtimeId);
      if (entry?.token === imageToken && entry.paths) entry.paths = entry.paths.filter(item => item !== path);
    };
    if (uploading) {
      // restore와 같은 기준: 세션이 떨어졌거나 연결 세대·소켓·runtime id가 바뀌면 이어서 보내지 않는다.
      const outcome = await uploadAttachments({
        client,
        runtimeId,
        scope,
        wireMode,
        ensureExplicitAttachments: isCanonical ? this.host.ensureExplicitAttachments : undefined,
        onCanonicalImage: isCanonical ? item => canonicalAttachments.push(item) : undefined,
        stillCurrent,
        imageStarted: isCanonical ? undefined : async () => {
          const existing = pendingImages.get(runtimeId);
          if (existing && existing.token !== imageToken) throw new Error('확인되지 않은 이미지가 있어요.');
          recordImages(null);
          if (!markerAttempted) {
            markerAttempted = true;
            try { await this.host.imageJournal.mark(journalScope, this.storedId, { runtimeId, token: imageToken }); }
            catch (error) {
              // 이번 이미지 RPC는 아직 보내지 않았다. 다른 시도의 표식은 건드리지 않는다.
              if (pendingImages.get(runtimeId)?.token === imageToken) pendingImages.delete(runtimeId);
              throw error;
            }
          }
        },
        imageConfirmed: isCanonical ? undefined : paths => recordImages(paths),
        imageRejected: isCanonical ? undefined : paths => recordImages(paths),
      }, text, attachments);
      staged = outcome.stagedImagePaths;
      if (!outcome.ok) return this.failUpload(outcome, client, runtimeId, scope, clearImages, stillCurrent, onDetached, wireMode);
      prompt = outcome.prompt;
      this.set({ uploading: false });
      if (!stillCurrent()) {
        const notice = '첨부 업로드 중 연결이 바뀌었어요. 서버 기록을 확인해주세요.';
        this.set({ running: false, uncertain: true, notice });
        throw new SendFailure('uncertain', notice);
      }
    }
    if (!isCanonical && staged.length) recordImages(staged, true);
    try {
      const submitParams = isCanonical
        ? buildCanonicalSubmitParams({
            session_id: runtimeId,
            text: prompt,
            ...scope,
            ...(canonicalAttachments.length ? { attachments: canonicalAttachments } : {}),
          })
        : { session_id: runtimeId, ...scope, text: prompt, surface: 'gui' };
      const receipt = record(await client.request('prompt.submit', submitParams, promptSubmitTimeoutMs));
      if (isCanonical) {
        this.adoptFence(runtimeId, receipt);
        const admission = classifyCanonicalAdmission(receipt.status);
        if (admission === 'terminal') {
          this.set({ running: false, notice: SUBMIT_REJECTED_NOTICE });
          throw new SendFailure('rejected', '전송 종료');
        }
        if (admission === 'unknown') {
          throw new Error('전송 접수 응답을 확인하지 못했어요.');
        }
      } else if (receipt.status !== 'streaming' && receipt.status !== 'queued' && receipt.status !== 'steered' && receipt.status !== 'redirected') {
        throw new Error('전송 접수 응답을 확인하지 못했어요.');
      }
    } catch (error) {
      if (error instanceof SendFailure) throw error;
      if (isCanonical && error instanceof JsonRpcGatewayError) {
        const refusal = parseCanonicalRefusal(error.code, error.data);
        if (refusal) {
          this.host.fences?.adopt(this.profileKey, runtimeId, {
            revision: refusal.revision,
            executionGeneration: refusal.executionGeneration,
          });
        }
      }
      const reason = error instanceof JsonRpcGatewayError ? (error.data as { reason?: unknown } | undefined)?.reason : undefined;
      if (error instanceof JsonRpcGatewayError && error.code === 4090 && reason === 'SESSION_OWNER_UNCONFIRMED') {
        // 소유자가 접수를 확인하지 못한 4090은 큐에 들어갔을 수 있어 거절이 아니라 불확실이다(데스크톱과 같음).
        this.set({ running: false, uncertain: true, notice: OWNER_UNCONFIRMED_NOTICE });
        throw new SendFailure('uncertain', '전송 결과 미확인');
      }
      if (error instanceof JsonRpcGatewayError && typeof error.code === 'number' && SUBMIT_PRE_ADMISSION_ERRORS.has(error.code)) {
        if (!isCanonical && staged.length) recordImages(staged);
        // 거절됐으니 스테이징한 이미지는 이 세션에 남기지 않는다. 해제를 확인하지 못하면 불확실이다.
        if (staged.length && await detachStagedImages({ client, runtimeId, scope, wireMode, stillCurrent, onDetached }, staged) === 'uncertain') {
          this.set({ running: false, uncertain: true, notice: DETACH_UNCERTAIN_NOTICE });
          throw new SendFailure('uncertain', DETACH_UNCERTAIN_NOTICE);
        }
        if (!await clearImages()) {
          this.set({ running: false, uncertain: true, notice: IMAGE_STORE_NOTICE });
          throw new SendFailure('uncertain', IMAGE_STORE_NOTICE);
        }
        // 서버가 명시적으로 거절했다. 4090(동시 실행 상한)만 서버의 정적 안내문을 쓰고, 나머지는 고정 문구다.
        this.set({ running: false, notice: error.code === 4090 ? (error.message && error.message !== 'Hermes RPC failed' ? error.message : CAP_NOTICE) : SUBMIT_REJECTED_NOTICE });
        throw new SendFailure('rejected', '전송 거절');
      }
      // ACK가 접수 뒤에 사라졌을 수 있다: 재전송하지 않고 복원이 진실을 보인다.
      this.set({ running: false, uncertain: true, notice: SUBMIT_UNCERTAIN_NOTICE });
      throw new SendFailure('uncertain', '전송 결과 미확인');
    }
    if (!await clearImages()) this.set({ notice: IMAGE_STORE_NOTICE });
    if (!this.unsavedReply) {
      const unsavedEpoch = this.unsavedEpoch;
      const historyFailed = () => { if (stillCurrent() && unsavedEpoch === this.unsavedEpoch) this.set({ notice: SENT_HISTORY_FAILED_NOTICE, noticeTone: undefined, historyState: 'failed' }); };
      await this.refreshHistory(client, generation)
        .then(ready => { if (!ready) historyFailed(); })
        .catch(historyFailed);
    }
    return 'sent';
  }

  /** 업로드가 끝나지 않은 첨부 전송을 정리하고 호출자에게 실패를 던진다. 거절이면 스테이징한 이미지를 먼저 해제한다. */
  private async failUpload(outcome: Extract<UploadOutcome, { ok: false }>, client: JsonRpcGatewayClient, runtimeId: string, scope: { profile?: string }, clearImages: () => Promise<boolean>, stillCurrent: () => boolean, onDetached: (path: string) => void, wireMode: WireMode): Promise<never> {
    if (outcome.kind === 'rejected') {
      const detached = outcome.stagedImagePaths.length
        ? await detachStagedImages({ client, runtimeId, scope, wireMode, stillCurrent, onDetached }, outcome.stagedImagePaths)
        : 'detached';
      if (detached === 'uncertain') {
        this.set({ running: false, uploading: false, uncertain: true, notice: DETACH_UNCERTAIN_NOTICE });
        throw new SendFailure('uncertain', DETACH_UNCERTAIN_NOTICE);
      }
      if (!await clearImages()) {
        this.set({ running: false, uploading: false, uncertain: true, notice: IMAGE_STORE_NOTICE });
        throw new SendFailure('uncertain', IMAGE_STORE_NOTICE);
      }
      this.set({ running: false, uploading: false, notice: outcome.message });
    } else {
      // 접수 여부를 알 수 없다: 해제도 재전송도 하지 않고 복원이 진실을 보인다.
      this.set({ running: false, uploading: false, uncertain: true, notice: outcome.message });
    }
    throw new SendFailure(outcome.kind, outcome.message);
  }

  async interrupt(): Promise<void> {
    const client = this.host.client();
    const runtimeId = this.snap.runtimeId;
    if (!client || !runtimeId || this.refused || this.snap.readOnly) return;
    if (this.snap.uploading) {
      this.set({ notice: '첨부 업로드가 끝난 뒤 중단해주세요.' });
      return;
    }
    try {
      const executionGeneration = this.isCanonical
        ? this.host.fences?.get(this.profileKey, runtimeId)?.executionGeneration
        : undefined;
      await client.request('session.interrupt', {
        session_id: runtimeId,
        ...this.host.scope(),
        ...(executionGeneration !== undefined ? { execution_generation: executionGeneration } : {}),
      });
    } catch {
      this.set({ notice: '중단 요청을 보내지 못했어요. 상태를 확인해주세요.' });
    }
  }

  /** 요청이 와서 추적에서 내려가 있던 세션을 다시 추적한다(A1 message.start 재추적과 같은 규칙). 바뀌었으면 true. */
  retrackForRequest(): boolean {
    if (this.wantsResume || this.refused || this.snap.readOnly) return false;
    this.wantsResume = true;
    return true;
  }

  /** 이 세션에 허용·질문 요청이 걸려 있다. 걸려 있는 동안은 추적을 풀지 않는다. */
  hasRequests(): boolean {
    return this.snap.runtimeId !== undefined && this.host.requests.has(this.snap.runtimeId);
  }

  /** 추적(복원 대상)에서만 내린다. 스냅샷은 남겨 완료·실패·불확실 표시가 계속 보인다. 다시 open하면 resume한다. */
  release() {
    if (this.isCanonical && this.snap.runtimeId) {
      const runtimeId = this.snap.runtimeId;
      const subscriptionId = this.host.fences?.get(this.profileKey, runtimeId)?.subscriptionId;
      const client = this.host.client();
      if (client && subscriptionId) {
        void client.request('session.detach', { session_id: runtimeId, subscription_id: subscriptionId, ...this.host.scope() }).catch(() => undefined);
      }
      this.host.fences?.deleteSession(this.profileKey, runtimeId);
    }
    this.promptCursor = undefined;
    this.replayGapPending = false;
    this.wantsResume = false;
    this.ready = false;
    this.resumeRun++;
    this.restorePending = undefined;
    this.opening = false;
    this.buffered = [];
  }

  setNotice(notice: string) { this.turnNotice = 'none'; this.set({ notice, noticeTone: undefined }); }
}
