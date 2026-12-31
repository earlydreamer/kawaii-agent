import { describe, expect, it } from "vitest";
import {
  KESHIN_MAX_MESH_VERTICES,
  inspectKeshinModel,
  keshinGridMeshVertexCount,
  keshinHostUrl,
  mapCharacterStateToKeshin,
  normalizeKeshinModel,
  validateKeshinPartPath,
} from "./keshin-compat";

const baseModel = () => ({
  name: "테스트 캐릭터",
  layers: [{ id: 0, name: "body", src: "L000.png", x: 0, y: 0, w: 10, h: 10 }],
  curves: { face: {}, mouth: {}, eyeR: {}, eyeL: {} },
  keyEye: { R: {}, L: {} },
  keyMouth: { keys: {} },
});

describe("validateKeshinPartPath", () => {
  it("accepts safe relative png paths and rejects traversal/non-png", () => {
    expect(validateKeshinPartPath("L000.png")).toBe(true);
    expect(validateKeshinPartPath("sub/layer_01.png")).toBe(true);
    expect(validateKeshinPartPath("../evil.png")).toBe(false);
    expect(validateKeshinPartPath("/abs.png")).toBe(false);
    expect(validateKeshinPartPath("C:/x.png")).toBe(false);
    expect(validateKeshinPartPath("a\\b.png")).toBe(false);
    expect(validateKeshinPartPath("https://x/y.png")).toBe(false);
    expect(validateKeshinPartPath("a/./b.png")).toBe(false);
    expect(validateKeshinPartPath("a.json")).toBe(false);
    expect(validateKeshinPartPath(" a.png ")).toBe(false);
    expect(validateKeshinPartPath(123)).toBe(false);
  });
});

