import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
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
  readWindowsHome?: () => string | undefined;
}

export interface ActiveProfile {
  name: string;
  source: Extract<ProfileResolutionSource, "desktop-preference" | "active-profile" | "fallback">;
}

export interface LocalGatewayTarget {
  runtimeRoot: string;
  sourceRoot: string;
  profileHome: string;
  profileId: string;
  source: Exclude<ProfileResolutionSource, "remote">;
  targetId: string;
}

/** Stored sessions belong to the installation/profile, not its temporary port. */
export function resolveLocalGatewayTarget(
  connection: Pick<ConnectionProfile, "routing" | "profileId">,
  resolver: Pick<HermesProfileResolver, "findRuntimeRoot" | "resolveLocalProfile"> = new HermesProfileResolver(),
  env: NodeJS.ProcessEnv = process.env,
  sourceOverride?: string,
): LocalGatewayTarget {
  const profile = resolver.resolveLocalProfile(connection);
  const runtimeRoot = resolveHermesPath(resolver.findRuntimeRoot());
  const sourceRoot = resolveHermesPath(sourceOverride ?? (env.HERMES_DESKTOP_HERMES_ROOT?.trim() || join(runtimeRoot, "hermes-agent")));
  const profileHome = profile.name === "default" ? runtimeRoot : join(runtimeRoot, "profiles", profile.name);
  const paths = [runtimeRoot, sourceRoot, profileHome].map((path) => process.platform === "win32" ? path.toLowerCase() : path);
  const targetId = createHash("sha256").update(JSON.stringify([...paths, profile.name])).digest("hex");
  return { runtimeRoot, sourceRoot, profileHome, profileId: profile.name, source: profile.source, targetId };
}

/**
 * Resolves the local Gateway profile and installation root using the same
 * active-profile precedence as Hermes Desktop. No API endpoint/key is read.
 */
export class HermesProfileResolver {
  private readonly options: Required<Pick<ProfileResolverOptions, "homeDir" | "env" | "platform">> &
    Pick<ProfileResolverOptions, "runtimeRoot" | "readWindowsHome">;

