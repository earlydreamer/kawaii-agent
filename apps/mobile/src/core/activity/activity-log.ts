/**
 * 모바일 최근 활동 기록. 앱이 연결된 동안 받은 것만 메모리에 두고 저장하지 않는다.
 * 원문 인자·결과 본문은 담지 않는다. 같은 key는 한 번만 기록해 재접속 재생 중복을 막는다.
 */

export type ActivityKind = 'tool.start' | 'tool.complete' | 'turn' | 'error' | 'request.answered' | 'request.ended';

export interface ActivityEntry {
  key: string;
  kind: ActivityKind;
  /** 기록 시각(ms) */
  at: number;
  runtimeSessionId?: string;
  tool?: string;
  detail?: string;
  durationS?: number;
  failed?: boolean;
  status?: string;
  /** 같은 세션에서 도구 시작이 속한 로컬 턴 번호. */
  turn?: number;
}

export interface ActivityLogDeps {
  now(): number;
  changed(): void;
}

export class ActivityLog {
  /** 최신 항목이 앞에 온다. */
  private items: ActivityEntry[] = [];
  /** 지금까지 기록한 key. 상한으로 밀려난 뒤에도 남겨 재생이 옛 항목을 다시 넣지 않게 한다. */
  private readonly keys = new Set<string>();

  constructor(private readonly deps: ActivityLogDeps, private readonly limit = 200) {}

  /** 같은 key가 있으면 중복 추가하거나 기존 기록을 바꾸지 않는다. */
  add(entry: Omit<ActivityEntry, 'at'>): void {
    if (this.keys.has(entry.key)) return;
    this.keys.add(entry.key);
    this.items = [{ ...entry, at: this.deps.now() }, ...this.items].slice(0, this.limit);
    this.deps.changed();
  }

  /** 재정렬로 먼저 도착한 tool.start가 이후 확정된 새 턴 시작 시퀀스 뒤의 도구임이 증명됐을 때만 turn을 갱신한다. */
  rebindTurn(key: string, turn: number): void {
    const index = this.items.findIndex(item => item.key === key);
    if (index < 0 || this.items[index].turn === turn) return;
    this.items = this.items.map((item, idx) => (idx === index ? { ...item, turn } : item));
    this.deps.changed();
  }

  /** 최신 항목이 먼저 오는 복사본. */
  list(): ActivityEntry[] {
    return this.items.map(item => ({ ...item }));
  }

  clear(): void {
    if (this.items.length === 0 && this.keys.size === 0) return;
    this.items = [];
    this.keys.clear();
    this.deps.changed();
  }
}
