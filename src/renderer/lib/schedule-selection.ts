import type { ActionReference, PendingAction } from "../../shared/surface-state";

export interface ScheduleSelectionEntry {
  jobs: readonly number[];
  version: number;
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
  selections = { ...selections, [key]: { jobs: uniqueSorted, version: prev?.version ?? -1 } };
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
  const sameJobs = Boolean(prev)
    && prev!.jobs.length === uniqueSorted.length
    && prev!.jobs.every((idx, pos) => idx === uniqueSorted[pos]);
  if (prev && prev.version === version && sameJobs) return false;
  selections = { ...selections, [key]: { jobs: uniqueSorted, version } };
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
