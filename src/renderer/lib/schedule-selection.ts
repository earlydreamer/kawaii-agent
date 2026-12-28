import type { ActionReference, PendingAction } from "../../shared/surface-state";

type Snapshot = Readonly<Record<string, readonly number[]>>;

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

export function readScheduleSelection(
  action: Pick<ActionReference, "sessionId" | "actionId"> & Pick<PendingAction, "jobs">,
  snapshot: Snapshot = selections,
): number[] {
  const all = (action.jobs ?? []).map((job) => job.index);
  const kept = snapshot[keyOf(action)];
  return kept ? all.filter((index) => kept.includes(index)) : all;
}

export function setScheduleSelection(
  action: Pick<ActionReference, "sessionId" | "actionId">,
  next: readonly number[],
): void {
  const uniqueSorted = [...new Set(next)].sort((a, b) => a - b);
  selections = { ...selections, [keyOf(action)]: uniqueSorted };
  notify();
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
  const next: Record<string, readonly number[]> = {};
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
