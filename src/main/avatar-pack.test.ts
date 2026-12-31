import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { BUILTIN_KESHIN_AVATAR_PACK } from "../shared/avatar-pack";
import { AvatarPackStore } from "./avatar-pack";

const roots: string[] = [];
async function makeRoot() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "avatar-pack-")));
  roots.push(root);
  return root;
}
afterAll(async () => { for (const root of roots) await rm(root, { recursive: true, force: true }); });

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
async function makePack(root: string, name: string, manifest: object | string, layers: Record<string, Buffer> = {}) {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "avatar.json"), typeof manifest === "string" ? manifest : JSON.stringify(manifest));
  for (const [rel, bytes] of Object.entries(layers)) {
    const file = join(dir, rel);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
  return dir;
}

describe("AvatarPackStore", () => {
  it("lists valid packs and marks invalid ones with an error", async () => {
    const store = new AvatarPackStore(await makeRoot());
    await makePack(store.root, "good", {
      version: 1, name: "좋은 팩", states: { idle: ["base.png"] },
    }, { "base.png": PNG });
    await makePack(store.root, "bad", "{ not json");
    await mkdir(join(store.root, "empty-dir"), { recursive: true });
    await writeFile(join(store.root, "loose.png"), PNG);

    const packs = await store.list();
    expect(packs.map((pack) => pack.name)).toEqual(["bad", "empty-dir", "good"]);
    expect(packs.find((pack) => pack.name === "good")).toMatchObject({ displayName: "좋은 팩", valid: true });
    expect(packs.find((pack) => pack.name === "bad")?.valid).toBe(false);
    expect(packs.find((pack) => pack.name === "empty-dir")?.valid).toBe(false);
  });

  it("rejects a manifest that references missing layer files", async () => {
    const store = new AvatarPackStore(await makeRoot());
    await makePack(store.root, "ghost", {
      version: 1, name: "유령", states: { idle: ["missing.png"] },
    });
    await expect(store.manifest("ghost")).rejects.toThrow("missing.png");
    const pack = (await store.list()).find((entry) => entry.name === "ghost");
    expect(pack?.valid).toBe(false);
    expect(pack?.error).toContain("missing.png");
  });

  it("resolves only contained png/avatar.json assets within limits", async () => {
    const store = new AvatarPackStore(await makeRoot());
    const dir = await makePack(store.root, "p", { version: 1, name: "p", states: { idle: ["a.png"] } }, { "a.png": PNG });
    expect(await store.resolveAsset("p", "a.png")).toBe(join(dir, "a.png"));
    expect(await store.resolveAsset("p", "avatar.json")).toBe(join(dir, "avatar.json"));
    expect(await store.resolveAsset("p", "../escape.png")).toBeUndefined();
    expect(await store.resolveAsset("p", "..")).toBeUndefined();
    expect(await store.resolveAsset("p", "note.txt")).toBeUndefined();
    expect(await store.resolveAsset("../p", "a.png")).toBeUndefined();
    expect(await store.resolveAsset("p", "absent.png")).toBeUndefined();

    const big = join(store.root, "p", "big.png");
    await writeFile(big, Buffer.alloc(20 * 1024 * 1024 + 1));
    expect(await store.resolveAsset("p", "big.png")).toBeUndefined();
  });

  it("loads Unlimited and upstream Keshin2D packs, normalizes faceExprs, and validates parts", async () => {
    const store = new AvatarPackStore(await makeRoot());
    const makeKeshin = async (name: string, model: object, parts: Record<string, Buffer>, extras: Record<string, Buffer> = {}) => {
      const dir = join(store.root, name);
      await mkdir(join(dir, "parts"), { recursive: true });
      await writeFile(join(dir, "model.json"), JSON.stringify(model));
      for (const [rel, bytes] of Object.entries(parts)) {
        const target = join(dir, "parts", rel);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, bytes);
      }
      for (const [rel, bytes] of Object.entries(extras)) {
        await writeFile(join(dir, rel), bytes);
      }
      return dir;
    };

    const base = {
      name: "유니 모델",
      layers: [{ src: "L000.png" }],
      curves: { face: {}, mouth: {}, eyeR: {}, eyeL: {} },
      keyEye: { R: {}, L: {} },
      keyMouth: { keys: {} },
    };
    await makeKeshin("unl", { ...base, format: 2 }, { "L000.png": PNG }, { "preview.png": PNG });
    const upstreamDir = await makeKeshin("orig", {
      ...base,
      name: "본가 모델",
      faceExprs: { 仰天: { mouth: "仰天", irisK: -0.7 } },
      hands: {},
      twin: {},
    }, { "L000.png": PNG });
    await makeKeshin("missing-part", { ...base, format: 2 }, {});
    await makeKeshin("legacy-no-keys", { ...base, keyEye: undefined, keyMouth: undefined }, { "L000.png": PNG });
    await makeKeshin("escape-part", { ...base, layers: [{ src: "../outside.png" }] }, { "L000.png": PNG });

    // v1 avatar.json takes priority over model.json when both exist.
    await makePack(store.root, "both", {
      version: 1, name: "레이어 우선", states: { idle: ["a.png"] },
    }, { "a.png": PNG });
    await writeFile(join(store.root, "both", "model.json"), JSON.stringify({ ...base, format: 2 }));

    const packs = await store.list();
    expect(packs.find((p) => p.name === "unl")).toMatchObject({ valid: true, kind: "keshin2d", dialect: "unlimited", displayName: "유니 모델" });
    expect(packs.find((p) => p.name === "orig")).toMatchObject({ valid: true, kind: "keshin2d", dialect: "upstream", displayName: "본가 모델" });
    expect(packs.find((p) => p.name === "both")).toMatchObject({ valid: true, kind: "layered", displayName: "레이어 우선" });
    expect(packs.find((p) => p.name === "missing-part")?.valid).toBe(false);
    expect(packs.find((p) => p.name === "legacy-no-keys")?.valid).toBe(false);
    expect(packs.find((p) => p.name === "escape-part")?.valid).toBe(false);

    const unlManifest = await store.manifest("unl");
    expect(unlManifest).toMatchObject({ version: 2, kind: "keshin2d", dialect: "unlimited", layerCount: 1, preview: "preview.png" });

    const origManifest = await store.manifest("orig");
    expect(origManifest).toMatchObject({ version: 2, kind: "keshin2d", dialect: "upstream", runtime: "upstream" });

    const normalizedRaw = await store.readNormalizedKeshinModel("orig");
    expect(normalizedRaw).toBeDefined();
    const normalized = JSON.parse(normalizedRaw!) as { faceExprs: Record<string, unknown>; hands?: unknown; twin?: unknown; expr?: unknown };
    expect(normalized.faceExprs.仰天).toEqual({ mouth: "仰天", irisK: -0.7 });
    expect(normalized.expr).toBeUndefined();
    expect(normalized.hands).toBe(false);
    expect(normalized.twin).toBeUndefined();

    expect(await store.resolveKeshinPart("orig", "parts/L000.png")).toBe(join(upstreamDir, "parts", "L000.png"));
    expect(await store.resolveKeshinPart("orig", "parts/../model.json")).toBeUndefined();
    expect(await store.resolveKeshinPart("orig", "model.json")).toBeUndefined();
    expect(await store.resolveKeshinPart("orig", "parts/missing.png")).toBeUndefined();

    // Oversize part rejected.
    await makeKeshin("oversize-part", { ...base, format: 2 }, { "L000.png": Buffer.alloc(20 * 1024 * 1024 + 1) });
    await expect(store.manifest("oversize-part")).rejects.toThrow("L000.png");
    expect(await store.resolveKeshinPart("oversize-part", "parts/L000.png")).toBeUndefined();
  });

  it("resolves built-in Keshin2D pack separately from user packs without listing or collisions", async () => {
    const userRoot = await makeRoot();
    const builtinRoot = await makeRoot();
    const base = {
      name: "내장 샬럿",
      layers: [{ src: "L000.png" }],
      curves: { face: {}, mouth: {}, eyeR: {}, eyeL: {} },
      keyEye: { R: {}, L: {} },
      keyMouth: { keys: {} },
    };
    const builtinDir = join(builtinRoot, "charlotte-chibi");
    await mkdir(join(builtinDir, "parts"), { recursive: true });
    await writeFile(join(builtinDir, "model.json"), JSON.stringify({ ...base, format: 2 }));
    await writeFile(join(builtinDir, "preview.png"), PNG);
    await writeFile(join(builtinDir, "parts", "L000.png"), PNG);

    const userDir = join(userRoot, "charlotte-chibi");
    await mkdir(join(userDir, "parts"), { recursive: true });
    await writeFile(join(userDir, "model.json"), JSON.stringify({ ...base, name: "사용자 샬럿", format: 2 }));
    await writeFile(join(userDir, "parts", "L000.png"), PNG);

    const store = new AvatarPackStore(userRoot, builtinRoot);
    const listed = await store.list();
    expect(listed.map((p) => [p.name, p.displayName])).toEqual([["charlotte-chibi", "사용자 샬럿"]]);

    expect(await store.manifest(BUILTIN_KESHIN_AVATAR_PACK)).toMatchObject({
      version: 2,
      kind: "keshin2d",
      dialect: "unlimited",
      name: "내장 샬럿",
      preview: "preview.png",
    });
    expect(await store.manifest("charlotte-chibi")).toMatchObject({ name: "사용자 샬럿" });
    expect(await store.readNormalizedKeshinModel(BUILTIN_KESHIN_AVATAR_PACK)).toContain("내장 샬럿");
    expect(await store.resolveKeshinPart(BUILTIN_KESHIN_AVATAR_PACK, "parts/L000.png")).toBe(join(builtinDir, "parts", "L000.png"));
    expect(await store.resolveAsset(BUILTIN_KESHIN_AVATAR_PACK, "preview.png")).toBe(join(builtinDir, "preview.png"));
    expect(await store.manifest("builtin:other")).toBeUndefined();
    expect(await store.resolveAsset("builtin:other", "preview.png")).toBeUndefined();
  });

  it("loads the bundled assets/builtin-avatars charlotte-chibi manifest cleanly", async () => {
    const repoBuiltinRoot = resolve(process.cwd(), "assets", "builtin-avatars");
    const store = new AvatarPackStore(await makeRoot(), repoBuiltinRoot);
    const manifest = await store.manifest(BUILTIN_KESHIN_AVATAR_PACK);
    expect(manifest).toMatchObject({
      version: 2,
      kind: "keshin2d",
      dialect: "unlimited",
      preview: "preview.png",
    });
  });

  it("rejects corrupted PNG headers, mismatched layer dimensions, excessive total pixels, colon names, and escaped junctions", async () => {
    const store = new AvatarPackStore(await makeRoot());
    const outsideRoot = await makeRoot();
    const base = {
      name: "검증 팩",
      layers: [{ src: "L000.png", w: 1, h: 1 }],
      curves: { face: {}, mouth: {}, eyeR: {}, eyeL: {} },
      keyEye: { R: {}, L: {} },
      keyMouth: { keys: {} },
    };
    const makeKeshin = async (name: string, model: object, parts: Record<string, Buffer>) => {
      const dir = join(store.root, name);
      await mkdir(join(dir, "parts"), { recursive: true });
      await writeFile(join(dir, "model.json"), JSON.stringify(model));
      for (const [rel, bytes] of Object.entries(parts)) {
        await writeFile(join(dir, "parts", rel), bytes);
      }
    };

    await makeKeshin("bad-png", { ...base, format: 2 }, { "L000.png": Buffer.from([0x89, 0x50, 0x4e, 0x47]) });
    await expect(store.manifest("bad-png")).rejects.toThrow("PNG");

    await makeKeshin("dim-mismatch", {
      ...base,
      format: 2,
      layers: [{ src: "L000.png", w: 2, h: 1 }],
    }, { "L000.png": PNG });
    await expect(store.manifest("dim-mismatch")).rejects.toThrow("치수");

    // Fake 4096x4096 IHDR (passes single-file dimension limit, fails total pixel budget when duplicated 25x).
    const bigHeaderPng = Buffer.from(PNG);
    bigHeaderPng.writeUInt32BE(4096, 16);
    bigHeaderPng.writeUInt32BE(4096, 20);
    await makeKeshin("pixel-bomb", {
      ...base,
      format: 2,
      layers: Array.from({ length: 25 }, () => ({ src: "L000.png", w: 4096, h: 4096 })),
    }, { "L000.png": bigHeaderPng });
    await expect(store.manifest("pixel-bomb")).rejects.toThrow("픽셀");

    expect(await store.manifest("C:evil")).toBeUndefined();
    expect(await store.resolveAsset("C:evil", "avatar.json")).toBeUndefined();

    // Pack directory pointing outside baseRoot via symlink/junction must be rejected.
    const extPack = join(outsideRoot, "ext-pack");
    await mkdir(extPack, { recursive: true });
    await writeFile(join(extPack, "avatar.json"), JSON.stringify({ version: 1, name: "외부", states: { idle: ["a.png"] } }));
    await writeFile(join(extPack, "a.png"), PNG);
    await symlink(extPack, join(store.root, "linked-out"), process.platform === "win32" ? "junction" : "dir");
    expect(await store.manifest("linked-out")).toBeUndefined();
    expect(await store.resolveAsset("linked-out", "a.png")).toBeUndefined();
  });

  it("URL-encodes special layer filenames in normalized Keshin2D model.json", async () => {
    const store = new AvatarPackStore(await makeRoot());
    const dir = join(store.root, "special-name");
    await mkdir(join(dir, "parts"), { recursive: true });
    await writeFile(join(dir, "parts", "face#1.png"), PNG);
    await writeFile(join(dir, "model.json"), JSON.stringify({
      format: 2,
      name: "특수 문자",
      layers: [{ src: "face#1.png", w: 1, h: 1 }],
      curves: { face: {}, mouth: {}, eyeR: {}, eyeL: {} },
      keyEye: { R: {}, L: {} },
      keyMouth: { keys: {} },
    }));
    const raw = await store.readNormalizedKeshinModel("special-name");
    expect(raw).toBeDefined();
    const parsed = JSON.parse(raw!) as { layers: Array<{ src: string }> };
    expect(parsed.layers[0].src).toBe("face%231.png");
  });

  it("rejects meshes exceeding the 16-bit index limit even when model.json omits layer dimensions", async () => {
    const store = new AvatarPackStore(await makeRoot());
    const dir = join(store.root, "mesh-overflow");
    await mkdir(join(dir, "parts"), { recursive: true });
    const hugeHeaderPng = Buffer.from(PNG);
    hugeHeaderPng.writeUInt32BE(3000, 16);
    hugeHeaderPng.writeUInt32BE(3000, 20);
    await writeFile(join(dir, "parts", "L000.png"), hugeHeaderPng);
    await writeFile(join(dir, "model.json"), JSON.stringify({
      format: 2,
      name: "과대 메시",
      layers: [{ name: "L000", path: "上半身", src: "L000.png" }],
      physics: [{ id: "p0", type: "cloth", cell: 8, layers: ["L000"] }],
      curves: { face: {}, mouth: {}, eyeR: {}, eyeL: {} },
      keyEye: { R: {}, L: {} },
      keyMouth: { keys: {} },
    }));
    await expect(store.manifest("mesh-overflow")).rejects.toThrow("16비트 인덱스");
  });

  it("validates upstream hands and nested/sibling twin models with safe fallbacks", async () => {
    const store = new AvatarPackStore(await makeRoot());
    const base = {
      name: "본가 기믹",
      layers: [{ src: "L000.png", w: 1, h: 1 }],
      curves: { face: {}, mouth: {}, eyeR: {}, eyeL: {} },
      keyEye: { R: {}, L: {} },
      keyMouth: { keys: {} },
    };
    const handsConfig = {
      arms: {
        L: {
          size: [1, 1],
          elbow: [0, 0],
          wrist: [0, 0],
          img: { back: "L_back.png", front: "L_front.png", hand: "L_open.png" },
          hands: { open: "L_open.png" },
        },
      },
    };

    // Valid nested twin + hands pack.
    const nestedDir = join(store.root, "kurage");
    await mkdir(join(nestedDir, "parts"), { recursive: true });
    await mkdir(join(nestedDir, "hands"), { recursive: true });
    await mkdir(join(nestedDir, "twin", "parts"), { recursive: true });
    await writeFile(join(nestedDir, "model.json"), JSON.stringify({ ...base, hands: true, twin: { model: "chibi_kurage" } }));
    await writeFile(join(nestedDir, "parts", "L000.png"), PNG);
    await writeFile(join(nestedDir, "hands", "hands.json"), JSON.stringify(handsConfig));
    await writeFile(join(nestedDir, "hands", "L_back.png"), PNG);
    await writeFile(join(nestedDir, "hands", "L_front.png"), PNG);
    await writeFile(join(nestedDir, "hands", "L_open.png"), PNG);
    await writeFile(join(nestedDir, "twin", "model.json"), JSON.stringify({ ...base, name: "치비", hands: true, twin: { model: "loop" } }));
    await writeFile(join(nestedDir, "twin", "parts", "L000.png"), PNG);

    expect(await store.resolveKeshinRuntime("kurage")).toBe("upstream");
    const manifest = await store.manifest("kurage");
    expect(manifest).toMatchObject({
      version: 2,
      kind: "keshin2d",
      dialect: "upstream",
      runtime: "upstream",
      hasHands: true,
      hasTwin: true,
    });
    const normalizedParent = JSON.parse((await store.readNormalizedKeshinModel("kurage"))!) as { hands: boolean; twin: { model: string } };
    expect(normalizedParent.hands).toBe(true);
    expect(normalizedParent.twin).toEqual({ model: "twin" });
    expect(await store.readNormalizedKeshinHands("kurage")).toContain("L_back.png");
    expect(await store.resolveKeshinHandsAsset("kurage", "L_open.png")).toBe(join(nestedDir, "hands", "L_open.png"));
    expect(await store.resolveKeshinHandsAsset("kurage", "../model.json")).toBeUndefined();
    const normalizedTwin = JSON.parse((await store.readNormalizedKeshinTwinModel("kurage"))!) as { name: string; hands?: unknown; twin?: unknown };
    expect(normalizedTwin.name).toBe("치비");
    expect(normalizedTwin.hands).toBeUndefined();
    expect(normalizedTwin.twin).toBeUndefined();
    expect(await store.resolveKeshinTwinPart("kurage", "parts/L000.png")).toBe(join(nestedDir, "twin", "parts", "L000.png"));

    // Valid sibling twin lookup.
    const sibDir = join(store.root, "chiwa");
    const sibTwinDir = join(store.root, "chibi_chiwa");
    await mkdir(join(sibDir, "parts"), { recursive: true });
    await mkdir(join(sibTwinDir, "parts"), { recursive: true });
    await writeFile(join(sibDir, "model.json"), JSON.stringify({ ...base, name: "치와", twin: { model: "chibi_chiwa" } }));
    await writeFile(join(sibDir, "parts", "L000.png"), PNG);
    await writeFile(join(sibTwinDir, "model.json"), JSON.stringify({ ...base, name: "치비 치와" }));
    await writeFile(join(sibTwinDir, "parts", "L000.png"), PNG);
    expect(await store.manifest("chiwa")).toMatchObject({ runtime: "upstream", hasTwin: true });
    expect(await store.resolveKeshinTwinPart("chiwa", "parts/L000.png")).toBe(join(sibTwinDir, "parts", "L000.png"));

    // Missing hands asset and self-referential twin fall back safely without breaking the pack.
    const fallbackDir = join(store.root, "fallback-up");
    await mkdir(join(fallbackDir, "parts"), { recursive: true });
    await mkdir(join(fallbackDir, "hands"), { recursive: true });
    await writeFile(join(fallbackDir, "model.json"), JSON.stringify({ ...base, name: "폴백", hands: true, twin: { model: "fallback-up" } }));
    await writeFile(join(fallbackDir, "parts", "L000.png"), PNG);
    await writeFile(join(fallbackDir, "hands", "hands.json"), JSON.stringify(handsConfig));
    const fallbackManifest = await store.manifest("fallback-up");
    expect(fallbackManifest).toMatchObject({ runtime: "upstream" });
    expect((fallbackManifest as { hasHands?: boolean }).hasHands).toBeUndefined();
    expect((fallbackManifest as { hasTwin?: boolean }).hasTwin).toBeUndefined();
    expect((fallbackManifest as { compatNotes?: string[] }).compatNotes?.length).toBe(2);
    const fbModel = JSON.parse((await store.readNormalizedKeshinModel("fallback-up"))!) as { hands?: unknown; twin?: unknown };
    expect(fbModel.hands).toBe(false);
    expect(fbModel.twin).toBeUndefined();
    expect(await store.readNormalizedKeshinHands("fallback-up")).toBeUndefined();
    expect(await store.readNormalizedKeshinTwinModel("fallback-up")).toBeUndefined();

    // Child twin model without hands/twin flags is still checked using upstream mesh rules.
    const twinOverflowDir = join(store.root, "twin-overflow");
    await mkdir(join(twinOverflowDir, "parts"), { recursive: true });
    await mkdir(join(twinOverflowDir, "twin", "parts"), { recursive: true });
    const hugePng = Buffer.from(PNG);
    hugePng.writeUInt32BE(3000, 16);
    hugePng.writeUInt32BE(3000, 20);
    await writeFile(join(twinOverflowDir, "model.json"), JSON.stringify({ ...base, name: "오버플로", twin: { model: "child" } }));
    await writeFile(join(twinOverflowDir, "parts", "L000.png"), PNG);
    await writeFile(join(twinOverflowDir, "twin", "model.json"), JSON.stringify({
      ...base,
      name: "과대 치비",
      layers: [{ name: "涙流1", path: "表情差分/涙", src: "L000.png", w: 3000, h: 3000 }],
    }));
    await writeFile(join(twinOverflowDir, "twin", "parts", "L000.png"), hugePng);
    const twinOverflowManifest = await store.manifest("twin-overflow");
    expect((twinOverflowManifest as { hasTwin?: boolean }).hasTwin).toBeUndefined();
    expect((twinOverflowManifest as { compatNotes?: string[] }).compatNotes?.join(" ")).toContain("치비 변신 대상");
  });
});
