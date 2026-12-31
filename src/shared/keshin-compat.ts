/**
 * Compatibility contract and normalizer for Keshin2D Unlimited (primary engine)
 * and upstream rotejin/Keshin2D (v0.1/v0.2 compatibility layer).
 *
 * All pack-relative part paths must stay inside `parts/` as `.png` files.
 */

export const KESHIN_MODEL_FILE = "model.json";
export const KESHIN_HANDS_FILE = "hands.json";
export const KESHIN_HANDS_MAX_BYTES = 1 * 1024 * 1024;
export const KESHIN_HANDS_MAX_ASSETS = 64;
export const KESHIN_MODEL_MAX_BYTES = 5 * 1024 * 1024;
export const KESHIN_MAX_LAYERS = 300;
export const KESHIN_PART_MAX_BYTES = 20 * 1024 * 1024;
export const KESHIN_TOTAL_PARTS_MAX_BYTES = 100 * 1024 * 1024;
export const KESHIN_MAX_LAYER_DIMENSION = 8192;
export const KESHIN_MAX_CANVAS_DIMENSION = 16384;
export const KESHIN_MAX_COORD_ABS = 65536;
export const KESHIN_MAX_TOTAL_PIXELS = 400_000_000;
export const KESHIN_MIN_PHYSICS_CELL = 8;
export const KESHIN_MAX_PHYSICS_CELL = 512;
/** WebGL2 `gl.UNSIGNED_SHORT` reserves `0xFFFF` for primitive restart, capping vertex count at 65,535. */
export const KESHIN_MAX_MESH_VERTICES = 65535;

const PHYSICS_DEFAULT_CELLS: Record<string, number> = {
  arm: 28,
  cloth: 24,
  jelly: 40,
  pendulum: 14,
  rigid: 40,
  skirt: 28,
  sprout: 14,
  tail: 20,
};
const IRIS_LAYER_RE = /瞳ベース|瞳孔|^ハイライト|ハート|しいたけ|ぐるぐる|闇/;
const IRIS_DIFF_RE = /ハート|しいたけ|ぐるぐる|闇/;
const UPSTREAM_IRIS_LAYER_RE = /瞳ベース|瞳孔|^ハイライト|ハート|しいたけ|ぐるぐる|うるうる|怒り瞳|闇|^瞳3D/;
const UPSTREAM_IRIS_DIFF_RE = /ハート|しいたけ|ぐるぐる|うるうる|怒り瞳|闇|^瞳3D/;
const UPSTREAM_RIBBON_RE = /^リボン[12]/;
const UPSTREAM_TEAR_DROP_RE = /^涙玉/;
const UPSTREAM_TEAR_STREAM_RE = /^涙流/;
const UPSTREAM_FACE_MOUTH_RE = /^顔口_/;
const UPSTREAM_PHYSICS_DEFAULT_CELLS: Record<string, number> = {
  cloth: 24,
  pendulum: 14,
  sprout: 14,
};

const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const UNSAFE_PHYSICS_LABEL_RE = /[<>"'&`\x00-\x1f]/;
const PHYSICS_NUMERIC_FIELDS = [
  "gain",
  "k",
  "c",
  "len",
  "anchorY",
  "lenPx",
  "ug",
  "k2",
  "c2",
  "grav",
  "tip",
  "squash",
  "pulse",
] as const;

export interface KeshinLayerRef {
  src: string;
  w?: number;
  h?: number;
  cell?: number;
}

/** Matches Keshin2D `gridMesh(L, cell)` vertex count calculation in `gl.js`. */
export function keshinGridMeshVertexCount(width: number, height: number, cell: number): number {
  const nx = Math.max(2, Math.ceil(width / cell));
  const ny = Math.max(2, Math.ceil(height / cell));
  return (nx + 1) * (ny + 1);
}

export type KeshinDialect = "unlimited" | "upstream";
export type KeshinRuntime = "unlimited" | "upstream";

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
  runtime: KeshinRuntime;
  hasHandsField: boolean;
  twinModelName?: string;
  layerCount: number;
  partPaths: string[];
  layerRefs: KeshinLayerRef[];
  compatNotes: string[];
}

export interface KeshinHandsInspection {
  assetPaths: string[];
  armSides: ("L" | "R")[];
}

