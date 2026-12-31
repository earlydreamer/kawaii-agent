/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_KESHIN_AVATAR_PACK } from "../../shared/avatar-pack";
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
  expect(screen.getByLabelText("캐릭터 상태: 작업 중")).toBeTruthy();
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

describe("Keshin2D avatar pack", () => {
  const keshinManifest = {
    version: 2 as const,
    kind: "keshin2d" as const,
    name: "케신 테스트",
    dialect: "unlimited" as const,
    layerCount: 120,
    preview: "preview.png",
  };

  async function waitForKeshinFrame(): Promise<HTMLIFrameElement> {
    await waitFor(() => expect(document.querySelector("iframe.avatar-keshin-frame")).not.toBeNull());
    // Flush React 19 passive effects so KeshinAvatar registers its window message listener before dispatch.
    await act(async () => {});
    return document.querySelector<HTMLIFrameElement>("iframe.avatar-keshin-frame")!;
  }

  it("renders sandboxed iframe, bridges state/pause/pointer after ready, and disposes on unmount", async () => {
    stubManifest(keshinManifest);
    const { rerender, unmount } = render(<Avatar state="working" pack="k-pack" />);
    const iframe = await waitForKeshinFrame();
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin");
    expect(iframe.getAttribute("src")).toBe("avatar://keshin/run/k-pack/host.html?model=m&ui=0&bg=transparent&mode=mouse");

    const postMessage = vi.fn();
    Object.defineProperty(iframe, "contentWindow", { configurable: true, value: { postMessage } });
    vi.spyOn(iframe, "getBoundingClientRect").mockReturnValue({
      left: 100, top: 100, right: 300, bottom: 300, width: 200, height: 200, x: 100, y: 100, toJSON: () => ({}),
    });

    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "kawaii:keshin:ready", expressions: ["通常", "にこ"] },
      }));
    });
    expect(postMessage).toHaveBeenCalledWith({ type: "kawaii:keshin:pause", paused: false }, "*");
    expect(postMessage).toHaveBeenCalledWith({
      type: "kawaii:keshin:state",
      stateKey: "working",
      expressions: ["にやり", "ジト目", "通常"],
      speaking: false,
      fpsMode: "active",
      ambient: "working",
    }, "*");

    rerender(<Avatar state="speaking" pack="k-pack" />);
    await waitFor(() => expect(postMessage).toHaveBeenCalledWith({
      type: "kawaii:keshin:state",
      stateKey: "speaking",
      expressions: ["にこ", "通常"],
      speaking: true,
      fpsMode: "active",
      ambient: "speaking",
    }, "*"));

    rerender(<Avatar state="typing" pack="k-pack" gazeHint={{ nx: 0.25, ny: 0.34 }} />);
    await waitFor(() => expect(postMessage).toHaveBeenCalledWith({
      type: "kawaii:keshin:pointer",
      nx: 0.25,
      ny: 0.34,
      source: "hint",
    }, "*"));

    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    try {
      act(() => {
        window.dispatchEvent(new MouseEvent("pointermove", { clientX: 250, clientY: 150 }));
      });
      expect(postMessage).toHaveBeenCalledWith({
        type: "kawaii:keshin:pointer",
        nx: 0.5,
        ny: -0.5,
        source: "manual",
      }, "*");
    } finally {
      rafSpy.mockRestore();
    }

    unmount();
    expect(postMessage).toHaveBeenCalledWith({ type: "kawaii:keshin:dispose" }, "*");
  });

  it("falls back to built-in PNG on keshin error message", async () => {
    stubManifest(keshinManifest);
    render(<Avatar state="idle" pack="k-err" />);
    const iframe = await waitForKeshinFrame();
    const source = { postMessage: vi.fn() };
    Object.defineProperty(iframe, "contentWindow", { configurable: true, value: source });

    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "kawaii:keshin:error", message: "boom" },
      }));
    });
    await waitFor(() => expect(document.querySelector(".avatar-image")).not.toBeNull());
    expect(document.querySelector("iframe.avatar-keshin-frame")).toBeNull();
  });

  it("uses preview image in mini size and falls back to built-in when preview is absent", async () => {
    stubManifest(keshinManifest);
    const { unmount } = render(<Avatar state="idle" pack="k-prev" size="mini" />);
    await waitFor(() =>
      expect(document.querySelector(".avatar-mini-image")?.getAttribute("src")).toBe("avatar://pack/k-prev/preview.png"),
    );
    unmount();

    stubManifest({ ...keshinManifest, preview: undefined });
    render(<Avatar state="idle" pack="k-noprev" size="mini" />);
    await waitFor(() =>
      expect(document.querySelector(".avatar-mini-image")?.getAttribute("src")).not.toContain("avatar://"),
    );
  });

  it("supports lifted attribute and land / typing-nod reactions", async () => {
    render(<Avatar state="dragging" lifted reaction={{ name: "land", seq: 1 }} />);
    const avatar = document.querySelector(".avatar")!;
    expect(avatar.hasAttribute("data-lifted")).toBe(true);
    await waitFor(() => expect(avatar.getAttribute("data-reaction")).toBe("land"));
  });

  it("loads the built-in Keshin2D pack URL and falls back to classic 2D on error", async () => {
    stubManifest(keshinManifest);
    render(<Avatar state="idle" pack={BUILTIN_KESHIN_AVATAR_PACK} />);
    const iframe = await waitForKeshinFrame();
    expect(iframe.getAttribute("src")).toBe(
      "avatar://keshin/run/builtin%3Acharlotte-chibi/host.html?model=m&ui=0&bg=transparent&mode=mouse",
    );
    // Keep classic 2D visible while loading until kawaii:keshin:ready arrives.
    expect(iframe.classList.contains("avatar-keshin-frame-loading")).toBe(true);
    expect(document.querySelector(".avatar-image")).not.toBeNull();
    const source = { postMessage: vi.fn() };
    Object.defineProperty(iframe, "contentWindow", { configurable: true, value: source });
    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "kawaii:keshin:ready", expressions: ["通常"] },
      }));
    });
    await waitFor(() => expect(iframe.classList.contains("avatar-keshin-frame-loading")).toBe(false));
    expect(document.querySelector(".avatar-image")).toBeNull();

    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "kawaii:keshin:error", message: "webgl failed" },
      }));
    });
    await waitFor(() => expect(document.querySelector(".avatar-image")).not.toBeNull());
    expect(document.querySelector("iframe.avatar-keshin-frame")).toBeNull();
  });

  it("uses classic 2D PNG when prefers-reduced-motion is reduce and keeps EMOTES for built-in mini", async () => {
    stubManifest(keshinManifest);
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    try {
      const { unmount } = render(<Avatar state="idle" pack={BUILTIN_KESHIN_AVATAR_PACK} />);
      await waitFor(() => expect(document.querySelector(".avatar-image")).not.toBeNull());
      expect(document.querySelector("iframe.avatar-keshin-frame")).toBeNull();
      unmount();

      render(<Avatar state="working" pack={BUILTIN_KESHIN_AVATAR_PACK} size="mini" />);
      await waitFor(() => expect(document.querySelector(".avatar-mini-image")).not.toBeNull());
      expect(document.querySelector(".avatar-mini-image")?.getAttribute("src")).not.toContain("avatar://");
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it("forwards paused prop to Keshin2D iframe and supports ariaState label override", async () => {
    stubManifest(keshinManifest);
    render(<Avatar state="typing" ariaState="idle" pack="k-pause" paused />);
    expect(screen.getByLabelText("캐릭터 상태: 대기 중")).toBeTruthy();
    const iframe = await waitForKeshinFrame();
    const postMessage = vi.fn();
    Object.defineProperty(iframe, "contentWindow", { configurable: true, value: { postMessage } });
    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "kawaii:keshin:ready", expressions: ["通常"] },
      }));
    });
    expect(postMessage).toHaveBeenCalledWith({ type: "kawaii:keshin:pause", paused: true }, "*");
  });

  it("supports upstream twin chibi initial URL, live toggle without reload, hands directives, and twin-state callback", async () => {
    const upstreamManifest = {
      ...keshinManifest,
      dialect: "upstream" as const,
      runtime: "upstream" as const,
      hasHands: true,
      hasTwin: true,
    };
    const onTwinStateChange = vi.fn();
    const { rerender } = render(
      <Avatar
        state="greeting"
        pack="kurage02"
        manifest={upstreamManifest}
        initialTwinChibi
        twinChibi
        onTwinStateChange={onTwinStateChange}
      />,
    );
    const iframe = await waitForKeshinFrame();
    const initialSrc = iframe.getAttribute("src");
    expect(initialSrc).toBe(
      "avatar://keshin/run/kurage02/host.html?model=m&ui=0&bg=transparent&mode=mouse&chibi=1",
    );

    const postMessage = vi.fn();
    Object.defineProperty(iframe, "contentWindow", { configurable: true, value: { postMessage } });
    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "kawaii:keshin:ready", expressions: ["通常", "笑顔"], hasHands: true, hasTwin: true, chibi: true },
      }));
    });
    expect(postMessage).toHaveBeenCalledWith({
      type: "kawaii:keshin:state",
      stateKey: "greeting",
      expressions: ["笑顔", "にこ", "通常"],
      speaking: false,
      fpsMode: "active",
      hands: ["wave", "both"],
    }, "*");

    rerender(
      <Avatar
        state="greeting"
        pack="kurage02"
        manifest={upstreamManifest}
        initialTwinChibi
        twinChibi={false}
        onTwinStateChange={onTwinStateChange}
      />,
    );
    expect(iframe.getAttribute("src")).toBe(initialSrc);
    expect(postMessage).toHaveBeenCalledWith({ type: "kawaii:keshin:twin", chibi: false }, "*");

    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: iframe.contentWindow,
        data: { type: "kawaii:keshin:twin-state", chibi: false, moving: false, ready: true, failed: false },
      }));
    });
    expect(onTwinStateChange).toHaveBeenCalledWith({ chibi: false, moving: false, ready: true, failed: false });
  });
});
