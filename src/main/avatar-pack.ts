import { mkdir, open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import {
  AVATAR_LAYER_MAX_BYTES,
  AVATAR_MANIFEST_FILE,
  AVATAR_NAME_MAX_CHARS,
  BUILTIN_KESHIN_AVATAR_PACK,
  isKeshinAvatarManifest,
  parseAvatarPackManifest,
  sanitizePackName,
  validateLayerPath,
  type AvatarPackInfo,
  type AvatarPackManifest,
  type KeshinAvatarPackManifest,
} from "../shared/avatar-pack";
import {
  KESHIN_HANDS_FILE,
  KESHIN_HANDS_MAX_BYTES,
  KESHIN_MAX_LAYER_DIMENSION,
  KESHIN_MAX_MESH_VERTICES,
  KESHIN_MAX_TOTAL_PIXELS,
  KESHIN_MODEL_FILE,
  KESHIN_MODEL_MAX_BYTES,
  KESHIN_PART_MAX_BYTES,
  KESHIN_TOTAL_PARTS_MAX_BYTES,
  inspectKeshinHandsConfig,
  inspectKeshinModel,
  keshinGridMeshVertexCount,
  normalizeKeshinHandsConfig,
  normalizeKeshinModel,
  validateKeshinPartPath,
  type KeshinRuntime,
} from "../shared/keshin-compat";

const KESHIN_PREVIEW_CANDIDATES = ["preview.png", "thumb.png"] as const;
const BUILTIN_KESHIN_DIR_NAME = "charlotte-chibi";
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IHDR_TYPE = Buffer.from("IHDR", "ascii");

async function readPngDimensions(filePath: string): Promise<{ width: number; height: number } | undefined> {
  let handle;
  try {
    handle = await open(filePath, "r");
    const header = Buffer.alloc(24);
    const { bytesRead } = await handle.read(header, 0, 24, 0);
    if (bytesRead < 24) return undefined;
    if (!header.subarray(0, 8).equals(PNG_SIGNATURE)) return undefined;
    if (!header.subarray(12, 16).equals(PNG_IHDR_TYPE)) return undefined;
    const width = header.readUInt32BE(16);
    const height = header.readUInt32BE(20);
    if (width < 1 || height < 1 || width > KESHIN_MAX_LAYER_DIMENSION || height > KESHIN_MAX_LAYER_DIMENSION) {
      return undefined;
    }
    return { width, height };
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

interface PackLocation {
  baseRoot: string;
  dirName: string;
}

function isEnoent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error as { code?: unknown }).code === "ENOENT";
}

function readModelDisplayName(raw: Record<string, unknown>, fallback: string): string {
  if (typeof raw.name === "string") {
    const trimmed = raw.name.trim();
    if (trimmed && trimmed.length <= AVATAR_NAME_MAX_CHARS) return trimmed;
  }
  return fallback;
}

/**
 * `<userData>/avatars/<팩명>/` 아래의 사용자 소유 아바타 팩과 번들된 내장 팩을 읽는다.
 * `avatar.json`(v1 레이어 팩)을 우선 확인하고, 없으면 `model.json`(Keshin2D)을 확인한다.
 */
export class AvatarPackStore {
  constructor(readonly root: string, readonly builtinRoot?: string) {}

  async list(): Promise<AvatarPackInfo[]> {
    let entries;
    try {
      entries = await readdir(this.root, { withFileTypes: true });
    } catch {
      return [];
    }
    const packs: AvatarPackInfo[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !sanitizePackName(entry.name)) continue;
      try {
        const manifest = await this.manifest(entry.name);
        if (!manifest) throw new Error("avatar.json 또는 model.json이 없어요.");
        if (isKeshinAvatarManifest(manifest)) {
          packs.push({
            name: entry.name,
            displayName: manifest.name,
            valid: true,
            kind: "keshin2d",
            dialect: manifest.dialect,
            ...(manifest.runtime ? { runtime: manifest.runtime } : {}),
            ...(manifest.hasHands ? { hasHands: true } : {}),
            ...(manifest.hasTwin ? { hasTwin: true } : {}),
          });
        } else {
          packs.push({
            name: entry.name,
            displayName: manifest.name,
            valid: true,
            kind: "layered",
          });
        }
      } catch (error) {
        packs.push({
          name: entry.name,
          displayName: entry.name,
          valid: false,
          error: error instanceof Error ? error.message : "아바타 매니페스트 형식이 올바르지 않아요.",
        });
      }
    }
    return packs.sort((left, right) => left.name.localeCompare(right.name, "ko"));
  }

  async manifest(pack: string): Promise<AvatarPackManifest | undefined> {
    const location = this.resolvePackLocation(pack);
    if (!location) return undefined;

    const layeredRaw = await this.readJsonIfPresent(location, AVATAR_MANIFEST_FILE, AVATAR_LAYER_MAX_BYTES);
    if (layeredRaw !== undefined) {
      const manifest = parseAvatarPackManifest(layeredRaw);
      // 매니페스트가 참조하는 파일이 실제로 존재하는지 전수 확인한다.
      const referenced = new Set<string>();
      for (const layers of Object.values(manifest.states)) for (const rel of layers) referenced.add(rel);
      for (const rel of manifest.backLayers ?? []) referenced.add(rel);
      for (const rel of manifest.frontLayers ?? []) referenced.add(rel);
      for (const rel of referenced) {
        if (!(await this.resolveAsset(pack, rel))) throw new Error(`레이어 파일이 없거나 읽을 수 없어요: ${rel}`);
      }
      return manifest;
    }

    const keshinRaw = await this.readKeshinModelRaw(location);
    if (keshinRaw === undefined) return undefined;
    return this.buildKeshinManifest(location, keshinRaw);
  }

  /**
   * Resolves which vendored runtime should serve a valid Keshin2D pack.
   * Performs only a lightweight `model.json` inspection so parallel asset requests stay fast.
   */
  async resolveKeshinRuntime(pack: string): Promise<KeshinRuntime | undefined> {
    const location = this.resolvePackLocation(pack);
    if (!location) return undefined;
    try {
      const layeredRaw = await this.readJsonIfPresent(location, AVATAR_MANIFEST_FILE, AVATAR_LAYER_MAX_BYTES);
      if (layeredRaw !== undefined) return undefined;
      const raw = await this.readKeshinModelRaw(location);
      if (raw === undefined) return undefined;
      return inspectKeshinModel(raw).runtime;
    } catch {
      return undefined;
    }
  }

  /**
   * Returns a normalized JSON string for a verified Keshin2D pack's `model.json`.
   * Returns `undefined` if the pack or model is missing or invalid.
   */
  async readNormalizedKeshinModel(pack: string): Promise<string | undefined> {
    const location = this.resolvePackLocation(pack);
    if (!location) return undefined;
    try {
      const raw = await this.readKeshinModelRaw(location);
      if (raw === undefined) return undefined;
      const manifest = await this.buildKeshinManifest(location, raw);
      const runtime = manifest.runtime ?? "unlimited";
      return JSON.stringify(normalizeKeshinModel(raw as Record<string, unknown>, {
        runtime,
        handsEnabled: Boolean(manifest.hasHands),
        twinEnabled: Boolean(manifest.hasTwin),
      }));
    } catch {
      return undefined;
    }
  }

  /** Resolves only `parts/<validPng>` inside a Keshin2D pack with containment and size checks. */
  async resolveKeshinPart(pack: string, rel: string): Promise<string | undefined> {
    const location = this.resolvePackLocation(pack);
    if (!location || !rel.startsWith("parts/")) return undefined;
    const partSrc = rel.slice("parts/".length);
    if (!validateKeshinPartPath(partSrc)) return undefined;
    return this.resolveContainedFile(location, rel, KESHIN_PART_MAX_BYTES);
  }

  /** Returns normalized `hands/hands.json` for a verified upstream Keshin2D pack with valid hands. */
  async readNormalizedKeshinHands(pack: string): Promise<string | undefined> {
    const location = this.resolvePackLocation(pack);
    if (!location) return undefined;
    try {
      const raw = await this.readKeshinModelRaw(location);
      if (raw === undefined) return undefined;
      const manifest = await this.buildKeshinManifest(location, raw);
      if (manifest.runtime !== "upstream" || !manifest.hasHands) return undefined;
      const handsRaw = await this.readJsonIfPresent(location, `hands/${KESHIN_HANDS_FILE}`, KESHIN_HANDS_MAX_BYTES);
      if (handsRaw === undefined) return undefined;
      inspectKeshinHandsConfig(handsRaw);
      return JSON.stringify(normalizeKeshinHandsConfig(handsRaw as Record<string, unknown>));
    } catch {
      return undefined;
    }
  }

  /** Resolves `hands/<validPng>` inside an upstream Keshin2D pack with lightweight checks. */
  async resolveKeshinHandsAsset(pack: string, rel: string): Promise<string | undefined> {
    const location = this.resolvePackLocation(pack);
    if (!location || !validateKeshinPartPath(rel)) return undefined;
    try {
      const raw = await this.readKeshinModelRaw(location);
      if (raw === undefined) return undefined;
      const inspection = inspectKeshinModel(raw);
      if (inspection.runtime !== "upstream" || !inspection.hasHandsField) return undefined;
      return this.resolveContainedFile(location, `hands/${rel}`, KESHIN_PART_MAX_BYTES);
    } catch {
      return undefined;
    }
  }

  /** Returns normalized `model.json` for the validated child twin model of an upstream pack. */
  async readNormalizedKeshinTwinModel(pack: string): Promise<string | undefined> {
    const location = this.resolvePackLocation(pack);
    if (!location) return undefined;
    try {
      const raw = await this.readKeshinModelRaw(location);
      if (raw === undefined) return undefined;
      const inspection = inspectKeshinModel(raw);
      if (inspection.runtime !== "upstream" || !inspection.twinModelName) return undefined;
      const manifest = await this.buildKeshinManifest(location, raw);
      if (!manifest.hasTwin) return undefined;
      const twinLocation = await this.resolveTwinLocation(location, inspection.twinModelName);
      if (!twinLocation) return undefined;
      const twinRaw = await this.readKeshinModelRaw(twinLocation);
      if (twinRaw === undefined) return undefined;
      return JSON.stringify(normalizeKeshinModel(twinRaw as Record<string, unknown>, {
        runtime: "upstream",
        stripRecursive: true,
      }));
    } catch {
      return undefined;
    }
  }

  /** Resolves `parts/<validPng>` from the child twin model declared by an upstream pack. */
  async resolveKeshinTwinPart(pack: string, rel: string): Promise<string | undefined> {
    const location = this.resolvePackLocation(pack);
    if (!location || !rel.startsWith("parts/")) return undefined;
    const partSrc = rel.slice("parts/".length);
    if (!validateKeshinPartPath(partSrc)) return undefined;
    try {
      const raw = await this.readKeshinModelRaw(location);
      if (raw === undefined) return undefined;
      const inspection = inspectKeshinModel(raw);
      if (inspection.runtime !== "upstream" || !inspection.twinModelName) return undefined;
      const twinLocation = await this.resolveTwinLocation(location, inspection.twinModelName);
      if (!twinLocation) return undefined;
      return this.resolveContainedFile(twinLocation, rel, KESHIN_PART_MAX_BYTES);
    } catch {
      return undefined;
    }
  }

  /** avatar:// 요청용 — 팩 안의 PNG 또는 avatar.json의 안전한 절대 경로만 돌려준다. */
  async resolveAsset(pack: string, rel: string): Promise<string | undefined> {
    const location = this.resolvePackLocation(pack);
    if (!location) return undefined;
    if (rel !== AVATAR_MANIFEST_FILE && !validateLayerPath(rel)) return undefined;
    return this.resolveContainedFile(location, rel, AVATAR_LAYER_MAX_BYTES);
  }

  async ensureRoot(): Promise<void> {
    await mkdir(this.root, { recursive: true });
  }

  private resolvePackLocation(pack: string): PackLocation | undefined {
    if (pack === BUILTIN_KESHIN_AVATAR_PACK) {
      return this.builtinRoot ? { baseRoot: this.builtinRoot, dirName: BUILTIN_KESHIN_DIR_NAME } : undefined;
    }
    if (pack.startsWith("builtin:")) return undefined;
    const name = sanitizePackName(pack);
    return name ? { baseRoot: this.root, dirName: name } : undefined;
  }

  private async readJsonIfPresent(location: PackLocation, rel: string, maxBytes: number): Promise<unknown | undefined> {
    const file = await this.resolveContainedFile(location, rel, maxBytes);
    if (!file) {
      // Distinguish ENOENT from invalid/oversize files cleanly.
      const candidate = resolve(resolve(location.baseRoot, location.dirName), rel);
      try {
        const info = await stat(candidate);
        if (info.isFile() && info.size > maxBytes) {
          throw new Error(`${rel} 파일 크기가 허용 한도를 넘었어요.`);
        }
      } catch (error) {
        if (isEnoent(error)) return undefined;
        throw error;
      }
      return undefined;
    }
    try {
      return JSON.parse(await readFile(file, "utf8")) as unknown;
    } catch {
      throw new Error(`${rel} 파일을 JSON으로 읽지 못했어요.`);
    }
  }

  private async readKeshinModelRaw(location: PackLocation): Promise<unknown | undefined> {
    return this.readJsonIfPresent(location, KESHIN_MODEL_FILE, KESHIN_MODEL_MAX_BYTES);
  }

  private async resolveTwinLocation(parent: PackLocation, twinModelName: string): Promise<PackLocation | undefined> {
    const safeName = sanitizePackName(twinModelName);
    if (!safeName || safeName.startsWith("builtin:")) return undefined;
    const baseRoot = resolve(parent.baseRoot);
    const parentRoot = resolve(baseRoot, parent.dirName);
    const nestedLocation: PackLocation = { baseRoot: parentRoot, dirName: "twin" };
    try {
      const nestedModel = await this.readKeshinModelRaw(nestedLocation);
      if (nestedModel !== undefined) return nestedLocation;
    } catch {
      // Fall through to sibling lookup only when nested twin is absent or unreadable.
    }
    const userRoot = resolve(this.root);
    if (baseRoot === userRoot && parent.dirName === safeName) {
      return undefined;
    }
    const siblingLocation: PackLocation = { baseRoot: this.root, dirName: safeName };
    try {
      const siblingModel = await this.readKeshinModelRaw(siblingLocation);
      if (siblingModel !== undefined) return siblingLocation;
    } catch {
      return undefined;
    }
    return undefined;
  }

  private async buildKeshinManifest(
    location: PackLocation,
    raw: unknown,
    options?: { allowTwin?: boolean; forceRuntime?: KeshinRuntime; budget?: { totalBytes: number; totalPixels: number } },
  ): Promise<KeshinAvatarPackManifest> {
    const inspection = inspectKeshinModel(raw, options?.forceRuntime ? { forceRuntime: options.forceRuntime } : undefined);
    const budget = options?.budget ?? { totalBytes: 0, totalPixels: 0 };
    const partDims = new Map<string, { width: number; height: number }>();
    for (const partSrc of inspection.partPaths) {
      const rel = `parts/${partSrc}`;
      const resolved = await this.resolveContainedFile(location, rel, KESHIN_PART_MAX_BYTES);
      if (!resolved) {
        throw new Error(`레이어 파일이 없거나 읽을 수 없어요: ${rel}`);
      }
      const info = await stat(resolved);
      budget.totalBytes += info.size;
      if (budget.totalBytes > KESHIN_TOTAL_PARTS_MAX_BYTES) {
        throw new Error("Keshin2D 파츠 총 용량이 허용 한도(100MB)를 넘었어요.");
      }
      const dims = await readPngDimensions(resolved);
      if (!dims) {
        throw new Error(`유효하지 않거나 허용 해상도를 넘은 PNG 파일이에요: ${rel}`);
      }
      partDims.set(partSrc, dims);
    }
    for (const ref of inspection.layerRefs) {
      const dims = partDims.get(ref.src);
      if (!dims) {
        throw new Error(`레이어 파일이 없거나 읽을 수 없어요: parts/${ref.src}`);
      }
      if ((ref.w !== undefined && ref.w !== dims.width) || (ref.h !== undefined && ref.h !== dims.height)) {
        throw new Error(`레이어 치수가 PNG 실제 크기와 달라요: parts/${ref.src}`);
      }
      if (ref.cell !== undefined && keshinGridMeshVertexCount(dims.width, dims.height, ref.cell) > KESHIN_MAX_MESH_VERTICES) {
        throw new Error(`Keshin2D 메시 정점 수가 16비트 인덱스 한도(${KESHIN_MAX_MESH_VERTICES})를 넘어요: ${ref.src}`);
      }
      budget.totalPixels += dims.width * dims.height;
      if (budget.totalPixels > KESHIN_MAX_TOTAL_PIXELS) {
        throw new Error("Keshin2D 레이어 총 픽셀 수가 허용 한도를 넘었어요.");
      }
    }

    const compatNotes = [...inspection.compatNotes];
    let hasHands = false;
    let hasTwin = false;
    const allowExtras = options?.allowTwin !== false;
    if (allowExtras && inspection.runtime === "upstream") {
      if (inspection.hasHandsField) {
        try {
          const handsRaw = await this.readJsonIfPresent(location, `hands/${KESHIN_HANDS_FILE}`, KESHIN_HANDS_MAX_BYTES);
          if (handsRaw === undefined) {
            throw new Error("hands/hands.json is missing.");
          }
          const handsInfo = inspectKeshinHandsConfig(handsRaw);
          let addedBytes = 0;
          let addedPixels = 0;
          for (const assetSrc of handsInfo.assetPaths) {
            const rel = `hands/${assetSrc}`;
            const resolved = await this.resolveContainedFile(location, rel, KESHIN_PART_MAX_BYTES);
            if (!resolved) {
              throw new Error(`Missing hand asset: ${rel}`);
            }
            const info = await stat(resolved);
            addedBytes += info.size;
            if (budget.totalBytes + addedBytes > KESHIN_TOTAL_PARTS_MAX_BYTES) {
              throw new Error("Hand assets exceed total byte budget.");
            }
            const dims = await readPngDimensions(resolved);
            if (!dims) {
              throw new Error(`Invalid hand PNG: ${rel}`);
            }
            addedPixels += dims.width * dims.height;
            if (budget.totalPixels + addedPixels > KESHIN_MAX_TOTAL_PIXELS) {
              throw new Error("Hand assets exceed total pixel budget.");
            }
          }
          budget.totalBytes += addedBytes;
          budget.totalPixels += addedPixels;
          hasHands = true;
        } catch {
          compatNotes.push("hands/hands.json이 없거나 손 파츠가 유효하지 않아 손 제스처 없이 표시돼요.");
        }
      }
      if (inspection.twinModelName) {
        try {
          const twinLocation = await this.resolveTwinLocation(location, inspection.twinModelName);
          if (!twinLocation) {
            throw new Error("Twin target model not found.");
          }
          const twinRaw = await this.readKeshinModelRaw(twinLocation);
          if (twinRaw === undefined) {
            throw new Error("Twin model.json missing.");
          }
          const twinBudget = { totalBytes: budget.totalBytes, totalPixels: budget.totalPixels };
          await this.buildKeshinManifest(twinLocation, twinRaw, { allowTwin: false, forceRuntime: "upstream", budget: twinBudget });
          budget.totalBytes = twinBudget.totalBytes;
          budget.totalPixels = twinBudget.totalPixels;
          hasTwin = true;
        } catch {
          compatNotes.push(`치비 변신 대상(${inspection.twinModelName})을 찾지 못했거나 유효하지 않아 기본 모델로 표시돼요.`);
        }
      }
    }

    let preview: string | undefined;
    for (const candidate of KESHIN_PREVIEW_CANDIDATES) {
      if (await this.resolveContainedFile(location, candidate, KESHIN_PART_MAX_BYTES)) {
        preview = candidate;
        break;
      }
    }
    const displayName = readModelDisplayName(raw as Record<string, unknown>, location.dirName);
    return {
      version: 2,
      kind: "keshin2d",
      name: displayName,
      dialect: inspection.dialect,
      runtime: inspection.runtime,
      ...(hasHands ? { hasHands: true } : {}),
      ...(hasTwin ? { hasTwin: true } : {}),
      layerCount: inspection.layerCount,
      ...(preview ? { preview } : {}),
      ...(compatNotes.length ? { compatNotes } : {}),
    };
  }

  private async resolveContainedFile(location: PackLocation, rel: string, maxBytes: number): Promise<string | undefined> {
    const baseRoot = resolve(location.baseRoot);
    const packRoot = resolve(baseRoot, location.dirName);
    if (!packRoot.startsWith(baseRoot + sep)) return undefined;
    const target = resolve(packRoot, rel);
    if (target !== packRoot && !target.startsWith(packRoot + sep)) return undefined;
    try {
      const [baseRootReal, rootReal, targetReal] = await Promise.all([
        realpath(baseRoot),
        realpath(packRoot),
        realpath(target),
      ]);
      if (!rootReal.startsWith(baseRootReal + sep)) return undefined;
      if (targetReal !== rootReal && !targetReal.startsWith(rootReal + sep)) return undefined;
      const info = await stat(targetReal);
      if (!info.isFile() || info.size > maxBytes) return undefined;
      return targetReal;
    } catch {
      return undefined;
    }
  }
}
