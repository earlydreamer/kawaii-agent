/** 공식 Desktop의 저장 이력 표시 경계: 모델 전용 행과 확장된 skill 본문을 그리지 않는다. */
export function sessionDisplayText(role: string, text: string, kind: unknown, rawMetadata: unknown): string | null {
  if (typeof kind === "string" && new Set([
    "hidden", "internal_notification", "model_switch", "async_delegation_complete", "process_complete",
    "auto_continue", "personality_switch", "failed_turn", "content_refused",
  ]).has(kind)) return null;
  let metadata = rawMetadata;
  if (typeof metadata === "string") {
    try { metadata = JSON.parse(metadata); } catch { return null; }
  }
  if (metadata && typeof metadata === "object" && (metadata as Record<string, unknown>).model_only === true) return null;
  if (role !== "user") return text;
  if (text.trimStart().startsWith("[System:") || /^\[Background process \S+ heartbeat #\d+ /.test(text.trim())) return null;
  // 오래된 서버의 skill 확장 메시지: 공식 activation marker로 호출명과 지시만 복원한다.
  const prefix = '[IMPORTANT: The user has invoked the ';
  if (text.startsWith(prefix)) {
    const name = /^\[IMPORTANT: The user has invoked the "([^"\r\n]+)"/.exec(text)?.[1].trim();
    if (!name || name.length > 100) return null;
    const bundle = text.includes(" skill bundle,");
    const marker = bundle ? "\nUser instruction: " : "The user has provided the following instruction alongside the skill invocation: ";
    const index = bundle ? text.indexOf(marker) : text.lastIndexOf(marker);
    let instruction = index < 0 ? "" : text.slice(index + marker.length);
    const end = bundle ? "\n\n[Loaded as part of the " : "\n\n[Runtime note:";
    const endIndex = instruction.indexOf(end);
    if (endIndex >= 0) instruction = instruction.slice(0, endIndex);
    // 알려진 완성 marker가 없는 단일 scaffold에서는 본문이 지시로 섞이지 않게 한다.
    if (!bundle && !text.includes("The full skill content is loaded below.]")) instruction = "";
    const label = name.startsWith("/") ? name : `/${name}`;
    return instruction.trim() ? `${label} ${instruction.trim().replace(/\s+/g, " ")}` : label;
  }
  if (/^\[IMPORTANT: The "[^"\r\n]+" skill is auto-loaded\./.test(text)) return null;
  return text;
}
