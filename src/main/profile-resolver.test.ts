import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HermesProfileResolver } from "./profile-resolver";

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function createRuntime(): string {
  const root = mkdtempSync(join(tmpdir(), "agent-surface-hermes-"));
  temporaryRoots.push(root);
  mkdirSync(join(root, "profiles", "charlotte"), { recursive: true });
  mkdirSync(join(root, "profiles", "work"), { recursive: true });
  writeFileSync(
    join(root, "profiles", "charlotte", ".env"),
    "API_SERVER_ENABLED=true\nAPI_SERVER_HOST=0.0.0.0\nAPI_SERVER_PORT=9122\nAPI_SERVER_KEY='Bearer fixture-token'\n",
  );
  writeFileSync(
    join(root, "profiles", "work", ".env"),
    "API_SERVER_ENABLED=true\nAPI_SERVER_HOST=127.0.0.1\nAPI_SERVER_PORT=9120\n",
  );
  return root;
}

describe("HermesProfileResolver", () => {
  it("resolves Gateway profile identity without an API endpoint or key", () => {
    const root = createRuntime();
    rmSync(join(root, "profiles", "charlotte", ".env"));
    writeFileSync(join(root, "active_profile"), "charlotte\n");
    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux" });
    expect(resolver.resolveLocalProfile({ routing: "follow-active" })).toEqual({ name: "charlotte", source: "active-profile" });
    expect(resolver.resolveLocalProfile({ routing: "pinned", profileId: "work" })).toEqual({ name: "work", source: "pinned" });
  });
  it("follows the root active profile and resolves its profile-local API port", () => {
    const root = createRuntime();
    writeFileSync(join(root, "active_profile"), "charlotte\n");

    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux" });

    expect(resolver.resolve({
      baseUrl: "http://127.0.0.1:8642",
      mode: "local-attach",
      routing: "follow-active",
    })).toEqual({
      baseUrl: "http://127.0.0.1:9122",
      profileId: "charlotte",
      source: "active-profile",
    });
  });

  it("gives the Desktop profile preference precedence over the root pointer", () => {
    const root = createRuntime();
    writeFileSync(join(root, "active_profile"), "charlotte\n");
    mkdirSync(join(root, "desktop", "user-data"), { recursive: true });
    writeFileSync(
      join(root, "desktop", "user-data", "active-profile.json"),
      JSON.stringify({ profile: "work" }),
    );

    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux" });

    expect(resolver.resolveActiveProfile()).toEqual({
      name: "work",
      source: "desktop-preference",
    });
    expect(resolver.resolve({
      baseUrl: "http://127.0.0.1:9122",
      mode: "local-attach",
      routing: "follow-active",
    }).baseUrl).toBe("http://127.0.0.1:9120");
  });

  it("uses a pinned profile instead of the active profile", () => {
    const root = createRuntime();
    writeFileSync(join(root, "active_profile"), "charlotte\n");

    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux" });

    expect(resolver.resolve({
      baseUrl: "http://127.0.0.1:9122",
      mode: "local-attach",
      routing: "pinned",
      profileId: "work",
    })).toEqual({
      baseUrl: "http://127.0.0.1:9120",
      profileId: "work",
      source: "pinned",
    });
  });

  it("reads and normalizes only the selected profile key", () => {
    const root = createRuntime();
    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux" });

    expect(resolver.resolveLocalApiKey("charlotte")).toBe("fixture-token");
    expect(resolver.resolveLocalApiKey("work")).toBeUndefined();
  });

  it("keeps remote URLs explicit and does not inspect local profile state", () => {
    const root = createRuntime();
    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux" });

    expect(resolver.resolve({
      baseUrl: "https://hermes.example/",
      mode: "remote",
      routing: "pinned",
      profileId: "remote-charlotte",
    })).toEqual({
      baseUrl: "https://hermes.example",
      profileId: "remote-charlotte",
      source: "remote",
    });
  });
});
