import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type {
  ConnectionProfile,
  ProfileResolutionSource,
  ResolvedConnection,
} from "../shared/protocol";
import { normalizeApiKey } from "./api-key";
import { normalizeBaseUrl } from "./transport/hermes-client";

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
 * Resolves a Hermes connection without making the client own Hermes runtime
 * state. Local attach follows the same active-profile precedence as Hermes
 * Desktop; remote connections remain explicit URL-based connections.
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

  resolve(connection: ConnectionProfile): ResolvedConnection {
    if (connection.mode === "remote") {
      return {
        baseUrl: normalizeBaseUrl(connection.baseUrl),
        profileId: connection.profileId,
        source: "remote",
      };
    }

    const active = this.resolveLocalProfile(connection);
    const baseUrl = this.resolveLocalBaseUrl(active.name);

    return {
      baseUrl,
      profileId: active.name,
      source: active.source,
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

  resolveLocalApiKey(profileId: string | undefined): string | undefined {
    const profileName = requireProfileName(profileId);
    return normalizeApiKey(readDotEnv(this.profileEnvPath(profileName)).API_SERVER_KEY);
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

  private resolveLocalBaseUrl(profileName: string): string {
    const envPath = this.profileEnvPath(profileName);
    const values = readDotEnv(envPath);
    const host = normalizeHost(values.API_SERVER_HOST ?? "127.0.0.1");
    const port = parsePort(values.API_SERVER_PORT, envPath);

    if (values.API_SERVER_ENABLED?.toLowerCase() === "false") {
      throw new Error(`Hermes profile '${profileName}'의 API server가 비활성화되어 있어.`);
    }

    return normalizeBaseUrl(`http://${host}:${port}`);
  }

  private profileEnvPath(profileName: string): string {
    const runtimeRoot = this.findRuntimeRoot();
    const profileRoot = profileName === "default"
      ? runtimeRoot
      : join(runtimeRoot, "profiles", profileName);
    return join(profileRoot, ".env");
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

function readDotEnv(path: string): Record<string, string> {
  if (!existsSync(path)) {
    throw new Error(`Hermes profile 설정을 찾지 못했어: ${path}`);
  }

  const values: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    values[match[1]] = stripQuotes(match[2]);
  }
  return values;
}

function stripQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
      return value.slice(1, -1);
    }
  }
  return value;
}

function normalizeHost(value: string): string {
  const host = value.trim();
  if (!host || host === "0.0.0.0" || host === "::" || host === "::0") {
    return "127.0.0.1";
  }
  if (/[^a-zA-Z0-9.:[\]-]/.test(host)) {
    throw new Error("Hermes API host 설정이 올바르지 않아.");
  }
  return host;
}

function parsePort(value: string | undefined, envPath: string): number {
  const port = Number.parseInt(value ?? "", 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Hermes API port 설정이 올바르지 않아: ${envPath}`);
  }
  return port;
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
