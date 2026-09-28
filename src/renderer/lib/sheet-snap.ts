export type SheetSnap = "peek" | "half" | "full";

const STORAGE_KEY = "character-sheet-snap";
const SNAPS: readonly SheetSnap[] = ["peek", "half", "full"];

export function getSheetSnap(): SheetSnap {
  const stored = localStorage.getItem(STORAGE_KEY);
  return SNAPS.find((snap) => snap === stored) ?? "half";
}

export function storeSheetSnap(snap: SheetSnap): void {
  localStorage.setItem(STORAGE_KEY, snap);
}

/** 클릭은 순환, 방향키는 양 끝에서 멈춘다. */
export function cycleSheetSnap(snap: SheetSnap): SheetSnap {
  return SNAPS[(SNAPS.indexOf(snap) + 1) % SNAPS.length];
}

export function shiftSheetSnap(snap: SheetSnap, direction: -1 | 1): SheetSnap {
  const index = SNAPS.indexOf(snap) + direction;
  return SNAPS[Math.min(SNAPS.length - 1, Math.max(0, index))];
}
