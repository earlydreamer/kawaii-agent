import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const BRIDGE_SOURCE = readFileSync(
  resolve(process.cwd(), "assets", "keshin-host", "keshin-bridge.js"),
  "utf8",
);

function createBridgeHarness(options?: { failRestore?: boolean }) {
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const intervals = new Map<number, () => void>();
  const timeouts = new Map<number, () => void>();
  const posted: Array<Record<string, unknown>> = [];
  let nextTimerId = 1;
  let now = 0;

  const parentWindow = {
    postMessage(payload: Record<string, unknown>) {
      posted.push(payload);
    },
  };
  const twinChildWindow = {
    postMessage() {
      // No-op stub for child iframe target.
    },
  };

  const twinCalls: boolean[] = [];
  const twinState = { chibi: false, moving: false, ready: false, failed: false };
  const twinCtl = {
    state: () => ({ ...twinState }),
    set(target: boolean) {
      twinCalls.push(target);
      if (twinState.moving || twinState.failed) return false;
      if (options?.failRestore && target === false) return false;
      if (!twinState.ready) {
        // Mimics upstream twin.js returning true when S.chibi === target without clearing S.want.
        return target === twinState.chibi;
      }
      twinState.chibi = target;
      return true;
    },
  };

  const sandboxWindow: Record<string, unknown> = {
    location: { search: "?model=m&ui=0&bg=transparent&mode=mouse&chibi=1" },
    innerWidth: 400,
    innerHeight: 400,
    parent: parentWindow,
    __twinCtl: twinCtl,
    __ready: true,
    __hands: () => null,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    addEventListener(type: string, handler: (event: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(handler);
      listeners.set(type, list);
    },
    dispatchEvent: () => true,
    setInterval(fn: () => void) {
      const id = nextTimerId++;
      intervals.set(id, fn);
      return id;
    },
    clearInterval(id: number) {
      intervals.delete(id);
    },
    setTimeout(fn: () => void) {
      const id = nextTimerId++;
      timeouts.set(id, fn);
      return id;
    },
    clearTimeout(id: number) {
      timeouts.delete(id);
    },
  };
  sandboxWindow.window = sandboxWindow;

  const context = vm.createContext({
    window: sandboxWindow,
    document: {
      hidden: false,
      getElementById: (id: string) => (id === "twin" ? { contentWindow: twinChildWindow } : null),
      querySelectorAll: () => [],
      addEventListener: () => undefined,
    },
    HTMLCanvasElement: function FakeCanvas() {},
    PointerEvent: class FakePointerEvent {
      constructor(public type: string, public init?: Record<string, unknown>) {}
    },
    URLSearchParams,
    performance: { now: () => now },
  });
  (context.HTMLCanvasElement as { prototype: Record<string, unknown> }).prototype.getContext = () => null;

  // Replace dynamic import so boot() completes synchronously without loading vendor JS.
  const instrumented = BRIDGE_SOURCE.replace('await import("./js/avatar.js?v=1");', "/* stubbed */");
  vm.runInContext(instrumented, context, { filename: "keshin-bridge.js" });

  return {
    posted,
    twinCalls,
    twinState,
    sendFromParent(data: Record<string, unknown>) {
      for (const handler of listeners.get("message") ?? []) {
        handler({ source: parentWindow, data });
      }
    },
    sendFromTwinChild(data: Record<string, unknown>) {
      for (const handler of listeners.get("message") ?? []) {
        handler({ source: twinChildWindow, data });
      }
    },
    tickIntervals(advanceMs = 150) {
      now += advanceMs;
      for (const fn of [...intervals.values()]) fn();
    },
  };
}

describe("keshin-bridge twin reconciliation", () => {
  it("retains a restore request sent while initial chibi is still loading until final state matches", async () => {
    const harness = createBridgeHarness();
    await Promise.resolve();
    await Promise.resolve();

    // User clicks "원래 모습으로" while upstream twin child is still loading (S.want = { to: true }).
    harness.sendFromParent({ type: "kawaii:keshin:twin", chibi: false });
    harness.tickIntervals();

    // Child finishes loading and upstream twin.js applies queued S.want = { to: true }.
    harness.twinState.ready = true;
    harness.twinState.chibi = true;
    harness.tickIntervals();

    expect(harness.twinState.chibi).toBe(false);
    expect(harness.twinCalls).toContain(false);

    // Next tick confirms final settled state and reports it once.
    harness.tickIntervals();
    const twinReports = harness.posted.filter((msg) => msg.type === "kawaii:keshin:twin-state");
    expect(twinReports.at(-1)).toEqual({
      type: "kawaii:keshin:twin-state",
      chibi: false,
      moving: false,
      ready: true,
      failed: false,
    });
  });

  it("permanently invalidates the twin child after recovering from WebGL context loss", async () => {
    const harness = createBridgeHarness();
    await Promise.resolve();
    await Promise.resolve();

    harness.twinState.ready = true;
    harness.twinState.chibi = true;
    harness.twinCalls.length = 0;

    harness.sendFromTwinChild({ type: "kawaii:keshin:twin-child-error", message: "WebGL2 context lost" });
    expect(harness.twinCalls).toEqual([false]);
    expect(harness.twinState.chibi).toBe(false);

    // Next tick reports failed twin state once parent is restored.
    harness.tickIntervals();
    expect(harness.posted.filter((msg) => msg.type === "kawaii:keshin:twin-state").at(-1)).toEqual({
      type: "kawaii:keshin:twin-state",
      chibi: false,
      moving: false,
      ready: false,
      failed: true,
    });

    // Subsequent attempts to enter chibi must be blocked and never call ctl.set(true).
    harness.twinCalls.length = 0;
    harness.sendFromParent({ type: "kawaii:keshin:twin", chibi: true });
    harness.tickIntervals();
    expect(harness.twinCalls).toEqual([]);
    expect(harness.posted.some((msg) => msg.type === "kawaii:keshin:error")).toBe(false);
  });

  it("propagates a fatal error for 2D fallback when restoring parent after child error times out", async () => {
    const harness = createBridgeHarness({ failRestore: true });
    await Promise.resolve();
    await Promise.resolve();

    harness.twinState.ready = true;
    harness.twinState.chibi = true;

    harness.sendFromTwinChild({ type: "kawaii:keshin:twin-child-error", message: "WebGL2 context lost" });
    expect(harness.posted.some((msg) => msg.type === "kawaii:keshin:error")).toBe(false);

    harness.tickIntervals(5100);
    expect(harness.posted.find((msg) => msg.type === "kawaii:keshin:error")).toEqual({
      type: "kawaii:keshin:error",
      message: "WebGL2 context lost",
    });
  });
});
