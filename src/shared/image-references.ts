import { userMessageDisplayText } from './user-message-text';

/** session-rewrite의 이미지 참조 규칙과 같게 이력에서 경로를 분리한다. */
export function extractImageRefs(raw: string): { cleanText: string; paths: string[] } {
  const paths: string[] = [];
  const projected = userMessageDisplayText(raw);
  const cleanText = projected.replace(/^@image:(?:"([^"\r\n]+)"|'([^'\r\n]+)'|`([^`\r\n]+)`|([^\r\n]+))\r?$|^\[Image attached at: ([^\]\r\n]+)\]\r?$(?:\r?\n\[screenshot\])?/gm,
    (_match, double, single, code, plain, legacy) => {
      const path = String(double || single || code || plain || legacy).trim();
      if (path) paths.push(path);
      return '';
    }).trim();
  return { cleanText, paths };
}
