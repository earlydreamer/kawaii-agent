import { userMessageDisplayText } from './user-message-text';

/** 숨긴 파일 context의 마지막 줄이 해당 파일 본문의 닫는 fence인지 확인한다. */
function endsWithClosedFileFence(prefix: string): boolean {
  const marker = /(?:^|\n)--- Attached Context ---\s*\n/.exec(prefix);
  if (!marker) return false;
  const lines = prefix.slice(marker.index + marker[0].length).split(/\r?\n/);
  let fence: { char: string; length: number; file: boolean } | undefined;
  let fileHeader = false;
  let lastClosedFile = false;
  for (const line of lines) {
    lastClosedFile = false;
    if (fence) {
      const closing = /^ {0,3}(`+|~+)\s*$/.exec(line);
      if (closing && closing[1][0] === fence.char && closing[1].length >= fence.length) {
        lastClosedFile = fence.file;
        fence = undefined;
      }
      continue;
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (opening) {
      fence = { char: opening[1][0], length: opening[1].length, file: fileHeader };
      fileHeader = false;
    } else {
      fileHeader = /^📄\s+@file:/u.test(line);
    }
  }
  return lastClosedFile && !fence;
}

/** session-rewrite의 이미지 참조 규칙과 같게 이력에서 경로를 분리한다. */
export function extractImageRefs(raw: string): { cleanText: string; paths: string[] } {
  const paths: string[] = [];
  // 공식 Desktop hydration의 저장 suffix: 연속된 이미지 힌트 뒤에 같은 수의 screenshot이 온다.
  // 실기 이력에서 파일 context의 닫는 fence 바로 뒤에는 일반 문장 한 줄이 이어지기도 한다.
  // 그 경우도 파일 본문 밖의 같은 형식만 보존한다.
  const terminal = /\r?\n\r?\n((?:\[Image attached(?: at)?: [^\r\n]+\]\r?\n)+)((?:\[screenshot\](?:\r?\n|$))+)$/u.exec(raw);
  const trailing = !terminal && /\r?\n\r?\n((?:\[Image attached(?: at)?: [^\r\n]+\]\r?\n)+)((?:\[screenshot\]\r?\n)+)([^\r\n]+)(?:\r?\n)?$/u.exec(raw);
  const trailingText = trailing && trailing[3].trim();
  const allowedTrailing = !!trailing && !!trailingText
    && !/^(?:\[Image attached(?: at)?:|\[screenshot\]|📄\s+@file:|--- Attached Context ---|`{3,}|~{3,})/u.test(trailingText)
    && endsWithClosedFileFence(raw.slice(0, trailing.index));
  const suffix = terminal || (allowedTrailing ? trailing : null);
  const suffixPaths = suffix ? [...suffix[1].matchAll(/^\[Image attached(?: at)?: ([^\r\n]+)\]\r?$/gm)].map(match => match[1].trim()) : [];
  const screenshotCount = suffix ? [...suffix[2].matchAll(/\[screenshot\]/g)].length : 0;
  const validSuffix = !!suffix && suffixPaths.length > 0 && suffixPaths.length === screenshotCount && suffixPaths.every(Boolean);
  const projected = userMessageDisplayText(validSuffix
    ? raw.slice(0, suffix!.index) + (suffix === trailing ? `\n\n${trailing![3]}` : '')
    : raw);
  const cleanText = projected.replace(/^@image:(?:"([^"\r\n]+)"|'([^'\r\n]+)'|`([^`\r\n]+)`|([^\r\n]+))\r?$|^\[Image attached at: ([^\]\r\n]+)\]\r?$(?:\r?\n\[screenshot\])?/gm,
    (_match, double, single, code, plain, legacy) => {
      const path = String(double || single || code || plain || legacy).trim();
      if (path) paths.push(path);
      return '';
    }).trim();
  if (validSuffix) {
    const visiblePaths = new Set(paths);
    paths.push(...suffixPaths.filter(path => !visiblePaths.has(path)));
  }
  return { cleanText, paths };
}
