/** 데스크톱 메시지에 쓰는 Markdown 표시 범위를 모바일 표시용 데이터로 나눈다. */
export type MarkdownInline = { kind: 'text' | 'strong' | 'emphasis' | 'code'; text: string }
  | { kind: 'link'; text: string; href: string };
export type MarkdownBlock = { kind: 'paragraph'; content: MarkdownInline[] }
  | { kind: 'heading'; level: number; content: MarkdownInline[] }
  | { kind: 'list'; items: MarkdownInline[][] }
  | { kind: 'ordered-list'; items: Array<{ marker: string; content: MarkdownInline[] }> }
  | { kind: 'quote'; content: MarkdownInline[] }
  | { kind: 'code'; text: string; language?: string };

function safeExternalHref(href: string): boolean {
  if (/\s/.test(href)) return false;
  try { const url = new URL(href); return url.protocol === 'http:' || url.protocol === 'https:'; }
  catch { return false; }
}

/** 괄호가 들어간 주소도 닫는 괄호를 정확히 찾는다. 불완전하면 그대로 둔다. */
function linkAt(text: string, start: number): { end: number; label: string; href: string } | undefined {
  const labelEnd = text.indexOf(']', start + 1);
  if (labelEnd <= start + 1 || text[labelEnd + 1] !== '(' || /[\n\r\[]/.test(text.slice(start + 1, labelEnd))) return undefined;
  let depth = 1;
  for (let index = labelEnd + 2; index < text.length; index++) {
    const char = text[index];
    if (char === '\n' || char === '\r' || char === '\\') return undefined;
    if (char === '(') depth++;
    if (char === ')' && --depth === 0) return { end: index + 1, label: text.slice(start + 1, labelEnd), href: text.slice(labelEnd + 2, index) };
  }
  return undefined;
}

export function markdownInline(text: string): MarkdownInline[] {
  const out: MarkdownInline[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const index = match.index;
    if (index > cursor) out.push({ kind: 'text', text: text.slice(cursor, index) });
    const token = match[0];
    let slashes = 0;
    for (let before = index - 1; before >= 0 && text[before] === '\\'; before--) slashes++;
    const link = token === '[' && slashes % 2 === 0 ? linkAt(text, index) : undefined;
    if (link) {
      out.push(safeExternalHref(link.href) ? { kind: 'link', text: link.label, href: link.href }
        : { kind: 'text', text: text.slice(index, link.end) });
      cursor = link.end;
      pattern.lastIndex = link.end;
      continue;
    }
    if (token === '[') out.push({ kind: 'text', text: token });
    else if (token.startsWith('**')) out.push({ kind: 'strong', text: token.slice(2, -2) });
    else if (token.startsWith('`')) out.push({ kind: 'code', text: token.slice(1, -1) });
    else out.push({ kind: 'emphasis', text: token.slice(1, -1) });
    cursor = index + token.length;
  }
  if (cursor < text.length) out.push({ kind: 'text', text: text.slice(cursor) });
  return out;
}

export function markdownBlocks(text: string): MarkdownBlock[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: MarkdownBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index++; continue; }
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      const code: string[] = [];
      const closing = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`);
      const language = fence[2].trim().split(/\s+/)[0];
      index++;
      while (index < lines.length && !closing.test(lines[index])) code.push(lines[index++]);
      if (index < lines.length) index++;
      out.push({ kind: 'code', text: code.join('\n'), ...(language ? { language } : {}) });
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) { out.push({ kind: 'heading', level: heading[1].length, content: markdownInline(heading[2]) }); index++; continue; }
    if (/^ {0,3}\d{1,9}[.)]\s+/.test(line)) {
      const items: Array<{ marker: string; content: MarkdownInline[] }> = [];
      while (index < lines.length) {
        const item = /^ {0,3}(\d{1,9}[.)])\s+(.+)$/.exec(lines[index]);
        if (!item) break;
        items.push({ marker: item[1], content: markdownInline(item[2]) }); index++;
      }
      if (items.length) { out.push({ kind: 'ordered-list', items }); continue; }
    }
    if (/^ {0,3}>\s?/.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && /^ {0,3}>\s?/.test(lines[index])) quoted.push(lines[index++].replace(/^ {0,3}>\s?/, ''));
      out.push({ kind: 'quote', content: markdownInline(quoted.join('\n')) });
      continue;
    }
    if (/^[-*+]\s+/.test(line)) {
      const items: MarkdownInline[][] = [];
      while (index < lines.length && /^[-*+]\s+/.test(lines[index])) items.push(markdownInline(lines[index++].replace(/^[-*+]\s+/, '')));
      out.push({ kind: 'list', items });
      continue;
    }
    const paragraph = [line];
    index++;
    while (index < lines.length && lines[index].trim() && !/^ {0,3}(`{3,}|~{3,})/.test(lines[index])
      && !/^(#{1,6})\s+/.test(lines[index]) && !/^[-*+]\s+/.test(lines[index])
      && !/^ {0,3}\d{1,9}[.)]\s+/.test(lines[index]) && !/^ {0,3}>\s?/.test(lines[index])) paragraph.push(lines[index++]);
    out.push({ kind: 'paragraph', content: markdownInline(paragraph.join('\n')) });
  }
  return out;
}
