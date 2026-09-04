import { BrowserWindow, screen } from "electron";
import { join } from "node:path";
import type { ActivityWindowState } from "../shared/ipc";
import type { CloseBehavior, StoredSettings } from "../shared/protocol";

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string | undefined;

export type WindowRole = "character" | "activity" | "action";

export class WindowManager {
  private characterWindow?: BrowserWindow;
  private activityWindow?: BrowserWindow;
  private actionWindow?: BrowserWindow;
  private clickThrough = false;
  private closeBehavior: CloseBehavior = "tray";
  private allowCharacterClose = false;
  private allowAuxiliaryClose = false;

  constructor(
    private readonly requestQuit: () => void = () => undefined,
    private readonly onActivityWindowStateChanged: (state: ActivityWindowState) => void = () => undefined,
  ) {}

  createCharacterWindow(settings: StoredSettings, onClosed: () => void): BrowserWindow {
    if (this.characterWindow && !this.characterWindow.isDestroyed()) {
      return this.characterWindow;
    }

    this.closeBehavior = settings.closeBehavior;
    const bounds = settings.windowBounds ?? { width: 460, height: 640 };
    this.characterWindow = new BrowserWindow({
      ...safeBounds(bounds),
      width: bounds.width,
      height: bounds.height,
      frame: false,
      transparent: true,
      resizable: true,
      alwaysOnTop: settings.alwaysOnTop,
      show: false,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.characterWindow.on("close", (event) => {
      if (!this.allowCharacterClose) {
        event.preventDefault();
        this.handleCharacterClose();
      }
    });
    this.characterWindow.on("closed", () => {
      this.characterWindow = undefined;
      onClosed();
    });
    void loadRenderer(this.characterWindow, "character");
    return this.characterWindow;
  }

  showActivityWindow(): void {
    if (this.allowAuxiliaryClose) {
      return;
    }
    if (!this.activityWindow || this.activityWindow.isDestroyed()) {
      const activityWindow = this.createAuxiliaryWindow("activity", "Activity");
      this.activityWindow = activityWindow;
      activityWindow.on("show", () => this.notifyActivityWindowState());
      activityWindow.on("hide", () => this.notifyActivityWindowState());
      activityWindow.on("closed", () => {
        if (this.activityWindow === activityWindow) {
          this.activityWindow = undefined;
        }
        this.notifyActivityWindowState();
      });
    }
    this.activityWindow.show();
    this.activityWindow.focus();
  }

  toggleActivityWindow(): void {
    if (this.allowAuxiliaryClose) {
      return;
    }
    if (this.getActivityWindowState() === "visible") {
      this.activityWindow?.hide();
      return;
    }
    this.showActivityWindow();
  }

  getActivityWindowState(): ActivityWindowState {
    if (!this.activityWindow || this.activityWindow.isDestroyed()) {
      return "closed";
    }
    return this.activityWindow.isVisible() ? "visible" : "hidden";
  }

  showActionWindow(): void {
    if (!this.actionWindow || this.actionWindow.isDestroyed()) {
      this.actionWindow = this.createAuxiliaryWindow("action", "Action Required");
      this.actionWindow.on("closed", () => {
        this.actionWindow = undefined;
      });
    }
    this.actionWindow.show();
    this.actionWindow.focus();
  }

  hideActionWindow(): void {
    this.actionWindow?.hide();
  }

  showCharacterWindow(): void {
    this.characterWindow?.show();
    this.characterWindow?.focus();
  }

  hideCharacterWindow(): void {
    this.characterWindow?.hide();
  }

  closeCurrentWindow(window: BrowserWindow): void {
    if (window === this.characterWindow) {
      this.handleCharacterClose();
      return;
    }
    if (window === this.actionWindow) {
      this.hideActionWindow();
      return;
    }
    window.close();
  }

  prepareForQuit(): void {
    this.allowCharacterClose = true;
    this.allowAuxiliaryClose = true;
  }

  setCloseBehavior(value: CloseBehavior): void {
    this.closeBehavior = value;
  }

  setClickThrough(enabled: boolean): void {
    this.clickThrough = enabled;
    if (this.characterWindow && !this.characterWindow.isDestroyed()) {
      this.characterWindow.setIgnoreMouseEvents(enabled, { forward: true });
    }
  }

  setAlwaysOnTop(enabled: boolean): void {
    this.characterWindow?.setAlwaysOnTop(enabled);
  }

  getCharacterWindow(): BrowserWindow | undefined {
    return this.characterWindow;
  }

  getAllWindows(): BrowserWindow[] {
    return [this.characterWindow, this.activityWindow, this.actionWindow].filter(
      (window): window is BrowserWindow => Boolean(window && !window.isDestroyed()),
    );
  }

  getCharacterBounds(): Electron.Rectangle | undefined {
    if (!this.characterWindow || this.characterWindow.isDestroyed()) {
      return undefined;
    }
    return this.characterWindow.getBounds();
  }

  isClickThrough(): boolean {
    return this.clickThrough;
  }

  private handleCharacterClose(): void {
    if (this.closeBehavior === "quit") {
      this.requestQuit();
      return;
    }
    this.hideCharacterWindow();
  }

  private notifyActivityWindowState(): void {
    if (!this.allowAuxiliaryClose) {
      this.onActivityWindowStateChanged(this.getActivityWindowState());
    }
  }

  private createAuxiliaryWindow(role: "activity" | "action", title: string): BrowserWindow {
    const window = new BrowserWindow({
      width: role === "activity" ? 560 : 440,
      height: role === "activity" ? 700 : 360,
      title,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      alwaysOnTop: true,
      resizable: true,
      webPreferences: {
        preload: join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    if (role === "action") {
      window.on("close", (event) => {
        if (this.allowAuxiliaryClose) {
          return;
        }
        event.preventDefault();
        window.hide();
      });
    }
    void loadRenderer(window, role);
    return window;
  }
}

function safeBounds(bounds: NonNullable<StoredSettings["windowBounds"]>): Partial<Electron.Rectangle> {
  const display = screen.getDisplayNearestPoint({ x: bounds.x ?? 0, y: bounds.y ?? 0 });
  const workArea = display.workArea;
  const width = Math.min(bounds.width, workArea.width);
  const height = Math.min(bounds.height, workArea.height);
  const x = Math.max(workArea.x, Math.min(bounds.x ?? workArea.x, workArea.x + workArea.width - width));
  const y = Math.max(workArea.y, Math.min(bounds.y ?? workArea.y, workArea.y + workArea.height - height));
  return { x, y };
}

async function loadRenderer(window: BrowserWindow, role: WindowRole): Promise<void> {
  if (typeof MAIN_WINDOW_VITE_DEV_SERVER_URL !== "undefined" && MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    await window.loadURL(`${MAIN_WINDOW_VITE_DEV_SERVER_URL}?window=${role}`);
    return;
  }
  const rendererName = typeof MAIN_WINDOW_VITE_NAME !== "undefined"
    ? MAIN_WINDOW_VITE_NAME
    : "main_window";
  await window.loadFile(join(__dirname, `../renderer/${rendererName}/index.html`), {
    query: { window: role },
  });
}
