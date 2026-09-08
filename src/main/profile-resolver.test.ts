import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HermesProfileResolver } from "./profile-resolver";

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    if (!resolve(root).startsWith(`${resolve(tmpdir())}${sep}agent-surface-hermes-`)) throw new Error("Unexpected test directory");
    rmSync(root, { recursive: true, force: true });
  }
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
    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux" });
    expect(resolver.resolveLocalProfile({ routing: "follow-active" })).toEqual({ name: "charlotte", source: "active-profile" });
    expect(resolver.resolveLocalProfile({ routing: "pinned", profileId: "work" })).toEqual({ name: "work", source: "pinned" });
  });
  it("follows the root active profile without reading API settings", () => {
    const root = createRuntime();
    writeFileSync(join(root, "active_profile"), "charlotte\n");

    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux" });

    expect(resolver.resolveLocalProfile({
      routing: "follow-active",
    })).toEqual({
      name: "charlotte",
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
    expect(resolver.resolveLocalProfile({
      routing: "follow-active",
    }).name).toBe("work");
  });

  it("uses a pinned profile instead of the active profile", () => {
    const root = createRuntime();
    writeFileSync(join(root, "active_profile"), "charlotte\n");

    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux" });

    expect(resolver.resolveLocalProfile({
      routing: "pinned",
      profileId: "work",
    })).toEqual({
      name: "work",
      source: "pinned",
    });
  });

  it("uses the existing fallback when no profile pointer exists", () => {
    const root = createRuntime();
    const resolver = new HermesProfileResolver({ runtimeRoot: root, platform: "linux" });

    expect(resolver.resolveActiveProfile()).toEqual({ name: "charlotte", source: "fallback" });
  });
});
