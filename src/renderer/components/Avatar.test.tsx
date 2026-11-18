/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Avatar } from "./Avatar";

afterEach(() => { cleanup(); Reflect.deleteProperty(window, "agentClient"); });

const manifest = {
  version: 1 as const,
  name: "테스트 팩",
  states: {
    idle: ["base.png", "expr/idle.png"],
    working: ["base.png", "expr/work.png"],
  },
  backLayers: ["back-hair.png"],
};

function stubManifest(value: unknown = manifest) {
  const getAvatarManifest = vi.fn(async () => value);
  Object.defineProperty(window, "agentClient", { configurable: true, value: { getAvatarManifest } });
  return getAvatarManifest;
}

it("renders built-in emote when no pack is selected", () => {
  const getAvatarManifest = stubManifest();
  render(<Avatar state="working" />);
  const image = document.querySelector<HTMLImageElement>(".avatar-image");
  expect(image).not.toBeNull();
  expect(document.querySelectorAll(".avatar-layer")).toHaveLength(0);
  expect(getAvatarManifest).not.toHaveBeenCalled();
  expect(screen.getByLabelText("캐릭터 상태: working")).toBeTruthy();
});

it("renders pack layers in order for the current state", async () => {
  stubManifest();
  render(<Avatar state="working" pack="my-pack" />);
  await waitFor(() => expect(document.querySelectorAll(".avatar-layer")).toHaveLength(3));
  const sources = [...document.querySelectorAll<HTMLImageElement>(".avatar-layer")].map((img) => img.getAttribute("src"));
  expect(sources).toEqual([
    "avatar://pack/my-pack/back-hair.png",
    "avatar://pack/my-pack/base.png",
    "avatar://pack/my-pack/expr/work.png",
  ]);
  expect(document.querySelector(".avatar-image")).toBeNull();
});

it("falls back to built-in when a layer image fails to load", async () => {
  stubManifest();
  render(<Avatar state="idle" pack="my-pack" />);
  await waitFor(() => expect(document.querySelectorAll(".avatar-layer")).toHaveLength(3));
  fireEvent.error(document.querySelector(".avatar-layer")!);
  await waitFor(() => expect(document.querySelector(".avatar-image")).not.toBeNull());
  expect(document.querySelectorAll(".avatar-layer")).toHaveLength(0);
});

it.each(["full", "mini"] as const)("keeps the %s fallback when a layer fails during its commit", async (size) => {
  stubManifest();
  let failed = false;
  render(<Profiler id="avatar" onRender={() => {
    const selector = size === "mini" ? '.avatar-mini-image[src^="avatar://"]' : ".avatar-layer";
    const image = document.querySelector<HTMLImageElement>(selector);
    if (image && !failed) {
      failed = true;
      image.dispatchEvent(new Event("error"));
    }
  }}><Avatar state="idle" pack="my-pack" size={size === "mini" ? "mini" : undefined} /></Profiler>);
  await waitFor(() => expect(failed).toBe(true));
  if (size === "mini") {
    await waitFor(() => expect(document.querySelector(".avatar-mini-image")?.getAttribute("src")).not.toContain("avatar://"));
  } else {
    await waitFor(() => expect(document.querySelector(".avatar-image")).not.toBeNull());
  }
  expect(document.querySelectorAll(".avatar-layer")).toHaveLength(0);
});

it("clears a failed pack on selection change without reviving it from an old image event", async () => {
  stubManifest();
  const { rerender } = render(<Avatar state="idle" pack="first" />);
  await waitFor(() => expect(document.querySelectorAll(".avatar-layer")).toHaveLength(3));
  const oldImage = document.querySelector(".avatar-layer")!;
  fireEvent.error(oldImage);
  await waitFor(() => expect(document.querySelector(".avatar-image")).not.toBeNull());

  rerender(<Avatar state="idle" pack="second" />);
  await waitFor(() => expect(document.querySelector(".avatar-layer")?.getAttribute("src")).toContain("avatar://pack/second/"));
  fireEvent.error(oldImage);
  expect(document.querySelectorAll(".avatar-layer")).toHaveLength(3);

  fireEvent.error(document.querySelector(".avatar-layer")!);
  await waitFor(() => expect(document.querySelector(".avatar-image")).not.toBeNull());
  rerender(<Avatar state="idle" pack="first" />);
  await waitFor(() => expect(document.querySelector(".avatar-layer")?.getAttribute("src")).toContain("avatar://pack/first/"));
});