export interface KeshinNormalizeOptions {
  runtime?: KeshinRuntime;
  handsEnabled?: boolean;
  twinEnabled?: boolean;
  stripRecursive?: boolean;
}

export interface KeshinStateDirective {
  expressions: string[];
  speaking: boolean;
  fpsMode: "idle" | "active";
  ambient?: KeshinAmbientMotion;
  hands?: string[];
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
  greeting: { expressions: ["笑顔", "にこ", "通常"], speaking: false, fpsMode: "active", hands: ["wave", "both"] },
  thinking: { expressions: ["ジト目", "困り", "通常"], speaking: false, fpsMode: "active", ambient: "thinking" },
  working: { expressions: ["にやり", "ジト目", "通常"], speaking: false, fpsMode: "active", ambient: "working" },
  speaking: { expressions: ["にこ", "通常"], speaking: true, fpsMode: "active", ambient: "speaking" },
  "awaiting-action": { expressions: ["びっくり", "ぽかん", "通常"], speaking: false, fpsMode: "active", ambient: "alert", hands: ["hai"] },
  done: { expressions: ["キラキラ", "わーい", "笑顔", "にこ", "通常"], speaking: false, fpsMode: "active", ambient: "celebrating", hands: ["pata", "peace2", "peace", "wave"] },
  celebrating: { expressions: ["キラキラ", "わーい", "笑顔", "にこ", "通常"], speaking: false, fpsMode: "active", ambient: "celebrating", hands: ["pata", "peace2", "peace", "wave"] },
  ok: { expressions: ["ウインク", "にこ", "通常"], speaking: false, fpsMode: "active", hands: ["peace", "thumb"] },
  error: { expressions: ["青ざめ", "困り", "通常"], speaking: false, fpsMode: "active", ambient: "gloom", hands: ["yare"] },
  "connection-error": { expressions: ["青ざめ", "困り", "通常"], speaking: false, fpsMode: "active", ambient: "gloom", hands: ["yare"] },
  "tool-error": { expressions: ["困り", "怒り", "通常"], speaking: false, fpsMode: "active", ambient: "gloom", hands: ["yare"] },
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

function encodeKeshinPartUrlPath(src: string): string {
  return src.split("/").map(encodeURIComponent).join("/");
}

function validateTwinModelName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  if (!name || name === "." || name === ".." || name.startsWith("builtin:") || /[/\\:]/.test(name)) {
    return undefined;
  }
  return name;
}

function assertNoForbiddenKeys(obj: Record<string, unknown>, label: string): void {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      throw new Error(`${label} contains forbidden key: ${key}`);
    }
  }
}

function assertFinitePair(value: unknown, label: string, min?: number, max?: number): void {
  if (
    !Array.isArray(value)
    || value.length !== 2
    || !value.every((n) => (
      typeof n === "number"
      && Number.isFinite(n)
      && (min === undefined || n >= min)
      && (max === undefined || n <= max)
    ))
  ) {
    throw new Error(`${label} must be a pair of finite numbers within bounds.`);
  }
}

function validateExprDictionary(dict: unknown, fieldName: string): void {
  if (dict === undefined) return;
  if (!isPlainObject(dict)) {
    throw new Error(`model.json의 ${fieldName} 형식이 올바르지 않아요.`);
  }
  for (const key of Object.keys(dict)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      throw new Error(`model.json의 ${fieldName}에 허용되지 않는 키(${key})가 있어요.`);
    }
  }
}

function validatePhysicsField(physics: unknown): void {
  if (physics === undefined) return;
  if (!Array.isArray(physics)) {
    throw new Error("model.json의 physics는 배열이어야 해요.");
  }
  for (const entry of physics) {
    if (!isPlainObject(entry)) {
      throw new Error("model.json의 physics 항목이 JSON 객체가 아니에요.");
    }
    for (const labelKey of ["id", "label"] as const) {
      const value = entry[labelKey];
      if (value === undefined) continue;
      if (typeof value !== "string" || value.length > 120 || UNSAFE_PHYSICS_LABEL_RE.test(value)) {
        throw new Error(`model.json의 physics.${labelKey} 값이 올바르지 않아요.`);
      }
    }
    if (entry.cell !== undefined) {
      if (
        typeof entry.cell !== "number"
        || !Number.isFinite(entry.cell)
        || entry.cell < KESHIN_MIN_PHYSICS_CELL
        || entry.cell > KESHIN_MAX_PHYSICS_CELL
      ) {
        throw new Error(`model.json의 physics.cell 값은 ${KESHIN_MIN_PHYSICS_CELL}~${KESHIN_MAX_PHYSICS_CELL} 범위여야 해요.`);
      }
    }
    for (const numKey of PHYSICS_NUMERIC_FIELDS) {
      const value = entry[numKey];
      if (value === undefined) continue;
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(`model.json의 physics.${numKey} 값은 유한한 숫자여야 해요.`);
      }
    }
  }
}