  constructor(options: ProfileResolverOptions = {}) {
    this.options = {
      runtimeRoot: options.runtimeRoot,
      homeDir: options.homeDir ?? homedir(),
      env: options.env ?? process.env,
      platform: options.platform ?? process.platform,
      readWindowsHome: options.readWindowsHome,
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
    for (const directory of this.desktopPreferenceDirectories(runtimeRoot)) {
      const preference = readJsonProfile(join(directory, "active-profile.json"));
      if (!preference) continue;
      if (preference.profile !== null) return { name: preference.profile, source: "desktop-preference" };
      // A current Desktop preference of null defers to the CLI pointer, not
      // to a stale preference left in the legacy Desktop directory.
      break;
    }

    const activeProfilePath = join(runtimeRoot, "active_profile");
    const activeProfile = readTextProfile(activeProfilePath);
    if (activeProfile) {
      return { name: activeProfile, source: "active-profile" };
    }

    validateProfilesDirectory(runtimeRoot);
    return { name: "default", source: "fallback" };
  }

  findRuntimeRoot(): string {
    const { env, homeDir, platform } = this.options;
    const explicit = this.options.runtimeRoot?.trim() || env.HERMES_RUNTIME_ROOT?.trim();
    const home = env.HERMES_HOME?.trim();
    const desktopOverride = env.HERMES_DESKTOP_USER_DATA_DIR?.trim();
    const registryHome = !explicit && !home && !desktopOverride && platform === "win32"
      ? (this.options.readWindowsHome ?? readWindowsHermesHome)()?.trim() : undefined;
    const requested = explicit ? resolveHermesPath(explicit)
      : home ? inferRuntimeRoot(home)
      : desktopOverride ? join(resolveHermesPath(desktopOverride), "hermes-home")
      : registryHome ? inferRuntimeRoot(registryHome) : undefined;
    if (requested) {
      if (!isHermesRuntimeRoot(requested)) {
        throw new Error(`지정한 Hermes 홈을 사용할 수 없어요: ${requested}. 경로와 설치 상태를 확인해주세요.`);
      }
      return requested;
    }
    const candidates = uniquePaths([
      ...(platform === "win32" ? [join(env.LOCALAPPDATA || join(homeDir, "AppData", "Local"), "hermes")] : []),
      join(homeDir, ".hermes"),
    ], platform);

    const root = candidates.find((candidate) => isHermesRuntimeRoot(candidate));
    if (!root) {
      throw new Error(
        "Hermes runtime root를 찾지 못했어요. HERMES_RUNTIME_ROOT를 설정하거나 Hermes runtime을 설치해주세요.",
      );
    }
    return root;
  }

  private desktopPreferenceDirectories(runtimeRoot: string): string[] {
    const { env, homeDir, platform } = this.options;
    if (env.HERMES_DESKTOP_USER_DATA_DIR?.trim()) {
      return [resolveHermesPath(env.HERMES_DESKTOP_USER_DATA_DIR)];
    }
    const appData = platform === "win32" ? env.APPDATA || join(homeDir, "AppData", "Roaming")
      : platform === "darwin" ? join(homeDir, "Library", "Application Support")
      : env.XDG_CONFIG_HOME || join(homeDir, ".config");
    return uniquePaths([join(appData, "Hermes"), join(runtimeRoot, "desktop", "user-data")], platform);
  }
}

/** Read only the current user's Hermes home; Explorer can have stale env. */
function readWindowsHermesHome(): string | undefined {
  if (process.platform !== "win32") return undefined;
  try {
    return execFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); [Environment]::GetEnvironmentVariable('HERMES_HOME', 'User')"],
      { encoding: "utf8", windowsHide: true, timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  } catch { return undefined; }
}

export function resolveHermesPath(value: string): string {
  const path = value.trim();
  if (!isAbsolute(path) || (process.platform === "win32" && !/^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(path))) {
    throw new Error("Hermes 경로에는 현재 운영체제의 절대 경로를 지정해주세요.");
  }
  return resolve(path);
}

function requireProfileName(value: string | undefined): string {
  const name = value?.trim();
  if (!name || !PROFILE_NAME_RE.test(name)) {
    throw new Error("고정 연결을 사용하려면 유효한 Hermes profile ID가 필요해요.");
  }
  return name;
}

function readJsonProfile(path: string): { profile: string | null } | undefined {
  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Hermes Desktop 프로필 선택 파일을 읽지 못했어요: ${path}`);
  }
  try {
    const parsed = JSON.parse(contents) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
      || !Object.prototype.hasOwnProperty.call(parsed, "profile")) throw new Error();
    const value = (parsed as { profile: unknown }).profile;
    if (value === null) return { profile: null };
    if (typeof value !== "string") throw new Error();
    const profile = normalizeProfileValue(value);
    if (!profile) throw new Error();
    return { profile };
  } catch {
    throw new Error(`Hermes Desktop 프로필 선택 파일을 읽지 못했어요: ${path}`);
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
  const candidate = resolveHermesPath(value);
  const name = basename(candidate).toLowerCase();
  const parent = basename(dirname(candidate)).toLowerCase();
  if (parent === "profiles") return dirname(dirname(candidate));
  if (name === "profiles") return dirname(candidate);
  return candidate;
}

function isHermesRuntimeRoot(path: string | undefined): path is string {
  if (!path) return false;
  return isPathKind(join(path, "profiles"), "directory")
    || isPathKind(join(path, "active_profile"), "file")
    || isPathKind(join(path, "config.yaml"), "file")
    || isPathKind(join(path, "hermes-agent", "hermes_cli", "main.py"), "file");
}

function validateProfilesDirectory(runtimeRoot: string): void {
  try {
    readdirSync(join(runtimeRoot, "profiles"));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOTDIR") throw new Error(`Hermes profiles 경로를 디렉터리로 읽을 수 없어요: ${join(runtimeRoot, "profiles")}`);
  }
}

function isPathKind(path: string, kind: "file" | "directory"): boolean {
  try { const stat = statSync(path); return kind === "file" ? stat.isFile() : stat.isDirectory(); }
  catch { return false; }
}

function uniquePaths(paths: Array<string | undefined>, platform: NodeJS.Platform): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const path of paths) {
    if (!path) continue;
    const normalized = resolve(path);
    const key = platform === "win32" ? normalized.toLowerCase() : normalized;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
  }
  return result;
}
