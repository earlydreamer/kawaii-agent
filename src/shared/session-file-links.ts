export interface SessionFileLink { path: string; name: string }
export interface SessionFilePreview { text: string; byteSize: number; truncated: boolean; binary?: boolean }
export interface SessionFileSaveResult { saved: boolean; path?: string }

/** Only explicit file links in assistant prose; never scan code or remote URLs. */
export function sessionFileLinks(text: string): SessionFileLink[] {
  let fence: string | undefined;
  const prose = text.split(/\r?\n/).filter((line) => {
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = undefined;
      return false;
    }
    return !fence;
  }).join("\n").replace(/`[^`]*`/g, "");
  const links = new Map<string, SessionFileLink>();
  for (const match of prose.matchAll(/(?<!!)\[([^\]\n]+)\]\((<[^>\n]+>|[^)\n]+)\)/g)) {
    let path = match[2].trim().replace(/^<(.+)>$/, "$1");
    if (path.startsWith("file:")) {
      try {
        const url = new URL(path);
        if (url.hostname || url.search || url.hash) continue;
        path = decodeURIComponent(url.pathname).replace(/^\/([A-Za-z]:[\/])/, "$1");
      } catch { continue; }
    } else {
      try { path = decodeURIComponent(path); } catch { continue; }
    }
    if (path.length > 4096 || /[\x00-\x1f]/.test(path)
      || !(path.startsWith("/") && !path.startsWith("//") || /^[A-Za-z]:[\\/]/.test(path))) continue;
    if (!links.has(path)) links.set(path, { path, name: match[1] });
  }
  return [...links.values()];
}
