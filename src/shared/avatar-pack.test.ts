import { describe, expect, it } from "vitest";
import {
  BUILTIN_CLASSIC_2D_AVATAR_PACK,
  BUILTIN_KESHIN_AVATAR_PACK,
  avatarAssetUrl,
  parseAvatarPackManifest,
  resolveEffectiveAvatarPack,
  resolveStateLayers,
  sanitizePackName,
  validateLayerPath,
} from "./avatar-pack";

describe("sanitizePackName", () => {
  it("accepts single path segments and rejects traversal/separators", () => {
    expect(sanitizePackName("my-pack")).toBe("my-pack");
    expect(sanitizePackName("  pack_01  ")).toBe("pack_01");
    expect(sanitizePackName("")).toBeUndefined();
    expect(sanitizePackName("..")).toBeUndefined();
    expect(sanitizePackName(".")).toBeUndefined();
    expect(sanitizePackName("a/b")).toBeUndefined();
    expect(sanitizePackName("a\\b")).toBeUndefined();
    expect(sanitizePackName("C:foo")).toBeUndefined();
    expect(sanitizePackName("builtin:x")).toBeUndefined();
    expect(sanitizePackName(42)).toBeUndefined();
  });
});

describe("validateLayerPath", () => {
  it("accepts pack-relative png paths only", () => {
    expect(validateLayerPath("base.png")).toBe(true);
    expect(validateLayerPath("expr/idle.png")).toBe(true);
    expect(validateLayerPath("../outside.png")).toBe(false);
    expect(validateLayerPath("/abs.png")).toBe(false);
    expect(validateLayerPath("C:/x.png")).toBe(false);
    expect(validateLayerPath("a\\b.png")).toBe(false);
    expect(validateLayerPath("a//b.png")).toBe(false);
    expect(validateLayerPath("a/./b.png")).toBe(false);
    expect(validateLayerPath("https://x/y.png")).toBe(false);
    expect(validateLayerPath("note.txt")).toBe(false);
    expect(validateLayerPath("noext")).toBe(false);
    expect(validateLayerPath(" spaced.png ")).toBe(false);
    expect(validateLayerPath(1)).toBe(false);
  });
});

describe("parseAvatarPackManifest", () => {
  const valid = {
    version: 1,
    name: "테스트 팩",
    states: { idle: ["base.png", "expr/idle.png"], thinking: ["base.png", "expr/think.png"] },
    backLayers: ["back-hair.png"],
    frontLayers: ["front-hair.png"],
  };

  it("parses a full manifest", () => {
    const manifest = parseAvatarPackManifest(valid);
    expect(manifest.name).toBe("테스트 팩");
    expect(manifest.states.idle).toEqual(["base.png", "expr/idle.png"]);
    expect(manifest.backLayers).toEqual(["back-hair.png"]);
  });

  it("rejects wrong version, empty states, bad layer paths", () => {
    expect(() => parseAvatarPackManifest(null)).toThrow("JSON 객체");
    expect(() => parseAvatarPackManifest({ ...valid, version: 2 })).toThrow("버전");
    expect(() => parseAvatarPackManifest({ ...valid, states: {} })).toThrow("하나도 없어");
    expect(() => parseAvatarPackManifest({ ...valid, states: { idle: [] } })).toThrow("idle");
    expect(() => parseAvatarPackManifest({ ...valid, states: { idle: ["../x.png"] } })).toThrow("idle");
    expect(() => parseAvatarPackManifest({ ...valid, backLayers: ["evil.txt"] })).toThrow("backLayers");
    expect(() => parseAvatarPackManifest({ ...valid, name: "" })).toThrow("name");
  });
});

describe("resolveStateLayers", () => {
  const manifest = parseAvatarPackManifest({
    version: 1, name: "p",
    states: { idle: ["base.png"], working: ["base.png", "tool.png"] },
    backLayers: ["back.png"], frontLayers: ["front.png"],
  });
  it("wraps state layers with back/front layers and falls back to idle", () => {
    expect(resolveStateLayers(manifest, "working")).toEqual(["back.png", "base.png", "tool.png", "front.png"]);
    expect(resolveStateLayers(manifest, "unknown-state")).toEqual(["back.png", "base.png", "front.png"]);
  });
  it("maps new reaction states to the nearest v1 state", () => {
    const pack = parseAvatarPackManifest({
      version: 1, name: "p",
      states: { idle: ["base.png"], error: ["base.png", "worried.png"] },
    });
    expect(resolveStateLayers(pack, "tool-error")).toEqual(["base.png", "worried.png"]);
    expect(resolveStateLayers(pack, "connection-error")).toEqual(["base.png", "worried.png"]);
    expect(resolveStateLayers(pack, "celebrating")).toEqual(["base.png"]);
    expect(resolveStateLayers(pack, "sleepy")).toEqual(["base.png"]);
    // 팩이 새 키를 직접 알면 별칭보다 우선한다.
    const rich = parseAvatarPackManifest({
      version: 1, name: "p",
      states: { idle: ["base.png"], sleepy: ["zzz.png"] },
    });
    expect(resolveStateLayers(rich, "sleepy")).toEqual(["zzz.png"]);
  });
  it("returns undefined when no idle fallback exists", () => {
    const noIdle = parseAvatarPackManifest({ version: 1, name: "p", states: { working: ["w.png"] } });
    expect(resolveStateLayers(noIdle, "idle")).toBeUndefined();
    expect(resolveStateLayers(noIdle, "working")).toEqual(["w.png"]);
  });
});

describe("avatarAssetUrl", () => {
  it("encodes pack name and path segments", () => {
    expect(avatarAssetUrl("my pack", "expr/idle.png")).toBe("avatar://pack/my%20pack/expr/idle.png");
    expect(avatarAssetUrl("한글팩", "avatar.json")).toBe(`avatar://pack/${encodeURIComponent("한글팩")}/avatar.json`);
  });
});

describe("resolveEffectiveAvatarPack", () => {
  it("maps undefined to built-in Keshin2D pack, classic-2d to undefined, and preserves user packs", () => {
    expect(resolveEffectiveAvatarPack(undefined)).toBe(BUILTIN_KESHIN_AVATAR_PACK);
    expect(resolveEffectiveAvatarPack(BUILTIN_CLASSIC_2D_AVATAR_PACK)).toBeUndefined();
    expect(resolveEffectiveAvatarPack("custom-pack")).toBe("custom-pack");
    expect(resolveEffectiveAvatarPack(BUILTIN_KESHIN_AVATAR_PACK)).toBe(BUILTIN_KESHIN_AVATAR_PACK);
  });
});
