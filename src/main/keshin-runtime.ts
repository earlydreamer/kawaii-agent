import { app } from "electron";
import { readFileSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import type { KeshinRuntime } from "../shared/keshin-compat";

export interface KeshinStaticResponse {
  body: Buffer;
  contentType: string;
}

const HOST_ALLOWED_FILES = new Set(["host.html", "host.css", "keshin-bridge.js"]);

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
};

const cachedAllowedVendorJs = new Map<string, Set<string>>();

function getVendorRoot(runtime: KeshinRuntime): string {
  const dirName = runtime === "upstream" ? "keshin2d-upstream" : "keshin2d-unlimited";
  return app.isPackaged
    ? join(process.resourcesPath, dirName)
    : join(app.getAppPath(), "vendor", dirName);
}

function getHostRoot(): string {
  return app.isPackaged
    ? join(process.resourcesPath, "keshin-host")
    : join(app.getAppPath(), "assets", "keshin-host");
}

/** Returns the directory holding built-in avatar packs bundled with the app. */
export function getBuiltinAvatarsRoot(): string {
  if (app.isPackaged) {
    return join(process.resourcesPath, "builtin-avatars");
  }
  const appPath = typeof app.getAppPath === "function" ? app.getAppPath() : process.cwd();
  return join(appPath, "assets", "builtin-avatars");
}

function getAllowedVendorJs(vendorRoot: string): Set<string> {
  const cached = cachedAllowedVendorJs.get(vendorRoot);
  if (cached) {
    return cached;
  }
  try {
    const manifestPath = join(vendorRoot, "MANIFEST.json");
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      files?: Array<{ path?: unknown }>;
    };
    const allowed = new Set<string>();
    for (const entry of parsed.files ?? []) {
      if (typeof entry.path === "string" && entry.path.startsWith("js/") && entry.path.endsWith(".js")) {
        allowed.add(entry.path);
      }
    }
    cachedAllowedVendorJs.set(vendorRoot, allowed);
    return allowed;
  } catch {
    return new Set();
  }
}

async function readContainedFile(root: string, relPath: string): Promise<KeshinStaticResponse | undefined> {
  const normalizedRoot = resolve(root);
  const candidate = resolve(normalizedRoot, relPath);
  if (candidate !== normalizedRoot && !candidate.startsWith(normalizedRoot + sep)) {
    return undefined;
  }
  const contentType = MIME_TYPES[extname(candidate).toLowerCase()];
  if (!contentType) return undefined;
  try {
    const [rootReal, targetReal] = await Promise.all([realpath(normalizedRoot), realpath(candidate)]);
    if (targetReal !== rootReal && !targetReal.startsWith(rootReal + sep)) return undefined;
    const info = await stat(targetReal);
    if (!info.isFile()) return undefined;
    const body = await readFile(targetReal);
    return { body, contentType };
  } catch {
    return undefined;
  }
}

/**
 * Resolves static host/vendor assets for the isolated `avatar://keshin/` protocol.
 * Only whitelisted host files and `MANIFEST.json`-listed `js/*.js` vendor files are served.
 */
export async function resolveKeshinStaticAsset(
  relPath: string,
  runtime: KeshinRuntime = "unlimited",
): Promise<KeshinStaticResponse | undefined> {
  if (!relPath || relPath.includes("\\") || relPath.startsWith("/") || relPath.includes("..")) {
    return undefined;
  }
  if (HOST_ALLOWED_FILES.has(relPath)) {
    return readContainedFile(getHostRoot(), relPath);
  }
  if (relPath.startsWith("js/")) {
    const vendorRoot = getVendorRoot(runtime);
    const allowed = getAllowedVendorJs(vendorRoot);
    if (!allowed.has(relPath)) return undefined;
    return readContainedFile(vendorRoot, relPath);
  }
  return undefined;
}