function validateBodyTwistField(bodyTwist: unknown): void {
  if (bodyTwist === undefined) return;
  if (!isPlainObject(bodyTwist)) {
    throw new Error("model.json의 bodyTwist는 객체여야 해요.");
  }
  if (bodyTwist.cell !== undefined) {
    if (
      typeof bodyTwist.cell !== "number"
      || !Number.isFinite(bodyTwist.cell)
      || bodyTwist.cell < KESHIN_MIN_PHYSICS_CELL
      || bodyTwist.cell > KESHIN_MAX_PHYSICS_CELL
    ) {
      throw new Error(`model.json의 bodyTwist.cell 값은 ${KESHIN_MIN_PHYSICS_CELL}~${KESHIN_MAX_PHYSICS_CELL} 범위여야 해요.`);
    }
  }
}

function buildMeshCellLookup(raw: Record<string, unknown>, runtime: KeshinRuntime) {
  const legIkLayers = new Set<string>();
  if (isPlainObject(raw.legIK)) {
    for (const side of ["L", "R"] as const) {
      const group = raw.legIK[side];
      if (!isPlainObject(group)) continue;
      if (typeof group.thigh === "string") legIkLayers.add(group.thigh);
      if (typeof group.shin === "string") legIkLayers.add(group.shin);
    }
  }
  const physicsDefaults = runtime === "upstream" ? UPSTREAM_PHYSICS_DEFAULT_CELLS : PHYSICS_DEFAULT_CELLS;
  const physicsCells = new Map<string, number>();
  if (Array.isArray(raw.physics)) {
    for (const entry of raw.physics) {
      if (!isPlainObject(entry) || !Array.isArray(entry.layers)) continue;
      const typeDefault = typeof entry.type === "string" && Object.hasOwn(physicsDefaults, entry.type)
        ? physicsDefaults[entry.type]
        : runtime === "upstream"
          ? 40
          : undefined;
      const cell = typeof entry.cell === "number" && Number.isFinite(entry.cell) ? entry.cell : typeDefault;
      if (cell === undefined) continue;
      for (const layerName of entry.layers) {
        if (typeof layerName === "string") physicsCells.set(layerName, cell);
      }
    }
  }
  const eyeAttachLayers = new Set<string>();
  if (Array.isArray(raw.eyeAttach)) {
    for (const layerName of raw.eyeAttach) {
      if (typeof layerName === "string") eyeAttachLayers.add(layerName);
    }
  }
  const pinEyeLayers = new Set<string>();
  if (isPlainObject(raw.pinEyes) && Array.isArray(raw.pinEyes.items)) {
    for (const item of raw.pinEyes.items) {
      if (isPlainObject(item) && typeof item.layer === "string") pinEyeLayers.add(item.layer);
    }
  }
  const rigidPins = isPlainObject(raw.rigidPins) ? raw.rigidPins : undefined;
  const hairClumps = isPlainObject(raw.hairClumps) ? raw.hairClumps : undefined;
  const hairField = isPlainObject(raw.hairField) ? raw.hairField : undefined;
  const hairLocks = isPlainObject(raw.hairLocks) ? raw.hairLocks : undefined;
  const hairBases = isPlainObject(raw.hairBases) ? raw.hairBases : undefined;
  const diffAttach = isPlainObject(raw.diffAttach) ? raw.diffAttach : undefined;
  const bodyTwistCell = isPlainObject(raw.bodyTwist) && typeof raw.bodyTwist.cell === "number" && Number.isFinite(raw.bodyTwist.cell)
    ? raw.bodyTwist.cell
    : 60;
  const hasHeadRound = raw.headRound === true || isPlainObject(raw.headRound);
  const headRoundObj = isPlainObject(raw.headRound) ? raw.headRound : undefined;
  const headDomeName = headRoundObj && typeof headRoundObj.dome === "string" ? headRoundObj.dome : undefined;
  const headDomeLine = headRoundObj && typeof headRoundObj.line === "string" ? headRoundObj.line : undefined;
  const headDomeMix = headRoundObj && Array.isArray(headRoundObj.domeMix) && headRoundObj.domeMix.length === 2;
  const hairCell = hasHeadRound ? 20 : 40;

  if (runtime === "upstream") {
    // Mirrors vendor/keshin2d-upstream/js/avatar.js classify(L) priority order.
    return (layer: Record<string, unknown>): number | undefined => {
      const name = typeof layer.name === "string" ? layer.name : "";
      const path = typeof layer.path === "string" ? layer.path : "";
      if (name.startsWith("目キー_") || path.startsWith("頭/顔/口")) return undefined;
      const physicsCell = physicsCells.get(name);
      if (physicsCell !== undefined) return physicsCell;
      if (eyeAttachLayers.has(name)) return 20;
      if (rigidPins && Object.hasOwn(rigidPins, name) && rigidPins[name]) return 40;
      if (hairClumps && Object.hasOwn(hairClumps, name) && hairClumps[name]) return 24;
      if (hairField && hairLocks && Object.hasOwn(hairLocks, name) && hairLocks[name]) return 28;
      if (hairField && hairBases && Object.hasOwn(hairBases, name) && hairBases[name]) return 32;
      if (path === "結び髪" || path === "後ろ髪") return 40;
      if (name === "首") return 40;
      if (path.startsWith("カーディガン") || path.startsWith("上半身")) {
        if (UPSTREAM_RIBBON_RE.test(name) || name === "リボン1 影R" || name === "リボン1 影L") return 40;
        return bodyTwistCell;
      }
      if (path === "頭/耳") return 24;
      if (path === "頭/顔/輪郭/前髪影") return 40;
      if (path === "頭/顔/輪郭") return name === "輪郭線" ? 20 : 24;
      if (path === "頭/顔/鼻") return 6;
      if (name === "ほくろ") return 20;
      if (name === "頬斜線") return 24;
      if (path === "頭/顔") return 28;
      if (path.startsWith("頭/顔/瞳R") || path.startsWith("頭/顔/瞳L")) return UPSTREAM_IRIS_LAYER_RE.test(name) ? 8 : 12;
      if (path === "頭/顔/眉毛") return 14;
      if (path === "頭/前髪") return 40;
      if (path === "頭/ピン留め") return 30;
      if (path === "頭/帽子") return 40;
      if (path.startsWith("表情差分")) {
        const key = name.replace(/[RL]$/, "");
        let cell: number;
        if (UPSTREAM_IRIS_DIFF_RE.test(name)) cell = 8;
        else if (diffAttach && Object.hasOwn(diffAttach, key) && diffAttach[key] === "eye") cell = 20;
        else if (UPSTREAM_TEAR_DROP_RE.test(name)) cell = 20;
        else cell = 28;
        if (UPSTREAM_TEAR_DROP_RE.test(name)) cell = 12;
        if (UPSTREAM_TEAR_STREAM_RE.test(name)) cell = 10;
        if (UPSTREAM_FACE_MOUTH_RE.test(name)) cell = 10;
        return cell;
      }
      return undefined;
    };
  }

  // Mirrors vendor/keshin2d-unlimited/js/parts.js classify(L) priority order.
  return (layer: Record<string, unknown>): number | undefined => {
    const name = typeof layer.name === "string" ? layer.name : "";
    const path = typeof layer.path === "string" ? layer.path : "";
    if (name.startsWith("目キー_") || path.startsWith("頭/顔/口")) return undefined;
    if (legIkLayers.has(name)) return 24;
    const physicsCell = physicsCells.get(name);
    if (physicsCell !== undefined) return physicsCell;
    if (eyeAttachLayers.has(name)) return 20;
    if (pinEyeLayers.has(name)) return 4;
    if (rigidPins && Object.hasOwn(rigidPins, name) && rigidPins[name]) return 40;
    if (headDomeName && headDomeMix && name === headDomeName) {
      return hairClumps && Object.hasOwn(hairClumps, name) && hairClumps[name] ? 24 : hairCell;
    }
    if (hairClumps && Object.hasOwn(hairClumps, name) && hairClumps[name]) return 24;
    if (headDomeName && name === headDomeName) return 80;
    if (headDomeLine && name === headDomeLine) return hairCell;
    if (path === "結び髪" || path === "後ろ髪" || path === "頭/前髪" || path === "頭/帽子") return hairCell;
    if (name === "首") return 40;
    if (path.startsWith("カーディガン") || path.startsWith("上半身")) return 60;
    if (path === "頭/耳") return 24;
    if (path === "頭/顔/輪郭/前髪影") return name.startsWith("前髪影_") ? 24 : 40;
    if (path === "頭/顔/輪郭") return name === "輪郭線" ? 20 : 24;
    if (path === "頭/顔/鼻") return 6;
    if (name === "ほくろ") return 20;
    if (name === "頬斜線") return 24;
    if (path === "頭/顔") return 28;
    if (path.startsWith("頭/顔/瞳R") || path.startsWith("頭/顔/瞳L")) return IRIS_LAYER_RE.test(name) ? 8 : 12;
    if (path === "頭/顔/眉毛") return 14;
    if (path === "頭/ピン留め") return 30;
    if (path.startsWith("表情差分")) {
      const key = name.replace(/[RL]$/, "");
      if (IRIS_DIFF_RE.test(name)) return 8;
      if (diffAttach && Object.hasOwn(diffAttach, key) && diffAttach[key] === "eye") return 20;
      return 28;
    }
    return undefined;
  };
}

