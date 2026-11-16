import { userMessageDisplayText } from './user-message-text';

/** session-rewrite의 이미지 참조 규칙과 같게 이력에서 경로를 분리한다. */
export function extractImageRefs(raw: string): { cleanText: string; paths: string[] } {
  const paths: string[] = [];
  // 공식 Desktop hydration의 저장 suffix: 연속된 이미지 힌트 뒤에 같은 수의 screenshot이 온다.
  // 숨겨지는 context의 중간 문장은 읽지 않고, 전체 원문의 끝에 붙은 형식만 먼저 보존한다.
  const suffix = /\r?\n\r?\n((?:\[Image attached(?: at)?: [^\r\n]+\]\r?\n)+)((?:\[screenshot\](?:\r?\n|$))+)$/u.exec(raw);
  const suffixPaths = suffix ? [...suffix[1].matchAll(/^\[Image attached(?: at)?: ([^\r\n]+)\]\r?$/gm)].map(match => match[1].trim()) : [];
  const screenshotCount = suffix ? [...suffix[2].matchAll(/\[screenshot\]/g)].length : 0;
  const validSuffix = !!suffix && suffixPaths.length > 0 && suffixPaths.length === screenshotCount && suffixPaths.every(Boolean);
  const projected = userMessageDisplayText(validSuffix ? raw.slice(0, suffix!.index) : raw);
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
