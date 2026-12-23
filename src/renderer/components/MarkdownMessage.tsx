import { useEffect, useRef, useState, type ReactNode } from "react";
import { sessionFileLinks, type SessionFileLink } from "../../shared/session-file-links";

const SCRIPT_LANGUAGES = new Set(["js", "jsx", "javascript", "ts", "tsx", "typescript"]);
const SCRIPT_KEYWORDS = new Set([
  "async", "await", "break", "case", "catch", "class", "const", "continue", "default", "do",
  "else", "export", "extends", "finally", "for", "from", "function", "if", "implements", "import",
  "interface", "let", "new", "of", "return", "switch", "throw", "try", "type", "var", "while", "yield",
]);
const SCRIPT_LITERALS = new Set(["false", "null", "true", "undefined"]);

function isSafeExternalHref(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function renderInline(text: string, keyPrefix = "inline"): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\[[^\]]+\]\([^)]+\)|`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) {
      nodes.push(text.slice(cursor, match.index));
    }

    const token = match[0];
    const key = `${keyPrefix}-${index++}`;
    const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link) {
      const [, label, href] = link;
      if (isSafeExternalHref(href)) {
        nodes.push(
          <a
            key={key}
            href={href}
            onClick={(event) => {
              event.preventDefault();
              void window.agentClient.openExternal(href);
            }}
          >
            {label}
          </a>,
        );
      } else {
        nodes.push(label);
      }
    } else if (token.startsWith("**")) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("`")) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    cursor = match.index + token.length;
  }

  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }

  return nodes;
}

function syntaxTokenClass(token: string): string | undefined {
  if (token.startsWith("//") || token.startsWith("/*")) return "token-comment";
  if (token.startsWith('"') || token.startsWith("'") || token.startsWith("`")) return "token-string";
  if (/^\d/.test(token)) return "token-number";
  if (SCRIPT_LITERALS.has(token)) return "token-literal";
  if (SCRIPT_KEYWORDS.has(token)) return "token-keyword";
  return undefined;
}

function highlightCode(code: string, language?: string): ReactNode {
  const normalized = language?.toLowerCase();
  if (!normalized || !SCRIPT_LANGUAGES.has(normalized)) {
    return code;
  }

  const pattern = /(\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b)/g;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = pattern.exec(code)) !== null) {
    if (match.index > cursor) nodes.push(code.slice(cursor, match.index));
    const token = match[0];
    const className = syntaxTokenClass(token);
    nodes.push(
      className ? <span key={`token-${index++}`} className={className}>{token}</span> : token,
    );
    cursor = match.index + token.length;
  }

  if (cursor < code.length) nodes.push(code.slice(cursor));
  return nodes;
}

function CodeBlock({ code, language }: { code: string; language?: string }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const safeLanguage = language?.match(/^[A-Za-z0-9_+-]+$/)?.[0];

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  async function copyCode() {
    if (timerRef.current) clearTimeout(timerRef.current);
    try {
      await navigator.clipboard.writeText(code);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
    timerRef.current = setTimeout(() => setCopyState("idle"), 2000);
  }

  const label = copyState === "copied" ? "복사됨" : copyState === "failed" ? "복사 실패" : "코드 복사";
  const text = copyState === "copied" ? "복사됨" : copyState === "failed" ? "복사 실패" : "복사";

  return (
    <div className="markdown-code-block">
      <div className="markdown-code-head">
        <span>{safeLanguage ?? "코드"}</span>
        <button type="button" className="markdown-copy-button" aria-label={label} onClick={() => void copyCode()}>
          {text}
        </button>
      </div>
      <div className="markdown-code-layers">
        <pre className="markdown-code-source">
          <code className={safeLanguage ? `language-${safeLanguage}` : undefined}>{code}</code>
        </pre>
        <pre className="markdown-code-highlight" aria-hidden="true">
          <code>{highlightCode(code, safeLanguage)}</code>
        </pre>
      </div>
    </div>
  );
}

function tableCells(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, "|"));
}