/** Validates a raw Keshin2D model.json and detects its dialect and compatibility notes. */
export function inspectKeshinModel(
  raw: unknown,
  options?: { forceRuntime?: KeshinRuntime },
): KeshinModelInspection {
  if (!isPlainObject(raw)) {
    throw new Error("model.json이 JSON 객체가 아니에요.");
  }
  if (raw.size !== undefined) {
    if (
      !Array.isArray(raw.size)
      || raw.size.length !== 2
      || !raw.size.every((dim) => typeof dim === "number" && Number.isFinite(dim) && dim >= 1 && dim <= KESHIN_MAX_CANVAS_DIMENSION)
    ) {
      throw new Error(`model.json의 size는 1~${KESHIN_MAX_CANVAS_DIMENSION} 범위의 숫자 2개여야 해요.`);
    }
  }
  if (!Array.isArray(raw.layers) || raw.layers.length === 0 || raw.layers.length > KESHIN_MAX_LAYERS) {
    throw new Error(`model.json의 layers는 1~${KESHIN_MAX_LAYERS}개여야 해요.`);
  }
  validateExprDictionary(raw.expr, "expr");
  validateExprDictionary(raw.faceExprs, "faceExprs");
  validatePhysicsField(raw.physics);
  validateBodyTwistField(raw.bodyTwist);
  const isUnlimited = raw.format === 2 || UNLIMITED_KEYS.some((key) => raw[key] !== undefined);
  const dialect: KeshinDialect = isUnlimited ? "unlimited" : "upstream";
  const hasHandsField = raw.hands !== undefined && raw.hands !== false && raw.hands !== null;
  const hasTwinField = raw.twin !== undefined && raw.twin !== false && raw.twin !== null;
  const twinModelName = isPlainObject(raw.twin) ? validateTwinModelName(raw.twin.model) : undefined;
  const runtime: KeshinRuntime = options?.forceRuntime
    ?? (dialect === "upstream" && (hasHandsField || hasTwinField) ? "upstream" : "unlimited");
  const resolveCell = buildMeshCellLookup(raw, runtime);
  const partPaths: string[] = [];
  const layerRefs: KeshinLayerRef[] = [];
  const seen = new Set<string>();
  for (const layer of raw.layers) {
    if (!isPlainObject(layer) || !validateKeshinPartPath(layer.src)) {
      throw new Error("model.json의 레이어 src 경로가 올바르지 않아요.");
    }
    let w: number | undefined;
    let h: number | undefined;
    for (const dimKey of ["w", "h"] as const) {
      const value = layer[dimKey];
      if (value === undefined) continue;
      if (
        typeof value !== "number"
        || !Number.isInteger(value)
        || value < 1
        || value > KESHIN_MAX_LAYER_DIMENSION
      ) {
        throw new Error(`model.json의 레이어 ${dimKey} 값은 1~${KESHIN_MAX_LAYER_DIMENSION} 정수여야 해요.`);
      }
      if (dimKey === "w") w = value;
      else h = value;
    }
    for (const coordKey of ["x", "y"] as const) {
      const value = layer[coordKey];
      if (value === undefined) continue;
      if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > KESHIN_MAX_COORD_ABS) {
        throw new Error(`model.json의 레이어 ${coordKey} 좌표가 허용 범위를 넘었어요.`);
      }
    }
    const cell = resolveCell(layer);
    if (w !== undefined && h !== undefined && cell !== undefined && keshinGridMeshVertexCount(w, h, cell) > KESHIN_MAX_MESH_VERTICES) {
      throw new Error(`Keshin2D 메시 정점 수가 16비트 인덱스 한도(${KESHIN_MAX_MESH_VERTICES})를 넘어요: ${layer.src}`);
    }
    layerRefs.push({
      src: layer.src,
      ...(w !== undefined ? { w } : {}),
      ...(h !== undefined ? { h } : {}),
      ...(cell !== undefined ? { cell } : {}),
    });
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

  const compatNotes: string[] = [];
  if (runtime === "unlimited") {
    if (hasHandsField) {
      compatNotes.push("본가 전용 손 제스처(hands)는 아직 지원하지 않아 기본 동작으로 표시돼요.");
    }
    if (hasTwinField) {
      compatNotes.push("본가 전용 치비 변신(twin)은 아직 지원하지 않아 기본 모델로 표시돼요.");
    }
    if (isPlainObject(raw.faceExprs)) {
      compatNotes.push("본가 표정 정의(faceExprs)를 Unlimited expr 형식으로 변환해 적용해요.");
    }
  } else if (hasTwinField && !twinModelName) {
    compatNotes.push("본가 치비 변신(twin.model) 형식이 올바르지 않아 기본 모델로 표시돼요.");
  }

  return {
    dialect,
    runtime,
    hasHandsField,
    ...(twinModelName ? { twinModelName } : {}),
    layerCount: raw.layers.length,
    partPaths,
    layerRefs,
    compatNotes,
  };
}

