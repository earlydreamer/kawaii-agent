/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
