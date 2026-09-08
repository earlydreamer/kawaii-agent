import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type {
  ConnectionProfile,
  ProfileResolutionSource,
} from "../shared/protocol";

const PROFILE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export interface ProfileResolverOptions {
  runtimeRoot?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export interface ActiveProfile {
  name: string;
  source: Extract<ProfileResolutionSource, "desktop-preference" | "active-profile" | "fallback">;
}

/**
 * Resolves the local Gateway profile and installation root using the same
 * active-profile precedence as Hermes Desktop. No API endpoint/key is read.
 */
export class HermesProfileResolver {
  private readonly options: Required<Pick<ProfileResolverOptions, "homeDir" | "env" | "platform">> &
    Pick<ProfileResolverOptions, "runtimeRoot">;

  constructor(options: ProfileResolverOptions = {}) {
    this.options = {
      runtimeRoot: options.runtimeRoot,
      homeDir: options.homeDir ?? homedir(),
      env: options.env ?? process.env,
      platform: options.platform ?? process.platform,
    };
  }

  // Gateway startup needs profile identity without reading API_SERVER_*.
  resolveLocalProfile(connection: Pick<ConnectionProfile, "routing" | "profileId">) {
    return connection.routing === "pinned"
      ? { name: requireProfileName(connection.profileId), source: "pinned" as const }
      : this.resolveActiveProfile();
  }

  resolveActiveProfile(): ActiveProfile {
    const runtimeRoot = this.findRuntimeRoot();
    const desktopPreferencePath = join(runtimeRoot, "desktop", "user-data", "active-profile.json");
    const desktopPreference = readJsonProfile(desktopPreferencePath);
    if (desktopPreference) {
      return { name: desktopPreference, source: "desktop-preference" };
    }

    const activeProfilePath = join(runtimeRoot, "active_profile");
    const activeProfile = readTextProfile(activeProfilePath);
    if (activeProfile) {
      return { name: activeProfile, source: "active-profile" };
    }

    // Charlotte is the user's main support profile and the safe fallback for
    // a local client when Hermes has no explicit active-profile pointer.
    return { name: "charlotte", source: "fallback" };
  }

  findRuntimeRoot(): string {
    const candidates = uniquePaths([
      this.options.runtimeRoot,
      this.options.env.HERMES_RUNTIME_ROOT,
      inferRuntimeRoot(this.options.env.HERMES_HOME),
      ...(this.options.platform === "win32" ? ["<hermes-runtime>"] : []),
      join(this.options.homeDir, ".hermes"),
    ]);

    const root = candidates.find((candidate) => isHermesRuntimeRoot(candidate));
    if (!root) {
      throw new Error(
        "Hermes runtime root를 찾지 못했어. HERMES_RUNTIME_ROOT를 설정하거나 Hermes runtime을 설치해줘.",
      );
    }
    return root;
  }


}

function requireProfileName(value: string | undefined): string {
  const name = value?.trim();
  if (!name || !PROFILE_NAME_RE.test(name)) {
    throw new Error("고정 연결을 사용하려면 유효한 Hermes profile ID가 필요해.");
  }
  return name;
}

function readJsonProfile(path: string): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { profile?: unknown };
    return normalizeProfileValue(parsed.profile);
  } catch {
    return undefined;
  }
}

function readTextProfile(path: string): string | undefined {
  try {
    return normalizeProfileValue(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function normalizeProfileValue(value: unknown): string | undefined {
  const name = typeof value === "string" ? value.trim() : "";
  return name && (name === "default" || PROFILE_NAME_RE.test(name)) ? name : undefined;
}

function inferRuntimeRoot(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  const candidate = resolve(value);
  const name = basename(candidate).toLowerCase();
  const parent = basename(dirname(candidate)).toLowerCase();
  if (parent === "profiles") return dirname(dirname(candidate));
  if (name === "profiles") return dirname(candidate);
  return candidate;
}

function isHermesRuntimeRoot(path: string | undefined): path is string {
  if (!path) return false;
  return existsSync(join(path, "profiles")) || existsSync(join(path, "active_profile"));
}

function uniquePaths(paths: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const path of paths) {
    if (!path) continue;
    const normalized = resolve(path);
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
  }
  return result;
}