describe("inspectKeshinModel", () => {
  it("detects Unlimited dialect via format or Unlimited keys", () => {
    const byFormat = inspectKeshinModel({ ...baseModel(), format: 2 });
    expect(byFormat.dialect).toBe("unlimited");
    expect(byFormat.layerCount).toBe(1);
    expect(byFormat.partPaths).toEqual(["L000.png"]);
    expect(byFormat.compatNotes).toEqual([]);

    const byKey = inspectKeshinModel({ ...baseModel(), bodyPivot: 1200 });
    expect(byKey.dialect).toBe("unlimited");
  });

  it("detects upstream rotejin/Keshin2D dialect and collects compat notes", () => {
    const result = inspectKeshinModel({
      ...baseModel(),
      hands: { enabled: true },
      twin: { target: "chibi" },
      faceExprs: { 仰天: { mouth: "仰天", irisK: -0.7 } },
    });
    expect(result.dialect).toBe("upstream");
    expect(result.compatNotes.length).toBe(3);
  });

  it("rejects models without keyEye or keyMouth, invalid layers, or missing curves", () => {
    expect(() => inspectKeshinModel(null)).toThrow("JSON 객체");
    expect(() => inspectKeshinModel({ ...baseModel(), layers: [] })).toThrow("layers");
    expect(() =>
      inspectKeshinModel({
        ...baseModel(),
        layers: Array.from({ length: 301 }, (_, i) => ({ src: `L${i}.png` })),
      }),
    ).toThrow("layers");
    expect(() =>
      inspectKeshinModel({
        ...baseModel(),
        layers: [{ src: "../escape.png" }],
      }),
    ).toThrow("src");
    expect(() =>
      inspectKeshinModel({
        ...baseModel(),
        curves: { face: {}, mouth: {}, eyeR: {} },
      }),
    ).toThrow("curves.eyeL");
    expect(() => inspectKeshinModel({ ...baseModel(), keyEye: undefined })).toThrow("keyEye·keyMouth");
    expect(() => inspectKeshinModel({ ...baseModel(), keyMouth: undefined })).toThrow("keyEye·keyMouth");
    expect(() => inspectKeshinModel({
      ...baseModel(),
      layers: [{ src: "L000.png", w: 9999, h: 10 }],
    })).toThrow("w");
    expect(() => inspectKeshinModel({
      ...baseModel(),
      layers: [{ src: "L000.png", x: Number.NaN, y: 0 }],
    })).toThrow("x");
    expect(() => inspectKeshinModel({
      ...baseModel(),
      physics: [{ id: "bad", label: "<b>x</b>", cell: 32 }],
    })).toThrow("physics.label");
    expect(() => inspectKeshinModel({
      ...baseModel(),
      physics: [{ id: "bad", label: "ok", cell: 4 }],
    })).toThrow("physics.cell");
    expect(() => inspectKeshinModel({
      ...baseModel(),
      expr: JSON.parse('{"__proto__":{"eyeMul":1}}'),
    })).toThrow("__proto__");
    expect(() => inspectKeshinModel({
      ...baseModel(),
      faceExprs: JSON.parse('{"__proto__":{"mouth":"笑顔"}}'),
    })).toThrow("__proto__");
  });

  it("rejects layers whose gridMesh vertex count exceeds the 16-bit index buffer limit", () => {
    expect(keshinGridMeshVertexCount(3000, 3000, 8)).toBeGreaterThan(KESHIN_MAX_MESH_VERTICES);
    expect(() => inspectKeshinModel({
      ...baseModel(),
      layers: [{ name: "body", path: "上半身", src: "L000.png", w: 3000, h: 3000 }],
      physics: [{ id: "p0", type: "cloth", cell: 8, layers: ["body"] }],
    })).toThrow("16비트 인덱스");
    expect(() => inspectKeshinModel({
      ...baseModel(),
      layers: [{ name: "pinEye", path: "頭/ピン留め", src: "L000.png", w: 1200, h: 1200 }],
      pinEyes: { items: [{ layer: "pinEye" }] },
    })).toThrow("16비트 인덱스");
    expect(() => inspectKeshinModel({
      ...baseModel(),
      layers: [{ name: "鼻", path: "頭/顔/鼻", src: "L000.png", w: 2000, h: 2000 }],
    })).toThrow("16비트 인덱스");
    expect(() => inspectKeshinModel({
      ...baseModel(),
      layers: [{ name: "瞳ベースR", path: "頭/顔/瞳R", src: "L000.png", w: 3000, h: 3000 }],
    })).toThrow("16비트 인덱스");
    expect(inspectKeshinModel({
      ...baseModel(),
      layers: [{ name: "body", path: "上半身", src: "L000.png", w: 3000, h: 3000 }],
      physics: [{ id: "p0", type: "cloth", cell: 16, layers: ["body"] }],
    }).layerCount).toBe(1);
  });
});