it("does not render the previous manifest with a newly selected pack", async () => {
  let resolveSecond!: (value: typeof manifest) => void;
  const getAvatarManifest = vi.fn((pack: string) => pack === "first"
    ? Promise.resolve(manifest)
    : new Promise<typeof manifest>((resolve) => { resolveSecond = resolve; }));
  Object.defineProperty(window, "agentClient", { configurable: true, value: { getAvatarManifest } });
  const commits: string[][] = [];
  const view = (pack: string) => <Profiler id="avatar" onRender={() => {
    commits.push([...document.querySelectorAll<HTMLImageElement>(".avatar-layer")].map((image) => image.getAttribute("src")!));
  }}><Avatar state="idle" pack={pack} /></Profiler>;
  const { rerender } = render(view("first"));
  await waitFor(() => expect(document.querySelectorAll(".avatar-layer")).toHaveLength(3));
  commits.length = 0;

  rerender(view("second"));
  await waitFor(() => expect(getAvatarManifest).toHaveBeenCalledWith("second"));
  expect(commits.flat().some((src) => src.startsWith("avatar://pack/second/"))).toBe(false);
  expect(document.querySelector(".avatar-image")).not.toBeNull();
  await act(async () => resolveSecond({ ...manifest, states: { idle: ["second.png"], working: ["second-work.png"] }, backLayers: [] }));
  await waitFor(() => expect(document.querySelector(".avatar-layer")?.getAttribute("src")).toBe("avatar://pack/second/second.png"));
});

it("ignores a late manifest from the previously selected pack", async () => {
  const pending = new Map<string, (value: typeof manifest) => void>();
  const getAvatarManifest = vi.fn((pack: string) => new Promise<typeof manifest>((resolve) => { pending.set(pack, resolve); }));
  Object.defineProperty(window, "agentClient", { configurable: true, value: { getAvatarManifest } });
  const { rerender } = render(<Avatar state="idle" pack="first" />);
  await waitFor(() => expect(pending.has("first")).toBe(true));
  rerender(<Avatar state="idle" pack="second" />);
  await waitFor(() => expect(pending.has("second")).toBe(true));
  await act(async () => pending.get("second")!(manifest));
  await waitFor(() => expect(document.querySelector(".avatar-layer")?.getAttribute("src")).toContain("avatar://pack/second/"));
  await act(async () => pending.get("first")!(manifest));
  expect(document.querySelector(".avatar-layer")?.getAttribute("src")).toContain("avatar://pack/second/");
});

it("falls back to the pack's idle layers for an unknown state, then to built-in without idle", async () => {
  stubManifest();
  const { unmount } = render(<Avatar state="celebrating" pack="my-pack" />);
  await waitFor(() => expect(document.querySelectorAll(".avatar-layer")).toHaveLength(3));
  const sources = [...document.querySelectorAll<HTMLImageElement>(".avatar-layer")].map((img) => img.getAttribute("src"));
  expect(sources[2]).toBe("avatar://pack/my-pack/expr/idle.png");
  unmount();

  const second = stubManifest({ version: 1, name: "p", states: { working: ["w.png"] } });
  render(<Avatar state="idle" pack="no-idle" />);
  await waitFor(() => expect(second).toHaveBeenCalledWith("no-idle"));
  await waitFor(() => expect(document.querySelector(".avatar-image")).not.toBeNull());
});

it("applies a one-shot reaction attribute and replays it on a new seq", async () => {
  const { rerender } = render(<Avatar state="idle" reaction={{ name: "jump", seq: 1 }} />);
  const avatar = document.querySelector(".avatar")!;
  await waitFor(() => expect(avatar.getAttribute("data-reaction")).toBe("jump"));
  rerender(<Avatar state="idle" reaction={{ name: "shake", seq: 2 }} />);
  await waitFor(() => expect(avatar.getAttribute("data-reaction")).toBe("shake"));
});

it("falls back to built-in when the manifest lookup fails", async () => {
  const getAvatarManifest = vi.fn(async () => { throw new Error("no pack"); });
  Object.defineProperty(window, "agentClient", { configurable: true, value: { getAvatarManifest } });
  render(<Avatar state="idle" pack="gone" />);
  await waitFor(() => expect(getAvatarManifest).toHaveBeenCalledWith("gone"));
  await waitFor(() => expect(document.querySelector(".avatar-image")).not.toBeNull());
  expect(document.querySelectorAll(".avatar-layer")).toHaveLength(0);
});
