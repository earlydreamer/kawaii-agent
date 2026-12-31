import { JsonRpcGatewayError, type ServerRequest } from '../../../../../vendor/hermes-shared/src/json-rpc-channel';
import { parseCanonicalRefusal } from '../../../../../src/shared/canonical-protocol';
import type { ParsedRequest } from './server-request';
import { clearMobileScheduleSelection, resetMobileScheduleSelections } from './schedule-selection';

/**
 * 모바일 허용·질문 대기 요청 목록. 화면·연결·전송은 이 객체를 쓰는 쪽이 맡고, 여기서는 목록 상태만 바꾼다.
 * 응답 전송 전 검사와 종료 신호 처리는 데스크톱 대기 요청 규칙과 같다.
 */

export interface PendingRequest extends ParsedRequest {
  /** 받은 시각(ms) */
  receivedAt: number;
  /** 받은 연결 세대 */
  generation: number;
  /** 받은 순서(단조 증가) */
  seq: number;
  /** 이전 연결 세대에서 받아 다시 확인 중인 요청. 답할 수 없다. */
  stale: boolean;
  /** 응답 전송 중. 같은 요청에 두 번 보내지 않는다. */
  sending: boolean;
}

interface Stored {
  request?: ServerRequest;
  entry: PendingRequest;
}

export interface RequestBookDeps {
  now(): number;
  changed(): void;
}

const LINK_CLOSED = '연결이 바뀌어 답을 보내지 못했어요. 다시 연결되면 요청을 다시 확인해주세요.';
const SENDING = '응답을 보내는 중이에요.';
const ALREADY_HANDLED = '이미 처리된 요청이에요.';
const STALE_PROMPT = '이 요청은 이미 만료됐어요. 다시 연결해 상태를 확인해주세요.';
const SEND_FAILED = '응답을 보내지 못했어요. 연결 상태를 확인한 뒤 다시 시도해주세요.';
const EXPIRED_PROMPT_REASONS = new Set(['approval_not_pending', 'stale_generation', 'stale_epoch', 'unknown_execution', 'not_found']);

interface AnsweredMeta {
  runtimeSessionId: string;
  requestId: string;
  seq: number;
  source: ParsedRequest['source'];
  selectionHeld: boolean;
}

interface StaleAnsweredMeta {
  runtimeSessionId: string;
  requestId: string;
  selectionHeld: boolean;
}

export class RequestBook {
  private readonly items = new Map<string, Stored>();
  /** Wire IDs answered in this generation; authoritative replay may re-open them. */
  private readonly answered = new Map<string, AnsweredMeta>();
  /** Server-request wire IDs answered before a disconnect; cleared on reconcile/cancelApprovals/dropStale unless replayed. */
  private readonly staleAnswered = new Map<string, StaleAnsweredMeta>();
  /** Wire IDs cancelled or settled by the server in this generation. */
  private readonly cancelled = new Set<string>();
  private seq = 0;

  constructor(private readonly deps: RequestBookDeps) {}

  /** Register a server request; authoritative replay may reopen an answered wire id, never a cancelled one. */
  add(request: ServerRequest, parsed: ParsedRequest, generation: number): boolean {
    if (this.cancelled.has(parsed.wireId)) return false;
    if (this.answered.has(parsed.wireId)) {
      if (!request.replayed) return false;
      this.answered.delete(parsed.wireId);
    }
    this.staleAnswered.delete(parsed.wireId);
    const existing = this.items.get(parsed.wireId);
    if (existing) {
      existing.request = request;
      existing.entry = {
        ...parsed,
        receivedAt: existing.entry.receivedAt,
        generation,
        seq: existing.entry.seq,
        stale: false,
        sending: existing.entry.sending,
      };
    } else {
      this.seq += 1;
      this.items.set(parsed.wireId, {
        request,
        entry: {
          ...parsed,
          receivedAt: this.deps.now(),
          generation,
          seq: this.seq,
          stale: false,
          sending: false,
        },
      });
    }
    this.deps.changed();
    return true;
  }

  list(): PendingRequest[] {
    return [...this.items.values()]
      .map((stored) => ({ ...stored.entry }))
      .sort((a, b) => a.seq - b.seq);
  }