/** Validates an upstream Keshin2D `hands.json` configuration and returns unique `.png` asset paths. */
export function inspectKeshinHandsConfig(raw: unknown): KeshinHandsInspection {
  if (!isPlainObject(raw)) {
    throw new Error("hands.json must be a JSON object.");
  }
  assertNoForbiddenKeys(raw, "hands.json");
  if (raw.place !== undefined) {
    if (!isPlainObject(raw.place)) throw new Error("hands.json place must be a JSON object.");
    assertNoForbiddenKeys(raw.place, "hands.json.place");
  }
  if (!isPlainObject(raw.arms)) {
    throw new Error("hands.json arms must be a JSON object.");
  }
  assertNoForbiddenKeys(raw.arms, "hands.json.arms");

  const assetPaths: string[] = [];
  const seen = new Set<string>();
  const recordAsset = (src: unknown, label: string): void => {
    if (!validateKeshinPartPath(src)) {
      throw new Error(`Invalid hands.json asset path at ${label}.`);
    }
    if (!seen.has(src)) {
      seen.add(src);
      assetPaths.push(src);
      if (assetPaths.length > KESHIN_HANDS_MAX_ASSETS) {
        throw new Error(`hands.json exceeds maximum asset count (${KESHIN_HANDS_MAX_ASSETS}).`);
      }
    }
  };

  const armSides: ("L" | "R")[] = [];
  for (const side of ["L", "R"] as const) {
    if (!Object.hasOwn(raw.arms, side) || raw.arms[side] === undefined) continue;
    const arm = raw.arms[side];
    if (!isPlainObject(arm)) throw new Error(`hands.json.arms.${side} must be a JSON object.`);
    assertNoForbiddenKeys(arm, `hands.json.arms.${side}`);
    assertFinitePair(arm.size, `hands.json.arms.${side}.size`, 1, KESHIN_MAX_LAYER_DIMENSION);
    assertFinitePair(arm.elbow, `hands.json.arms.${side}.elbow`, -KESHIN_MAX_COORD_ABS, KESHIN_MAX_COORD_ABS);
    assertFinitePair(arm.wrist, `hands.json.arms.${side}.wrist`, -KESHIN_MAX_COORD_ABS, KESHIN_MAX_COORD_ABS);

    if (!isPlainObject(arm.img)) {
      throw new Error(`hands.json.arms.${side}.img must be a JSON object.`);
    }
    assertNoForbiddenKeys(arm.img, `hands.json.arms.${side}.img`);
    recordAsset(arm.img.back, `arms.${side}.img.back`);
    recordAsset(arm.img.front, `arms.${side}.img.front`);
    if (arm.img.hand !== undefined) {
      recordAsset(arm.img.hand, `arms.${side}.img.hand`);
    }

    if (arm.hands !== undefined) {
      if (!isPlainObject(arm.hands)) {
        throw new Error(`hands.json.arms.${side}.hands must be a JSON object.`);
      }
      assertNoForbiddenKeys(arm.hands, `hands.json.arms.${side}.hands`);
      for (const [key, value] of Object.entries(arm.hands)) {
        recordAsset(value, `arms.${side}.hands.${key}`);
      }
    } else if (arm.img.hand === undefined) {
      throw new Error(`hands.json.arms.${side} requires img.hand or hands map.`);
    }

    if (arm.dims !== undefined) {
      if (!isPlainObject(arm.dims)) {
        throw new Error(`hands.json.arms.${side}.dims must be a JSON object.`);
      }
      assertNoForbiddenKeys(arm.dims, `hands.json.arms.${side}.dims`);
      for (const [key, dimEntry] of Object.entries(arm.dims)) {
        if (!isPlainObject(dimEntry)) continue;
        assertNoForbiddenKeys(dimEntry, `hands.json.arms.${side}.dims.${key}`);
        if (dimEntry.size !== undefined) {
          assertFinitePair(dimEntry.size, `arms.${side}.dims.${key}.size`, 1, KESHIN_MAX_LAYER_DIMENSION);
        }
        if (dimEntry.wrist !== undefined) {
          assertFinitePair(dimEntry.wrist, `arms.${side}.dims.${key}.wrist`, -KESHIN_MAX_COORD_ABS, KESHIN_MAX_COORD_ABS);
        }
      }
    }

    if (arm.long !== undefined) {
      if (!isPlainObject(arm.long)) {
        throw new Error(`hands.json.arms.${side}.long must be a JSON object.`);
      }
      assertNoForbiddenKeys(arm.long, `hands.json.arms.${side}.long`);
      assertFinitePair(arm.long.size, `hands.json.arms.${side}.long.size`, 1, KESHIN_MAX_LAYER_DIMENSION);
      assertFinitePair(arm.long.elbow, `hands.json.arms.${side}.long.elbow`, -KESHIN_MAX_COORD_ABS, KESHIN_MAX_COORD_ABS);
      if (!isPlainObject(arm.long.img)) {
        throw new Error(`hands.json.arms.${side}.long.img must be a JSON object.`);
      }
      assertNoForbiddenKeys(arm.long.img, `hands.json.arms.${side}.long.img`);
      recordAsset(arm.long.img.back, `arms.${side}.long.img.back`);
      recordAsset(arm.long.img.front, `arms.${side}.long.img.front`);
    }

    armSides.push(side);
  }

  if (armSides.length === 0) {
    throw new Error("hands.json must define at least one arm (L or R).");
  }
  return { assetPaths, armSides };
}

