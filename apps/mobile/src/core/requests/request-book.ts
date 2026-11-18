import type { ServerRequest } from '../../../../../vendor/hermes-shared/src/json-rpc-channel';
import type { ParsedRequest } from './server-request';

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
  request: ServerRequest;
  entry: PendingRequest;
}

export interface RequestBookDeps {
  now(): number;
  changed(): void;
}

const LINK_CLOSED = '연결이 바뀌어 답을 보내지 못했어. 다시 연결되면 요청을 다시 확인해줘.';
const SENDING = '응답을 보내는 중이야.';
const ALREADY_HANDLED = '이미 처리된 요청이야.';

export class RequestBook {
  private readonly items = new Map<string, Stored>();
  /** 현재 연결 세대에서 응답했거나 서버가 내린 wire id */
  private readonly settled = new Set<string>();
  private seq = 0;

  constructor(private readonly deps: RequestBookDeps) {}

  /** 처리기에서 부른다. 같은 세대에 응답했거나 서버가 내린 wire id면 false(무시). */
  add(request: ServerRequest, parsed: ParsedRequest, generation: number): boolean {
    if (this.settled.has(parsed.wireId)) return false;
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
      this.settled.add(wireId);
      return undefined;
    }
    if (stored.entry.kind !== method || stored.entry.runtimeSessionId !== runtimeSessionId) return undefined;
    this.items.delete(wireId);
    this.settled.add(wireId);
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
    return removed;
  }

  /** resume 시작 직전에 부른다. 돌려준 표식보다 뒤에 받은 요청은 대조에서 내리지 않는다. */
  mark(): number {
    return this.seq;
  }

  /** resume 결과의 open_requests로 그 세션을 대조한다. 내린 요청을 돌려준다. openIds가 undefined면 아무것도 하지 않는다. */
  reconcile(runtimeSessionId: string, openIds: string[] | undefined, mark: number): PendingRequest[] {
    if (openIds === undefined) return [];
    const open = new Set(openIds);
    return this.removeWhere((stored) =>
      stored.entry.runtimeSessionId === runtimeSessionId
      && (stored.entry.stale || (stored.entry.seq <= mark && !open.has(stored.entry.wireId))), false);
  }

  /** 새 연결 세대: 이전 세대 요청을 stale로, 응답·종료 기억을 비운다. */
  newGeneration(generation: number): void {
    let flipped = false;
    for (const stored of this.items.values()) {
      if (stored.entry.generation === generation || stored.entry.stale) continue;
      stored.entry.stale = true;
      flipped = true;
    }
    this.settled.clear();
    if (flipped) this.deps.changed();
  }

  /** stale이고 지정한 세션 집합에 없는 요청을 내린다(restoreAll 뒤). */
  dropStale(keepSessions: Set<string>): PendingRequest[] {
    return this.removeWhere((stored) => stored.entry.stale && !keepSessions.has(stored.entry.runtimeSessionId), false);
  }

  respond(wireId: string, result: Record<string, unknown>, generation: number, linkOpen: boolean): void {
    const stored = this.items.get(wireId);
    if (!stored) throw new Error(ALREADY_HANDLED);
    if (stored.entry.stale || stored.entry.generation !== generation || !linkOpen) throw new Error(LINK_CLOSED);
    if (stored.entry.sending) throw new Error(SENDING);
    stored.entry.sending = true;
    try {
      stored.request.respond(result);
    } catch (error) {
      stored.entry.sending = false;
      throw error;
    }
    this.items.delete(wireId);
    this.settled.add(wireId);
    this.deps.changed();
  }

  clear(): void {
    if (this.items.size === 0 && this.settled.size === 0) return;
    this.items.clear();
    this.settled.clear();
    this.deps.changed();
  }

  /** settle이 참일 때만 같은 세대의 재전달을 무시하도록 기억한다. 대조로 내린 요청은 다시 전달되면 받아야 한다. */
  private removeWhere(predicate: (stored: Stored) => boolean, settle: boolean): PendingRequest[] {
    const removed: PendingRequest[] = [];
    for (const [wireId, stored] of this.items) {
      if (!predicate(stored)) continue;
      this.items.delete(wireId);
      if (settle) this.settled.add(wireId);
      removed.push({ ...stored.entry });
    }
    if (removed.length > 0) this.deps.changed();
    return removed.sort((a, b) => a.seq - b.seq);
  }
}
