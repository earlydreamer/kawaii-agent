/**
 * 저장 히스토리의 user 메시지 표시 텍스트.
 *
 * 서버는 `prompt.submit` 시 context 참조를 확장해 `--- Attached Context ---`
 * (또는 `--- Context Warnings ---`) 블록을 프롬프트 끝에 붙이고, 그 확장 결과가
 * 히스토리에 그대로 저장된다. 표시할 때는 블록을 숨기고 안의 `@file:` 류 ref만
 * 본문에 없을 때 본문 앞으로 hoist한다 — 공식 Desktop의
 * `lib/chat-messages.ts` displayContentForMessage와 같은 규칙이다.
 */
const ATTACHED_CONTEXT_MARKER_RE = /(?:^|\n)--- Attached Context ---\s*\n/;
const CONTEXT_WARNINGS_RE = /(?:^|\n)--- Context Warnings ---[\s\S]*$/;
const CONTEXT_REF_RE = /@(file|folder|url|image|tool|terminal):(?:"[^"\n]+"|'[^'\n]+'|`[^`\n]+`|\S+)/g;

export function userMessageDisplayText(text: string): string {
  const marker = ATTACHED_CONTEXT_MARKER_RE.exec(text);
  if (!marker) return text.replace(CONTEXT_WARNINGS_RE, "").trim();
  const visible = text.slice(0, marker.index).replace(CONTEXT_WARNINGS_RE, "").trim();
  const attachedContext = text.slice(marker.index + marker[0].length);
  const refs = [...new Set([...attachedContext.matchAll(CONTEXT_REF_RE)].map((match) => match[0]))];
  const missing = refs.filter((ref) => !visible.includes(ref));
  return [missing.join("\n"), visible].filter(Boolean).join("\n\n") || visible;
}
