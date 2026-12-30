/**
 * Compatibility contract and normalizer for Keshin2D Unlimited (primary engine)
 * and upstream rotejin/Keshin2D (v0.1/v0.2 compatibility layer).
 *
 * All pack-relative part paths must stay inside `parts/` as `.png` files.
 */

export const KESHIN_MODEL_FILE = "model.json";
export const KESHIN_MODEL_MAX_BYTES = 5 * 1024 * 1024;
export const KESHIN_MAX_LAYERS = 300;
export const KESHIN_PART_MAX_BYTES = 20 * 1024 * 1024;
export const KESHIN_TOTAL_PARTS_MAX_BYTES = 100 * 1024 * 1024;

export type KeshinDialect = "unlimited" | "upstream";

export type KeshinAmbientMotion =
  | "thinking"
  | "working"
  | "speaking"
  | "celebrating"
  | "dragging"
  | "typing"
  | "alert"
  | "sleepy"
  | "gloom";

export interface KeshinModelInspection {
  dialect: KeshinDialect;
  layerCount: number;
  partPaths: string[];
  compatNotes: string[];
}

export interface KeshinStateDirective {
  expressions: string[];
  speaking: boolean;
  fpsMode: "idle" | "active";
  ambient?: KeshinAmbientMotion;
}

const UNLIMITED_KEYS = [
  "bodyPivot",
  "bodyTurn3d",
  "bodyY",
  "legIK",
  "legCurve",
  "headRound",
  "headSpring",
  "hipLean",
  "hipStatic",
  "motionScale",
  "pinEyes",
  "puruCamSync",
  "expr",
  "exprAlt",
  "exprHide",
] as const;

const REQUIRED_CURVES = ["face", "mouth", "eyeR", "eyeL"] as const;

const EXPR_NUMERIC_KEYS = [
  "eyeMul",
  "eyeMulR",
  "eyeMulL",
  "eyeSmile",
  "eyeTilt",
  "eyeJito",
  "eyeShut",
  "browY",
  "browAngle",
  "browShow",
  "browForm",
  "browPinch",
  "cheek",
  "mouthWidth",
] as const;

const MOUTH_NAME_MAP: Record<string, Record<string, number>> = {
  仰天: { round: 1 },
  激怒: { he: 1 },
  激怒_怒鳴る: { he: 1 },
  大泣き: { wavy: 1 },
  笑顔: { laugh: 1 },
  笑い: { laugh: 1 },
  にこ: { closed: 1 },
  閉じ: { closed: 1 },
};

const STATE_DIRECTIVES: Record<string, KeshinStateDirective> = {
  idle: { expressions: ["通常"], speaking: false, fpsMode: "idle" },
  typing: { expressions: ["にこ", "通常"], speaking: false, fpsMode: "active", ambient: "typing" },
  dragging: { expressions: ["びっくり", "ぽかん", "にこ", "通常"], speaking: false, fpsMode: "active", ambient: "dragging" },
  greeting: { expressions: ["笑顔", "にこ", "通常"], speaking: false, fpsMode: "active" },
  thinking: { expressions: ["ジト目", "困り", "通常"], speaking: false, fpsMode: "active", ambient: "thinking" },
  working: { expressions: ["にやり", "ジト目", "通常"], speaking: false, fpsMode: "active", ambient: "working" },
  speaking: { expressions: ["にこ", "通常"], speaking: true, fpsMode: "active", ambient: "speaking" },
  "awaiting-action": { expressions: ["びっくり", "ぽかん", "通常"], speaking: false, fpsMode: "active", ambient: "alert" },
  done: { expressions: ["キラキラ", "わーい", "笑顔", "にこ", "通常"], speaking: false, fpsMode: "active", ambient: "celebrating" },
  celebrating: { expressions: ["キラキラ", "わーい", "笑顔", "にこ", "通常"], speaking: false, fpsMode: "active", ambient: "celebrating" },
  ok: { expressions: ["ウインク", "にこ", "通常"], speaking: false, fpsMode: "active" },
  error: { expressions: ["青ざめ", "困り", "通常"], speaking: false, fpsMode: "active", ambient: "gloom" },
  "connection-error": { expressions: ["青ざめ", "困り", "通常"], speaking: false, fpsMode: "active", ambient: "gloom" },
  "tool-error": { expressions: ["困り", "怒り", "通常"], speaking: false, fpsMode: "active", ambient: "gloom" },
  sleepy: { expressions: ["閉じ目", "通常"], speaking: false, fpsMode: "idle", ambient: "sleepy" },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `layers[i].src` relative path validation: `.png` only, no traversal or URL schemes. */
export function validateKeshinPartPath(src: unknown): src is string {
  if (typeof src !== "string") return false;
  const trimmed = src.trim();
  if (!trimmed || trimmed !== src) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || trimmed.includes("\\")) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return false;
  const segments = trimmed.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return false;
  return segments[segments.length - 1].toLowerCase().endsWith(".png");
}