function encodeAssetMap(map: Record<string, unknown>): Record<string, unknown> {
  const out = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of Object.entries(map)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
    out[key] = typeof value === "string" ? encodeKeshinPartUrlPath(value) : value;
  }
  return out;
}

/** Returns a shallow normalized clone of `hands.json` with URL-encoded asset paths and stripped forbidden keys. */
export function normalizeKeshinHandsConfig(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
    out[key] = value;
  }
  if (isPlainObject(raw.arms)) {
    const armsOut = Object.create(null) as Record<string, unknown>;
    for (const side of ["L", "R"] as const) {
      if (!Object.hasOwn(raw.arms, side) || !isPlainObject(raw.arms[side])) continue;
      const arm = raw.arms[side] as Record<string, unknown>;
      const armOut: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(arm)) {
        if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
        armOut[key] = value;
      }
      if (isPlainObject(arm.img)) {
        armOut.img = encodeAssetMap(arm.img);
      }
      if (isPlainObject(arm.hands)) {
        armOut.hands = encodeAssetMap(arm.hands);
      }
      if (isPlainObject(arm.long)) {
        const longOut: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(arm.long)) {
          if (FORBIDDEN_OBJECT_KEYS.has(key)) continue;
          longOut[key] = value;
        }
        if (isPlainObject(arm.long.img)) {
          longOut.img = encodeAssetMap(arm.long.img);
        }
        armOut.long = longOut;
      }
      armsOut[side] = armOut;
    }
    out.arms = armsOut;
  }
  return out;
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
    const mapped = Object.hasOwn(MOUTH_NAME_MAP, entry.mouth)
      ? MOUTH_NAME_MAP[entry.mouth]
      : undefined;
    converted.mouth = mapped ? { ...mapped } : { a: 1 };
  }
  if (Array.isArray(entry.diffs)) {
    const diffs = entry.diffs.filter((item): item is string => typeof item === "string" && item.length > 0);
    if (diffs.length > 0) converted.diffs = diffs;
  }
  return converted;
}