  forSession(runtimeSessionId: string): PendingRequest[] {
    return this.list().filter((entry) => entry.runtimeSessionId === runtimeSessionId);
  }

  /** request.cancel: method가 approval·clarify이고 session이 같을 때만 */
  cancel(wireId: string, method: string, runtimeSessionId: string): PendingRequest | undefined {
    if (method !== 'approval' && method !== 'clarify') return undefined;
    const stored = this.items.get(wireId);
    if (!stored) {
      // 목록에 없어도 같은 세대의 뒤늦은 복사본을 무시하도록 기억한다(데스크톱 cancelledRequests와 같음).
      this.cancelled.add(wireId);
      this.answered.delete(wireId);
      this.staleAnswered.delete(wireId);
      clearMobileScheduleSelection(wireId);
      return undefined;
    }
    if (stored.entry.kind !== method || stored.entry.runtimeSessionId !== runtimeSessionId) return undefined;
    this.items.delete(wireId);
    this.cancelled.add(wireId);
    this.answered.delete(wireId);
    this.staleAnswered.delete(wireId);
    clearMobileScheduleSelection(wireId);
    this.deps.changed();
    return { ...stored.entry };
  }

  /** approval.cancelled */
  cancelApprovals(runtimeSessionId: string, requestIds: string[]): PendingRequest[] {
    const ids = new Set(requestIds);
    const removed = this.removeWhere((stored) =>
      stored.entry.kind === 'approval'
      && stored.entry.runtimeSessionId === runtimeSessionId
      && ids.has(stored.entry.requestId), true);
    for (const [wireId, meta] of this.answered) {
      if (meta.runtimeSessionId !== runtimeSessionId || !ids.has(meta.requestId)) continue;
      this.answered.delete(wireId);
      this.staleAnswered.delete(wireId);
      this.cancelled.add(wireId);
      clearMobileScheduleSelection(wireId);
    }
    for (const [wireId, meta] of this.staleAnswered) {
      if (meta.runtimeSessionId !== runtimeSessionId || !ids.has(meta.requestId)) continue;
      this.staleAnswered.delete(wireId);
      this.cancelled.add(wireId);
      clearMobileScheduleSelection(wireId);
    }
    return removed;
  }

  /** resume 시작 직전에 부른다. 돌려준 표식보다 뒤에 받은 요청은 대조에서 내리지 않는다. */
  mark(): number {
    return this.seq;
  }

  /** canonical approval.request / clarify.request 이벤트를 등록한다. */
  addPrompt(parsed: ParsedRequest, generation: number): boolean {
    if (this.cancelled.has(parsed.wireId) || this.answered.has(parsed.wireId)) return false;
    this.staleAnswered.delete(parsed.wireId);
    const existing = this.items.get(parsed.wireId);
    if (existing) {
      existing.entry = {
        ...parsed,
        receivedAt: existing.entry.receivedAt,
        generation,
        seq: existing.entry.seq,
        stale: false,
        sending: existing.entry.sending,
      };
    } else {
      this.seq += 1;
      this.items.set(parsed.wireId, {
        entry: {
          ...parsed,
          receivedAt: this.deps.now(),
          generation,
          seq: this.seq,
          stale: false,
          sending: false,
        },
      });
    }
    this.deps.changed();
    return true;
  }

  /** resume 스냅샷의 prompts[]로 canonical 프롬프트 목록을 동기화한다. */
  reconcilePrompts(runtimeSessionId: string, prompts: ParsedRequest[], generation: number): PendingRequest[] {
    const incomingIds = new Set(prompts.map((item) => item.wireId));
    const removed: PendingRequest[] = [];
    let changed = false;
    for (const [wireId, stored] of this.items) {
      if (stored.entry.runtimeSessionId === runtimeSessionId
        && stored.entry.source === 'canonical-prompt'
        && !incomingIds.has(wireId)) {
        this.items.delete(wireId);
        clearMobileScheduleSelection(wireId);
        removed.push({ ...stored.entry });
        changed = true;
      }
    }
    for (const parsed of prompts) {
      // A resume snapshot is authoritative for prompts still open on the server.
      this.cancelled.delete(parsed.wireId);
      this.answered.delete(parsed.wireId);
      this.staleAnswered.delete(parsed.wireId);
      const existing = this.items.get(parsed.wireId);
      if (existing) {
        existing.entry = {
          ...parsed,
          receivedAt: existing.entry.receivedAt,
          generation,
          seq: existing.entry.seq,
          stale: false,
          sending: existing.entry.sending,
        };
      } else {
        this.seq += 1;
        this.items.set(parsed.wireId, {
          entry: {
            ...parsed,
            receivedAt: this.deps.now(),
            generation,
            seq: this.seq,
            stale: false,
            sending: false,
          },
        });
      }
      changed = true;
    }
    if (changed) this.deps.changed();
    return removed.sort((a, b) => a.seq - b.seq);
  }