function tableHeader(line: string, separator?: string) {
  if (!line.includes("|") || !separator?.includes("|")) return undefined;
  const cells = tableCells(line), markers = tableCells(separator);
  if (cells.length !== markers.length || !markers.every(marker => /^:?-{3,}:?$/.test(marker))) return undefined;
  const align = markers.map((marker): "left" | "center" | "right" =>
    marker.endsWith(":") ? marker.startsWith(":") ? "center" : "right" : "left");
  return { cells, align };
}

function isStandaloneFileLink(line: string, fileCards: readonly SessionFileLink[]): boolean {
  if (!fileCards.length || !/^\s*\[[^\]\n]+\]\((<[^>\n]+>|[^)\n]+)\)\s*$/.test(line)) return false;
  const [link] = sessionFileLinks(line);
  return Boolean(link && fileCards.some(card => card.path === link.path && card.name === link.name));
}

function renderBlocks(text: string, fileCards: readonly SessionFileLink[]): ReactNode[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let index = 0;
  let blockIndex = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim() || isStandaloneFileLink(line, fileCards)) {
      index += 1;
      continue;
    }

    const fence = line.match(/^```([^\s`]*)\s*$/);
    if (fence) {
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test(lines[index])) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push(
        <CodeBlock key={`code-${blockIndex++}`} code={codeLines.join("\n")} language={fence[1] || undefined} />,
      );
      continue;
    }

    const table = tableHeader(line, lines[index + 1]);
    if (table) {
      const key = `table-${blockIndex++}`;
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && lines[index].includes("|")) {
        const cells = tableCells(lines[index]);
        if (cells.length !== table.cells.length) break;
        rows.push(cells);
        index += 1;
      }
      blocks.push(
        <div className="markdown-table-scroll" key={key} tabIndex={0} role="region" aria-label="답변 표">
          <table>
            <thead><tr>{table.cells.map((cell, col) => (
              <th key={col} scope="col" style={{ textAlign: table.align[col] }}>{renderInline(cell)}</th>
            ))}</tr></thead>
            <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, col) => (
              <td key={col} style={{ textAlign: table.align[col] }}>{renderInline(cell)}</td>
            ))}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const content = renderInline(heading[2], `heading-${blockIndex}`);
      const key = `heading-${blockIndex++}`;
      if (level === 1) blocks.push(<h1 key={key}>{content}</h1>);
      else if (level === 2) blocks.push(<h2 key={key}>{content}</h2>);
      else if (level === 3) blocks.push(<h3 key={key}>{content}</h3>);
      else if (level === 4) blocks.push(<h4 key={key}>{content}</h4>);
      else if (level === 5) blocks.push(<h5 key={key}>{content}</h5>);
      else blocks.push(<h6 key={key}>{content}</h6>);
      index += 1;
      continue;
    }

    if (/^[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^[-*+]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^[-*+]\s+/, ""));
        index += 1;
      }
      blocks.push(
        <ul key={`list-${blockIndex++}`}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item, `list-${blockIndex}-${itemIndex}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (index < lines.length && /^\d+\.\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\d+\.\s+/, ""));
        index += 1;
      }
      blocks.push(
        <ol key={`olist-${blockIndex++}`}>
          {items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item, `olist-${blockIndex}-${itemIndex}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    const paragraphLines = [line];
    index += 1;
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^```/.test(lines[index]) &&
      !/^(#{1,6})\s+/.test(lines[index]) &&
      !/^[-*+]\s+/.test(lines[index]) &&
      !/^\d+\.\s+/.test(lines[index]) &&
      !tableHeader(lines[index], lines[index + 1]) &&
      !isStandaloneFileLink(lines[index], fileCards)
    ) {
      paragraphLines.push(lines[index]);
      index += 1;
    }
    blocks.push(
      <p key={`paragraph-${blockIndex}`}>
        {renderInline(paragraphLines.join("\n"), `paragraph-${blockIndex++}`)}
      </p>,
    );
  }

  return blocks;
}

export function MarkdownMessage({ text, fileCards = [] }: { text: string; fileCards?: readonly SessionFileLink[] }) {
  return <div className="markdown-content">{renderBlocks(text, fileCards)}</div>;
}
