import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ directory: "", failWrite: false, failRename: false }));
vi.mock("electron", () => ({ app: { getPath: () => state.directory } }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs,
    writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
      if (state.failWrite && String(args[0]).endsWith("settings.json.tmp")) {
        await fs.writeFile(args[0], "partial"); throw new Error("disk full");
      }
      return fs.writeFile(...args);
    },
    rename: async (...args: Parameters<typeof fs.rename>) => {
      if (state.failRename) throw new Error("file locked");
      return fs.rename(...args);
    },
  };
});
import { defaultSettings, SettingsStore } from "./settings";

afterEach(async () => {
  state.failWrite = false; state.failRename = false;
  if (state.directory) {
    const target = resolve(state.directory);
    if (!target.startsWith(`${resolve(tmpdir())}${sep}agent-surface-settings-`)) throw new Error("Unexpected test directory");
    await rm(target, { recursive: true, force: true });
  }
});

it.each(["failWrite", "failRename"] as const)("preserves actual settings and adjacent activity/credential bytes after %s, then retries", async (failure) => {
  state.directory = await mkdtemp(join(tmpdir(), "agent-surface-settings-"));
  const path = join(state.directory, "settings.json");
  const saved = { ...structuredClone(defaultSettings), alwaysOnTop: false, clickThrough: true,
    connection: { baseUrl: "https://old-api.example", mode: "remote" as const, routing: "pinned" as const } };
  const original = JSON.stringify(saved);
  await writeFile(path, original);
  await writeFile(join(state.directory, "activity.jsonl"), '{"id":"old","kind":"completed","tool":"test"}\n');
  await writeFile(join(state.directory, "hermes-api-key.bin"), Buffer.from([0, 1, 2, 255]));
  const store = new SettingsStore(); expect(await store.load()).toEqual(saved);
  state[failure] = true;
  const next = { ...saved, closeBehavior: "quit" as const, connection: { ...saved.connection, transport: "gateway" as const, baseUrl: "https://gateway.example" } };
  await expect(store.save(next)).rejects.toThrow();
  expect(await readFile(path, "utf8")).toBe(original);
  await expect(readFile(`${path}.tmp`)).rejects.toMatchObject({ code: "ENOENT" });
  state[failure] = false;
  await store.saveWindowBounds("activity", { width: 700, height: 800 });
  expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ connection: saved.connection, closeBehavior: "tray" });
  await store.save(next);
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual(next);
  expect(await readFile(join(state.directory, "activity.jsonl"), "utf8")).toBe('{"id":"old","kind":"completed","tool":"test"}\n');
  expect(await readFile(join(state.directory, "hermes-api-key.bin"))).toEqual(Buffer.from([0, 1, 2, 255]));
});
