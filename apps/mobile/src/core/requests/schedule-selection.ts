import type { ApprovalJob } from './approval-target';

type Snapshot = Readonly<Record<string, readonly number[]>>;

let selections: Snapshot = {};
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribeMobileScheduleSelections(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getMobileScheduleSelectionsSnapshot(): Snapshot {
  return selections;
}

export function readMobileScheduleSelection(
  wireId: string,
  jobs: readonly ApprovalJob[] | undefined,
  snapshot: Snapshot = selections,
): number[] {
  const all = (jobs ?? []).map((job) => job.index);
  const kept = snapshot[wireId];
  return kept ? all.filter((index) => kept.includes(index)) : all;
}

export function toggleMobileScheduleJob(
  wireId: string,
  jobs: readonly ApprovalJob[],
  index: number,
): void {
  const current = readMobileScheduleSelection(wireId, jobs);
  const next = current.includes(index)
    ? current.filter((item) => item !== index)
    : jobs.map((job) => job.index).filter((item) => item === index || current.includes(item));
  selections = { ...selections, [wireId]: next };
  notify();
}

export function clearMobileScheduleSelection(wireId: string): void {
  if (!(wireId in selections)) return;
  const { [wireId]: _removed, ...rest } = selections;
  selections = rest;
  notify();
}

export function resetMobileScheduleSelections(): void {
  if (Object.keys(selections).length === 0) return;
  selections = {};
  notify();
}
