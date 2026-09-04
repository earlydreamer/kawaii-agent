import { beforeEach, describe, expect, it, vi } from "vitest";

const electronMock = vi.hoisted(() => {
  class MockBrowserWindow {
    static instances: MockBrowserWindow[] = [];

    readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    hideCalls = 0;
    showCalls = 0;
    focusCalls = 0;

    constructor() {
      MockBrowserWindow.instances.push(this);
    }

    on(event: string, listener: (...args: unknown[]) => void): this {
      const listeners = this.listeners.get(event) ?? [];
      listeners.push(listener);
      this.listeners.set(event, listeners);
      return this;
    }

    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.listeners.get(event) ?? []) {
        listener(...args);
      }
    }

    isDestroyed(): boolean { return false; }
    hide(): void { this.hideCalls += 1; }
    show(): void { this.showCalls += 1; }
    focus(): void { this.focusCalls += 1; }
    close(): void {}
    isAlwaysOnTop(): boolean { return false; }
    setAlwaysOnTop(): void {}
    setIgnoreMouseEvents(): void {}
    getBounds() { return { x: 0, y: 0, width: 460, height: 640 }; }
    async loadURL(): Promise<void> {}
    async loadFile(): Promise<void> {}
  }

  return { MockBrowserWindow };
});

vi.mock("electron", () => ({
  BrowserWindow: electronMock.MockBrowserWindow,
  screen: {
    getDisplayNearestPoint: () => ({
      workArea: { x: 0, y: 0, width: 1920, height: 1080 },
    }),
  },
}));

import type { StoredSettings } from "../shared/protocol";
import { WindowManager } from "./windows";

const settings: StoredSettings = {
  connection: {
    baseUrl: "http://127.0.0.1:9122",
    mode: "local-attach",
    routing: "follow-active",
  },
  closeBehavior: "tray",
  alwaysOnTop: true,
  clickThrough: false,
  characterState: "idle",
};

beforeEach(() => {
  electronMock.MockBrowserWindow.instances = [];
});

describe("WindowManager character close lifecycle", () => {
  it("hides tray-mode windows and can show them again", () => {
    let quitRequests = 0;
    const manager = new WindowManager(() => { quitRequests += 1; });
    const window = manager.createCharacterWindow(settings, () => undefined) as unknown as InstanceType<
      typeof electronMock.MockBrowserWindow
    >;
    let prevented = 0;

    window.emit("close", { preventDefault: () => { prevented += 1; } });
    manager.showCharacterWindow();

    expect(prevented).toBe(1);
    expect(window.hideCalls).toBe(1);
    expect(window.showCalls).toBe(1);
    expect(window.focusCalls).toBe(1);
    expect(quitRequests).toBe(0);
  });

  it("routes a quit-mode native close to the app quit request", () => {
    let quitRequests = 0;
    const manager = new WindowManager(() => { quitRequests += 1; });
    const window = manager.createCharacterWindow(
      { ...settings, closeBehavior: "quit" },
      () => undefined,
    ) as unknown as InstanceType<typeof electronMock.MockBrowserWindow>;
    let prevented = 0;

    window.emit("close", { preventDefault: () => { prevented += 1; } });

    expect(prevented).toBe(1);
    expect(window.hideCalls).toBe(0);
    expect(quitRequests).toBe(1);
  });

  it("applies a newly saved policy to the custom close action", () => {
    let quitRequests = 0;
    const manager = new WindowManager(() => { quitRequests += 1; });
    const window = manager.createCharacterWindow(settings, () => undefined);

    manager.setCloseBehavior("quit");
    manager.closeCurrentWindow(window);

    expect(quitRequests).toBe(1);
  });

  it("allows Electron to close windows after quit has begun", () => {
    let quitRequests = 0;
    const manager = new WindowManager(() => { quitRequests += 1; });
    const window = manager.createCharacterWindow(
      { ...settings, closeBehavior: "quit" },
      () => undefined,
    ) as unknown as InstanceType<typeof electronMock.MockBrowserWindow>;
    let prevented = 0;

    manager.prepareForQuit();
    window.emit("close", { preventDefault: () => { prevented += 1; } });

    expect(prevented).toBe(0);
    expect(quitRequests).toBe(0);
  });
});
