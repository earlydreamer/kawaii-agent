import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HermesProfileResolver, resolveLocalGatewayTarget } from "./profile-resolver";

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    if (!resolve(root).startsWith(`${resolve(tmpdir())}${sep}agent-surface-hermes-`)) throw new Error("Unexpected test directory");
    rmSync(root, { recursive: true, force: true });
  }
});

function writePreference(directory: string, profile: string | null): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "active-profile.json"), JSON.stringify({ profile }));
}

describe("installation discovery", () => {
  it("keeps local session identity stable across routing sources but separates home, code installation and profile", () => {
    const runtimeRoot = createRuntime();
    const connection = { routing: "pinned" as const, profileId: "default" };
    // Empty env alone still lets Desktop preference lookup use the real user home.
    const resolver = new HermesProfileResolver({ runtimeRoot, homeDir: runtimeRoot, env: {} });
    const original = resolveLocalGatewayTarget(connection, resolver, {});
    expect(resolveLocalGatewayTarget({ routing: "follow-active" }, resolver, {}).targetId).toBe(original.targetId);
    expect(resolveLocalGatewayTarget(connection, resolver, { API_SERVER_PORT: "9122" }).targetId).toBe(original.targetId);
    expect(resolveLocalGatewayTarget(connection, resolver, {}, join(runtimeRoot, "other-source")).targetId).not.toBe(original.targetId);
    expect(resolveLocalGatewayTarget({ ...connection, profileId: "charlotte" }, resolver, {}).targetId).not.toBe(original.targetId);
    expect(resolveLocalGatewayTarget(connection, new HermesProfileResolver({ runtimeRoot: createRuntime(), homeDir: runtimeRoot, env: {} }), {}).targetId).not.toBe(original.targetId);
    expect(original.profileHome).toBe(runtimeRoot);
  });

  it("finds the Windows installer home without shell-only environment variables", () => {
    const homeDir = createRuntime();
    const localAppData = join(homeDir, "Local AppData 한글");
    const installed = join(localAppData, "hermes");
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, "config.yaml"), "# default profile");
    const resolver = new HermesProfileResolver({ platform: "win32", homeDir,
      env: { LOCALAPPDATA: localAppData }, readWindowsHome: () => undefined });
    expect(resolver.findRuntimeRoot()).toBe(installed);
  });

  it("keeps legacy home discovery when no Windows installer home exists", () => {
    const homeDir = createRuntime();
    const legacy = join(homeDir, ".hermes");
    mkdirSync(legacy);
    writeFileSync(join(legacy, "config.yaml"), "# existing home");
    expect(new HermesProfileResolver({ platform: "win32", homeDir, env: {}, readWindowsHome: () => undefined }).findRuntimeRoot()).toBe(legacy);
  });

  it("reads the current Windows user home when the launcher's environment is stale", () => {
    const runtime = createRuntime();
    const readWindowsHome = vi.fn(() => runtime);
    expect(new HermesProfileResolver({ platform: "win32", homeDir: runtime, env: {}, readWindowsHome }).findRuntimeRoot()).toBe(runtime);
    const explicit = createRuntime();
    expect(new HermesProfileResolver({ platform: "win32", homeDir: runtime, env: { HERMES_HOME: explicit }, readWindowsHome }).findRuntimeRoot()).toBe(explicit);
    expect(readWindowsHome).toHaveBeenCalledTimes(1);
  });

  it.each(["HERMES_RUNTIME_ROOT", "HERMES_HOME"])("does not silently replace an invalid explicit %s", (key) => {
    const valid = createRuntime();
    const env = { HERMES_HOME: valid, [key]: join(valid, "missing") };
    expect(() => new HermesProfileResolver({ env, homeDir: valid }).findRuntimeRoot()).toThrow("지정한 Hermes 홈");
  });

  it("accepts a default-only home and a pinned default profile without named profiles", () => {
    const homeDir = createRuntime();
    const runtimeRoot = join(homeDir, "default-only");
    mkdirSync(runtimeRoot);
    writeFileSync(join(runtimeRoot, "config.yaml"), "# configured default");
    const resolver = new HermesProfileResolver({ runtimeRoot, homeDir, env: {} });
    expect(resolver.findRuntimeRoot()).toBe(runtimeRoot);
    expect(resolver.resolveLocalProfile({ routing: "pinned", profileId: "default" })).toEqual({ name: "default", source: "pinned" });
  });

  it("follows the default profile in a default-only home without named profiles", () => {
    const homeDir = createRuntime();
    const runtimeRoot = join(homeDir, "default-only");
    mkdirSync(runtimeRoot);
    writeFileSync(join(runtimeRoot, "config.yaml"), "# configured default");
    const resolver = new HermesProfileResolver({ runtimeRoot, homeDir, env: {} });
    expect(resolver.resolveLocalProfile({ routing: "follow-active" })).toEqual({ name: "default", source: "fallback" });
  });

  it("does not accept an ordinary file named profiles as a runtime directory", () => {
    const homeDir = createRuntime();
    const runtimeRoot = join(homeDir, "not-a-runtime");
    mkdirSync(runtimeRoot);
    writeFileSync(join(runtimeRoot, "profiles"), "not a directory");
    expect(() => new HermesProfileResolver({ runtimeRoot, homeDir, env: {} }).findRuntimeRoot()).toThrow("지정한 Hermes 홈");
  });

  it("rejects a profiles file in an otherwise valid default home", () => {
    const homeDir = createRuntime();
    const runtimeRoot = join(homeDir, "malformed-default-only");
    mkdirSync(runtimeRoot);
    writeFileSync(join(runtimeRoot, "config.yaml"), "# configured default");
    writeFileSync(join(runtimeRoot, "profiles"), "not a directory");
    expect(() => new HermesProfileResolver({ runtimeRoot, homeDir, env: {} }).resolveActiveProfile()).toThrow("profiles 경로");
  });

  it("normalizes a profile-scoped HERMES_HOME without making cwd part of discovery", () => {
    const root = createRuntime();
    expect(new HermesProfileResolver({ homeDir: root, env: { HERMES_HOME: join(root, "profiles", "work") } }).findRuntimeRoot()).toBe(root);
    expect(() => new HermesProfileResolver({ homeDir: root, env: { HERMES_HOME: "relative/home" } }).findRuntimeRoot()).toThrow("절대 경로");
  });

  it("uses the official Desktop override home before the registry/default homes", () => {
    const userData = createRuntime();
    const runtime = join(userData, "hermes-home");
    mkdirSync(runtime);
    writeFileSync(join(runtime, "config.yaml"), "# sandbox default");
    const readWindowsHome = vi.fn(() => "must not be used");
    expect(new HermesProfileResolver({ platform: "win32", homeDir: userData, env: { HERMES_DESKTOP_USER_DATA_DIR: userData }, readWindowsHome }).findRuntimeRoot()).toBe(runtime);
    expect(readWindowsHome).not.toHaveBeenCalled();
  });
});

