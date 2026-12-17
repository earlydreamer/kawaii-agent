import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(process.cwd(), "src/renderer.css"), "utf8");
const characterSurface = css.match(/\.character-surface\s*\{(?<body>[\s\S]*?)\n\}/)?.groups?.body;
const convSheet = css.match(/\.conv-sheet\s*\{(?<body>[\s\S]*?)\n\}/)?.groups?.body;

describe("character window outer edge", () => {
  it("keeps every visible-card margin at six pixels", () => {
    expect(characterSurface).toMatch(/\bmargin:\s*6px;/);
  });

  it("subtracts both margins from the viewport height", () => {
    expect(characterSurface).toMatch(/\bheight:\s*calc\(100vh - 12px\);/);
  });
});

describe("together-mode conversation sheet", () => {
  it("overlays the stage as an absolutely positioned bottom sheet", () => {
    expect(convSheet).toMatch(/\bposition:\s*absolute;/);
    expect(convSheet).toMatch(/\bbottom:\s*0;/);
  });

  it("defines peek, half and full snap heights", () => {
    expect(css).toMatch(/\[data-snap="peek"\]\s+\.conv-sheet\s*\{[^}]*height:\s*200px/);
    expect(css).toMatch(/\[data-snap="half"\]\s+\.conv-sheet\s*\{[^}]*height:\s*62%/);
    expect(css).toMatch(/\[data-snap="full"\]\s+\.conv-sheet\s*\{[^}]*height:\s*100%/);
  });

  it("docks the conversation beside the stage at wide widths", () => {
    const wide = css.match(/@media\s*\(min-width:\s*840px\)\s*\{(?<body>[\s\S]*)$/m)?.groups?.body;
    expect(wide).toBeTruthy();
    expect(wide).toMatch(/\.conv-sheet\s*\{[^}]*position:\s*static/);
    expect(wide).toMatch(/\.backstage-extra\s*\{[^}]*display:\s*block/);
  });

  it("keeps the composer card inside the sheet with an always-visible send row", () => {
    const card = css.match(/\.composer-card\s*\{(?<body>[\s\S]*?)\n\}/)?.groups?.body;
    expect(card).toMatch(/\bflex:\s*0 0 auto;/);
    expect(css).toMatch(/\.composer-bar\s*\{/);
  });
});