  /** canonical approval.settled / clarify.settled */
  settlePrompt(wireId: string, kind: 'approval' | 'clarify', runtimeSessionId: string): PendingRequest | undefined {
    const stored = this.items.get(wireId);
    if (!stored) {
      this.cancelled.add(wireId);
      this.answered.delete(wireId);
      this.staleAnswered.delete(wireId);
      clearMobileScheduleSelection(wireId);
      return undefined;
    }
    if (stored.entry.source !== 'canonical-prompt' || stored.entry.kind !== kind || stored.entry.runtimeSessionId !== runtimeSessionId) {
      return undefined;
    }
    this.items.delete(wireId);
    this.cancelled.add(wireId);
    this.answered.delete(wireId);
    this.staleAnswered.delete(wireId);
    clearMobileScheduleSelection(wireId);
    this.deps.changed();
    return { ...stored.entry };
  }

  /** resume 결과의 open_requests로 그 세션을 대조한다. 내린 요청을 돌려준다. openIds가 undefined면 아무것도 하지 않는다. */
  reconcile(runtimeSessionId: string, openIds: string[] | undefined, mark: number): PendingRequest[] {
    if (openIds === undefined) return [];
    const open = new Set(openIds);
    const removed = this.removeWhere((stored) =>
      stored.entry.runtimeSessionId === runtimeSessionId
      && stored.entry.source !== 'canonical-prompt'
      && (stored.entry.stale || (stored.entry.seq <= mark && !open.has(stored.entry.wireId))), false);
    for (const [wireId, meta] of this.answered) {
      if (meta.runtimeSessionId !== runtimeSessionId || meta.source === 'canonical-prompt') continue;
      // Clear held selection once absent from open_requests without marking cancelled, so authoritative replay stays allowed.
      if (meta.seq <= mark && !open.has(wireId) && meta.selectionHeld) {
        clearMobileScheduleSelection(wireId);
        meta.selectionHeld = false;
      }
    }
    for (const [wireId, meta] of this.staleAnswered) {
      if (meta.runtimeSessionId === runtimeSessionId && !open.has(wireId) && meta.selectionHeld) {
        clearMobileScheduleSelection(wireId);
        meta.selectionHeld = false;
      }
    }
    return removed;
  }

  /** 새 연결 세대: 이전 세대 요청을 stale로, 응답·종료 기억을 비운다. */
  newGeneration(generation: number): void {
    let flipped = false;
    for (const stored of this.items.values()) {
      if (stored.entry.generation === generation || stored.entry.stale) continue;
      stored.entry.stale = true;
      flipped = true;
    }
    for (const [wireId, meta] of this.answered) {
      if (meta.source !== 'canonical-prompt') {
        this.staleAnswered.set(wireId, {
          runtimeSessionId: meta.runtimeSessionId,
          requestId: meta.requestId,
          selectionHeld: meta.selectionHeld,
        });
      }
    }
    this.answered.clear();
    this.cancelled.clear();
    if (flipped) this.deps.changed();
  }

  /** stale이고 지정한 세션 집합에 없는 요청을 내린다(restoreAll 뒤). */
  dropStale(keepSessions: Set<string>): PendingRequest[] {
    const removed = this.removeWhere((stored) => stored.entry.stale && !keepSessions.has(stored.entry.runtimeSessionId), false);
    for (const [wireId, meta] of this.staleAnswered) {
      if (!keepSessions.has(meta.runtimeSessionId)) {
        this.staleAnswered.delete(wireId);
        clearMobileScheduleSelection(wireId);
      }
    }
    return removed;
  }

