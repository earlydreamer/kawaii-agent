import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electronMock = vi.hoisted(() => {
  const primaryDisplay = {
    id: 1,
    workArea: { x: 0, y: 0, width: 1920, height: 1080 },
  };
  const displayState = {
    primary: primaryDisplay,
    displays: [primaryDisplay],
  };

  class MockBrowserWindow {
    static instances: MockBrowserWindow[] = [];

    readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    hideCalls = 0;
    showCalls = 0;
    focusCalls = 0;
    visible = false;
    destroyed = false;
    bounds: { x: number; y: number; width: number; height: number };
    readonly options: Record<string, unknown>;
    readonly webContents = { sendCalls: [] as string[], send(channel: string) { this.sendCalls.push(channel); } };

    constructor(options: Record<string, unknown> = {}) {
      this.options = options;
      this.bounds = {
        x: typeof options.x === "number" ? options.x : 0,
        y: typeof options.y === "number" ? options.y : 0,
        width: typeof options.width === "number" ? options.width : 460,
        height: typeof options.height === "number" ? options.height : 640,
      };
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

    isDestroyed(): boolean { return this.destroyed; }
    isVisible(): boolean { return this.visible; }
    hide(): void {
      this.hideCalls += 1;
      this.visible = false;
      this.focused = false;
      this.emit("hide");
    }
    show(): void {
      this.showCalls += 1;
      this.visible = true;
      this.emit("show");
    }
    focused = false;
    focus(): void { this.focusCalls += 1; this.focused = true; }
    isFocused(): boolean { return this.focused; }
    close(): void {
      let prevented = false;
      this.emit("close", { preventDefault: () => { prevented = true; } });
      if (prevented) return;
      this.destroyed = true;
      this.visible = false;
      this.emit("closed");
    }
    isAlwaysOnTop(): boolean { return false; }
    setAlwaysOnTop(): void {}
    ignoreMouseEventsCalls: Array<{ enabled: boolean; options?: unknown }> = [];
    setIgnoreMouseEvents(enabled: boolean, options?: unknown): void {
      this.ignoreMouseEventsCalls.push({ enabled, options });
    }
    setPositionCalls: Array<{ x: number; y: number }> = [];
    setPosition(x: number, y: number): void {
      this.setPositionCalls.push({ x, y });
      this.bounds = { ...this.bounds, x, y };
    }
    setBoundsCalls: Array<Electron.Rectangle> = [];
    setBounds(bounds: Electron.Rectangle): void {
      this.setBoundsCalls.push(bounds);
      this.bounds = { ...this.bounds, ...bounds };
    }
    getBounds() { return { ...this.bounds }; }
    getNormalBounds() { return this.getBounds(); }
    async loadURL(): Promise<void> {}
    async loadFile(): Promise<void> {}
  }

  return { MockBrowserWindow, displayState, primaryDisplay };
});

vi.mock("electron", () => ({
  BrowserWindow: electronMock.MockBrowserWindow,
  screen: {
    getPrimaryDisplay: () => electronMock.displayState.primary,
    getAllDisplays: () => electronMock.displayState.displays,
    getDisplayMatching: (bounds: Electron.Rectangle) => electronMock.displayState.displays
      .map((display) => ({
        display,
        area: Math.max(
          0,
          Math.min(bounds.x + bounds.width, display.workArea.x + display.workArea.width)
            - Math.max(bounds.x, display.workArea.x),
        ) * Math.max(
          0,
          Math.min(bounds.y + bounds.height, display.workArea.y + display.workArea.height)
            - Math.max(bounds.y, display.workArea.y),
        ),
      }))
      .sort((left, right) => right.area - left.area)[0]?.display
      ?? electronMock.displayState.primary,
  },
}));

import type { StoredSettings } from "../shared/protocol";
import { safeBounds, WindowManager } from "./windows";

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
  electronMock.displayState.primary = electronMock.primaryDisplay;
  electronMock.displayState.displays = [electronMock.primaryDisplay];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("WindowManager history lifecycle", () => {
  it("reuses a separate window, closes and recreates it, and stops opening on quit", () => {
    const manager = new WindowManager();
    const character = manager.createCharacterWindow(settings);
    manager.showHistoryWindow();
    const history = electronMock.MockBrowserWindow.instances[1];
    manager.showHistoryWindow();
    expect(electronMock.MockBrowserWindow.instances).toHaveLength(2);
    expect(history.showCalls).toBe(2);
    expect(history.options.title).toBe("대화 찾아보기");
    expect(history.options.alwaysOnTop).toBe(false);
    expect(manager.getAllWindows()).toContain(history);
    expect(manager.getActivityWindowState()).toBe("closed");
    manager.closeCurrentWindow(history as unknown as Electron.BrowserWindow);
    expect(history.destroyed).toBe(true);
    expect(character.isDestroyed()).toBe(false);
    manager.showHistoryWindow();
    expect(electronMock.MockBrowserWindow.instances).toHaveLength(3);
    manager.prepareForQuit();
    manager.showHistoryWindow();
    expect(electronMock.MockBrowserWindow.instances[2].showCalls).toBe(1);
  });
});

describe("WindowManager management lifecycle", () => {
  it("creates one management window, refocuses it on repeat calls, and hides instead of destroying on close", () => {
    const onHidden = vi.fn();
    const manager = new WindowManager(undefined, undefined, undefined, onHidden);
    const character = manager.createCharacterWindow(settings);
    manager.showManagementWindow();
    const management = electronMock.MockBrowserWindow.instances[1];
    manager.showManagementWindow();
    expect(electronMock.MockBrowserWindow.instances).toHaveLength(2);
    expect(management.showCalls).toBe(2);
    expect(management.focusCalls).toBe(2);
    expect(management.options.title).toBe("관리");
    expect(management.options.alwaysOnTop).toBe(false);
    expect(manager.getAllWindows()).toContain(management);
    manager.closeCurrentWindow(management as unknown as Electron.BrowserWindow);
    expect(management.destroyed).toBe(false);
    expect(management.hideCalls).toBe(1);
    // 숨김 닫기는 언마운트를 만들지 않으므로 main 측 정리 콜백과 renderer 통지를 둘 다 보낸다.
    expect(onHidden).toHaveBeenCalledOnce();
    expect(management.webContents.sendCalls).toContain("management-window:hidden");
    expect(manager.getAllWindows()).toContain(management);
    expect(character.isDestroyed()).toBe(false);
    manager.showManagementWindow();
    expect(electronMock.MockBrowserWindow.instances).toHaveLength(2);
    expect(management.showCalls).toBe(3);
    manager.prepareForQuit();
    manager.closeCurrentWindow(management as unknown as Electron.BrowserWindow);
    expect(management.destroyed).toBe(true);
    manager.showManagementWindow();
    expect(electronMock.MockBrowserWindow.instances).toHaveLength(2);
  });

  it("opens at 960x720 with a 640x480 minimum centered on the character display", () => {
    const manager = new WindowManager();
    const character = manager.createCharacterWindow(settings) as unknown as InstanceType<
      typeof electronMock.MockBrowserWindow
    >;
    character.bounds = { x: 100, y: 100, width: 460, height: 640 };
    manager.showManagementWindow();
    const management = electronMock.MockBrowserWindow.instances[1];

    expect(management.options.width).toBe(960);
    expect(management.options.height).toBe(720);
    expect(management.options.minWidth).toBe(640);
    expect(management.options.minHeight).toBe(480);
    expect(management.options.x).toBe(480);
    expect(management.options.y).toBe(180);
  });

  it("clamps the default and minimum sizes to a smaller work area", () => {
    electronMock.displayState.primary = {
      id: 9,
      workArea: { x: 100, y: 50, width: 560, height: 400 },
    };
    electronMock.displayState.displays = [electronMock.displayState.primary];
    const manager = new WindowManager();
    manager.showManagementWindow();
    const management = electronMock.MockBrowserWindow.instances[0];

    expect(management.options.width).toBe(560);
    expect(management.options.height).toBe(400);
    expect(management.options.minWidth).toBe(560);
    expect(management.options.minHeight).toBe(400);
    expect(management.options.x).toBe(100);
    expect(management.options.y).toBe(50);
  });
});

describe("WindowManager action lifecycle", () => {
  it("keeps the action window always on top", () => {
    const manager = new WindowManager();
    manager.showActionWindow();
    const action = electronMock.MockBrowserWindow.instances[0];
    expect(action.options.alwaysOnTop).toBe(true);
  });
});

describe("WindowManager character close lifecycle", () => {
  it("hides tray-mode windows and can show them again", () => {
    let quitRequests = 0;
    const manager = new WindowManager(() => { quitRequests += 1; });
    const window = manager.createCharacterWindow(settings) as unknown as InstanceType<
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
    const window = manager.createCharacterWindow(settings);

    manager.setCloseBehavior("quit");
    manager.closeCurrentWindow(window);

    expect(quitRequests).toBe(1);
  });

  it("allows Electron to close windows after quit has begun", () => {
    vi.useFakeTimers();
    let quitRequests = 0;
    const persist = vi.fn();
    const manager = new WindowManager(
      () => { quitRequests += 1; },
      undefined,
      persist,
    );
    const window = manager.createCharacterWindow(
      { ...settings, closeBehavior: "quit" },
    ) as unknown as InstanceType<typeof electronMock.MockBrowserWindow>;
    let prevented = 0;

    window.bounds = { x: 40, y: 50, width: 500, height: 650 };
    window.emit("move");
    manager.prepareForQuit();
    window.emit("close", { preventDefault: () => { prevented += 1; } });
    vi.runAllTimers();

    expect(prevented).toBe(0);
    expect(quitRequests).toBe(0);
    expect(persist).toHaveBeenCalledOnce();
  });
});

describe("WindowManager activity lifecycle", () => {
  it("reports closed before the activity window exists", () => {
    const manager = new WindowManager();

    expect(manager.getActivityWindowState()).toBe("closed");
  });

  it("creates, shows, and focuses the activity window", () => {
    const states: string[] = [];
    const manager = new WindowManager(undefined, (state) => states.push(state));

    manager.toggleActivityWindow();
    const activityWindow = electronMock.MockBrowserWindow.instances[0];

    expect(electronMock.MockBrowserWindow.instances).toHaveLength(1);
    expect(activityWindow.showCalls).toBe(1);
    expect(activityWindow.focusCalls).toBe(1);
    expect(activityWindow.options.alwaysOnTop).toBe(false);
    expect(manager.getActivityWindowState()).toBe("visible");
    expect(states).toEqual(["visible"]);
  });

  it("hides and reuses the visible activity window", () => {
    const states: string[] = [];
    const manager = new WindowManager(undefined, (state) => states.push(state));

    manager.toggleActivityWindow();
    manager.toggleActivityWindow();
    manager.toggleActivityWindow();

    expect(electronMock.MockBrowserWindow.instances).toHaveLength(1);
    expect(electronMock.MockBrowserWindow.instances[0].hideCalls).toBe(1);
    expect(manager.getActivityWindowState()).toBe("visible");
    expect(states).toEqual(["visible", "hidden", "visible"]);
  });

  it("reports closed after the activity window closes", () => {
    const states: string[] = [];
    const manager = new WindowManager(undefined, (state) => states.push(state));

    manager.showActivityWindow();
    electronMock.MockBrowserWindow.instances[0].close();

    expect(manager.getActivityWindowState()).toBe("closed");
    expect(states).toEqual(["visible", "closed"]);
  });

  it("does not create or broadcast activity state after quit begins", () => {
    const states: string[] = [];
    const manager = new WindowManager(undefined, (state) => states.push(state));

    manager.prepareForQuit();
    manager.toggleActivityWindow();

    expect(electronMock.MockBrowserWindow.instances).toHaveLength(0);
    expect(states).toEqual([]);
  });
});

describe("WindowManager persisted bounds", () => {
  it("centers bounds on the primary display when the saved display is gone", () => {
    expect(safeBounds({
      x: 2500,
      y: 100,
      width: 560,
      height: 700,
      displayId: 2,
    }, "activity")).toEqual({ x: 680, y: 190, width: 560, height: 700 });
  });

  it("clamps restored dimensions without moving visible bounds", () => {
    const display = {
      id: 1,
      workArea: { x: -1280, y: 0, width: 1280, height: 720 },
    };
    electronMock.displayState.primary = display;
    electronMock.displayState.displays = [display];

    expect(safeBounds({
      x: -1200,
      y: 20,
      width: 100,
      height: 2000,
      displayId: 1,
    }, "character")).toEqual({ x: -1200, y: 20, width: 320, height: 720 });
  });

  it("preserves visible bounds that span displays", () => {
    electronMock.displayState.displays = [
      electronMock.primaryDisplay,
      { id: 2, workArea: { x: 1920, y: 0, width: 1920, height: 1080 } },
    ];

    expect(safeBounds({
      x: 1700,
      y: 100,
      width: 560,
      height: 700,
      displayId: 2,
    }, "activity")).toEqual({ x: 1700, y: 100, width: 560, height: 700 });
  });

  it("debounces repeated move and resize events for 300ms", () => {
    vi.useFakeTimers();
    const persist = vi.fn();
    const manager = new WindowManager(undefined, undefined, persist);
    const characterWindow = manager.createCharacterWindow(settings) as unknown as InstanceType<
      typeof electronMock.MockBrowserWindow
    >;

    characterWindow.bounds = { x: 100, y: 110, width: 500, height: 650 };
    characterWindow.emit("move");
    characterWindow.bounds = { x: 120, y: 130, width: 520, height: 670 };
    characterWindow.emit("resize");
    vi.advanceTimersByTime(299);
    expect(persist).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(persist).toHaveBeenCalledOnce();
    expect(persist).toHaveBeenCalledWith("character", {
      x: 120,
      y: 130,
      width: 520,
      height: 670,
      displayId: 1,
    });
  });

  it("persists normal bounds instead of maximized bounds", () => {
    vi.useFakeTimers();
    const persist = vi.fn();
    const manager = new WindowManager(undefined, undefined, persist);
    const characterWindow = manager.createCharacterWindow(settings) as unknown as InstanceType<
      typeof electronMock.MockBrowserWindow
    >;
    electronMock.displayState.displays = [
      electronMock.primaryDisplay,
      { id: 2, workArea: { x: 1920, y: 0, width: 1920, height: 1080 } },
    ];
    characterWindow.bounds = { x: 1920, y: 0, width: 1920, height: 1080 };
    vi.spyOn(characterWindow, "getNormalBounds").mockReturnValue({
      x: 100,
      y: 120,
      width: 500,
      height: 650,
    });

    characterWindow.emit("resize");
    vi.advanceTimersByTime(300);

    expect(persist).toHaveBeenCalledWith("character", {
      x: 100,
      y: 120,
      width: 500,
      height: 650,
      displayId: 1,
    });
  });

  it("persists character and activity bounds independently", () => {
    vi.useFakeTimers();
    const persist = vi.fn();
    const manager = new WindowManager(undefined, undefined, persist);
    const characterWindow = manager.createCharacterWindow(settings) as unknown as InstanceType<
      typeof electronMock.MockBrowserWindow
    >;
    manager.showActivityWindow();
    const activityWindow = electronMock.MockBrowserWindow.instances[1];

    characterWindow.bounds = { x: 20, y: 30, width: 480, height: 660 };
    activityWindow.bounds = { x: 600, y: 40, width: 580, height: 710 };
    characterWindow.emit("move");
    activityWindow.emit("resize");
    vi.advanceTimersByTime(300);

    expect(persist.mock.calls).toEqual([
      ["character", { x: 20, y: 30, width: 480, height: 660, displayId: 1 }],
      ["activity", { x: 600, y: 40, width: 580, height: 710, displayId: 1 }],
    ]);
  });
});

describe("WindowManager pet lifecycle (companion detached)", () => {
  it("creates a small always-on-top transparent pet window on detach and destroys it on merge", () => {
    const manager = new WindowManager();
    const character = manager.createCharacterWindow(settings) as unknown as InstanceType<
      typeof electronMock.MockBrowserWindow
    >;

    manager.setCompanionDetached(true);
    const pet = electronMock.MockBrowserWindow.instances[1];
    expect(electronMock.MockBrowserWindow.instances).toHaveLength(2);
    expect(pet.options.width).toBe(180);
    expect(pet.options.height).toBe(220);
    expect(pet.options.transparent).toBe(true);
    expect(pet.options.frame).toBe(false);
    expect(pet.options.resizable).toBe(false);
    expect(pet.options.alwaysOnTop).toBe(true);
    expect(pet.options.skipTaskbar).toBe(true);
    expect(pet.showCalls).toBe(1);
    expect(manager.getAllWindows()).toContain(pet);
    expect(manager.isCompanionDetached()).toBe(true);
    // 분리하면 대화 창은 380×540으로 줄고, 합치면 원래 크기로 돌아온다.
    expect(character.setBoundsCalls[0]).toMatchObject({ width: 380, height: 540 });

    manager.hideCharacterWindow();
    manager.setCompanionDetached(false);
    expect(pet.destroyed).toBe(true);
    expect(manager.isCompanionDetached()).toBe(false);
    expect(character.setBoundsCalls[1]).toMatchObject({ width: 460, height: 640 });
    expect(character.isVisible()).toBe(true);
  });

  it("hides the pet window instead of destroying it on close and closeCurrentWindow", () => {
    const manager = new WindowManager();
    manager.createCharacterWindow(settings);
    manager.setCompanionDetached(true);
    const pet = electronMock.MockBrowserWindow.instances[1];

    let prevented = 0;
    pet.emit("close", { preventDefault: () => { prevented += 1; } });
    expect(prevented).toBe(1);
    expect(pet.destroyed).toBe(false);
    expect(pet.hideCalls).toBe(1);

    pet.show();
    manager.closeCurrentWindow(pet as unknown as Electron.BrowserWindow);
    expect(pet.destroyed).toBe(false);
    expect(pet.hideCalls).toBe(2);
  });

  it("moves the pet window by cursor position minus the grab offset with fixed bounds", () => {
    const manager = new WindowManager();
    manager.createCharacterWindow(settings);
    manager.setCompanionDetached(true);
    const pet = electronMock.MockBrowserWindow.instances[1];

    manager.movePetWindowTo({ screenX: 500, screenY: 400, offsetX: 40, offsetY: 60 });

    // Windows 투명 창에서 setPosition은 호출마다 높이가 커지는 버그가 있어 setBounds로 이동한다.
    expect(pet.setPositionCalls).toEqual([]);
    expect(pet.setBoundsCalls).toEqual([{ x: 460, y: 340, width: 180, height: 220 }]);
  });

  it("persists pet bounds with the pet role after debounced moves", () => {
    vi.useFakeTimers();
    const persist = vi.fn();
    const manager = new WindowManager(undefined, undefined, persist);
    manager.createCharacterWindow(settings);
    manager.setCompanionDetached(true);
    const pet = electronMock.MockBrowserWindow.instances[1];

    pet.bounds = { x: 1000, y: 600, width: 180, height: 220 };
    pet.emit("move");
    vi.advanceTimersByTime(300);

    expect(persist).toHaveBeenCalledWith("pet", {
      x: 1000, y: 600, width: 180, height: 220, displayId: 1,
    });
  });

  it("routes click-through and always-on-top to the pet while detached", () => {
    const manager = new WindowManager();
    const character = manager.createCharacterWindow(settings) as unknown as InstanceType<
      typeof electronMock.MockBrowserWindow
    >;
    manager.setCompanionDetached(true);
    const pet = electronMock.MockBrowserWindow.instances[1];

    manager.setClickThrough(true);
    // 분리 중 클릭 통과는 펫에만 붙고 대화 창은 일반 창이라 도킹 카드를 누를 수 있다.
    expect(pet.ignoreMouseEventsCalls.at(-1)?.enabled).toBe(true);
    expect(character.ignoreMouseEventsCalls.at(-1)?.enabled).toBe(false);
    expect(manager.isCharacterWindowUsable()).toBe(false);
    character.show();
    expect(manager.isCharacterWindowUsable()).toBe(true);
  });

  it("toggles the chat window from pet clicks by visibility — visible hides, hidden shows", () => {
    const manager = new WindowManager();
    const character = manager.createCharacterWindow(settings) as unknown as InstanceType<
      typeof electronMock.MockBrowserWindow
    >;
    character.show();
    // 펫 클릭은 포커스를 펫이 가져간 뒤 도착하므로 보이기만 하면 숨긴다 — 포커스 여부와 무관하다.
    character.focused = false;
    manager.toggleCharacterWindow();
    expect(character.hideCalls).toBe(1);
    manager.toggleCharacterWindow();
    expect(character.showCalls).toBe(2);
    expect(character.focusCalls).toBe(1);
  });

  it("keeps persisted character bounds at the pre-detach size while detached", () => {
    vi.useFakeTimers();
    const persist = vi.fn();
    const manager = new WindowManager(undefined, undefined, persist);
    const character = manager.createCharacterWindow({
      ...settings,
      companionDetached: true,
      windowBounds: { x: 40, y: 50, width: 460, height: 640, displayId: 1 },
    }) as unknown as InstanceType<typeof electronMock.MockBrowserWindow>;

    // 분리 상태로 시작해도 대화 전용 크기로 열고, 저장된 bounds는 건드리지 않는다.
    expect(character.setBoundsCalls[0]).toMatchObject({ width: 380, height: 540 });
    persist.mockClear();
    character.bounds = { x: 10, y: 10, width: 380, height: 540 };
    character.emit("move");
    vi.advanceTimersByTime(300);
    expect(persist).not.toHaveBeenCalledWith("character", expect.anything());

    // 재시작 후 합치기도 저장된 분리 전 크기로 돌아간다.
    manager.setCompanionDetached(false);
    expect(character.setBoundsCalls.at(-1)).toMatchObject({ width: 460, height: 640 });
  });
});

describe("WindowManager character usability", () => {
  it("reports usable only while the character window exists and is shown", () => {
    const manager = new WindowManager();

    expect(manager.isCharacterWindowUsable()).toBe(false);
    const characterWindow = manager.createCharacterWindow(settings) as unknown as InstanceType<
      typeof electronMock.MockBrowserWindow
    >;
    expect(manager.isCharacterWindowUsable()).toBe(false);
    characterWindow.show();
    expect(manager.isCharacterWindowUsable()).toBe(true);
    characterWindow.hide();
    expect(manager.isCharacterWindowUsable()).toBe(false);
    characterWindow.destroyed = true;
    expect(manager.isCharacterWindowUsable()).toBe(false);
  });

  it("reports unusable while click-through ignores pointer input", () => {
    const manager = new WindowManager();
    const characterWindow = manager.createCharacterWindow(settings) as unknown as InstanceType<
      typeof electronMock.MockBrowserWindow
    >;
    characterWindow.show();
    expect(manager.isCharacterWindowUsable()).toBe(true);

    manager.setClickThrough(true);
    expect(manager.isCharacterWindowUsable()).toBe(false);
    manager.setClickThrough(false);
    expect(manager.isCharacterWindowUsable()).toBe(true);
  });

  it("passes the configured window icon to character, pet, and auxiliary windows", () => {
    const icon = { tag: "charlotte-icon" } as unknown as Electron.NativeImage;
    const manager = new WindowManager(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      icon,
    );
    const characterWindow = manager.createCharacterWindow(settings) as unknown as InstanceType<
      typeof electronMock.MockBrowserWindow
    >;
    manager.showPetWindow();
    manager.showActivityWindow();
    const petWindow = manager.getPetWindow() as unknown as InstanceType<
      typeof electronMock.MockBrowserWindow
    >;
    const activityWindow = electronMock.MockBrowserWindow.instances.at(-1)!;

    expect(characterWindow.options.icon).toBe(icon);
    expect(petWindow.options.icon).toBe(icon);
    expect(activityWindow.options.icon).toBe(icon);
  });
});
