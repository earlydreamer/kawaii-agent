/**
 * in-process 레이어 rig 계약의 아바타 팩 매니페스트.
 * 팩은 `<userData>/avatars/<폴더>/avatar.json` + PNG 레이어로 구성되고,
 * 모든 경로는 팩 디렉터리 상대만 허용한다 — 절대경로·`..`·URL 스킴은 거부.
 */

export const AVATAR_MANIFEST_FILE = "avatar.json";
export const AVATAR_LAYER_MAX_BYTES = 20 * 1024 * 1024;
export const AVATAR_STATE_MAX_LAYERS = 40;
export const AVATAR_WRAP_MAX_LAYERS = 10;
export const AVATAR_NAME_MAX_CHARS = 120;
export const BUILTIN_KESHIN_AVATAR_PACK = "builtin:charlotte-chibi";
export const BUILTIN_CLASSIC_2D_AVATAR_PACK = "builtin:classic-2d";

/**
 * Resolves `settings.avatarPack` to the effective pack identifier passed to `<Avatar>`.
 * - `undefined` (default): built-in Keshin2D Charlotte pack.
 * - `BUILTIN_CLASSIC_2D_AVATAR_PACK`: `undefined` (built-in classic 2D PNG fallback).
 * - any other value: pass through unchanged.
 */
export function resolveEffectiveAvatarPack(avatarPack?: string): string | undefined {
  if (avatarPack === BUILTIN_CLASSIC_2D_AVATAR_PACK) return undefined;
  if (avatarPack === undefined) return BUILTIN_KESHIN_AVATAR_PACK;
  return avatarPack;
}

import type { KeshinDialect, KeshinRuntime } from "./keshin-compat";

export interface LayeredAvatarPackManifest {
  version: 1;
  name: string;
  /** characterState → 아래에서 위로 쌓는 레이어 경로 목록 */
  states: Record<string, string[]>;
  /** 모든 상태 뒤에 깔리는 레이어(뒷머리 등) */
  backLayers?: string[];
  /** 모든 상태 앞에 덮는 레이어(앞머리 등) */
  frontLayers?: string[];
}

export interface KeshinAvatarPackManifest {
  version: 2;
  kind: "keshin2d";
  name: string;
  dialect: KeshinDialect;
  runtime?: KeshinRuntime;
  hasHands?: boolean;
  hasTwin?: boolean;
  layerCount: number;
  preview?: string;
  compatNotes?: string[];
}

export type AvatarPackManifest = LayeredAvatarPackManifest | KeshinAvatarPackManifest;

export function isKeshinAvatarManifest(
  manifest: AvatarPackManifest | undefined,
): manifest is KeshinAvatarPackManifest {
  return manifest !== undefined && "kind" in manifest && manifest.kind === "keshin2d";
}

export interface AvatarPackInfo {
  /** 디렉터리 이름 — 선택·프로토콜 경로의 식별자 */
  name: string;
  /** 매니페스트의 표시 이름 */
  displayName: string;
  valid: boolean;
  error?: string;
  kind?: "layered" | "keshin2d";
  dialect?: KeshinDialect;
  runtime?: KeshinRuntime;
  hasHands?: boolean;
  hasTwin?: boolean;
}

/** 팩 디렉터리 이름 — 단일 경로 세그먼트만 허용한다. Windows 드라이브 상대 경로(`:`)도 차단한다. */
export function sanitizePackName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  if (!name || name === "." || name === ".." || /[/\\:]/.test(name)) return undefined;
  return name;
}

/** 팩 상대 레이어 경로 — `/` 구분, `.png`만 허용. */
export function validateLayerPath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const path = value.trim();
  if (!path || path !== value) return false;
  if (path.startsWith("/") || path.startsWith("\\") || path.includes("\\")) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path)) return false;
  const segments = path.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return false;
  return segments[segments.length - 1].toLowerCase().endsWith(".png");
}

function validateLayerList(value: unknown, limit: number): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > limit) return undefined;
  return value.every(validateLayerPath) ? value as string[] : undefined;
}

/** 매니페스트 JSON을 검증한다. 실패 시 한국어 이유를 담은 Error를 던진다. */
export function parseAvatarPackManifest(value: unknown): LayeredAvatarPackManifest {
  if (typeof value !== "object" || value === null) throw new Error("avatar.json이 JSON 객체가 아니에요.");
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1) throw new Error("지원하는 avatar.json 버전(1)이 아니에요.");
  if (typeof raw.name !== "string" || !raw.name.trim() || raw.name.trim().length > AVATAR_NAME_MAX_CHARS) {
    throw new Error("avatar.json의 name이 비어 있거나 너무 길어요.");
  }
  if (typeof raw.states !== "object" || raw.states === null || Array.isArray(raw.states)) {
    throw new Error("avatar.json에 states 매핑이 없어요.");
  }
  const states: Record<string, string[]> = {};
  for (const [state, layers] of Object.entries(raw.states as Record<string, unknown>)) {
    if (!state.trim() || state.length > 64) throw new Error(`avatar.json 상태 이름이 올바르지 않아요: ${state}`);
    const list = validateLayerList(layers, AVATAR_STATE_MAX_LAYERS);
    if (!list) throw new Error(`avatar.json 상태 ${state}의 레이어가 없거나 경로가 올바르지 않아요.`);
    states[state] = list;
  }
  if (Object.keys(states).length === 0) throw new Error("avatar.json에 상태가 하나도 없어요.");
  const wrap = (key: "backLayers" | "frontLayers"): string[] | undefined => {
    const entry = raw[key];
    if (entry === undefined) return undefined;
    const list = validateLayerList(entry, AVATAR_WRAP_MAX_LAYERS);
    if (!list) throw new Error(`avatar.json의 ${key} 경로가 올바르지 않아요.`);
    return list;
  };
  const backLayers = wrap("backLayers");
  const frontLayers = wrap("frontLayers");
  return {
    version: 1,
    name: raw.name.trim(),
    states,
    ...(backLayers ? { backLayers } : {}),
    ...(frontLayers ? { frontLayers } : {}),
  };
}

/** 새 반응 상태 → 팩 v1의 가장 가까운 상태. 팩이 새 키를 모를 때 기존 레이어로 반응한다. */
const STATE_ALIASES: Record<string, string> = {
  "tool-error": "error",
  "connection-error": "error",
  // 팩이 done 레이어를 갖고 있으면 완료 반응에도 그 아트를 재사용한다.
  celebrating: "done",
  dragging: "awaiting-action",
  typing: "greeting",
  ok: "idle",
  greeting: "idle",
  sleepy: "idle",
};

/** 상태에 맞는 전체 레이어 순서(뒤→앞). 없는 상태는 별칭 → idle → undefined 시 내장 팩으로 폴백. */
export function resolveStateLayers(manifest: LayeredAvatarPackManifest, state: string): string[] | undefined {
  const stateLayers = manifest.states[state]
    ?? manifest.states[STATE_ALIASES[state] ?? ""]
    ?? manifest.states.idle;
  if (!stateLayers) return undefined;
  return [...manifest.backLayers ?? [], ...stateLayers, ...manifest.frontLayers ?? []];
}

/** renderer·main이 공유하는 avatar:// URL 형식 — `avatar://pack/<인코딩된 팩명>/<레이어 경로>`. */
export function avatarAssetUrl(pack: string, relPath: string): string {
  return `avatar://pack/${encodeURIComponent(pack)}/${relPath.split("/").map(encodeURIComponent).join("/")}`;
}