describe("normalizeKeshinModel", () => {
  it("converts upstream faceExprs to expr without mutating source and preserves existing expr", () => {
    const raw: Record<string, unknown> = {
      ...baseModel(),
      faceExprs: {
        仰天: {
          mouth: "仰天",
          irisK: -0.72,
          eyeMul: 1.2,
          browY: 1,
          diffs: ["汗", 42],
          ignoredField: true,
        },
        激怒: { mouth: "激怒", eyeTilt: 1 },
        大泣き: { mouth: "大泣き", cheek: 0.4 },
        笑顔: { mouth: "笑顔" },
        にこ: { mouth: "にこ" },
        その他: { mouth: "custom_mouth" },
      },
      expr: {
        仰天: { eyeMul: 1.05, mouth: { round: 0.8 } },
      },
    };
    const before = structuredClone(raw);
    const normalized = normalizeKeshinModel(raw);
    expect(raw).toEqual(before);

    const expr = normalized.expr as Record<string, Record<string, unknown>>;
    expect(expr.仰天).toEqual({ eyeMul: 1.05, mouth: { round: 0.8 } });
    expect(expr.激怒).toEqual({ eyeTilt: 1, mouth: { he: 1 } });
    expect(expr.大泣き).toEqual({ cheek: 0.4, mouth: { wavy: 1 } });
    expect(expr.笑顔).toEqual({ mouth: { laugh: 1 } });
    expect(expr.にこ).toEqual({ mouth: { closed: 1 } });
    expect(expr.その他).toEqual({ mouth: { a: 1 } });

    const withoutOverride = normalizeKeshinModel({
      ...baseModel(),
      faceExprs: { 仰天: { mouth: "仰天", irisK: -0.5, diffs: ["汗", 1] } },
    });
    expect((withoutOverride.expr as Record<string, unknown>).仰天).toEqual({
      irisSize: -0.5,
      mouth: { round: 1 },
      diffs: ["汗"],
    });
  });

  it("URL-encodes layer src segments and omits prototype keys without mutating Object.prototype", () => {
    const normalized = normalizeKeshinModel({
      ...baseModel(),
      layers: [
        { src: "face#1.png" },
        { src: "sub dir/100% red hair.png" },
      ],
      faceExprs: JSON.parse('{"__proto__":{"mouth":"笑顔"},"正常":{"mouth":"toString"}}'),
    });
    const layers = normalized.layers as Array<{ src: string }>;
    expect(layers.map((l) => l.src)).toEqual(["face%231.png", "sub%20dir/100%25%20red%20hair.png"]);
    const expr = normalized.expr as Record<string, unknown>;
    expect(Object.getPrototypeOf(expr)).toBeNull();
    expect(expr.正常).toEqual({ mouth: { a: 1 } });
    expect(({} as Record<string, unknown>).mouth).toBeUndefined();
  });
});

describe("mapCharacterStateToKeshin", () => {
  it("maps Hermes states to expressions, lip-sync flag, and fps mode", () => {
    expect(mapCharacterStateToKeshin("idle")).toEqual({
      expressions: ["通常"],
      speaking: false,
      fpsMode: "idle",
    });
    expect(mapCharacterStateToKeshin("sleepy").fpsMode).toBe("idle");
    expect(mapCharacterStateToKeshin("speaking").speaking).toBe(true);
    expect(mapCharacterStateToKeshin("speaking").fpsMode).toBe("active");
    expect(mapCharacterStateToKeshin("awaiting-action").expressions[0]).toBe("びっくり");
    expect(mapCharacterStateToKeshin("done").expressions[0]).toBe("キラキラ");
    expect(mapCharacterStateToKeshin("celebrating").expressions[0]).toBe("キラキラ");
    expect(mapCharacterStateToKeshin("error").expressions[0]).toBe("青ざめ");
    expect(mapCharacterStateToKeshin("connection-error").expressions[0]).toBe("青ざめ");
    expect(mapCharacterStateToKeshin("tool-error").expressions[0]).toBe("困り");
    expect(mapCharacterStateToKeshin("typing")).toEqual({
      expressions: ["にこ", "通常"],
      speaking: false,
      fpsMode: "active",
      ambient: "typing",
    });
    expect(mapCharacterStateToKeshin("dragging")).toEqual({
      expressions: ["びっくり", "ぽかん", "にこ", "通常"],
      speaking: false,
      fpsMode: "active",
      ambient: "dragging",
    });
    expect(mapCharacterStateToKeshin("working").ambient).toBe("working");
    expect(mapCharacterStateToKeshin("thinking").ambient).toBe("thinking");
    expect(mapCharacterStateToKeshin("done").ambient).toBe("celebrating");
    expect(mapCharacterStateToKeshin("celebrating").ambient).toBe("celebrating");
    expect(mapCharacterStateToKeshin("sleepy").ambient).toBe("sleepy");
    expect(mapCharacterStateToKeshin("unknown")).toEqual({
      expressions: ["通常"],
      speaking: false,
      fpsMode: "idle",
    });
  });
});

describe("keshinHostUrl", () => {
  it("encodes non-ASCII and space pack names safely with model=m", () => {
    expect(keshinHostUrl("한글 팩")).toBe(
      `avatar://keshin/run/${encodeURIComponent("한글 팩")}/host.html?model=m&ui=0&bg=transparent&mode=mouse`,
    );
  });
});
