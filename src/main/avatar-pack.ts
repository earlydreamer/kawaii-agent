import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import {
  AVATAR_LAYER_MAX_BYTES,
  AVATAR_MANIFEST_FILE,
  parseAvatarPackManifest,
  sanitizePackName,
  validateLayerPath,
  type AvatarPackInfo,
  type AvatarPackManifest,
} from "../shared/avatar-pack";

/**
 * `<userData>/avatars/<팩명>/` 아래의 사용자 소유 아바타 팩을 읽는다.
 * 번들 자산을 추가하지 않고 디렉터리 열거·매니페스트 검증·개별 파일 해석만 한다.
 */
export class AvatarPackStore {
  constructor(readonly root: string) {}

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
        if (!manifest) throw new Error("avatar.json을 읽지 못했어요.");
        packs.push({ name: entry.name, displayName: manifest.name, valid: true });
      } catch (error) {
        packs.push({
          name: entry.name,
          displayName: entry.name,
          valid: false,
          error: error instanceof Error ? error.message : "avatar.json 형식이 올바르지 않아요.",
        });
      }
    }
    return packs.sort((left, right) => left.name.localeCompare(right.name, "ko"));
  }

  async manifest(pack: string): Promise<AvatarPackManifest | undefined> {
    const name = sanitizePackName(pack);
    if (!name) return undefined;
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(join(this.root, name, AVATAR_MANIFEST_FILE), "utf8"));
    } catch {
      return undefined;
    }
    const manifest = parseAvatarPackManifest(raw);
    // 매니페스트가 참조하는 파일이 실제로 존재하는지 전수 확인한다.
    const referenced = new Set<string>();
    for (const layers of Object.values(manifest.states)) for (const rel of layers) referenced.add(rel);
    for (const rel of manifest.backLayers ?? []) referenced.add(rel);
    for (const rel of manifest.frontLayers ?? []) referenced.add(rel);
    for (const rel of referenced) {
      if (!(await this.resolveAsset(name, rel))) throw new Error(`레이어 파일이 없거나 읽을 수 없어요: ${rel}`);
    }
    return manifest;
  }

  /** avatar:// 요청용 — 팩 안의 PNG 또는 avatar.json의 안전한 절대 경로만 돌려준다. */
  async resolveAsset(pack: string, rel: string): Promise<string | undefined> {
    const name = sanitizePackName(pack);
    if (!name) return undefined;
    if (rel !== AVATAR_MANIFEST_FILE && !validateLayerPath(rel)) return undefined;
    const root = resolve(this.root, name);
    const target = resolve(root, rel);
    if (target !== root && !target.startsWith(root + sep)) return undefined;
    try {
      const info = await stat(target);
      if (!info.isFile() || info.size > AVATAR_LAYER_MAX_BYTES) return undefined;
      return target;
    } catch {
      return undefined;
    }
  }

  async ensureRoot(): Promise<void> {
    await mkdir(this.root, { recursive: true });
  }
}