describe("official Desktop profile locations", () => {
  it("does not resurrect a legacy profile when the current preference is corrupt", () => {
    const root = createRuntime();
    const appData = join(root, "app-data");
    writePreference(join(appData, "Hermes"), "work");
    writeFileSync(join(appData, "Hermes", "active-profile.json"), "{broken");
    writePreference(join(root, "desktop", "user-data"), "charlotte");
    expect(() => new HermesProfileResolver({ runtimeRoot: root, homeDir: root, platform: "win32", env: { APPDATA: appData } }).resolveActiveProfile())
      .toThrow("프로필 선택 파일을 읽지 못했어");
  });
  it.each(["win32", "darwin", "linux"] as const)("uses the %s Desktop preference before legacy and CLI preferences", (platform) => {
    const root = createRuntime();
    const appData = platform === "darwin" ? join(root, "Library", "Application Support") : join(root, "app-data");
    writePreference(join(appData, "Hermes"), "work");
    writePreference(join(root, "desktop", "user-data"), "charlotte");
    writeFileSync(join(root, "active_profile"), "default");
    const resolver = new HermesProfileResolver({ runtimeRoot: root, homeDir: root, platform,
      env: { APPDATA: appData, XDG_CONFIG_HOME: appData } });
    expect(resolver.resolveActiveProfile()).toEqual({ name: "work", source: "desktop-preference" });
  });

  it("does not fall back to another Desktop directory when an explicit override has no preference", () => {
    const root = createRuntime();
    const appData = join(root, "app-data");
    writePreference(join(appData, "Hermes"), "work");
    writePreference(join(root, "desktop", "user-data"), "work");
    writeFileSync(join(root, "active_profile"), "default");
    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "win32", homeDir: root,
      env: { APPDATA: appData, HERMES_DESKTOP_USER_DATA_DIR: join(root, "explicit desktop") } });
    expect(resolver.resolveActiveProfile()).toEqual({ name: "default", source: "active-profile" });
  });

  it("reads an explicit Desktop directory and respects a cleared current preference", () => {
    const root = createRuntime();
    const appData = join(root, "app-data");
    const explicit = join(root, "Desktop 한글");
    writePreference(explicit, "work");
    writePreference(join(appData, "Hermes"), null);
    writePreference(join(root, "desktop", "user-data"), "work");
    writeFileSync(join(root, "active_profile"), "default");
    const options = { runtimeRoot: root, homeDir: root, platform: "win32" as const, env: { APPDATA: appData } };
    expect(new HermesProfileResolver({ ...options, env: { ...options.env, HERMES_DESKTOP_USER_DATA_DIR: explicit } }).resolveActiveProfile())
      .toEqual({ name: "work", source: "desktop-preference" });
    expect(new HermesProfileResolver(options).resolveActiveProfile()).toEqual({ name: "default", source: "active-profile" });
  });

  it("uses default when the current Desktop preference is cleared and no CLI pointer exists", () => {
    const root = createRuntime();
    const appData = join(root, "app-data");
    writePreference(join(appData, "Hermes"), null);
    writePreference(join(root, "desktop", "user-data"), "charlotte");
    const resolver = new HermesProfileResolver({ runtimeRoot: root, homeDir: root, platform: "win32", env: { APPDATA: appData } });

    expect(resolver.resolveActiveProfile()).toEqual({ name: "default", source: "fallback" });
  });

  it.each([
    ["missing", {}],
    ["non-string", { profile: 7 }],
    ["empty", { profile: "" }],
    ["invalid name", { profile: "not a profile" }],
  ])("rejects a %s Desktop profile selection", (_label, value) => {
    const root = createRuntime();
    const appData = join(root, "app-data");
    const preference = join(appData, "Hermes");
    mkdirSync(preference, { recursive: true });
    writeFileSync(join(preference, "active-profile.json"), JSON.stringify(value));
    writeFileSync(join(root, "active_profile"), "charlotte");
    expect(() => new HermesProfileResolver({ runtimeRoot: root, homeDir: root, platform: "win32", env: { APPDATA: appData } }).resolveActiveProfile())
      .toThrow("프로필 선택 파일을 읽지 못했어");
  });
});

