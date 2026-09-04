import type { HermesSkill } from "../../shared/protocol";

export interface ComposerSlashToken {
  start: number;
  end: number;
  query: string;
}

export interface ComposerTokenReplacement {
  value: string;
  caret: number;
}

export function getSlashTokenAtCaret(value: string, caret: number): ComposerSlashToken | undefined {
  const position = Math.max(0, Math.min(caret, value.length));
  let start = position;
  let end = position;
  while (start > 0 && !/\s/u.test(value[start - 1] ?? "")) {
    start -= 1;
  }
  while (end < value.length && !/\s/u.test(value[end] ?? "")) {
    end += 1;
  }
  if (position <= start || value[start] !== "/") {
    return undefined;
  }
  return { start, end, query: value.slice(start + 1, end) };
}

export function filterSkills(skills: HermesSkill[], query: string): HermesSkill[] {
  const needle = query.toLowerCase();
  return skills.filter((skill) =>
    skill.name.toLowerCase().includes(needle) || (skill.description ?? "").toLowerCase().includes(needle),
  );
}

export function cycleAutocompleteIndex(index: number, direction: -1 | 1, length: number): number {
  if (length === 0) {
    return -1;
  }
  return ((index + direction) % length + length) % length;
}

export function replaceSlashToken(
  value: string,
  token: ComposerSlashToken,
  skillName: string,
): ComposerTokenReplacement {
  const suffix = value.slice(token.end);
  const hasTrailingSpace = suffix.startsWith(" ");
  const replacement = `/${skillName}${hasTrailingSpace ? "" : " "}`;
  return {
    value: `${value.slice(0, token.start)}${replacement}${suffix}`,
    caret: token.start + replacement.length + (hasTrailingSpace ? 1 : 0),
  };
}

export function shouldSubmitComposerKey(event: {
  key: string;
  shiftKey: boolean;
  isComposing?: boolean;
}): boolean {
  return event.key === "Enter" && !event.shiftKey && event.isComposing !== true;
}
