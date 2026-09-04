import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(process.cwd(), "src/renderer.css"), "utf8");
const characterSurface = css.match(/\.character-surface\s*\{(?<body>[\s\S]*?)\n\}/)?.groups?.body;

describe("character window outer edge", () => {
  it("keeps every visible-card margin at six pixels", () => {
    expect(characterSurface).toMatch(/\bmargin:\s*6px;/);
  });

  it("subtracts both margins from the viewport height", () => {
    expect(characterSurface).toMatch(/\bheight:\s*calc\(100vh - 12px\);/);
  });
});
