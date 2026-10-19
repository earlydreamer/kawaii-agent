import { REASONING_EFFORTS } from "./model-options";

/** v0.22.2 commands.py / methods_config_set.py / Desktop slash.ts의 채택한 세션 표면. */
export const SESSION_COMMANDS = ["reasoning", "fast", "undo", "retry", "compress", "compact"] as const;
export type SessionCommand = { name: typeof SESSION_COMMANDS[number]; arg: string };
export interface SessionCommandResult {
  output?: string;
  prefill?: string;
  receipt?: { runId: string; text: string };
}

export function parseSessionCommand(text: string): SessionCommand | undefined {
  const match = /^\s*\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text);
  if (!match || !SESSION_COMMANDS.includes(match[1].toLowerCase() as SessionCommand["name"])) return;
  const name = match[1].toLowerCase() as SessionCommand["name"];
  let arg = (match[2] ?? "").trim();
  const parts = arg.split(/\s+/).filter(Boolean);
  if (parts.some(word => ["--global", "-g"].includes(word.toLowerCase()))
    || (["reasoning", "fast"].includes(name) && parts.some(word => word.toLowerCase() === "global"))) {
    throw new Error("이번 명령은 현재 세션 범위만 지원해. 전역 옵션을 제거해줘. 입력은 그대로 남겨 뒀어.");
  }
  if (name === "reasoning" || name === "fast") {
    arg = parts.filter(word => !["--session", "-s", "session"].includes(word.toLowerCase())).join(" ").toLowerCase();
    if (name === "reasoning" && arg && !REASONING_EFFORTS.includes(arg as typeof REASONING_EFFORTS[number])) {
      throw new Error("추론 강도만 세션에서 바꿀 수 있어. show/hide/full/clamp 같은 표시 명령은 이 안정판에서 공유 설정을 바꾸므로 지원하지 않아. 입력은 그대로 남겨 뒀어.");
    }
    if (name === "fast" && !["", "toggle", "status", "normal", "fast", "auto", "cold", "ultrafast", "ultra", "on", "off"].includes(arg)) {
      throw new Error("/fast [normal|fast|auto|cold|ultrafast|status]로 입력해줘. 입력은 그대로 남겨 뒀어.");
    }
  } else if ((name === "retry" && arg) || (name === "undo" && arg && (!/^[+-]?\d+$/.test(arg) || !Number.isSafeInteger(Number(arg))))) {
    throw new Error("/retry 또는 /undo [N]으로 입력해줘. 입력은 그대로 남겨 뒀어.");
  }
  return { name, arg };
}
