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
  createWireId,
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
  /** 현재 실행 중인 도구 시작 기록과 유휴 복원 이전 기록을 구분하는 로컬 턴 경계 번호. */
  activityTurn?: number;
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
  /** 재정렬로 먼저 기록된 tool.start의 활동 턴을 갱신한다. */
  rebindActivityTurn?(key: string, turn: number): void;
  /** 실행이 끝났다(목록 갱신 요청·추적 해제 판단). */
  ended(state: SessionState): void;
  /** 선행 보관했던 미래 message.complete가 소진될 때 종료 알림을 발행한다. */
  completeNotice?(state: SessionState, status: 'complete' | 'error'): void;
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

function addBounded<T>(set: Set<T>, value: T, limit = 512) {
  if (set.has(value)) return;
  set.add(value);
  while (set.size > limit) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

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
  /** Remembers the active turn_id before restoring an untagged running snapshot so a later tagged continuation can reconcile without dropping text. */
  private untaggedSnapshotPrevTurnId = '';
  private turnSerial = 0;
  private activityTurn = 0;
  /** 현재 activityTurn이 귀속된 canonical 실행 세대(adoptFence의 서버 fence와 분리). */
  private activityExecGen?: number;
  /** 현재 activityTurn에서 message.start를 이미 확인했는지. */
  private activityTurnSawStart = false;
  /** applyResume(running=true)로 열린 스냅샷 턴이 아직 활성인지. */
  private snapshotTurnOpen = false;
  /** 현재 스트리밍 본문을 시퀀스·턴별 조각으로 유지해 지연 message.start 시 새 턴 조각만 넘긴다. */
  private streamChunkOrder = 0;
  private streamChunks: Array<{ order: number; key: string; seq?: number; turnId: string; segment?: number; offset?: number; text: string }> = [];
  /** Future untagged chunks strictly after a completed turn's seq, restored on the next start. */
  private parkedFutureChunks: Array<{ order: number; key: string; seq?: number; turnId: string; segment?: number; offset?: number; text: string }> = [];
  /** Coordinate-aware ledger of sealed interim frames to block duplicates and stale deltas without breaking restores or epoch changes. */
  private readonly sealedInterims: Array<{
    execGen?: number;
    epoch: string;
    key: string;
    seq?: number;
    turnId: string;
    turnKey: string;
    segment?: number;
    text: string;
  }> = [];
  /** Interim assistant messages appended during the active turn so out-of-order seals can be sorted in place. */
  private turnInterimMessages: Array<{
    segment?: number;
    key: string;
    seq?: number;
    order: number;
    message: TranscriptMessage;
  }> = [];
  /** Future message.complete events queued until their turn arrives, preventing replay suppression from dropping completion. */
  private readonly pendingFutureCompletes: Array<{ event: GatewayEvent; turnId: string; key: string; seq: number }> = [];
  private drainingFutureComplete = false;
  private futureCompleteDrainToken = 0;
  /** Completion observed live while restoreOnce() was awaiting so a stale snapshot cannot revive the finished turn. */
  private restoreLiveCompletion?: {
    runtimeId: string;
    execGen?: number;
    epoch: string;
    key: string;
    seq: number;
    turnId: string;
    status: string;
    unsaved: boolean;
    unsavedText: string;
    warning: string;
    doneAt?: number;
  };
  /** 시작 시점의 (execGen, gen:epoch, seq, turnId) -> user_submission_id 매핑(최대 32개). */
  private readonly recentTurnStarts: Array<{ execGen?: number; key: string; seq?: number; turnId: string; submissionId: string }> = [];
  /** 로컬 전송의 낙관적 running과 구분되는, 서버로부터 실제 관측된 미종료 실행 여부. */
  private serverRunning = false;
  /** canonical started로 수락된 로컬 제출이 타 제출 완료와 섞여 실행 상태를 잃지 않도록 보호한다. */
  private acceptedLocalSubmission?: { submissionId: string; execGen?: number };
  /** 재정렬로 먼저 도착한 tool.start의 좌표(최대 64개). */
  private readonly toolStartCoords = new Map<string, { execGen?: number; key: string; seq?: number; turnId: string }>();
  /** 로컬 prompt.submit이 진행 중인 턴에 서버의 첫 message.start를 연결하기 위한 별도 표식(promptCursor와 분리). */
  private localSendTurnPending = false;
  /** 로컬 prompt.submit이 보낸 canonical submission_id. */
  private pendingSubmissionId = '';
  /** 현재 activityTurn에서 관측한 user_submission_id. */
  private currentTurnSubmissionId = '';
  /** 동일 런타임 세션 수명 동안 이미 처리한 시작 프레임·턴 ID·완료 턴 ID·(gen, epoch) 경계/완료 시퀀스 원장. */
  private readonly seenStartStamps = new Set<string>();
  private readonly seenTurnIds = new Set<string>();
  private readonly completedTurnIds = new Set<string>();
  private readonly completedTurnCoords = new Map<string, { key: string; seq: number }>();
  private readonly turnBoundarySeqByEpoch = new Map<string, number>();
  private readonly completedSeqByEpoch = new Map<string, number>();
  private currentTurnStart?: { key: string; seq: number };
  private currentTurnContentSeq?: { key: string; minSeq: number; maxSeq: number };
  /** Tracks tool event seqs separately so delayed message.start attachment (afterObservedContent) stays unaffected. */
  private currentTurnToolSeq?: { key: string; maxSeq: number };
  private verifiedTurnSeq?: { key: string; turnId: string; minSeq: number; maxSeq: number };
  private turnMarkerIssued = false;
  private completionSeq = 0;
  private readonly recentCompletions: Array<{ id: number; execGen?: number; submissionId: string }> = [];
  private applyingBuffered = false;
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
      activityTurn: 0, uploading: false, uncertain: false, readOnly: false, failed: false, notice: '', historyState: 'loading' };
  }

  get storedId() { return this.snap.storedId; }
  get runtimeId() { return this.snap.runtimeId; }
  get snapshot(): SessionSnapshot { return { ...this.snap, sendReady: this.available && !!this.host.client() }; }
  get sending() { return this.sendPending; }
  get available() { return this.ready && !this.opening && this.wantsResume && !this.detached; }
  get isTelegram() { return this.hints.telegram ?? (this.snap.source?.trim().toLowerCase() === 'telegram'); }
  private get isCanonical() { return this.host.wireMode?.() === 'canonical'; }
  private get profileKey() { return this.host.scope().profile; }

  private clearStartLedger() {
    this.seenStartStamps.clear();
    this.seenTurnIds.clear();
    this.completedTurnIds.clear();
    this.completedTurnCoords.clear();
    this.untaggedSnapshotPrevTurnId = '';
    this.sealedInterims.length = 0;
    this.turnInterimMessages = [];
    this.pendingFutureCompletes.length = 0;
    this.futureCompleteDrainToken++;
    this.restoreLiveCompletion = undefined;
    this.recentTurnStarts.length = 0;
    this.turnBoundarySeqByEpoch.clear();
    this.completedSeqByEpoch.clear();
    this.snapshotTurnOpen = false;
    this.streamChunks = [];
    this.parkedFutureChunks = [];
    this.acceptedLocalSubmission = undefined;
    this.toolStartCoords.clear();
    this.currentTurnStart = undefined;
    this.currentTurnContentSeq = undefined;
    this.currentTurnToolSeq = undefined;
    this.verifiedTurnSeq = undefined;
    this.currentTurnSubmissionId = '';
    this.recentCompletions.length = 0;
  }

  private turnLedgerKey(turnId: string, execGen = this.activityExecGen): string {
    return this.isCanonical && execGen !== undefined ? `${execGen}:${turnId}` : turnId;
  }

  private recordCompletedTurn(turnKey: string, coordKey = '', seq?: number) {
    if (!turnKey) return;
    addBounded(this.seenTurnIds, turnKey);
    addBounded(this.completedTurnIds, turnKey);
    if (coordKey && seq !== undefined) {
      const prev = this.completedTurnCoords.get(turnKey);
      if (!prev || prev.key !== coordKey || seq > prev.seq) {
        this.completedTurnCoords.set(turnKey, { key: coordKey, seq });
        while (this.completedTurnCoords.size > 512) {
          const oldest = this.completedTurnCoords.keys().next().value;
          if (oldest === undefined) break;
          this.completedTurnCoords.delete(oldest);
        }
      }
    }
  }

  private reconcileUntaggedSnapshotTurn(observedTurnId: string, eventGen = this.activityExecGen): boolean {
    const prevTurnId = this.untaggedSnapshotPrevTurnId;
    if (!prevTurnId) return false;
    this.untaggedSnapshotPrevTurnId = '';
    if (!observedTurnId || observedTurnId === prevTurnId) return false;
    this.recordCompletedTurn(this.turnLedgerKey(prevTurnId, this.activityExecGen));
    if (eventGen !== undefined) this.activityExecGen = eventGen;
    this.activityTurn++;
    this.turnMarkerIssued = false;
    return true;
  }

  private recordTurnBoundarySeq(eventGen: number | undefined, epoch: string, seq: number | undefined) {
    if (seq === undefined || (!epoch && eventGen === undefined)) return;
    const key = `${eventGen ?? ''}:${epoch}`;
    const prev = this.turnBoundarySeqByEpoch.get(key);
    if (prev === undefined || seq > prev) {
      this.turnBoundarySeqByEpoch.set(key, seq);
      while (this.turnBoundarySeqByEpoch.size > 64) {
        const oldest = this.turnBoundarySeqByEpoch.keys().next().value;
        if (oldest === undefined) break;
        this.turnBoundarySeqByEpoch.delete(oldest);
      }
    }
  }

  private recordCompletedSeq(eventGen: number | undefined, epoch: string, seq: number | undefined) {
    if (seq === undefined || (!epoch && eventGen === undefined)) return;
    const key = `${eventGen ?? ''}:${epoch}`;
    const prev = this.completedSeqByEpoch.get(key);
    if (prev === undefined || seq > prev) {
      this.completedSeqByEpoch.set(key, seq);
      while (this.completedSeqByEpoch.size > 64) {
        const oldest = this.completedSeqByEpoch.keys().next().value;
        if (oldest === undefined) break;
        this.completedSeqByEpoch.delete(oldest);
      }
    }
  }

  private extractEventCoordinates(event: GatewayEvent, payload: Record<string, unknown>) {
    const frame = event as unknown as Record<string, unknown>;
    const rawGen = frame.execution_generation ?? payload.execution_generation;
    const eventGen = typeof rawGen === 'number' && Number.isInteger(rawGen) ? rawGen : undefined;
    const seq = typeof frame.seq === 'number' && Number.isInteger(frame.seq)
      ? frame.seq
      : typeof payload.seq === 'number' && Number.isInteger(payload.seq) ? payload.seq : undefined;
    const epoch = typeof frame.replay_epoch === 'string' && frame.replay_epoch
      ? frame.replay_epoch
      : typeof frame.replayEpoch === 'string' && frame.replayEpoch
        ? frame.replayEpoch
        : typeof payload.replay_epoch === 'string' ? payload.replay_epoch : '';
    return { frame, eventGen, seq, epoch };
  }

  private advanceActivityTurn(nextExecGen = this.activityExecGen) {
    if (this.streamTurnId) {
      const prevKey = this.turnLedgerKey(this.streamTurnId, this.activityExecGen);
      const prevCoord = this.verifiedTurnSeq?.turnId === this.streamTurnId ? this.verifiedTurnSeq : this.currentTurnContentSeq;
      this.recordCompletedTurn(prevKey, prevCoord?.key ?? '', prevCoord?.maxSeq);
    }
    this.activityTurn++;
    this.activityExecGen = nextExecGen;
    this.streamTurnId = '';
    this.untaggedSnapshotPrevTurnId = '';
    this.snapshotTurnOpen = false;
    this.streamChunks = [];
    this.turnInterimMessages = [];
    this.activityTurnSawStart = false;
    this.localSendTurnPending = false;
    this.pendingSubmissionId = '';
    this.currentTurnSubmissionId = '';
    this.currentTurnStart = undefined;
    this.currentTurnContentSeq = undefined;
    this.currentTurnToolSeq = undefined;
    this.verifiedTurnSeq = undefined;
    this.turnMarkerIssued = false;
    this.futureCompleteDrainToken++;
  }

  // Sort within `(gen, epoch)` slots first, then within `(turnId, segment)` offset slots to keep both passes transitive.
  private normalizeStreamChunks() {
    const keyGroups = new Map<string, number[]>();
    for (let i = 0; i < this.streamChunks.length; i++) {
      const chunk = this.streamChunks[i];
      if (!chunk.key || chunk.seq === undefined) continue;
      const slots = keyGroups.get(chunk.key);
      if (slots) slots.push(i);
      else keyGroups.set(chunk.key, [i]);
    }
    for (const slots of keyGroups.values()) {
      if (slots.length < 2) continue;
      const sorted = slots
        .map(index => this.streamChunks[index])
        .sort((left, right) =>
          (left.seq! - right.seq!)
          || ((left.offset ?? 0) - (right.offset ?? 0))
          || (left.order - right.order));
      for (let i = 0; i < slots.length; i++) {
        this.streamChunks[slots[i]] = sorted[i];
      }
    }
    const segmentGroups = new Map<string, number[]>();
    for (let i = 0; i < this.streamChunks.length; i++) {
      const chunk = this.streamChunks[i];
      if (!chunk.turnId || chunk.segment === undefined || chunk.offset === undefined) continue;
      const segKey = `${chunk.turnId}\0${chunk.segment}`;
      const slots = segmentGroups.get(segKey);
      if (slots) slots.push(i);
      else segmentGroups.set(segKey, [i]);
    }
    for (const slots of segmentGroups.values()) {
      if (slots.length < 2) continue;
      const sorted = slots
        .map(index => this.streamChunks[index])
        .sort((left, right) =>
          (left.offset! - right.offset!)
          || ((left.seq ?? Number.MAX_SAFE_INTEGER) - (right.seq ?? Number.MAX_SAFE_INTEGER))
          || (left.order - right.order));
      for (let i = 0; i < slots.length; i++) {
        this.streamChunks[slots[i]] = sorted[i];
      }
    }
  }

  private restoreParkedChunks(chunkKey: string, minExclusiveSeq: number, turnId: string, eventGen?: number, epoch = '') {
    if (!chunkKey || !this.parkedFutureChunks.length) return;
    const restored = this.parkedFutureChunks.filter(chunk => chunk.key === chunkKey
      && chunk.seq !== undefined
      && chunk.seq > minExclusiveSeq
      && (!turnId || !chunk.turnId || chunk.turnId === turnId));
    this.parkedFutureChunks = this.parkedFutureChunks.filter(chunk => chunk.key !== chunkKey);
    if (!restored.length) return;
    let added = false;
    for (const chunk of restored) {
      if (this.streamChunks.some(existing => existing.key === chunk.key && existing.seq === chunk.seq)) continue;
      this.streamChunks.push(chunk);
      this.observeTurnContentSeq(eventGen, epoch, chunk.seq);
      added = true;
    }
    if (added && this.streamChunks.length > 1) this.normalizeStreamChunks();
  }

  private enqueueFutureComplete(event: GatewayEvent, turnId: string, key: string, seq: number) {
    const existingIndex = this.pendingFutureCompletes.findIndex(item =>
      item.key === key && (item.seq === seq || (!!turnId && item.turnId === turnId)));
    const entry = { event, turnId, key, seq };
    if (existingIndex >= 0) {
      this.pendingFutureCompletes[existingIndex] = entry;
      return;
    }
    this.pendingFutureCompletes.push(entry);
    while (this.pendingFutureCompletes.length > 8) this.pendingFutureCompletes.shift();
  }

  private computeCurrentTurnMaxSeqBefore(key: string, beforeSeq: number): number {
    let max = -1;
    if (this.currentTurnStart?.key === key && this.currentTurnStart.seq < beforeSeq) {
      max = Math.max(max, this.currentTurnStart.seq);
    }
    if (this.verifiedTurnSeq?.key === key && this.verifiedTurnSeq.maxSeq < beforeSeq) {
      max = Math.max(max, this.verifiedTurnSeq.maxSeq);
    }
    if (this.currentTurnContentSeq?.key === key && this.currentTurnContentSeq.maxSeq < beforeSeq) {
      max = Math.max(max, this.currentTurnContentSeq.maxSeq);
    }
    if (this.currentTurnToolSeq?.key === key && this.currentTurnToolSeq.maxSeq < beforeSeq) {
      max = Math.max(max, this.currentTurnToolSeq.maxSeq);
    }
    for (const chunk of this.streamChunks) {
      if (chunk.key === key && chunk.seq !== undefined && chunk.seq < beforeSeq && chunk.seq > max) {
        max = chunk.seq;
      }
    }
    for (const entry of this.turnInterimMessages) {
      if (entry.key === key && entry.seq !== undefined && entry.seq < beforeSeq && entry.seq > max) {
        max = entry.seq;
      }
    }
    return max;
  }

  private pruneCompletedFutureCompletes() {
    for (let i = this.pendingFutureCompletes.length - 1; i >= 0; i--) {
      const item = this.pendingFutureCompletes[i];
      const itemGen = this.extractEventCoordinates(item.event, record(item.event.payload)).eventGen ?? this.activityExecGen;
      const itemTurnKey = item.turnId ? this.turnLedgerKey(item.turnId, itemGen) : '';
      const completedSeq = this.completedSeqByEpoch.get(item.key);
      if ((itemTurnKey && this.completedTurnIds.has(itemTurnKey)) || (completedSeq !== undefined && item.seq <= completedSeq)) {
        this.pendingFutureCompletes.splice(i, 1);
      }
    }
  }

  private findMatchingFutureComplete(
    allowGapBeforeComplete: boolean,
    beforeTurn?: { key: string; seq?: number; eventGen?: number },
  ): number {
    const activeKey = this.currentTurnStart?.key
      ?? this.verifiedTurnSeq?.key
      ?? this.currentTurnContentSeq?.key
      ?? (this.promptCursor ? `${this.promptCursor.generation}:${this.promptCursor.epoch}` : '');
    return this.pendingFutureCompletes.findIndex(item => {
      if (!activeKey || item.key !== activeKey) return false;
      if (beforeTurn) {
        const itemGen = this.extractEventCoordinates(item.event, record(item.event.payload)).eventGen ?? this.activityExecGen;
        const higherGen = beforeTurn.eventGen !== undefined && itemGen !== undefined && beforeTurn.eventGen > itemGen;
        if (!higherGen) {
          if (beforeTurn.key && beforeTurn.key !== item.key) return false;
          if (beforeTurn.seq !== undefined && item.seq >= beforeTurn.seq) return false;
        }
      }
      const activeStartBefore = this.currentTurnStart?.key === item.key && this.currentTurnStart.seq < item.seq;
      const activeContentBefore = this.currentTurnContentSeq?.key === item.key && this.currentTurnContentSeq.minSeq < item.seq;
      const activeVerifiedBefore = this.verifiedTurnSeq?.key === item.key && this.verifiedTurnSeq.maxSeq < item.seq;
      const turnMatches = item.turnId
        ? (this.streamTurnId
            ? this.streamTurnId === item.turnId
            : (activeStartBefore || activeContentBefore))
        : (activeStartBefore || activeContentBefore || activeVerifiedBefore);
      if (!turnMatches) return false;
      if (this.currentTurnStart?.key === item.key && item.seq <= this.currentTurnStart.seq) return false;
      if (this.verifiedTurnSeq?.key === item.key && item.seq <= this.verifiedTurnSeq.maxSeq) return false;
      const turnMaxSeq = this.computeCurrentTurnMaxSeqBefore(item.key, item.seq);
      if (!allowGapBeforeComplete) {
        return turnMaxSeq === item.seq - 1;
      }
      const hasTurnContent = this.streamChunks.length > 0 || this.turnInterimMessages.length > 0 || activeStartBefore;
      return hasTurnContent || turnMaxSeq >= item.seq - 1;
    });
  }

  private scheduleFutureCompleteDrain() {
    const token = ++this.futureCompleteDrainToken;
    queueMicrotask(() => {
      if (token !== this.futureCompleteDrainToken || this.detached) return;
      this.drainPendingFutureComplete(true);
    });
  }

  private flushPendingFutureCompleteBeforeTurnChange(nextKey: string, nextSeq: number | undefined, nextEventGen?: number): boolean {
    if (this.drainingFutureComplete || !this.pendingFutureCompletes.length || !this.snap.running) return false;
    this.pruneCompletedFutureCompletes();
    if (!this.pendingFutureCompletes.length) return false;
    const matchIndex = this.findMatchingFutureComplete(true, { key: nextKey, seq: nextSeq, eventGen: nextEventGen });
    if (matchIndex < 0) return false;
    this.consumeFutureCompleteAt(matchIndex);
    return true;
  }

  private consumeFutureCompleteAt(matchIndex: number) {
    const [pending] = this.pendingFutureCompletes.splice(matchIndex, 1);
    this.futureCompleteDrainToken++;
    this.drainingFutureComplete = true;
    try {
      const pendingPayload = record(pending.event.payload);
      const status = typeof pendingPayload.status === 'string' && pendingPayload.status ? pendingPayload.status : 'complete';
      if (this.wantsResume && this.isCurrentCompleteEvent(pending.event) && (status === 'complete' || status === 'error')) {
        this.host.completeNotice?.(this, status);
      }
      this.apply(pending.event);
    } finally {
      this.drainingFutureComplete = false;
    }
  }

  private drainPendingFutureComplete(allowGapBeforeComplete = false) {
    if (this.drainingFutureComplete || !this.pendingFutureCompletes.length || !this.snap.running) return;
    this.pruneCompletedFutureCompletes();
    if (!this.pendingFutureCompletes.length) return;
    const matchIndex = this.findMatchingFutureComplete(allowGapBeforeComplete);
    if (matchIndex < 0) {
      if (!allowGapBeforeComplete && this.findMatchingFutureComplete(true) >= 0) {
        this.scheduleFutureCompleteDrain();
      } else {
        this.futureCompleteDrainToken++;
      }
      return;
    }
    this.consumeFutureCompleteAt(matchIndex);
  }

  private appendStreamChunk(key: string, seq: number | undefined, turnId: string, text: string, segment?: number, offset?: number) {
    this.streamChunks.push({ order: ++this.streamChunkOrder, key, seq, turnId, ...(segment !== undefined ? { segment } : {}), ...(offset !== undefined ? { offset } : {}), text });
    if (this.streamChunks.length > 1
      && ((key && seq !== undefined) || (turnId && segment !== undefined && offset !== undefined))) {
      this.normalizeStreamChunks();
    }
  }

  // Subtract already-admitted offset ranges within the same `(turnId, segment)` so out-of-order chunks survive without duplication.
  private sliceUnseenSegmentPieces(turnId: string, segment: number, offset: number, text: string): Array<{ offset: number; text: string }> {
    const start = offset;
    const end = offset + text.length;
    const intervals = this.streamChunks
      .filter(chunk => chunk.turnId === turnId && chunk.segment === segment && chunk.offset !== undefined && chunk.text.length > 0)
      .map(chunk => ({ start: chunk.offset!, end: chunk.offset! + chunk.text.length }))
      .sort((a, b) => a.start - b.start || a.end - b.end);
    const pieces: Array<{ offset: number; text: string }> = [];
    let cursor = start;
    for (const interval of intervals) {
      if (interval.end <= cursor) continue;
      if (interval.start >= end) break;
      if (interval.start > cursor) {
        pieces.push({ offset: cursor, text: text.slice(cursor - start, interval.start - start) });
      }
      cursor = Math.max(cursor, interval.end);
      if (cursor >= end) break;
    }
    if (cursor < end) {
      pieces.push({ offset: cursor, text: text.slice(cursor - start, end - start) });
    }
    return pieces;
  }

  private renderStreamChunks(): string {
    return this.streamChunks.map(chunk => chunk.text).join('');
  }

  private recordTurnStartSubmission(key: string, seq: number | undefined, turnId: string, submissionId: string, execGen = this.activityExecGen) {
    if (!submissionId && !turnId && (!key || seq === undefined)) return;
    const existingIndex = this.recentTurnStarts.findIndex(item =>
      item.key === key
      && item.seq === seq
      && item.turnId === turnId
      && (item.execGen === undefined || execGen === undefined || item.execGen === execGen),
    );
    if (existingIndex >= 0) {
      if (submissionId && !this.recentTurnStarts[existingIndex].submissionId) {
        this.recentTurnStarts[existingIndex].submissionId = submissionId;
      }
      if (execGen !== undefined && this.recentTurnStarts[existingIndex].execGen === undefined) {
        this.recentTurnStarts[existingIndex].execGen = execGen;
      }
      return;
    }
    // Prevent a replayed start without submission_id from shadowing an existing mapping for the same turn.
    if (turnId && !submissionId && this.recentTurnStarts.some(item =>
      item.turnId === turnId
      && (!key || !item.key || item.key === key)
      && (item.execGen === undefined || execGen === undefined || item.execGen === execGen)
      && !!item.submissionId,
    )) {
      return;
    }
    this.recentTurnStarts.push({ execGen, key, seq, turnId, submissionId });
    while (this.recentTurnStarts.length > 32) this.recentTurnStarts.shift();
  }

  private extractExplicitCompleteSubmissionId(payload: Record<string, unknown>): string {
    const persisted = record(payload.persisted_turn);
    if (typeof persisted.submission_id === 'string' && persisted.submission_id) return persisted.submission_id;
    if (typeof payload.user_submission_id === 'string' && payload.user_submission_id) return payload.user_submission_id;
    if (typeof payload.submission_id === 'string' && payload.submission_id) return payload.submission_id;
    return '';
  }

  private extractCompleteSubmissionId(payload: Record<string, unknown>): string {
    return this.extractExplicitCompleteSubmissionId(payload) || this.currentTurnSubmissionId;
  }

  private resolvePastCompleteSubmissionId(seqKey: string, seq: number | undefined, payload: Record<string, unknown>, execGen = this.activityExecGen): string {
    const explicit = this.extractExplicitCompleteSubmissionId(payload);
    if (explicit) return explicit;
    const completeTurnId = typeof payload.turn_id === 'string' ? payload.turn_id : '';
    if (completeTurnId) {
      for (let i = this.recentTurnStarts.length - 1; i >= 0; i--) {
        const item = this.recentTurnStarts[i];
        if (item.turnId === completeTurnId
          && (!seqKey || !item.key || item.key === seqKey)
          && (item.execGen === undefined || execGen === undefined || item.execGen === execGen)
          && item.submissionId) {
          return item.submissionId;
        }
      }
      // Never guess an unrelated submission_id by seq when the completion names a different turn_id.
      return '';
    }
    if (seqKey && seq !== undefined) {
      let candidate: { seq: number; submissionId: string } | undefined;
      for (const item of this.recentTurnStarts) {
        if (item.key !== seqKey || item.seq === undefined || item.seq > seq) continue;
        if (item.execGen !== undefined && execGen !== undefined && item.execGen !== execGen) continue;
        if (!candidate || item.seq > candidate.seq || (item.seq === candidate.seq && !candidate.submissionId && item.submissionId)) {
          candidate = { seq: item.seq, submissionId: item.submissionId };
        }
      }
      if (candidate?.submissionId) return candidate.submissionId;
    }
    return '';
  }

  private rebindMatchingTools(execGen: number | undefined, seqKey: string, startSeq: number | undefined, turnId: string) {
    if (!this.host.rebindActivityTurn) return;
    for (const [entryKey, info] of this.toolStartCoords) {
      if (info.execGen !== undefined && execGen !== undefined && info.execGen !== execGen) continue;
      const byTurnId = !!turnId && !!info.turnId && info.turnId === turnId;
      const byAfterStartSeq = !!seqKey
        && startSeq !== undefined
        && info.key === seqKey
        && info.seq !== undefined
        && info.seq > startSeq
        && (!turnId || !info.turnId || info.turnId === turnId);
      if (byTurnId || byAfterStartSeq) {
        this.host.rebindActivityTurn(entryKey, this.activityTurn);
      }
    }
  }

  private recordCompletion(execGen: number | undefined, submissionId: string) {
    this.recentCompletions.push({ id: ++this.completionSeq, execGen, submissionId });
    while (this.recentCompletions.length > 32) this.recentCompletions.shift();
  }

  private ensureTurnMarker(): Partial<SessionSnapshot> {
    if (this.turnMarkerIssued) return {};
    this.turnMarkerIssued = true;
    return { turnMarker: ++this.turnSerial };
  }

  private observeTurnContentSeq(eventGen: number | undefined, epoch: string, seq: number | undefined, isStart = false) {
    if (seq === undefined || (!epoch && eventGen === undefined)) return;
    const key = `${eventGen ?? ''}:${epoch}`;
    if (isStart && (!this.currentTurnStart || this.currentTurnStart.key !== key || seq > this.currentTurnStart.seq)) {
      this.currentTurnStart = { key, seq };
    }
    if (!this.currentTurnContentSeq || this.currentTurnContentSeq.key !== key) {
      this.currentTurnContentSeq = { key, minSeq: seq, maxSeq: seq };
    } else {
      if (seq < this.currentTurnContentSeq.minSeq) this.currentTurnContentSeq.minSeq = seq;
      if (seq > this.currentTurnContentSeq.maxSeq) this.currentTurnContentSeq.maxSeq = seq;
    }
  }

  private observeTurnToolSeq(eventGen: number | undefined, epoch: string, seq: number | undefined) {
    if (seq === undefined || (!epoch && eventGen === undefined)) return;
    const key = `${eventGen ?? ''}:${epoch}`;
    if (!this.currentTurnToolSeq || this.currentTurnToolSeq.key !== key) {
      this.currentTurnToolSeq = { key, maxSeq: seq };
    } else if (seq > this.currentTurnToolSeq.maxSeq) {
      this.currentTurnToolSeq.maxSeq = seq;
    }
  }

  private observeVerifiedTurnSeq(turnId: string, eventGen: number | undefined, epoch: string, seq: number | undefined) {
    if (!turnId || turnId !== this.streamTurnId || seq === undefined || (!epoch && eventGen === undefined)) return;
    const key = `${eventGen ?? ''}:${epoch}`;
    if (!this.verifiedTurnSeq || this.verifiedTurnSeq.key !== key || this.verifiedTurnSeq.turnId !== turnId) {
      this.verifiedTurnSeq = { key, turnId, minSeq: seq, maxSeq: seq };
    } else {
      if (seq < this.verifiedTurnSeq.minSeq) this.verifiedTurnSeq.minSeq = seq;
      if (seq > this.verifiedTurnSeq.maxSeq) this.verifiedTurnSeq.maxSeq = seq;
    }
  }

  private messageStartStamp(event: GatewayEvent, payload: Record<string, unknown>, eventGen?: number): string | undefined {
    const { frame, seq, epoch } = this.extractEventCoordinates(event, payload);
    if (seq !== undefined) return `seq:${eventGen ?? ''}:${epoch}:${seq}`;
    const admissionId = typeof frame.admission_id === 'string' && frame.admission_id
      ? frame.admission_id
      : typeof payload.admission_id === 'string' && payload.admission_id ? payload.admission_id : '';
    if (admissionId) return `adm:${eventGen ?? ''}:${admissionId}`;
    return undefined;
  }

  private isStaleOrPastTurnContent(event: GatewayEvent, payload: Record<string, unknown>): boolean {
    const { frame, eventGen, seq, epoch } = this.extractEventCoordinates(event, payload);
    const payloadTurnId = typeof payload.turn_id === 'string' ? payload.turn_id : '';
    const turnKey = payloadTurnId ? this.turnLedgerKey(payloadTurnId, eventGen ?? this.activityExecGen) : '';
    if (turnKey && this.completedTurnIds.has(turnKey)) return true;
    if (payloadTurnId && this.streamTurnId && payloadTurnId !== this.streamTurnId && this.seenTurnIds.has(turnKey)) {
      return true;
    }
    if (this.isCanonical && this.promptCursor && eventGen === this.promptCursor.generation
      && frame.replay_epoch === this.promptCursor.epoch && seq !== undefined && seq <= this.promptCursor.sequence) {
      if (payloadTurnId && this.streamTurnId && payloadTurnId !== this.streamTurnId) return true;
      if (!this.applyingBuffered && (event.type === 'message.delta' || event.type === 'message.interim')) {
        return true;
      }
    }
    const key = seq !== undefined && (epoch || eventGen !== undefined) ? `${eventGen ?? ''}:${epoch}` : '';
    if (key && seq !== undefined) {
      const completedSeq = this.completedSeqByEpoch.get(key);
      if (completedSeq !== undefined && seq <= completedSeq) return true;
      if (this.currentTurnStart && this.currentTurnStart.key === key && seq < this.currentTurnStart.seq) {
        return true;
      }
      if (payloadTurnId && this.streamTurnId && payloadTurnId !== this.streamTurnId
        && this.verifiedTurnSeq && this.verifiedTurnSeq.key === key
        && this.verifiedTurnSeq.turnId === this.streamTurnId && seq <= this.verifiedTurnSeq.maxSeq) {
        return true;
      }
      if (payloadTurnId && !this.streamTurnId
        && this.currentTurnContentSeq && this.currentTurnContentSeq.key === key
        && seq < this.currentTurnContentSeq.minSeq) {
        return true;
      }
    }
    return false;
  }

  private isStaleOrPastComplete(event: GatewayEvent, payload: Record<string, unknown>): boolean {
    const { frame, eventGen, seq, epoch } = this.extractEventCoordinates(event, payload);
    if (this.isCanonical) {
      const targetSession = event.session_id ?? this.snap.runtimeId ?? '';
      const stale = (targetSession ? (this.host.fences?.isStaleGeneration(this.profileKey, targetSession, eventGen) ?? false) : false)
        || (eventGen !== undefined && this.activityExecGen !== undefined && eventGen < this.activityExecGen);
      if (stale) return true;
      if (this.promptCursor && eventGen !== undefined) {
        if (eventGen < this.promptCursor.generation
          || (eventGen === this.promptCursor.generation && frame.replay_epoch === this.promptCursor.epoch
            && seq !== undefined && seq <= this.promptCursor.sequence)) {
          return true;
        }
      }
    }
    const advancingGen = this.isCanonical
      && eventGen !== undefined
      && this.activityExecGen !== undefined
      && eventGen > this.activityExecGen;
    const completeTurnId = typeof payload.turn_id === 'string' ? payload.turn_id : '';
    const completeTurnKey = completeTurnId ? this.turnLedgerKey(completeTurnId, eventGen ?? this.activityExecGen) : '';
    if (completeTurnKey && this.completedTurnIds.has(completeTurnKey)) return true;
    const matchesActiveTurnId = !!completeTurnId && !!this.streamTurnId && completeTurnId === this.streamTurnId;
    if (!advancingGen && completeTurnId && this.streamTurnId && completeTurnId !== this.streamTurnId) return true;
    const boundaryKey = seq !== undefined && (epoch || eventGen !== undefined) ? `${eventGen ?? ''}:${epoch}` : '';
    const boundarySeq = boundaryKey ? this.turnBoundarySeqByEpoch.get(boundaryKey) : undefined;
    if (boundarySeq !== undefined && seq !== undefined && seq <= boundarySeq) return true;
    if (!advancingGen && boundaryKey && seq !== undefined) {
      if (this.currentTurnStart?.key === boundaryKey && seq <= this.currentTurnStart.seq) return true;
      if (this.verifiedTurnSeq?.key === boundaryKey && seq <= this.verifiedTurnSeq.maxSeq) return true;
      if (!matchesActiveTurnId && this.currentTurnContentSeq?.key === boundaryKey && seq <= this.currentTurnContentSeq.maxSeq) return true;
    }
    return false;
  }

  /** 현재 실행 중인 세션을 실제로 종료시키는 유효한 message.complete 이벤트인지 판별한다. */
  isCurrentCompleteEvent(event: GatewayEvent): boolean {
    if (this.opening || !this.snap.running || !this.snap.runtimeId || event.session_id !== this.snap.runtimeId) return false;
    return !this.isStaleOrPastComplete(event, record(event.payload));
  }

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
    this.serverRunning = false;
    this.clearStartLedger();
    this.unsavedReply = false;
    this.turnNotice = 'none';
    const row = record(result);
    const createdExecGen = typeof row.execution_generation === 'number' && Number.isInteger(row.execution_generation)
      ? row.execution_generation : undefined;
    this.advanceActivityTurn(createdExecGen);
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
    this.set({ runtimeId: result.session_id, messages: result.messages ?? [], streaming: '', running: false, activityTurn: this.activityTurn, notice: '', noticeTone: undefined, historyState: 'ready' });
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
    this.activityExecGen = undefined;
    this.clearStartLedger();
    this.set({ runtimeId: undefined, running: false, streaming: '' });
  }

  private async openReadOnly(generation: number, current: () => boolean) {
    this.ready = false;
    this.restoreLiveCompletion = undefined;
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
    this.restoreLiveCompletion = undefined;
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
      if (run === this.resumeRun) { this.opening = false; this.buffered = []; this.restoreLiveCompletion = undefined; }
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
    if (this.snap.runtimeId && this.snap.runtimeId !== live) {
      this.clearStartLedger();
    }
    const resultRow = record(result);
    const info = record(result.info);
    const inflight = record(result.inflight);
    const snapshotText = typeof inflight.assistant === 'string' ? inflight.assistant : '';
    const running = result.running === true || inflight.streaming === true || (isCanonical && info.running === true);
    this.cursor = undefined;
    const rawSnapCursor = isCanonical
      && typeof resultRow.execution_generation === 'number'
      && typeof resultRow.replay_epoch === 'string'
      && typeof resultRow.last_sequence === 'number'
      ? { generation: resultRow.execution_generation, epoch: resultRow.replay_epoch, sequence: resultRow.last_sequence }
      : undefined;
    const nextExecGen = typeof resultRow.execution_generation === 'number' && Number.isInteger(resultRow.execution_generation)
      ? resultRow.execution_generation : undefined;
    const snapCoordKey = rawSnapCursor ? `${rawSnapCursor.generation}:${rawSnapCursor.epoch}` : '';
    const liveCompletion = this.restoreLiveCompletion && this.restoreLiveCompletion.runtimeId === live
      ? this.restoreLiveCompletion
      : undefined;
    const newerGenLive = !!liveCompletion
      && liveCompletion.execGen !== undefined
      && nextExecGen !== undefined
      && liveCompletion.execGen > nextExecGen;
    const sameEpochNewerLive = !!liveCompletion
      && !!rawSnapCursor
      && !!snapCoordKey
      && liveCompletion.key === snapCoordKey
      && liveCompletion.seq > rawSnapCursor.sequence;
    const preserveLiveComplete = newerGenLive || sameEpochNewerLive;
    const effectiveRunning = preserveLiveComplete ? false : running;
    const effectiveExecGen = newerGenLive ? liveCompletion!.execGen : nextExecGen;
    this.promptCursor = newerGenLive
      ? undefined
      : (sameEpochNewerLive && rawSnapCursor
        ? { ...rawSnapCursor, sequence: liveCompletion!.seq }
        : rawSnapCursor);
    if (rawSnapCursor) {
      const { generation: snapGen, epoch: snapEpoch, sequence: snapSeq } = rawSnapCursor;
      // Align epoch boundary/completion ledgers with the authoritative snapshot cursor on rewound restores.
      if (this.turnBoundarySeqByEpoch.has(snapCoordKey)) this.turnBoundarySeqByEpoch.set(snapCoordKey, snapSeq);
      else this.recordTurnBoundarySeq(snapGen, snapEpoch, snapSeq);
      if (!effectiveRunning) {
        if (this.completedSeqByEpoch.has(snapCoordKey)) this.completedSeqByEpoch.set(snapCoordKey, snapSeq);
        else this.recordCompletedSeq(snapGen, snapEpoch, snapSeq);
      } else {
        const prevCompleted = this.completedSeqByEpoch.get(snapCoordKey);
        if (prevCompleted !== undefined && prevCompleted > snapSeq) {
          this.completedSeqByEpoch.delete(snapCoordKey);
        }
      }
      const startStampPrefix = `seq:${snapGen}:${snapEpoch}:`;
      for (const stamp of [...this.seenStartStamps]) {
        if (!stamp.startsWith(startStampPrefix)) continue;
        const rawSeq = stamp.slice(startStampPrefix.length);
        const parsedSeq = /^-?\d+$/.test(rawSeq) ? Number(rawSeq) : NaN;
        if (Number.isInteger(parsedSeq) && parsedSeq > snapSeq) {
          this.seenStartStamps.delete(stamp);
        }
      }
    }
    if (preserveLiveComplete && liveCompletion) {
      if (liveCompletion.turnId) {
        const liveTurnKey = this.turnLedgerKey(liveCompletion.turnId, liveCompletion.execGen);
        this.recordCompletedTurn(liveTurnKey, liveCompletion.key, liveCompletion.seq);
      }
      this.recordTurnBoundarySeq(liveCompletion.execGen, liveCompletion.epoch, liveCompletion.seq);
      this.recordCompletedSeq(liveCompletion.execGen, liveCompletion.epoch, liveCompletion.seq);
    }
    if (!effectiveRunning) this.recordCompletion(effectiveExecGen, '');
    const snapshotTurnId = typeof inflight.turn_id === 'string' && inflight.turn_id
      ? inflight.turn_id
      : typeof resultRow.turn_id === 'string' && resultRow.turn_id ? resultRow.turn_id : '';
    const prevStreamTurnId = this.streamTurnId;
    const execGenChanged = effectiveExecGen !== undefined && this.activityExecGen !== undefined && effectiveExecGen !== this.activityExecGen;
    const turnIdChanged = !!snapshotTurnId && !!this.streamTurnId && snapshotTurnId !== this.streamTurnId;
    if (!effectiveRunning || execGenChanged || turnIdChanged) {
      this.advanceActivityTurn(effectiveExecGen);
    } else {
      if (effectiveExecGen !== undefined) this.activityExecGen = effectiveExecGen;
      this.localSendTurnPending = false;
      this.pendingSubmissionId = '';
      if (!snapshotTurnId) {
        this.untaggedSnapshotPrevTurnId = prevStreamTurnId;
        this.streamTurnId = '';
        this.activityTurnSawStart = false;
        this.currentTurnSubmissionId = '';
      } else {
        this.untaggedSnapshotPrevTurnId = '';
      }
    }
    if (rawSnapCursor && !preserveLiveComplete) {
      // Rewind turn completion entries recorded after the authoritative snapshot cursor.
      for (const [turnKey, coord] of [...this.completedTurnCoords.entries()]) {
        if (coord.key === snapCoordKey && coord.seq > rawSnapCursor.sequence) {
          this.completedTurnCoords.delete(turnKey);
          this.completedTurnIds.delete(turnKey);
          this.seenTurnIds.delete(turnKey);
        }
      }
    }
    const restoredTurnKey = snapshotTurnId && !newerGenLive
      ? this.turnLedgerKey(snapshotTurnId, effectiveExecGen ?? this.activityExecGen)
      : '';
    if (restoredTurnKey) {
      addBounded(this.seenTurnIds, restoredTurnKey);
      if (effectiveRunning) {
        this.streamTurnId = snapshotTurnId;
        this.completedTurnIds.delete(restoredTurnKey);
        this.completedTurnCoords.delete(restoredTurnKey);
      } else {
        this.recordCompletedTurn(restoredTurnKey, snapCoordKey, rawSnapCursor?.sequence);
      }
    }
    this.acceptedLocalSubmission = undefined;
    this.snapshotTurnOpen = effectiveRunning;
    this.parkedFutureChunks = [];
    this.turnInterimMessages = [];
    this.futureCompleteDrainToken++;
    if (rawSnapCursor && !newerGenLive) {
      const effectiveCursorSeq = sameEpochNewerLive ? liveCompletion!.seq : rawSnapCursor.sequence;
      for (let i = this.pendingFutureCompletes.length - 1; i >= 0; i--) {
        const item = this.pendingFutureCompletes[i];
        const itemGen = this.extractEventCoordinates(item.event, record(item.event.payload)).eventGen ?? this.activityExecGen;
        const itemTurnKey = item.turnId ? this.turnLedgerKey(item.turnId, itemGen) : '';
        const completedSeq = this.completedSeqByEpoch.get(item.key);
        const isDone = (!!itemTurnKey && this.completedTurnIds.has(itemTurnKey))
          || (completedSeq !== undefined && item.seq <= completedSeq);
        if (!snapCoordKey || item.key !== snapCoordKey || item.seq <= effectiveCursorSeq || isDone) {
          this.pendingFutureCompletes.splice(i, 1);
        }
      }
    } else {
      this.pendingFutureCompletes.length = 0;
    }
    const nextStreaming = effectiveRunning ? snapshotText : '';
    this.streamChunks = effectiveRunning && snapshotText
      ? [{ order: ++this.streamChunkOrder, key: snapCoordKey, seq: rawSnapCursor?.sequence, turnId: snapshotTurnId, text: snapshotText }]
      : [];
    // Reset per-turn sequence tracking directly from the snapshot cursor so rewound restores do not keep stale maxSeq.
    this.currentTurnStart = undefined;
    this.currentTurnToolSeq = undefined;
    if (effectiveRunning && rawSnapCursor) {
      this.currentTurnContentSeq = { key: snapCoordKey, minSeq: rawSnapCursor.sequence, maxSeq: rawSnapCursor.sequence };
      this.verifiedTurnSeq = snapshotTurnId
        ? { key: snapCoordKey, turnId: snapshotTurnId, minSeq: rawSnapCursor.sequence, maxSeq: rawSnapCursor.sequence }
        : undefined;
    } else {
      this.currentTurnContentSeq = undefined;
      this.verifiedTurnSeq = undefined;
    }
    this.serverRunning = effectiveRunning;
    if (isCanonical) this.adoptFence(live, resultRow);
    const omitted = resultRow.hydrating === true || resultRow.messages_omitted === true;
    const baseMessages = !omitted && Array.isArray(result.messages)
      ? (this.isTelegram && this.telegramRows.length ? mergeTelegramTail(result.messages, this.telegramRows) : result.messages)
      : this.snap.messages;
    let nextMessages = baseMessages;
    if (preserveLiveComplete && liveCompletion?.unsaved && liveCompletion.unsavedText) {
      const lastMsg = baseMessages.at(-1);
      if (!(lastMsg?.role === 'assistant' && lastMsg.text === liveCompletion.unsavedText)) {
        nextMessages = [...baseMessages, { role: 'assistant' as const, text: liveCompletion.unsavedText }];
      }
    }
    if (preserveLiveComplete && liveCompletion?.unsaved) {
      this.unsavedReply = true;
      this.unsavedEpoch++;
      this.turnNotice = 'unsaved';
    } else if (preserveLiveComplete && liveCompletion?.warning) {
      this.unsavedReply = false;
      this.turnNotice = 'warning';
    } else {
      this.unsavedReply = false;
      this.turnNotice = 'none';
    }
    if (rawSnapCursor) {
      const { generation: snapGen, epoch: snapEpoch, sequence: snapSeq } = rawSnapCursor;
      // Drop sealed interim entries from obsolete epochs in the same generation or ahead of a rewound cursor.
      for (let i = this.sealedInterims.length - 1; i >= 0; i--) {
        const entry = this.sealedInterims[i];
        if (entry.execGen === snapGen && entry.epoch !== snapEpoch) {
          this.sealedInterims.splice(i, 1);
          continue;
        }
        if (entry.execGen === snapGen && entry.epoch === snapEpoch && entry.seq !== undefined && entry.seq > snapSeq) {
          this.sealedInterims.splice(i, 1);
          continue;
        }
        if (effectiveRunning && restoredTurnKey && entry.turnKey === restoredTurnKey && entry.seq === undefined) {
          this.sealedInterims.splice(i, 1);
        }
      }
    }
    this.restoreLiveCompletion = undefined;
    const notice = preserveLiveComplete && liveCompletion?.unsaved
      ? (liveCompletion.warning || UNSAVED_TURN_NOTICE)
      : (preserveLiveComplete && liveCompletion?.warning ? liveCompletion.warning : '');
    const noticeTone = preserveLiveComplete && (liveCompletion?.unsaved || liveCompletion?.warning) ? 'warn' as const : undefined;
    this.set({
      runtimeId: live,
      messages: sameMessages(this.snap.messages, nextMessages) ? this.snap.messages : nextMessages,
      running: effectiveRunning,
      activityTurn: this.activityTurn,
      ...(effectiveRunning ? this.ensureTurnMarker() : { turnMarker: undefined }),
      watchPhase: effectiveRunning ? (nextStreaming ? 'speaking' : 'working') : undefined,
      streaming: nextStreaming,
      uncertain: false,
      ...(preserveLiveComplete && liveCompletion
        ? { failed: liveCompletion.status === 'error', ...(liveCompletion.doneAt !== undefined ? { lastDoneAt: liveCompletion.doneAt } : {}) }
        : {}),
      notice,
      noticeTone,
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
    this.applyingBuffered = true;
    try {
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
    } finally {
      this.applyingBuffered = false;
    }
    if (!this.drainingFutureComplete) this.drainPendingFutureComplete();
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
      this.turnInterimMessages = [];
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
    const { frame, eventGen, seq, epoch } = this.extractEventCoordinates(event, payload);
    let advancedForNewGen = false;
    if (this.isCanonical) {
      const targetSession = event.session_id ?? this.snap.runtimeId ?? '';
      // Skip only fence/prompt bookkeeping on stale stamps so idle events still flow through.
      const stale = (targetSession ? (this.host.fences?.isStaleGeneration(this.profileKey, targetSession, eventGen) ?? false) : false)
        || (eventGen !== undefined && this.activityExecGen !== undefined && eventGen < this.activityExecGen);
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
      if (!stale && eventGen !== undefined) {
        if (this.activityExecGen === undefined) {
          this.activityExecGen = eventGen;
        } else if (eventGen > this.activityExecGen) {
          if (['message.start', 'message.delta', 'message.interim', 'tool.start', 'tool.complete', 'message.complete'].includes(event.type)) {
            this.flushPendingFutureCompleteBeforeTurnChange(seq !== undefined && (epoch || eventGen !== undefined) ? `${eventGen}:${epoch}` : '', seq, eventGen);
          }
          this.cursor = undefined;
          this.advanceActivityTurn(eventGen);
          advancedForNewGen = true;
        }
      }
      if (!stale && event.session_id) {
        this.adoptFence(event.session_id, {
          execution_generation: eventGen,
          ...(['session.info', 'session.updated'].includes(event.type) ? { revision: frame.revision ?? payload.revision } : {}),
        });
      }
      if (advancedForNewGen) {
        // Apply generation rollover before early returns so prompt/tool events never leak prior text or watch interrupt ids.
        if (this.acceptedLocalSubmission
          && (this.acceptedLocalSubmission.execGen === undefined
            || (eventGen !== undefined && eventGen > this.acceptedLocalSubmission.execGen))) {
          this.acceptedLocalSubmission = undefined;
        }
        this.streamChunks = [];
        this.parkedFutureChunks = [];
        const closingNow = event.type === 'message.complete' && !this.isStaleOrPastComplete(event, payload);
        this.set({
          activityTurn: this.activityTurn,
          streaming: '',
          ...(!closingNow && this.snap.running ? this.ensureTurnMarker() : { turnMarker: undefined }),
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
      if (stale && ['message.start', 'message.delta', 'message.interim', 'thinking.delta', 'tool.start', 'tool.complete', 'message.complete'].includes(event.type)) {
        return;
      }
    }
    if (event.type === 'message.complete' && this.isStaleOrPastComplete(event, payload)) {
      const completeTurnId = typeof payload.turn_id === 'string' ? payload.turn_id : '';
      const completeTurnKey = completeTurnId ? this.turnLedgerKey(completeTurnId, eventGen ?? this.activityExecGen) : '';
      const seqKey = seq !== undefined && (epoch || eventGen !== undefined) ? `${eventGen ?? ''}:${epoch}` : '';
      if (this.isCanonical) {
        const targetSession = event.session_id ?? this.snap.runtimeId ?? '';
        const stale = (targetSession ? (this.host.fences?.isStaleGeneration(this.profileKey, targetSession, eventGen) ?? false) : false)
          || (eventGen !== undefined && this.activityExecGen !== undefined && eventGen < this.activityExecGen);
        if (!stale && completeTurnId && this.streamTurnId && completeTurnId === this.streamTurnId) {
          return;
        }
        const preSnapshotComplete = !!this.promptCursor
          && eventGen !== undefined
          && (eventGen < this.promptCursor.generation
            || (eventGen === this.promptCursor.generation
              && frame.replay_epoch === this.promptCursor.epoch
              && seq !== undefined
              && seq <= this.promptCursor.sequence));
        const boundarySeq = seqKey ? this.turnBoundarySeqByEpoch.get(seqKey) : undefined;
        const knownOtherTurn = !!completeTurnKey && completeTurnId !== this.streamTurnId && this.seenTurnIds.has(completeTurnKey);
        const isProvablyPastTurn = stale
          || preSnapshotComplete
          || knownOtherTurn
          || (!!completeTurnKey && this.completedTurnIds.has(completeTurnKey))
          || (seq !== undefined && (
            (boundarySeq !== undefined && seq <= boundarySeq)
            || (this.currentTurnStart?.key === seqKey && seq <= this.currentTurnStart.seq)
            || (this.verifiedTurnSeq?.key === seqKey && seq <= this.verifiedTurnSeq.maxSeq)
            || (!completeTurnId && this.currentTurnContentSeq?.key === seqKey && seq <= this.currentTurnContentSeq.maxSeq)
          ));
        const startFloor = this.currentTurnStart?.key === seqKey ? this.currentTurnStart.seq : undefined;
        const verifiedFloor = this.verifiedTurnSeq?.key === seqKey ? this.verifiedTurnSeq.minSeq : undefined;
        const activeFloor = startFloor !== undefined && verifiedFloor !== undefined
          ? Math.min(startFloor, verifiedFloor)
          : (startFloor ?? verifiedFloor);
        const canAdvanceCompletedSeq = !stale
          && isProvablyPastTurn
          && !!seqKey
          && seq !== undefined
          && (!this.snap.running || activeFloor === undefined || seq < activeFloor);
        // Only record completion proof when the frame is provably past/stale; queue future out-of-order completions instead.
        if (isProvablyPastTurn) {
          const pastSubId = this.resolvePastCompleteSubmissionId(seqKey, seq, payload, eventGen ?? this.activityExecGen);
          if (pastSubId) {
            this.recordCompletion(eventGen ?? this.activityExecGen, pastSubId);
            if (this.acceptedLocalSubmission?.submissionId === pastSubId) {
              this.acceptedLocalSubmission = undefined;
            }
          }
          if (!stale && completeTurnKey) {
            this.recordCompletedTurn(completeTurnKey, seqKey, seq);
          }
        } else if (!stale && seqKey && seq !== undefined) {
          this.enqueueFutureComplete(event, completeTurnId, seqKey, seq);
        }
        if (canAdvanceCompletedSeq && seq !== undefined) {
          this.recordCompletedSeq(eventGen, epoch, seq);
          this.parkedFutureChunks = this.parkedFutureChunks.filter(chunk =>
            !(chunk.key === seqKey && chunk.seq !== undefined && chunk.seq <= seq && (!this.streamTurnId || chunk.turnId !== this.streamTurnId)));
          const beforeLen = this.streamChunks.length;
          this.streamChunks = this.streamChunks.filter(chunk =>
            !(chunk.key === seqKey && chunk.seq !== undefined && chunk.seq <= seq && (!this.streamTurnId || chunk.turnId !== this.streamTurnId)));
          if (this.streamChunks.length !== beforeLen) {
            this.set({ streaming: this.renderStreamChunks() });
          }
        }
      }
      return;
    }
    if (['message.delta', 'message.interim', 'thinking.delta', 'tool.start', 'tool.complete'].includes(event.type)
      && this.isStaleOrPastTurnContent(event, payload)) {
      return;
    }
    this.logActivity(event, payload);
    if (event.type === 'message.start') {
      const turnId = typeof payload.turn_id === 'string' ? payload.turn_id : '';
      const turnKey = turnId ? this.turnLedgerKey(turnId, eventGen ?? this.activityExecGen) : '';
      const incomingSubmissionId = typeof payload.user_submission_id === 'string' ? payload.user_submission_id : '';
      const startStamp = this.messageStartStamp(event, payload, eventGen);
      const seqKey = seq !== undefined && (epoch || eventGen !== undefined) ? `${eventGen ?? ''}:${epoch}` : '';
      // Record non-stale start submission mapping before early returns so delayed local starts still link to later completions.
      this.recordTurnStartSubmission(seqKey, seq, turnId, incomingSubmissionId, eventGen ?? this.activityExecGen);
      const completedSeq = seqKey ? this.completedSeqByEpoch.get(seqKey) : undefined;
      const boundarySeq = seqKey ? this.turnBoundarySeqByEpoch.get(seqKey) : undefined;
      const postSnapshotNewTurn = this.isCanonical
        && this.snapshotTurnOpen
        && !!this.promptCursor
        && eventGen === this.promptCursor.generation
        && frame.replay_epoch === this.promptCursor.epoch
        && seq !== undefined
        && seq > this.promptCursor.sequence;
      if (turnId && turnId === this.streamTurnId) {
        if (startStamp) addBounded(this.seenStartStamps, startStamp);
        this.localSendTurnPending = false;
        this.pendingSubmissionId = '';
        if (incomingSubmissionId) {
          this.currentTurnSubmissionId = incomingSubmissionId;
          if (this.acceptedLocalSubmission?.submissionId === incomingSubmissionId) {
            this.acceptedLocalSubmission = undefined;
          }
        }
        if (postSnapshotNewTurn) {
          this.snapshotTurnOpen = false;
          this.activityTurn++;
          this.turnMarkerIssued = false;
        }
        this.recordTurnBoundarySeq(eventGen, epoch, seq);
        this.observeTurnContentSeq(eventGen, epoch, seq, true);
        this.observeVerifiedTurnSeq(turnId, eventGen, epoch, seq);
        this.rebindMatchingTools(eventGen, seqKey, seq, turnId);
        if (seqKey && seq !== undefined) {
          this.restoreParkedChunks(seqKey, seq, turnId, eventGen, epoch);
        }
        let patch: Partial<SessionSnapshot> = {};
        const hadEarlierChunks = !!seqKey && seq !== undefined
          && this.streamChunks.some(chunk => chunk.key === seqKey && chunk.seq !== undefined && chunk.seq <= seq);
        if (hadEarlierChunks) {
          this.streamChunks = this.streamChunks.filter(chunk => !(chunk.key === seqKey && chunk.seq !== undefined && chunk.seq <= seq));
        }
        this.activityTurnSawStart = true;
        if (postSnapshotNewTurn) {
          const nextStreaming = this.renderStreamChunks();
          patch = {
            activityTurn: this.activityTurn,
            ...this.ensureTurnMarker(),
            watchPhase: nextStreaming ? 'speaking' : 'thinking',
            streaming: nextStreaming,
          };
        } else {
          if (hadEarlierChunks) patch = { streaming: this.renderStreamChunks() };
          if (!this.turnMarkerIssued) patch = { ...patch, ...this.ensureTurnMarker() };
        }
        if (Object.keys(patch).length > 0) this.set(patch);
        if (!this.drainingFutureComplete) this.drainPendingFutureComplete();
        return;
      }
      if ((turnKey && this.seenTurnIds.has(turnKey)) || (startStamp && this.seenStartStamps.has(startStamp))) {
        return;
      }
      if (completedSeq !== undefined && seq !== undefined && seq <= completedSeq) {
        if (turnKey) {
          this.recordCompletedTurn(turnKey, seqKey, seq);
        }
        if (startStamp) addBounded(this.seenStartStamps, startStamp);
        return;
      }
      const preSnapshotStart = this.isCanonical
        && !!this.promptCursor
        && eventGen !== undefined
        && (eventGen < this.promptCursor.generation
          || (eventGen === this.promptCursor.generation
            && frame.replay_epoch === this.promptCursor.epoch
            && seq !== undefined
            && seq <= this.promptCursor.sequence));
      if (preSnapshotStart) {
        if (turnKey) {
          addBounded(this.seenTurnIds, turnKey);
          if (!this.snap.running || (this.streamTurnId && turnId !== this.streamTurnId)) {
            this.recordCompletedTurn(turnKey, seqKey, seq);
          }
        }
        if (startStamp) addBounded(this.seenStartStamps, startStamp);
        if (this.snap.running && (!turnId || !this.streamTurnId || turnId === this.streamTurnId)) {
          if (!this.streamTurnId || turnId === this.streamTurnId) this.activityTurnSawStart = true;
          if (turnId && turnId === this.streamTurnId) {
            this.observeTurnContentSeq(eventGen, epoch, seq, true);
            this.observeVerifiedTurnSeq(turnId, eventGen, epoch, seq);
          }
        }
        return;
      }
      const pastVerifiedStart = !!turnId
        && !!this.streamTurnId
        && turnId !== this.streamTurnId
        && !!seqKey
        && seq !== undefined
        && this.verifiedTurnSeq?.key === seqKey
        && this.verifiedTurnSeq.turnId === this.streamTurnId
        && seq <= this.verifiedTurnSeq.maxSeq;
      const pastCurrentStart = !!seqKey
        && seq !== undefined
        && this.currentTurnStart?.key === seqKey
        && seq <= this.currentTurnStart.seq;
      const pastBoundaryStart = boundarySeq !== undefined && seq !== undefined && seq <= boundarySeq;
      if (pastVerifiedStart || pastCurrentStart || pastBoundaryStart) {
        if (turnKey) {
          this.recordCompletedTurn(turnKey, seqKey, seq);
        }
        if (startStamp) addBounded(this.seenStartStamps, startStamp);
        return;
      }
      // Treat an untagged start as a duplicate only when the active tagged turn already reached or passed this seq.
      if (!turnId && this.streamTurnId && seqKey && seq !== undefined
        && this.verifiedTurnSeq?.key === seqKey
        && this.verifiedTurnSeq.turnId === this.streamTurnId
        && seq <= this.verifiedTurnSeq.maxSeq) {
        if (startStamp) addBounded(this.seenStartStamps, startStamp);
        if (postSnapshotNewTurn) {
          this.snapshotTurnOpen = false;
          this.localSendTurnPending = false;
          this.pendingSubmissionId = '';
          if (incomingSubmissionId) {
            this.currentTurnSubmissionId = incomingSubmissionId;
            if (this.acceptedLocalSubmission?.submissionId === incomingSubmissionId) {
              this.acceptedLocalSubmission = undefined;
            }
          }
          this.activityTurn++;
          this.turnMarkerIssued = false;
          this.recordTurnBoundarySeq(eventGen, epoch, seq);
          this.observeTurnContentSeq(eventGen, epoch, seq, true);
          this.streamChunks = this.streamChunks.filter(chunk => !(chunk.key === seqKey && chunk.seq !== undefined && chunk.seq <= seq));
          this.rebindMatchingTools(eventGen, seqKey, seq, this.streamTurnId);
          this.activityTurnSawStart = true;
          const nextStreaming = this.renderStreamChunks();
          this.set({
            activityTurn: this.activityTurn,
            ...this.ensureTurnMarker(),
            watchPhase: nextStreaming ? 'speaking' : 'thinking',
            streaming: nextStreaming,
          });
        } else if (!this.activityTurnSawStart && (completedSeq === undefined || seq > completedSeq)) {
          this.recordTurnBoundarySeq(eventGen, epoch, seq);
          this.observeTurnContentSeq(eventGen, epoch, seq, true);
          this.restoreParkedChunks(seqKey, seq, this.streamTurnId, eventGen, epoch);
          const beforeLen = this.streamChunks.length;
          this.streamChunks = this.streamChunks.filter(chunk =>
            !(chunk.key === seqKey && chunk.seq !== undefined && chunk.seq <= seq && (!chunk.turnId || chunk.turnId !== this.streamTurnId)));
          this.rebindMatchingTools(eventGen, seqKey, seq, this.streamTurnId);
          this.activityTurnSawStart = true;
          if (this.streamChunks.length !== beforeLen || !this.turnMarkerIssued) {
            this.set({
              streaming: this.renderStreamChunks(),
              ...(!this.turnMarkerIssued ? this.ensureTurnMarker() : {}),
            });
          }
        }
        if (!this.drainingFutureComplete) this.drainPendingFutureComplete();
        return;
      }
      if (!turnId && !startStamp && event.replayed === true && this.snap.running && this.activityTurnSawStart) {
        return;
      }
      const matchesLocalSend = this.localSendTurnPending
        && !this.activityTurnSawStart
        && (!incomingSubmissionId || !this.pendingSubmissionId || incomingSubmissionId === this.pendingSubmissionId);
      const turnIdConflict = !!this.streamTurnId && turnId !== this.streamTurnId;
      const afterObservedContent = !!(seqKey && seq !== undefined
        && this.currentTurnContentSeq?.key === seqKey
        && seq > this.currentTurnContentSeq.maxSeq);
      const attachToServerRunning = this.serverRunning
        && !this.activityTurnSawStart
        && !turnIdConflict
        && !postSnapshotNewTurn
        && !afterObservedContent;
      const attachToRunningTurn = (matchesLocalSend && !turnIdConflict && !afterObservedContent) || attachToServerRunning;
      const flushedPendingComplete = !advancedForNewGen && !attachToRunningTurn
        ? this.flushPendingFutureCompleteBeforeTurnChange(seqKey, seq, eventGen)
        : false;
      // Merge parked future chunks from a completed turn with live chunks strictly after this start seq.
      const combinedChunks: typeof this.streamChunks = [];
      const seenCoords = new Set<string>();
      for (const chunk of [...this.parkedFutureChunks, ...this.streamChunks]) {
        const coord = chunk.key && chunk.seq !== undefined ? `${chunk.key}:${chunk.seq}:${chunk.offset ?? ''}` : '';
        if (coord && seenCoords.has(coord)) continue;
        if (coord) seenCoords.add(coord);
        combinedChunks.push(chunk);
      }
      const carryChunks = !advancedForNewGen && seqKey && seq !== undefined
        ? combinedChunks.filter(chunk => chunk.key === seqKey
            && chunk.seq !== undefined
            && chunk.seq > seq
            && (!turnId || !chunk.turnId || chunk.turnId === turnId))
        : [];
      if (seqKey && seq !== undefined) {
        this.parkedFutureChunks = this.parkedFutureChunks.filter(chunk => chunk.key !== seqKey);
      }
      if (!advancedForNewGen && !attachToRunningTurn) {
        if (this.untaggedSnapshotPrevTurnId && (!turnId || turnId !== this.untaggedSnapshotPrevTurnId)) {
          this.recordCompletedTurn(this.turnLedgerKey(this.untaggedSnapshotPrevTurnId, this.activityExecGen));
          this.untaggedSnapshotPrevTurnId = '';
        }
        if (this.cursor && (!turnId || this.cursor.turnId !== turnId)) this.cursor = undefined;
        if (!flushedPendingComplete) this.advanceActivityTurn(eventGen);
      }
      this.snapshotTurnOpen = false;
      this.localSendTurnPending = false;
      this.pendingSubmissionId = '';
      if (incomingSubmissionId) {
        this.currentTurnSubmissionId = incomingSubmissionId;
        if (this.acceptedLocalSubmission?.submissionId === incomingSubmissionId) {
          this.acceptedLocalSubmission = undefined;
        }
      }
      this.serverRunning = true;
      this.restoreLiveCompletion = undefined;
      if (turnId) {
        this.streamTurnId = turnId;
        addBounded(this.seenTurnIds, turnKey);
      }
      if (startStamp) addBounded(this.seenStartStamps, startStamp);
      this.recordTurnBoundarySeq(eventGen, epoch, seq);
      this.observeTurnContentSeq(eventGen, epoch, seq, true);
      if (turnId) this.observeVerifiedTurnSeq(turnId, eventGen, epoch, seq);
      let nextStreaming: string;
      if (advancedForNewGen) {
        this.streamChunks = [];
        nextStreaming = '';
      } else if (seqKey && seq !== undefined) {
        this.streamChunks = attachToRunningTurn
          ? combinedChunks.filter(chunk => !(chunk.key === seqKey && chunk.seq !== undefined && chunk.seq <= seq))
          : carryChunks;
        this.normalizeStreamChunks();
        for (const chunk of this.streamChunks) {
          this.observeTurnContentSeq(eventGen, epoch, chunk.seq);
          if (turnId && chunk.turnId === turnId) this.observeVerifiedTurnSeq(turnId, eventGen, epoch, chunk.seq);
        }
        nextStreaming = this.renderStreamChunks();
      } else if (!this.snap.running || !attachToRunningTurn) {
        this.streamChunks = [];
        nextStreaming = '';
      } else {
        nextStreaming = this.snap.streaming;
      }
      this.rebindMatchingTools(eventGen, seqKey, seq, turnId);
      this.activityTurnSawStart = true;
      // 새 턴의 시작: 이전 실패 표시는 지우고, 추적에서 내린 세션이면 다시 추적한다(PC에서 시작한 턴 등).
      if (!this.wantsResume && !this.refused && !this.snap.readOnly) this.wantsResume = true;
      const clearWarning = this.turnNotice === 'warning';
      if (clearWarning) this.turnNotice = 'none';
      this.set({
        running: true,
        ...this.ensureTurnMarker(),
        activityTurn: this.activityTurn,
        watchPhase: nextStreaming ? 'speaking' : 'thinking',
        failed: false,
        ...(clearWarning ? { notice: '', noticeTone: undefined } : {}),
        streaming: nextStreaming,
      });
    } else if (event.type === 'message.delta') {
      // Canonical viewer turns emit { text: null } segment boundaries before tool output.
      if (typeof payload.text !== 'string' || !payload.text) return;
      const chunkKey = seq !== undefined && (epoch || eventGen !== undefined) ? `${eventGen ?? ''}:${epoch}` : '';
      // Deduplicate against active streamChunks so replay_gap restores and buffered duplicates stay consistent.
      if (chunkKey && seq !== undefined && this.streamChunks.some(chunk => chunk.key === chunkKey && chunk.seq === seq)) return;
      const deltaTurnId = typeof payload.turn_id === 'string' ? payload.turn_id : '';
      const deltaTurnKey = deltaTurnId ? this.turnLedgerKey(deltaTurnId, eventGen ?? this.activityExecGen) : '';
      const stamp = segmentStamp(payload);
      const stampTurnKey = stamp ? this.turnLedgerKey(stamp.turnId, eventGen ?? this.activityExecGen) : '';
      if (stamp && this.sealedInterims.some(entry =>
        entry.turnKey === stampTurnKey && entry.segment !== undefined && stamp.segment <= entry.segment)) {
        return;
      }
      if (chunkKey && seq !== undefined && this.sealedInterims.some(entry =>
        entry.key === chunkKey
        && entry.seq !== undefined
        && seq <= entry.seq
        && (!stamp || entry.turnKey !== stampTurnKey || entry.segment === undefined))) {
        return;
      }
      const parkedIndex = chunkKey && seq !== undefined
        ? this.parkedFutureChunks.findIndex(chunk => chunk.key === chunkKey && chunk.seq === seq)
        : -1;
      if (parkedIndex >= 0) {
        // Ignore duplicate untagged replays while keeping the parked chunk intact; replace it when a tagged/stamped copy arrives.
        if (!deltaTurnId && !stamp) return;
        this.parkedFutureChunks.splice(parkedIndex, 1);
      }
      const freshFirstSegmentAfterSnapshot = this.isCanonical
        && this.snapshotTurnOpen
        && this.snap.streaming.length > 0
        && !!stamp
        && stamp.segment === 0
        && stamp.offset === 0
        && !!this.promptCursor
        && eventGen === this.promptCursor.generation
        && frame.replay_epoch === this.promptCursor.epoch
        && seq !== undefined
        && seq > this.promptCursor.sequence;
      const prevFloor = chunkKey ? Math.max(
        this.verifiedTurnSeq?.key === chunkKey ? this.verifiedTurnSeq.maxSeq : -1,
        this.currentTurnStart?.key === chunkKey ? this.currentTurnStart.seq : -1,
        this.completedSeqByEpoch.get(chunkKey) ?? -1,
        this.promptCursor && `${this.promptCursor.generation}:${this.promptCursor.epoch}` === chunkKey
          ? this.promptCursor.sequence : -1,
      ) : -1;
      const collectPreservedUntagged = () => chunkKey && seq !== undefined
        ? this.streamChunks.filter(chunk => !chunk.turnId
            && chunk.key === chunkKey
            && chunk.seq !== undefined
            && (chunk.seq > seq || (chunk.seq > prevFloor && chunk.seq < seq)))
        : [];
      let advancedForDeltaTurn = false;
      let reconciledSnapshotTurn = false;
      let preservedUntagged: typeof this.streamChunks = [];
      if (deltaTurnId) {
        if (!this.streamTurnId) {
          if (freshFirstSegmentAfterSnapshot) {
            if (this.untaggedSnapshotPrevTurnId && deltaTurnId !== this.untaggedSnapshotPrevTurnId) {
              this.recordCompletedTurn(this.turnLedgerKey(this.untaggedSnapshotPrevTurnId, this.activityExecGen));
            }
            preservedUntagged = collectPreservedUntagged();
            this.cursor = undefined;
            this.advanceActivityTurn(eventGen);
            advancedForDeltaTurn = true;
          } else {
            reconciledSnapshotTurn = this.reconcileUntaggedSnapshotTurn(deltaTurnId, eventGen);
            if (reconciledSnapshotTurn) this.rebindMatchingTools(eventGen, '', undefined, deltaTurnId);
            // Tag the untagged snapshot prefix with its covered [0, offset) range so later offset-0 replays do not duplicate it.
            if (this.snapshotTurnOpen
              && stamp
              && stamp.segment === 0
              && (stamp.offset ?? 0) > 0
              && this.streamChunks.length === 1
              && !this.streamChunks[0].turnId
              && this.streamChunks[0].text.length === (stamp.offset ?? 0)) {
              this.streamChunks[0].turnId = deltaTurnId;
              this.streamChunks[0].segment = 0;
              this.streamChunks[0].offset = 0;
            }
          }
          this.streamTurnId = deltaTurnId;
          addBounded(this.seenTurnIds, deltaTurnKey);
        } else if (deltaTurnId !== this.streamTurnId && !this.seenTurnIds.has(deltaTurnKey)) {
          const flushed = this.flushPendingFutureCompleteBeforeTurnChange(chunkKey, seq, eventGen);
          preservedUntagged = collectPreservedUntagged();
          this.cursor = undefined;
          if (!flushed) this.advanceActivityTurn(eventGen);
          this.streamTurnId = deltaTurnId;
          addBounded(this.seenTurnIds, deltaTurnKey);
          advancedForDeltaTurn = true;
        }
      }
      let pieces: Array<{ offset?: number; text: string }>;
      if (stamp) {
        const effectiveOffset = stamp.offset ?? 0;
        const effectiveStamp = stamp.offset !== undefined ? stamp : { ...stamp, offset: effectiveOffset };
        const admitted = admitSegmentDelta(this.cursor, effectiveStamp, payload.text);
        if (!this.cursor || this.cursor.turnId !== stamp.turnId
          || stamp.segment > this.cursor.segment
          || (stamp.segment === this.cursor.segment && admitted.cursor.end > this.cursor.end)) {
          this.cursor = admitted.cursor;
        }
        pieces = this.sliceUnseenSegmentPieces(stamp.turnId, stamp.segment, effectiveOffset, payload.text);
      } else {
        pieces = [{ text: payload.text }];
      }
      if (!pieces.length) {
        if (advancedForDeltaTurn) {
          this.streamChunks = [...preservedUntagged];
          if (chunkKey) {
            const parkFloor = Math.max(
              this.completedSeqByEpoch.get(chunkKey) ?? -1,
              this.currentTurnStart?.key === chunkKey ? this.currentTurnStart.seq : -1,
            );
            this.restoreParkedChunks(chunkKey, parkFloor, deltaTurnId, eventGen, epoch);
          }
          this.set({ activityTurn: this.activityTurn, ...this.ensureTurnMarker(), streaming: this.renderStreamChunks() });
        }
        return;
      }
      if (advancedForDeltaTurn) {
        this.streamChunks = [...preservedUntagged];
        for (const chunk of preservedUntagged) {
          this.observeTurnContentSeq(eventGen, epoch, chunk.seq);
        }
        this.rebindMatchingTools(eventGen, '', undefined, deltaTurnId);
      } else if (advancedForNewGen) {
        this.streamChunks = [];
      }
      if (chunkKey) {
        const parkFloor = Math.max(
          this.completedSeqByEpoch.get(chunkKey) ?? -1,
          this.currentTurnStart?.key === chunkKey ? this.currentTurnStart.seq : -1,
        );
        this.restoreParkedChunks(chunkKey, parkFloor, deltaTurnId, eventGen, epoch);
      }
      this.observeTurnContentSeq(eventGen, epoch, seq);
      if (deltaTurnId) this.observeVerifiedTurnSeq(deltaTurnId, eventGen, epoch, seq);
      this.serverRunning = true;
      this.restoreLiveCompletion = undefined;
      for (const piece of pieces) {
        this.appendStreamChunk(chunkKey, seq, deltaTurnId, piece.text, stamp?.segment, piece.offset);
      }
      this.set({
        streaming: this.renderStreamChunks(),
        running: true,
        ...this.ensureTurnMarker(),
        watchPhase: 'speaking',
        ...(advancedForDeltaTurn || reconciledSnapshotTurn || advancedForNewGen ? { activityTurn: this.activityTurn } : {}),
      });
    } else if (event.type === 'message.interim') {
      const interimTurnId = typeof payload.turn_id === 'string' ? payload.turn_id : '';
      const interimTurnKey = interimTurnId ? this.turnLedgerKey(interimTurnId, eventGen ?? this.activityExecGen) : '';
      const chunkKey = seq !== undefined && (epoch || eventGen !== undefined) ? `${eventGen ?? ''}:${epoch}` : '';
      const stamp = segmentStamp(payload);
      const sealTurnKey = stamp ? this.turnLedgerKey(stamp.turnId, eventGen ?? this.activityExecGen) : interimTurnKey;
      if (chunkKey && seq !== undefined) {
        const sameSeq = this.sealedInterims.find(entry => entry.key === chunkKey && entry.seq === seq);
        if (sameSeq) {
          if (!sameSeq.turnId && interimTurnId) {
            sameSeq.turnId = interimTurnId;
            sameSeq.turnKey = interimTurnKey;
          }
          if (sameSeq.segment === undefined && stamp) sameSeq.segment = stamp.segment;
          return;
        }
      }
      if (stamp && this.sealedInterims.some(entry => entry.turnKey === sealTurnKey && entry.segment === stamp.segment)) {
        return;
      }
      if (stamp) {
        const admitted = admitSegmentSeal(this.cursor, stamp);
        if (!this.cursor || this.cursor.turnId !== stamp.turnId || stamp.segment >= this.cursor.segment) {
          this.cursor = admitted.cursor;
        }
      }
      const text = typeof payload.text === 'string' ? payload.text : '';
      this.sealedInterims.push({
        execGen: eventGen ?? this.activityExecGen,
        epoch,
        key: chunkKey,
        seq,
        turnId: stamp ? stamp.turnId : interimTurnId,
        turnKey: sealTurnKey,
        ...(stamp ? { segment: stamp.segment } : {}),
        text,
      });
      while (this.sealedInterims.length > 64) this.sealedInterims.shift();
      let advancedForInterimTurn = false;
      if (interimTurnId) {
        if (!this.streamTurnId) {
          if (this.reconcileUntaggedSnapshotTurn(interimTurnId, eventGen)) advancedForInterimTurn = true;
          this.streamTurnId = interimTurnId;
          addBounded(this.seenTurnIds, interimTurnKey);
        } else if (interimTurnId !== this.streamTurnId && !this.seenTurnIds.has(interimTurnKey)) {
          const flushed = this.flushPendingFutureCompleteBeforeTurnChange(chunkKey, seq, eventGen);
          this.cursor = undefined;
          if (!flushed) this.advanceActivityTurn(eventGen);
          this.streamTurnId = interimTurnId;
          addBounded(this.seenTurnIds, interimTurnKey);
          advancedForInterimTurn = true;
        }
      }
      if (advancedForInterimTurn) this.rebindMatchingTools(eventGen, '', undefined, interimTurnId);
      if (chunkKey) {
        const parkFloor = Math.max(
          this.completedSeqByEpoch.get(chunkKey) ?? -1,
          this.currentTurnStart?.key === chunkKey ? this.currentTurnStart.seq : -1,
        );
        this.restoreParkedChunks(chunkKey, parkFloor, interimTurnId, eventGen, epoch);
      }
      this.observeTurnContentSeq(eventGen, epoch, seq);
      if (interimTurnId) this.observeVerifiedTurnSeq(interimTurnId, eventGen, epoch, seq);
      if (stamp) {
        this.streamChunks = this.streamChunks.filter(chunk => {
          if (chunk.turnId === stamp.turnId) {
            if (chunk.segment !== undefined) return chunk.segment > stamp.segment;
            return chunkKey && seq !== undefined && chunk.key === chunkKey && chunk.seq !== undefined ? chunk.seq > seq : false;
          }
          if (!chunk.turnId && chunkKey && seq !== undefined && chunk.key === chunkKey && chunk.seq !== undefined) {
            return chunk.seq > seq;
          }
          return chunk.key === chunkKey && chunk.seq !== undefined && seq !== undefined ? chunk.seq > seq : true;
        });
      } else if (chunkKey && seq !== undefined) {
        this.streamChunks = this.streamChunks.filter(chunk => {
          if (chunk.key === chunkKey && chunk.seq !== undefined) return chunk.seq > seq;
          return interimTurnId ? chunk.turnId !== interimTurnId : false;
        });
      } else if (interimTurnId) {
        this.streamChunks = this.streamChunks.filter(chunk => chunk.turnId !== interimTurnId);
      } else {
        this.streamChunks = [];
      }
      let nextMessages: TranscriptMessage[] | undefined;
      if (text) {
        const suffixStart = this.snap.messages.length - this.turnInterimMessages.length;
        const suffixMatches = suffixStart >= 0
          && this.turnInterimMessages.every((entry, index) => this.snap.messages[suffixStart + index] === entry.message);
        if (!suffixMatches) this.turnInterimMessages = [];
        const baseMessages = this.snap.messages.slice(0, this.snap.messages.length - this.turnInterimMessages.length);
        const newEntry = {
          ...(stamp ? { segment: stamp.segment } : {}),
          key: chunkKey,
          seq,
          order: ++this.streamChunkOrder,
          message: { role: 'assistant' as const, text },
        };
        const insertAt = this.turnInterimMessages.findIndex(existing =>
          newEntry.segment !== undefined && existing.segment !== undefined
            ? existing.segment > newEntry.segment
            : (!!newEntry.key && existing.key === newEntry.key
              && newEntry.seq !== undefined && existing.seq !== undefined
              && existing.seq > newEntry.seq));
        if (insertAt >= 0) this.turnInterimMessages.splice(insertAt, 0, newEntry);
        else this.turnInterimMessages.push(newEntry);
        nextMessages = [...baseMessages, ...this.turnInterimMessages.map(entry => entry.message)];
      }
      this.serverRunning = true;
      this.restoreLiveCompletion = undefined;
      this.set({
        streaming: this.renderStreamChunks(),
        running: true,
        ...this.ensureTurnMarker(),
        watchPhase: 'speaking',
        ...(advancedForInterimTurn || advancedForNewGen ? { activityTurn: this.activityTurn } : {}),
        ...(nextMessages ? { messages: nextMessages } : {}),
      });
    } else if (event.type === 'thinking.delta' && this.snap.running) {
      this.set({ watchPhase: 'thinking' });
    } else if (event.type === 'tool.start' && this.snap.running) {
      const toolTurnId = typeof payload.turn_id === 'string' ? payload.turn_id : '';
      this.observeTurnToolSeq(eventGen, epoch, seq);
      if (toolTurnId) this.observeVerifiedTurnSeq(toolTurnId, eventGen, epoch, seq);
      this.set({ watchPhase: 'working' });
    } else if (event.type === 'tool.complete' && this.snap.running) {
      const toolTurnId = typeof payload.turn_id === 'string' ? payload.turn_id : '';
      this.observeTurnToolSeq(eventGen, epoch, seq);
      if (toolTurnId) this.observeVerifiedTurnSeq(toolTurnId, eventGen, epoch, seq);
      this.set({ watchPhase: toolCompleteError(payload) ? 'tool-error' : 'working' });
    } else if (event.type === 'message.complete') {
      const status = typeof payload.status === 'string' && payload.status ? payload.status : 'complete';
      const warning = typeof payload.warning === 'string' ? payload.warning.trim() : '';
      const unsaved = typeof payload.unsaved === 'string' ? payload.unsaved.trim() !== '' : payload.unsaved === true;
      const completeTurnId = typeof payload.turn_id === 'string' ? payload.turn_id : '';
      const completeTurnKey = completeTurnId ? this.turnLedgerKey(completeTurnId, eventGen ?? this.activityExecGen) : '';
      const completedSubId = this.extractCompleteSubmissionId(payload);
      const completedGen = eventGen ?? this.activityExecGen;
      const chunkKey = seq !== undefined && (epoch || eventGen !== undefined) ? `${eventGen ?? ''}:${epoch}` : '';
      if (this.untaggedSnapshotPrevTurnId && completeTurnId && completeTurnId !== this.untaggedSnapshotPrevTurnId) {
        this.recordCompletedTurn(this.turnLedgerKey(this.untaggedSnapshotPrevTurnId, this.activityExecGen));
        this.untaggedSnapshotPrevTurnId = '';
      }
      if (completeTurnKey) {
        this.recordCompletedTurn(completeTurnKey, chunkKey, seq);
      }
      this.serverRunning = false;
      this.snapshotTurnOpen = false;
      const futureChunks = chunkKey && seq !== undefined
        ? this.streamChunks.filter(chunk => chunk.key === chunkKey && chunk.seq !== undefined && chunk.seq > seq && !chunk.turnId)
        : [];
      const completingStreamed = futureChunks.length > 0
        ? this.streamChunks.filter(chunk => !futureChunks.includes(chunk)).map(chunk => chunk.text).join('')
        : this.snap.streaming;
      const mergedParked: typeof this.parkedFutureChunks = [];
      const seenParked = new Set<string>();
      for (const chunk of [
        ...this.parkedFutureChunks.filter(existing => !(existing.key === chunkKey && existing.seq !== undefined && seq !== undefined && existing.seq <= seq)),
        ...futureChunks,
      ]) {
        const coord = chunk.key && chunk.seq !== undefined ? `${chunk.key}:${chunk.seq}:${chunk.offset ?? ''}` : '';
        if (coord && seenParked.has(coord)) continue;
        if (coord) seenParked.add(coord);
        mergedParked.push(chunk);
      }
      this.parkedFutureChunks = mergedParked;
      this.streamChunks = [];
      this.recordCompletion(completedGen, completedSubId);
      this.recordTurnBoundarySeq(eventGen, epoch, seq);
      this.recordCompletedSeq(eventGen, epoch, seq);
      this.currentTurnStart = undefined;
      let keepRunningForAcceptedLocal = false;
      if (this.acceptedLocalSubmission) {
        const pendingLocal = this.acceptedLocalSubmission;
        const supersededByHigherGen = completedGen !== undefined
          && pendingLocal.execGen !== undefined
          && completedGen > pendingLocal.execGen;
        const sameOrAnonymous = !completedSubId || completedSubId === pendingLocal.submissionId;
        if (supersededByHigherGen || (sameOrAnonymous
          && (completedGen === undefined || pendingLocal.execGen === undefined || completedGen >= pendingLocal.execGen))) {
          this.acceptedLocalSubmission = undefined;
        } else {
          keepRunningForAcceptedLocal = true;
        }
      }
      const nextExecGen = keepRunningForAcceptedLocal && this.acceptedLocalSubmission?.execGen !== undefined
        ? this.acceptedLocalSubmission.execGen : this.activityExecGen;
      const finish = () => { if (!this.detached) this.host.ended(this); };
      const doneAt = status === 'complete' ? this.host.now() : undefined;
      if (unsaved) {
        const payloadText = typeof payload.text === 'string' ? payload.text : '';
        const streamed = completingStreamed;
        const lastMessage = this.snap.messages.at(-1);
        const alreadySealed = !streamed && !!payloadText && lastMessage?.role === 'assistant' && lastMessage.text === payloadText;
        const replyText = streamed || (alreadySealed ? '' : payloadText);
        const nextMessages = replyText ? [...this.snap.messages, { role: 'assistant' as const, text: replyText }] : this.snap.messages;
        if (this.restorePending && !keepRunningForAcceptedLocal && seq !== undefined) {
          this.restoreLiveCompletion = {
            runtimeId: this.snap.runtimeId ?? '',
            execGen: completedGen,
            epoch,
            key: chunkKey,
            seq,
            turnId: completeTurnId,
            status,
            unsaved: true,
            unsavedText: replyText || (alreadySealed ? payloadText : ''),
            warning,
            doneAt,
          };
        }
        this.unsavedReply = true;
        this.unsavedEpoch++;
        this.turnNotice = 'unsaved';
        this.advanceActivityTurn(nextExecGen);
        if (keepRunningForAcceptedLocal && this.acceptedLocalSubmission) {
          this.localSendTurnPending = true;
          this.pendingSubmissionId = this.acceptedLocalSubmission.submissionId;
        }
        this.set({
          ...(keepRunningForAcceptedLocal
            ? { running: true, ...this.ensureTurnMarker(), watchPhase: 'thinking' as const }
            : { running: false, turnMarker: undefined, watchPhase: undefined }),
          activityTurn: this.activityTurn,
          ...(doneAt !== undefined ? { lastDoneAt: doneAt } : {}),
          failed: status === 'error',
          streaming: '',
          messages: nextMessages,
          notice: warning || UNSAVED_TURN_NOTICE,
          noticeTone: 'warn',
          ...(this.snap.historyState === 'loading' ? { historyState: 'ready' } : {}),
        });
        finish();
        if (!this.drainingFutureComplete) this.drainPendingFutureComplete();
        return;
      }
      if (this.restorePending && !keepRunningForAcceptedLocal && seq !== undefined) {
        this.restoreLiveCompletion = {
          runtimeId: this.snap.runtimeId ?? '',
          execGen: completedGen,
          epoch,
          key: chunkKey,
          seq,
          turnId: completeTurnId,
          status,
          unsaved: false,
          unsavedText: '',
          warning,
          doneAt,
        };
      }
      if (warning) this.turnNotice = 'warning';
      this.advanceActivityTurn(nextExecGen);
      if (keepRunningForAcceptedLocal && this.acceptedLocalSubmission) {
        this.localSendTurnPending = true;
        this.pendingSubmissionId = this.acceptedLocalSubmission.submissionId;
      }
      this.set({
        ...(keepRunningForAcceptedLocal
          ? { running: true, ...this.ensureTurnMarker(), watchPhase: 'thinking' as const, streaming: '' }
          : { running: false, turnMarker: undefined, watchPhase: undefined, ...(futureChunks.length > 0 ? { streaming: completingStreamed } : {}) }),
        activityTurn: this.activityTurn,
        ...(doneAt !== undefined ? { lastDoneAt: doneAt } : {}),
        // 가장 최근 턴의 결과가 이긴다: error만 실패를 남기고 complete·interrupted는 지운다.
        failed: status === 'error',
        ...(warning ? { notice: warning, noticeTone: 'warn' as const } : {}),
      });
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
    if (!this.drainingFutureComplete && ['message.start', 'message.delta', 'message.interim', 'tool.start', 'tool.complete', 'message.complete'].includes(event.type)) {
      this.drainPendingFutureComplete();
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
        const { eventGen, seq, epoch } = this.extractEventCoordinates(event, payload);
        const coordKey = seq !== undefined && (epoch || eventGen !== undefined) ? `${eventGen ?? ''}:${epoch}` : '';
        const toolTurnId = typeof payload.turn_id === 'string' ? payload.turn_id : '';
        const entryKey = `${runtimeId}:${toolId}:start`;
        if (coordKey || toolTurnId) {
          this.toolStartCoords.set(entryKey, { execGen: eventGen, key: coordKey, seq, turnId: toolTurnId });
          while (this.toolStartCoords.size > 64) {
            const oldest = this.toolStartCoords.keys().next().value;
            if (oldest === undefined) break;
            this.toolStartCoords.delete(oldest);
          }
        }
        const context = typeof payload.context === 'string' ? payload.context.slice(0, 120) : '';
        this.host.activity({ key: entryKey, kind: 'tool.start', runtimeSessionId: runtimeId,
          turn: this.activityTurn, ...(tool ? { tool } : {}), ...(context ? { detail: context } : {}) });
        const sameGen = eventGen === undefined || this.activityExecGen === undefined || eventGen === this.activityExecGen;
        if (sameGen && ((toolTurnId && toolTurnId === this.streamTurnId)
          || (coordKey && seq !== undefined && this.currentTurnStart?.key === coordKey && seq > this.currentTurnStart.seq
            && (!this.streamTurnId || !toolTurnId || toolTurnId === this.streamTurnId)))) {
          this.host.rebindActivityTurn?.(entryKey, this.activityTurn);
        }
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
    const sameLiveRuntime = () => !this.detached
      && generation === this.host.generation()
      && client === this.host.client()
      && runtimeId === this.snap.runtimeId
      && !this.refused
      && !this.snap.readOnly;
    const keepLiveRunning = () => sameLiveRuntime() && this.serverRunning;
    const stopSendRunning = (): Partial<SessionSnapshot> => {
      this.localSendTurnPending = false;
      this.pendingSubmissionId = '';
      if (keepLiveRunning()) return {};
      return { running: false, turnMarker: undefined, watchPhase: undefined };
    };
    if (!this.serverRunning) {
      this.advanceActivityTurn();
    }
    this.streamChunks = [];
    this.parkedFutureChunks = [];
    this.turnInterimMessages = [];
    this.pendingFutureCompletes.length = 0;
    this.futureCompleteDrainToken++;
    this.set({ running: true, ...this.ensureTurnMarker(), activityTurn: this.activityTurn, watchPhase: 'thinking', streaming: '', notice: '', noticeTone: undefined, failed: false, uncertain: false, ...(uploading ? { uploading: true } : {}) });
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
      if (!outcome.ok) return this.failUpload(outcome, client, runtimeId, scope, clearImages, stillCurrent, onDetached, wireMode, () => stopSendRunning());
      prompt = outcome.prompt;
      this.set({ uploading: false });
      if (!stillCurrent()) {
        const notice = '첨부 업로드 중 연결이 바뀌었어요. 서버 기록을 확인해주세요.';
        this.set({ ...stopSendRunning(), ...(keepLiveRunning() ? {} : { uncertain: true }), notice });
        throw new SendFailure('uncertain', notice);
      }
    }
    if (!isCanonical && staged.length) recordImages(staged, true);
    let lastReceiptGen: number | undefined;
    try {
      const submissionId = isCanonical ? createWireId() : '';
      if (!this.serverRunning) {
        this.localSendTurnPending = true;
        this.pendingSubmissionId = submissionId;
      }
      const submitParams = isCanonical
        ? buildCanonicalSubmitParams({
            session_id: runtimeId,
            text: prompt,
            submission_id: submissionId,
            ...scope,
            ...(canonicalAttachments.length ? { attachments: canonicalAttachments } : {}),
          })
        : { session_id: runtimeId, ...scope, text: prompt, surface: 'gui' };
      const completionMark = this.completionSeq;
      const receipt = record(await client.request('prompt.submit', submitParams, promptSubmitTimeoutMs));
      lastReceiptGen = typeof receipt.execution_generation === 'number' && Number.isInteger(receipt.execution_generation)
        ? receipt.execution_generation : undefined;
      if (isCanonical) {
        this.adoptFence(runtimeId, receipt);
        const admission = classifyCanonicalAdmission(receipt.status);
        const completions = this.recentCompletions.filter(item => item.id > completionMark);
        const receiptAlreadyCompleted = completions.some(item => {
          if (submissionId && item.submissionId) {
            if (item.submissionId === submissionId) return true;
            return lastReceiptGen !== undefined && item.execGen !== undefined && item.execGen > lastReceiptGen;
          }
          if (this.serverRunning) {
            return lastReceiptGen !== undefined && item.execGen !== undefined && item.execGen > lastReceiptGen;
          }
          if (lastReceiptGen !== undefined && item.execGen !== undefined) {
            return item.execGen >= lastReceiptGen;
          }
          return true;
        });
        const staleAcceptedGen = lastReceiptGen !== undefined
          && this.activityExecGen !== undefined
          && lastReceiptGen < this.activityExecGen;
        if (admission === 'accepted' && !staleAcceptedGen && !receiptAlreadyCompleted) {
          const effectiveReceiptGen = lastReceiptGen
            ?? this.activityExecGen
            ?? this.host.fences?.get(this.profileKey, runtimeId)?.executionGeneration;
          if (submissionId && !(this.serverRunning && this.currentTurnSubmissionId === submissionId)) {
            this.acceptedLocalSubmission = { submissionId, execGen: effectiveReceiptGen };
          }
          if (lastReceiptGen !== undefined && this.activityExecGen === undefined) {
            this.activityExecGen = lastReceiptGen;
          }
          if (lastReceiptGen !== undefined && this.activityExecGen !== undefined && lastReceiptGen > this.activityExecGen) {
            this.cursor = undefined;
            this.advanceActivityTurn(lastReceiptGen);
            this.streamChunks = [];
            this.localSendTurnPending = true;
            this.pendingSubmissionId = submissionId;
            this.set({ running: true, ...this.ensureTurnMarker(), activityTurn: this.activityTurn, watchPhase: 'thinking', streaming: '' });
          } else if (!this.snap.running) {
            this.streamChunks = [];
            this.localSendTurnPending = true;
            this.pendingSubmissionId = submissionId;
            this.set({ running: true, ...this.ensureTurnMarker(), activityTurn: this.activityTurn, watchPhase: 'thinking', streaming: '' });
          }
        }
        if (admission === 'terminal') {
          this.set({ ...stopSendRunning(), notice: SUBMIT_REJECTED_NOTICE });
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
        this.set({ ...stopSendRunning(), ...(keepLiveRunning() ? {} : { uncertain: true }), notice: OWNER_UNCONFIRMED_NOTICE });
        throw new SendFailure('uncertain', '전송 결과 미확인');
      }
      if (error instanceof JsonRpcGatewayError && typeof error.code === 'number' && SUBMIT_PRE_ADMISSION_ERRORS.has(error.code)) {
        if (!isCanonical && staged.length) recordImages(staged);
        // 거절됐으니 스테이징한 이미지는 이 세션에 남기지 않는다. 해제를 확인하지 못하면 불확실이다.
        if (staged.length && await detachStagedImages({ client, runtimeId, scope, wireMode, stillCurrent, onDetached }, staged) === 'uncertain') {
          this.set({ ...stopSendRunning(), ...(keepLiveRunning() ? {} : { uncertain: true }), notice: DETACH_UNCERTAIN_NOTICE });
          throw new SendFailure('uncertain', DETACH_UNCERTAIN_NOTICE);
        }
        if (!await clearImages()) {
          this.set({ ...stopSendRunning(), ...(keepLiveRunning() ? {} : { uncertain: true }), notice: IMAGE_STORE_NOTICE });
          throw new SendFailure('uncertain', IMAGE_STORE_NOTICE);
        }
        // 서버가 명시적으로 거절했다. 4090(동시 실행 상한)만 서버의 정적 안내문을 쓰고, 나머지는 고정 문구다.
        this.set({ ...stopSendRunning(), notice: error.code === 4090 ? (error.message && error.message !== 'Hermes RPC failed' ? error.message : CAP_NOTICE) : SUBMIT_REJECTED_NOTICE });
        throw new SendFailure('rejected', '전송 거절');
      }
      // ACK가 접수 뒤에 사라졌을 수 있다: 재전송하지 않고 복원이 진실을 보인다.
      this.set({ ...stopSendRunning(), ...(keepLiveRunning() ? {} : { uncertain: true }), notice: SUBMIT_UNCERTAIN_NOTICE });
      throw new SendFailure('uncertain', '전송 결과 미확인');
    }
    if (!await clearImages()) this.set({ notice: IMAGE_STORE_NOTICE });
    const staleAcceptedReceipt = isCanonical
      && lastReceiptGen !== undefined
      && this.activityExecGen !== undefined
      && lastReceiptGen < this.activityExecGen;
    if (!this.unsavedReply && !staleAcceptedReceipt) {
      const unsavedEpoch = this.unsavedEpoch;
      const historyFailed = () => { if (stillCurrent() && unsavedEpoch === this.unsavedEpoch) this.set({ notice: SENT_HISTORY_FAILED_NOTICE, noticeTone: undefined, historyState: 'failed' }); };
      await this.refreshHistory(client, generation)
        .then(ready => { if (!ready) historyFailed(); })
        .catch(historyFailed);
    }
    return 'sent';
  }

  /** 업로드가 끝나지 않은 첨부 전송을 정리하고 호출자에게 실패를 던진다. 거절이면 스테이징한 이미지를 먼저 해제한다. */
  private async failUpload(outcome: Extract<UploadOutcome, { ok: false }>, client: JsonRpcGatewayClient, runtimeId: string, scope: { profile?: string }, clearImages: () => Promise<boolean>, stillCurrent: () => boolean, onDetached: (path: string) => void, wireMode: WireMode, stopRunning: () => Partial<SessionSnapshot>): Promise<never> {
    if (outcome.kind === 'rejected') {
      const detached = outcome.stagedImagePaths.length
        ? await detachStagedImages({ client, runtimeId, scope, wireMode, stillCurrent, onDetached }, outcome.stagedImagePaths)
        : 'detached';
      if (detached === 'uncertain') {
        const stop = stopRunning();
        this.set({ ...stop, uploading: false, ...(stop.running === false ? { uncertain: true } : {}), notice: DETACH_UNCERTAIN_NOTICE });
        throw new SendFailure('uncertain', DETACH_UNCERTAIN_NOTICE);
      }
      if (!await clearImages()) {
        const stop = stopRunning();
        this.set({ ...stop, uploading: false, ...(stop.running === false ? { uncertain: true } : {}), notice: IMAGE_STORE_NOTICE });
        throw new SendFailure('uncertain', IMAGE_STORE_NOTICE);
      }
      this.set({ ...stopRunning(), uploading: false, notice: outcome.message });
    } else {
      // 접수 여부를 알 수 없다: 해제도 재전송도 하지 않고 복원이 진실을 보인다.
      const stop = stopRunning();
      this.set({ ...stop, uploading: false, ...(stop.running === false ? { uncertain: true } : {}), notice: outcome.message });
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
    this.serverRunning = false;
    this.snapshotTurnOpen = false;
    this.streamChunks = [];
    this.parkedFutureChunks = [];
    this.turnInterimMessages = [];
    this.pendingFutureCompletes.length = 0;
    this.futureCompleteDrainToken++;
    this.restoreLiveCompletion = undefined;
    this.acceptedLocalSubmission = undefined;
    this.toolStartCoords.clear();
    this.streamTurnId = '';
    this.untaggedSnapshotPrevTurnId = '';
    this.activityTurnSawStart = false;
    this.localSendTurnPending = false;
    this.pendingSubmissionId = '';
    this.currentTurnSubmissionId = '';
    this.wantsResume = false;
    this.ready = false;
    this.resumeRun++;
    this.restorePending = undefined;
    this.opening = false;
    this.buffered = [];
  }

  setNotice(notice: string) { this.turnNotice = 'none'; this.set({ notice, noticeTone: undefined }); }
}
