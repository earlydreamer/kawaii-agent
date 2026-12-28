import type { ActionReference, PendingAction } from "../../shared/surface-state";

export interface ScheduleSelectionEntry {
  /** Display selection including in-flight optimistic toggles. */
  jobs: readonly number[];
  /** Last server-confirmed revision (-1 if never confirmed). */
  version: number;
  /** Last server-confirmed job selection (authoritative rollback target). */
  confirmedJobs?: readonly number[];
  /** Number of in-flight toggle IPC calls for this action. */
  pendingCount?: number;
  /** Whether any IPC call in the current toggle batch returned a confirmed server state. */
  batchHadRpcResult?: boolean;
  /** Error message retained across a mixed-outcome batch or remount. */
  lastError?: string;
}

type Snapshot = Readonly<Record<string, ScheduleSelectionEntry>>;

let selections: Snapshot = {};
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function keyOf(action: Pick<ActionReference, "sessionId" | "actionId">): string {
  return `${action.sessionId}\0${action.actionId}`;
}

export function scheduleSelectionKey(action: Pick<ActionReference, "sessionId" | "actionId">): string {
  return `${action.sessionId}\0${action.actionId}`;
}

export function subscribeScheduleSelections(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getScheduleSelectionsSnapshot(): Snapshot {
  return selections;
}

export function readScheduleSelectionEntry(
  action: Pick<ActionReference, "sessionId" | "actionId">,
  snapshot: Snapshot = selections,
): ScheduleSelectionEntry | undefined {
  return snapshot[keyOf(action)];
}

export function readScheduleSelection(
  action: Pick<ActionReference, "sessionId" | "actionId"> & Pick<PendingAction, "jobs">,
  snapshot: Snapshot = selections,
): number[] {
  const all = (action.jobs ?? []).map((job) => job.index);
  const kept = snapshot[keyOf(action)];
  return kept ? all.filter((index) => kept.jobs.includes(index)) : all;
}

/** Optimistically updates local job selection without advancing the server-confirmed version. */
export function setScheduleSelection(
  action: Pick<ActionReference, "sessionId" | "actionId">,
  next: readonly number[],
): void {
  const key = keyOf(action);
  const prev = selections[key];
  const uniqueSorted = [...new Set(next)].sort((a, b) => a - b);
  selections = {
    ...selections,
    [key]: {
      jobs: uniqueSorted,
      version: prev?.version ?? -1,
      confirmedJobs: prev?.confirmedJobs,
      pendingCount: prev?.pendingCount,
      batchHadRpcResult: prev?.batchHadRpcResult,
      lastError: prev?.lastError,
    },
  };
  notify();
}

/** Records the start of an optimistic toggle IPC call while preserving the confirmed rollback target. */
export function beginScheduleToggle(
  action: Pick<ActionReference, "sessionId" | "actionId">,
  next: readonly number[],
  fallbackConfirmedJobs?: readonly number[],
  fallbackVersion = 0,
): void {
  const key = keyOf(action);
  const prev = selections[key];
  const prevPending = prev?.pendingCount ?? 0;
  const startingBatch = prevPending === 0;
  const hasConfirmed = prev?.confirmedJobs !== undefined && prev.version >= 0;
  const confirmedJobs = hasConfirmed
    ? prev!.confirmedJobs
    : fallbackConfirmedJobs !== undefined
      ? [...new Set(fallbackConfirmedJobs)].sort((a, b) => a - b)
      : undefined;
  const version = hasConfirmed
    ? prev!.version
    : fallbackConfirmedJobs !== undefined
      ? fallbackVersion
      : (prev?.version ?? -1);
  const uniqueSorted = [...new Set(next)].sort((a, b) => a - b);
  selections = {
    ...selections,
    [key]: {
      jobs: uniqueSorted,
      version,
      confirmedJobs,
      pendingCount: prevPending + 1,
      batchHadRpcResult: startingBatch ? false : (prev?.batchHadRpcResult ?? false),
      lastError: startingBatch ? undefined : prev?.lastError,
    },
  };
  notify();
}

/** Settles a successful toggle IPC call and converges display selection once the batch finishes. */
export function completeScheduleToggle(
  action: Pick<ActionReference, "sessionId" | "actionId">,
  result?: { selectedJobs: readonly number[]; selectionVersion: number },
): void {
  const key = keyOf(action);
  const prev = selections[key];
  if (!prev) return;
  const nextPending = Math.max(0, (prev.pendingCount ?? 0) - 1);
  const hasResult = Boolean(result && Array.isArray(result.selectedJobs) && typeof result.selectionVersion === "number");
  let version = prev.version;
  let confirmedJobs = prev.confirmedJobs;
  if (hasResult && result!.selectionVersion >= prev.version) {
    version = result!.selectionVersion;
    confirmedJobs = [...new Set(result!.selectedJobs)].sort((a, b) => a - b);
  }
  const batchHadRpcResult = (prev.batchHadRpcResult ?? false) || hasResult;
  const jobs = nextPending === 0 && (batchHadRpcResult || Boolean(prev.lastError)) && confirmedJobs !== undefined
    ? confirmedJobs
    : prev.jobs;
  selections = {
    ...selections,
    [key]: {
      jobs,
      version,
      confirmedJobs,
      pendingCount: nextPending,
      batchHadRpcResult: nextPending === 0 ? false : batchHadRpcResult,
      lastError: prev.lastError,
    },
  };
  notify();
}

/** Records a failed toggle IPC call and rolls back display selection once the batch finishes. */
export function failScheduleToggle(
  action: Pick<ActionReference, "sessionId" | "actionId">,
  message: string,
): void {
  const key = keyOf(action);
  const prev = selections[key];
  if (!prev) return;
  const nextPending = Math.max(0, (prev.pendingCount ?? 0) - 1);
  const jobs = nextPending === 0 ? (prev.confirmedJobs ?? prev.jobs) : prev.jobs;
  selections = {
    ...selections,
    [key]: {
      jobs,
      version: prev.version,
      confirmedJobs: prev.confirmedJobs,
      pendingCount: nextPending,
      batchHadRpcResult: nextPending === 0 ? false : prev.batchHadRpcResult,
      lastError: message,
    },
  };
  notify();
}

export function clearScheduleToggleError(
  action: Pick<ActionReference, "sessionId" | "actionId">,
): void {
  const key = keyOf(action);
  const prev = selections[key];
  if (!prev?.lastError) return;
  selections = { ...selections, [key]: { ...prev, lastError: undefined } };
  notify();
}

/** Applies a server-confirmed selection only if its revision is not older than the current entry. */
export function applyServerScheduleSelection(
  action: Pick<ActionReference, "sessionId" | "actionId">,
  next: readonly number[],
  version: number,
): boolean {
  const key = keyOf(action);
  const prev = selections[key];
  if (prev && version < prev.version) return false;
  const uniqueSorted = [...new Set(next)].sort((a, b) => a - b);
  const pendingCount = prev?.pendingCount ?? 0;
  if (pendingCount > 0) {
    const sameConfirmed = Boolean(prev?.confirmedJobs)
      && prev!.confirmedJobs!.length === uniqueSorted.length
      && prev!.confirmedJobs!.every((idx, pos) => idx === uniqueSorted[pos]);
    if (prev && prev.version === version && sameConfirmed) return false;
    selections = {
      ...selections,
      [key]: {
        jobs: prev!.jobs,
        version,
        confirmedJobs: uniqueSorted,
        pendingCount,
        batchHadRpcResult: prev?.batchHadRpcResult,
        lastError: prev?.lastError,
      },
    };
    notify();
    return true;
  }
  const sameJobs = Boolean(prev)
    && prev!.jobs.length === uniqueSorted.length
    && prev!.jobs.every((idx, pos) => idx === uniqueSorted[pos]);
  const sameConfirmed = Boolean(prev?.confirmedJobs)
    && prev!.confirmedJobs!.length === uniqueSorted.length
    && prev!.confirmedJobs!.every((idx, pos) => idx === uniqueSorted[pos]);
  if (prev && prev.version === version && sameJobs && sameConfirmed) return false;
  selections = {
    ...selections,
    [key]: {
      jobs: uniqueSorted,
      version,
      confirmedJobs: uniqueSorted,
      pendingCount: 0,
      batchHadRpcResult: false,
      lastError: prev?.lastError,
    },
  };
  notify();
  return true;
}

export function clearScheduleSelection(
  action: Pick<ActionReference, "sessionId" | "actionId">,
): void {
  const key = keyOf(action);
  if (!(key in selections)) return;
  const { [key]: _removed, ...rest } = selections;
  selections = rest;
  notify();
}

export function pruneScheduleSelections(activeKeys: ReadonlySet<string>): void {
  let changed = false;
  const next: Record<string, ScheduleSelectionEntry> = {};
  for (const [key, value] of Object.entries(selections)) {
    if (activeKeys.has(key)) next[key] = value;
    else changed = true;
  }
  if (!changed) return;
  selections = next;
  notify();
}

export function resetScheduleSelections(): void {
  if (Object.keys(selections).length === 0) return;
  selections = {};
  notify();
}
