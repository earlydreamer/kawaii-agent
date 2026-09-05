import { describe, expect, it } from "vitest";
import type { HermesSkill } from "../../shared/protocol";
import {
  cycleAutocompleteIndex,
  filterSkills,
  getSlashTokenAtCaret,
  replaceSlashToken,
  shouldSubmitComposerKey,
} from "./composer";

describe("composer slash token helpers", () => {
  it("finds a slash token around the caret", () => {
    expect(getSlashTokenAtCaret("앞 /Res 뒤", 5)).toEqual({ start: 2, end: 6, query: "Res" });
    expect(getSlashTokenAtCaret("앞 foo/bar 뒤", 8)).toBeUndefined();
  });

  it("filters skill names and descriptions without case sensitivity", () => {
    const skills: HermesSkill[] = [
      { name: "research", description: "자료를 조사해." },
      { name: "build", description: "코드를 만들어." },
    ];

    expect(filterSkills(skills, "RESE")).toEqual([skills[0]]);
    expect(filterSkills(skills, "만들어")).toEqual([skills[1]]);
    expect(filterSkills(skills, "")).toEqual(skills);
  });

  it("cycles and replaces only the active token", () => {
    const value = "앞 /res 뒤";
    const token = getSlashTokenAtCaret(value, 5);

    expect(cycleAutocompleteIndex(0, -1, 3)).toBe(2);
    expect(cycleAutocompleteIndex(2, 1, 3)).toBe(0);
    expect(replaceSlashToken(value, token!, "research")).toEqual({
      value: "앞 /research 뒤",
      caret: 12,
    });
    expect(replaceSlashToken("/res\n뒤", getSlashTokenAtCaret("/res\n뒤", 4)!, "research")).toEqual({
      value: "/research \n뒤",
      caret: 10,
    });
    expect(replaceSlashToken("/research ", getSlashTokenAtCaret("/research ", 9)!, "research")).toEqual({
      value: "/research ",
      caret: 10,
    });
  });
});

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