/** Validates a raw Keshin2D model.json and detects its dialect and compatibility notes. */
export function inspectKeshinModel(raw: unknown): KeshinModelInspection {
  if (!isPlainObject(raw)) {
    throw new Error("model.json이 JSON 객체가 아니에요.");
  }
  if (!Array.isArray(raw.layers) || raw.layers.length === 0 || raw.layers.length > KESHIN_MAX_LAYERS) {
    throw new Error(`model.json의 layers는 1~${KESHIN_MAX_LAYERS}개여야 해요.`);
  }
  const partPaths: string[] = [];
  const seen = new Set<string>();
  for (const layer of raw.layers) {
    if (!isPlainObject(layer) || !validateKeshinPartPath(layer.src)) {
      throw new Error("model.json의 레이어 src 경로가 올바르지 않아요.");
    }
    if (!seen.has(layer.src)) {
      seen.add(layer.src);
      partPaths.push(layer.src);
    }
  }
  if (!isPlainObject(raw.curves)) {
    throw new Error("model.json에 curves 정보가 없어요.");
  }
  for (const key of REQUIRED_CURVES) {
    if (!isPlainObject(raw.curves[key])) {
      throw new Error(`model.json에 필수 곡선(curves.${key})이 없어요.`);
    }
  }
  if (!isPlainObject(raw.keyEye) || !isPlainObject(raw.keyMouth)) {
    throw new Error("이 Keshin2D 모델에는 keyEye·keyMouth가 없어 표시할 수 없어요.");
  }

  const isUnlimited = raw.format === 2 || UNLIMITED_KEYS.some((key) => raw[key] !== undefined);
  const dialect: KeshinDialect = isUnlimited ? "unlimited" : "upstream";
  const compatNotes: string[] = [];
  if (raw.hands !== undefined) {
    compatNotes.push("본가 전용 손 제스처(hands)는 아직 지원하지 않아 기본 동작으로 표시돼요.");
  }
  if (raw.twin !== undefined) {
    compatNotes.push("본가 전용 치비 변신(twin)은 아직 지원하지 않아 기본 모델로 표시돼요.");
  }
  if (isPlainObject(raw.faceExprs)) {
    compatNotes.push("본가 표정 정의(faceExprs)를 Unlimited expr 형식으로 변환해 적용해요.");
  }

  return {
    dialect,
    layerCount: raw.layers.length,
    partPaths,
    compatNotes,
  };
}

function convertFaceExprEntry(entry: Record<string, unknown>): Record<string, unknown> {
  const converted: Record<string, unknown> = {};
  for (const key of EXPR_NUMERIC_KEYS) {
    const value = entry[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      converted[key] = value;
    }
  }
  if (typeof entry.irisK === "number" && Number.isFinite(entry.irisK)) {
    converted.irisSize = entry.irisK;
  }
  if (typeof entry.mouth === "string" && entry.mouth.trim()) {
    const mapped = MOUTH_NAME_MAP[entry.mouth];
    converted.mouth = mapped ? { ...mapped } : { a: 1 };
  }
  if (Array.isArray(entry.diffs)) {
    const diffs = entry.diffs.filter((item): item is string => typeof item === "string" && item.length > 0);
    if (diffs.length > 0) converted.diffs = diffs;
  }
  return converted;
}

/**
 * Produces a shallow normalized copy of a Keshin2D model.json so upstream
 * rotejin/Keshin2D packs can run cleanly on the Keshin2D-Unlimited engine.
 */
export function normalizeKeshinModel(raw: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...raw };
  if (isPlainObject(raw.faceExprs)) {
    const mergedExpr: Record<string, unknown> = {};
    for (const [name, entry] of Object.entries(raw.faceExprs)) {
      if (!name.trim() || !isPlainObject(entry)) continue;
      mergedExpr[name] = convertFaceExprEntry(entry);
    }
    if (isPlainObject(raw.expr)) {
      Object.assign(mergedExpr, raw.expr);
    }
    normalized.expr = mergedExpr;
  }
  return normalized;
}

/** Maps a Hermes/character state key to Keshin2D expressions, lip-sync flag, and FPS mode. */
export function mapCharacterStateToKeshin(state: string): KeshinStateDirective {
  return STATE_DIRECTIVES[state] ?? { expressions: ["通常"], speaking: false, fpsMode: "idle" };
}

/**
 * Builds the isolated iframe URL for a Keshin2D pack.
 * `?model=m` avoids Keshin2D's ASCII-only regex stripping non-ASCII/space pack names.
 */
export function keshinHostUrl(pack: string): string {
  return `avatar://keshin/run/${encodeURIComponent(pack)}/host.html?model=m&ui=0&bg=transparent&mode=mouse`;
}