/**
 * Produces a shallow normalized copy of a Keshin2D model.json so packs run cleanly
 * on either Keshin2D-Unlimited (default) or the vendored upstream rotejin/Keshin2D runtime.
 */
export function normalizeKeshinModel(
  raw: Record<string, unknown>,
  options?: KeshinNormalizeOptions,
): Record<string, unknown> {
  const runtime = options?.runtime ?? "unlimited";
  const normalized: Record<string, unknown> = { ...raw };
  if (Array.isArray(raw.layers)) {
    normalized.layers = raw.layers.map((layer) => (
      isPlainObject(layer) && typeof layer.src === "string"
        ? { ...layer, src: encodeKeshinPartUrlPath(layer.src) }
        : layer
    ));
  }
  if (runtime === "upstream") {
    if (isPlainObject(raw.expr)) {
      const cleanExpr = Object.create(null) as Record<string, unknown>;
      for (const [name, entry] of Object.entries(raw.expr)) {
        if (!name.trim() || FORBIDDEN_OBJECT_KEYS.has(name)) continue;
        cleanExpr[name] = entry;
      }
      normalized.expr = cleanExpr;
    }
    if (options?.stripRecursive === true) {
      delete normalized.twin;
      delete normalized.hands;
    } else {
      if (options?.handsEnabled === false) {
        normalized.hands = false;
      }
      if (options?.twinEnabled === true && isPlainObject(raw.twin)) {
        normalized.twin = { ...raw.twin, model: "twin" };
      } else if (options?.twinEnabled === false) {
        delete normalized.twin;
      }
    }
    return normalized;
  }
  if (isPlainObject(raw.faceExprs)) {
    const mergedExpr = Object.create(null) as Record<string, unknown>;
    for (const [name, entry] of Object.entries(raw.faceExprs)) {
      if (!name.trim() || FORBIDDEN_OBJECT_KEYS.has(name) || !isPlainObject(entry)) continue;
      mergedExpr[name] = convertFaceExprEntry(entry);
    }
    if (isPlainObject(raw.expr)) {
      for (const [name, entry] of Object.entries(raw.expr)) {
        if (!name.trim() || FORBIDDEN_OBJECT_KEYS.has(name)) continue;
        mergedExpr[name] = entry;
      }
    }
    normalized.expr = mergedExpr;
  } else if (isPlainObject(raw.expr)) {
    const cleanExpr = Object.create(null) as Record<string, unknown>;
    for (const [name, entry] of Object.entries(raw.expr)) {
      if (!name.trim() || FORBIDDEN_OBJECT_KEYS.has(name)) continue;
      cleanExpr[name] = entry;
    }
    normalized.expr = cleanExpr;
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
export function keshinHostUrl(pack: string, options?: { chibi?: boolean }): string {
  const chibiQuery = options?.chibi === true ? "&chibi=1" : "";
  return `avatar://keshin/run/${encodeURIComponent(pack)}/host.html?model=m&ui=0&bg=transparent&mode=mouse${chibiQuery}`;
}
