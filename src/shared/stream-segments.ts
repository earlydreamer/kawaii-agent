/**
 * v0.22.7 `tui_gateway/stream_segments.py`의 턴 응답 식별자.
 *
 * prompt 턴의 message.start·delta·interim에는 `turn_id`가, delta에는 `segment`(앞선 interim 봉인 수)와
 * `offset`(그 segment에서 이미 보낸 UTF-16 단위 길이)이, interim에는 봉인하는 `segment`가 붙는다. 같은 frame이
 * 재접속 재생·대체된 시도·두 번째 소켓으로 다시 올 수 있으니, 이미 반영한 조각은 버린다. 규칙은 공식 Desktop의
 * `use-message-stream/segment-identity.ts`와 같다. 식별자가 없는 frame(구 백엔드, prompt가 아닌 발신자)은 그대로 통과한다.
 */

export interface SegmentStamp {
  turnId: string;
  segment: number;
  offset?: number;
}

export interface SegmentCursor {
  turnId: string;
  /** delta가 이어 붙는 segment. */
  segment: number;
  /** 그 segment에서 이미 반영한 UTF-16 단위 길이. */
  end: number;
}

const nonNegativeInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;

export function segmentStamp(payload: unknown): SegmentStamp | null {
  const row = (payload ?? {}) as Record<string, unknown>;
  const turnId = typeof row.turn_id === "string" ? row.turn_id : "";
  const segment = nonNegativeInt(row.segment);
  if (!turnId || segment === null) return null;
  const offset = nonNegativeInt(row.offset);
  return offset === null ? { turnId, segment } : { turnId, segment, offset };
}

/** 아직 반영하지 않은 부분. 재전송이면 빈 문자열이다. */
export function admitSegmentDelta(cursor: SegmentCursor | undefined, stamp: SegmentStamp, text: string): { cursor: SegmentCursor; text: string } {
  const offset = stamp.offset ?? 0;
  const end = offset + text.length;
  if (!cursor || cursor.turnId !== stamp.turnId || stamp.segment > cursor.segment) {
    return { cursor: { turnId: stamp.turnId, segment: stamp.segment, end }, text };
  }
  if (stamp.segment < cursor.segment || end <= cursor.end) return { cursor, text: "" };
  // 겹치면 안 본 뒷부분만, 틈(유실)이면 통째로 반영한다.
  return { cursor: { ...cursor, end }, text: text.slice(Math.max(0, cursor.end - offset)) };
}

/** 아직 봉인하지 않은 segment를 닫는 interim인지와, 그 뒤의 커서. */
export function admitSegmentSeal(cursor: SegmentCursor | undefined, stamp: SegmentStamp): { cursor: SegmentCursor; fresh: boolean } {
  if (cursor?.turnId === stamp.turnId && stamp.segment < cursor.segment) return { cursor, fresh: false };
  return { cursor: { turnId: stamp.turnId, segment: stamp.segment + 1, end: 0 }, fresh: true };
}

// A resume snapshot may already contain deltas received while its RPC was in
// flight. Trim only their exact overlap; later frames remain live observations.
export function suffixPrefixOverlap(snapshot: string, pending: string): number {
  if (!snapshot || !pending) return 0;
  const prefix = new Array<number>(pending.length).fill(0);
  for (let i = 1, matched = 0; i < pending.length; i++) {
    while (matched && pending[i] !== pending[matched]) matched = prefix[matched - 1];
    if (pending[i] === pending[matched]) matched++;
    prefix[i] = matched;
  }
  let matched = 0;
  for (let i = 0; i < snapshot.length; i++) {
    const character = snapshot[i];
    while (matched && (matched === pending.length || character !== pending[matched])) matched = prefix[matched - 1];
    if (character === pending[matched]) matched++;
  }
  return matched;
}