  // Keep validation synchronous so existing server-request callers/tests keep throwing synchronously.
  respond(
    wireId: string,
    result: Record<string, unknown>,
    generation: number,
    linkOpen: boolean,
    sendCanonical?: () => Promise<unknown>,
    expectedSeq?: number,
  ): Promise<void> {
    const stored = this.items.get(wireId);
    if (!stored || (expectedSeq !== undefined && stored.entry.seq !== expectedSeq)) throw new Error(ALREADY_HANDLED);
    if (stored.entry.stale || stored.entry.generation !== generation || !linkOpen) throw new Error(LINK_CLOSED);
    if (stored.entry.sending) throw new Error(SENDING);
    stored.entry.sending = true;
    if (stored.entry.source === 'canonical-prompt') {
      if (!sendCanonical) {
        stored.entry.sending = false;
        throw new Error(LINK_CLOSED);
      }
      this.deps.changed();
      return sendCanonical().then(() => {
        if (this.items.get(wireId) === stored) {
          this.items.delete(wireId);
          if (stored.entry.generation === generation) {
            this.answered.set(wireId, {
              runtimeSessionId: stored.entry.runtimeSessionId,
              requestId: stored.entry.requestId,
              seq: stored.entry.seq,
              source: stored.entry.source,
              selectionHeld: false,
            });
          }
          clearMobileScheduleSelection(wireId);
          this.deps.changed();
        }
      }, (error: unknown) => {
        const refusal = error instanceof JsonRpcGatewayError
          ? parseCanonicalRefusal(error.code, error.data)
          : undefined;
        if (refusal && EXPIRED_PROMPT_REASONS.has(refusal.reason)) {
          if (this.items.get(wireId) === stored) {
            this.items.delete(wireId);
            if (stored.entry.generation === generation) {
              this.cancelled.add(wireId);
              this.answered.delete(wireId);
            }
            clearMobileScheduleSelection(wireId);
            this.deps.changed();
          }
          throw new Error(STALE_PROMPT);
        }
        if (this.items.get(wireId) === stored) {
          stored.entry.sending = false;
          this.deps.changed();
        }
        throw error;
      });
    }
    if (!stored.request) {
      stored.entry.sending = false;
      throw new Error(LINK_CLOSED);
    }
    let sent: boolean | void;
    try {
      sent = stored.request.respond(result);
    } catch (error) {
      stored.entry.sending = false;
      throw error;
    }
    if (sent === false) {
      stored.entry.sending = false;
      throw new Error(SEND_FAILED);
    }
    this.items.delete(wireId);
    this.answered.set(wireId, {
      runtimeSessionId: stored.entry.runtimeSessionId,
      requestId: stored.entry.requestId,
      seq: stored.entry.seq,
      source: stored.entry.source,
      selectionHeld: true,
    });
    // Keep selection until server settlement/reconcile drops it so an unacknowledged replay preserves unchecked jobs.
    this.deps.changed();
    return Promise.resolve();
  }

  clear(): void {
    // Always reset selection store even if RequestBook sets are already empty.
    resetMobileScheduleSelections();
    if (this.items.size === 0 && this.answered.size === 0 && this.staleAnswered.size === 0 && this.cancelled.size === 0) return;
    this.items.clear();
    this.answered.clear();
    this.staleAnswered.clear();
    this.cancelled.clear();
    this.deps.changed();
  }

  /** Mark wire ids cancelled only when the server withdrew them; reconcile drops still clear selections. */
  private removeWhere(predicate: (stored: Stored) => boolean, settle: boolean): PendingRequest[] {
    const removed: PendingRequest[] = [];
    for (const [wireId, stored] of this.items) {
      if (!predicate(stored)) continue;
      this.items.delete(wireId);
      if (settle) {
        this.cancelled.add(wireId);
        this.answered.delete(wireId);
      }
      clearMobileScheduleSelection(wireId);
      removed.push({ ...stored.entry });
    }
    if (removed.length > 0) this.deps.changed();
    return removed.sort((a, b) => a.seq - b.seq);
  }
}
