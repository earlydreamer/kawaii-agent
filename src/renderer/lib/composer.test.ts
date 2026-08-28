import { describe, expect, it } from "vitest";
import { shouldSubmitComposerKey } from "./composer";

describe("shouldSubmitComposerKey", () => {
  it("submits on Enter without Shift", () => {
    expect(shouldSubmitComposerKey({ key: "Enter", shiftKey: false })).toBe(true);
  });

  it("keeps Shift+Enter as a newline", () => {
    expect(shouldSubmitComposerKey({ key: "Enter", shiftKey: true })).toBe(false);
  });

  it("does not submit while an IME composition is active", () => {
    expect(shouldSubmitComposerKey({ key: "Enter", shiftKey: false, isComposing: true })).toBe(false);
  });
});