function createRuntime(): string {
  const root = mkdtempSync(join(tmpdir(), "agent-surface-hermes-"));
  temporaryRoots.push(root);
  mkdirSync(join(root, "profiles", "charlotte"), { recursive: true });
  mkdirSync(join(root, "profiles", "work"), { recursive: true });
  return root;
}

describe("HermesProfileResolver", () => {
  it("resolves Gateway profile identity without an API endpoint or key", () => {
    const root = createRuntime();
    writeFileSync(join(root, "active_profile"), "charlotte\n");
    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux", env: {}, homeDir: root });
    expect(resolver.resolveLocalProfile({ routing: "follow-active" })).toEqual({ name: "charlotte", source: "active-profile" });
    expect(resolver.resolveLocalProfile({ routing: "pinned", profileId: "work" })).toEqual({ name: "work", source: "pinned" });
  });
  it("follows the root active profile without reading API settings", () => {
    const root = createRuntime();
    writeFileSync(join(root, "active_profile"), "charlotte\n");

    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux", env: {}, homeDir: root });

    expect(resolver.resolveLocalProfile({
      routing: "follow-active",
    })).toEqual({
      name: "charlotte",
      source: "active-profile",
    });
  });

  it.each(["charlotte", "work"])("gives the Desktop %s preference precedence over the root pointer", (profile) => {
    const root = createRuntime();
    writeFileSync(join(root, "active_profile"), "charlotte\n");
    mkdirSync(join(root, "desktop", "user-data"), { recursive: true });
    writeFileSync(
      join(root, "desktop", "user-data", "active-profile.json"),
      JSON.stringify({ profile }),
    );

    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux", env: {}, homeDir: root });

    expect(resolver.resolveActiveProfile()).toEqual({
      name: profile,
      source: "desktop-preference",
    });
    expect(resolver.resolveLocalProfile({
      routing: "follow-active",
    }).name).toBe(profile);
  });

  it.each(["charlotte", "work"])("uses a pinned %s profile instead of the active profile", (profileId) => {
    const root = createRuntime();
    writeFileSync(join(root, "active_profile"), "charlotte\n");

    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux", env: {}, homeDir: root });

    expect(resolver.resolveLocalProfile({
      routing: "pinned",
      profileId,
    })).toEqual({
      name: profileId,
      source: "pinned",
    });
  });

  it("uses default when named profiles exist without a profile pointer", () => {
    const root = createRuntime();
    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux", env: {}, homeDir: root });

    expect(resolver.resolveActiveProfile()).toEqual({ name: "default", source: "fallback" });
  });

  it("uses default when charlotte is not installed and no profile pointer exists", () => {
    const homeDir = createRuntime();
    const runtimeRoot = join(homeDir, "without-charlotte");
    mkdirSync(join(runtimeRoot, "profiles", "work"), { recursive: true });
    const resolver = new HermesProfileResolver({ runtimeRoot, platform: "linux", env: {}, homeDir });

    expect(resolver.resolveLocalProfile({ routing: "follow-active" })).toEqual({ name: "default", source: "fallback" });
  });

  it.each([
    ["empty", ""],
    ["whitespace", " \n "],
    ["invalid", "../charlotte"],
  ])("uses default when the CLI profile pointer is %s", (_label, value) => {
    const root = createRuntime();
    writeFileSync(join(root, "active_profile"), value);
    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux", env: {}, homeDir: root });

    expect(resolver.resolveActiveProfile()).toEqual({ name: "default", source: "fallback" });
  });
});
