import { BrowserWindow, screen } from "electron";
import { join } from "node:path";
import type { ActivityWindowState } from "../shared/ipc";
import {
  DEFAULT_ACTIVITY_WINDOW_BOUNDS,
  DEFAULT_CHARACTER_WINDOW_BOUNDS,
  DEFAULT_PET_WINDOW_BOUNDS,
  type CloseBehavior,
  type PersistedWindowRole,
  type StoredSettings,
  type WindowBounds,
} from "../shared/protocol";

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string | undefined;

export type WindowRole = "character" | "activity" | "action" | "history" | "management" | "pet";

const WINDOW_BOUNDS_DEBOUNCE_MS = 300;
const MANAGEMENT_WINDOW_BOUNDS = { width: 960, height: 720 } as const;
/** 분리 중 대화 전용 창의 크기 — 합칠 때는 분리 전 크기로 되돌린다. */
const DETACHED_CHAT_BOUNDS = { width: 380, height: 540 } as const;
const WINDOW_MINIMUMS = {
  character: { width: 320, height: 480 },
  activity: { width: 320, height: 360 },
  management: { width: 640, height: 480 },
  pet: { width: 140, height: 180 },
} as const;

export class WindowManager {
  private characterWindow?: BrowserWindow;
  private activityWindow?: BrowserWindow;
  private actionWindow?: BrowserWindow;
  private historyWindow?: BrowserWindow;
  private managementWindow?: BrowserWindow;
  private petWindow?: BrowserWindow;
  private clickThrough = false;
  private alwaysOnTop = false;
  private companionDetached = false;
  private closingPet = false;
  /** 합칠 때 돌려줄 분리 전 대화 창 크기 — 재시작 사이만 필요한 비영속 상태다. */
  private preDetachBounds?: WindowBounds;
  private closeBehavior: CloseBehavior = "tray";
  private allowCharacterClose = false;
  private allowAuxiliaryClose = false;
  private activityWindowBounds: WindowBounds = { ...DEFAULT_ACTIVITY_WINDOW_BOUNDS };
  private petWindowBounds: WindowBounds = { ...DEFAULT_PET_WINDOW_BOUNDS };
  private readonly boundsSaveTimers = new Map<PersistedWindowRole, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly requestQuit: () => void = () => undefined,
    private readonly onActivityWindowStateChanged: (state: ActivityWindowState) => void = () => undefined,
    private readonly onWindowBoundsChanged: (
      role: PersistedWindowRole,
      bounds: WindowBounds,
    ) => void = () => undefined,
    private readonly onManagementWindowHidden: () => void = () => undefined,
    private readonly onCharacterWindowHidden: () => void = () => undefined,
    private readonly windowIcon?: Electron.NativeImage,
  ) {}

  createCharacterWindow(settings: StoredSettings): BrowserWindow {
    if (this.characterWindow && !this.characterWindow.isDestroyed()) {
      return this.characterWindow;
    }

    this.closeBehavior = settings.closeBehavior;
    this.alwaysOnTop = settings.alwaysOnTop;
    this.activityWindowBounds = settings.activityWindowBounds ?? { ...DEFAULT_ACTIVITY_WINDOW_BOUNDS };
    this.petWindowBounds = settings.petWindowBounds ?? { ...DEFAULT_PET_WINDOW_BOUNDS };
    this.companionDetached = settings.companionDetached === true;
    // 분리 상태로 시작하면 저장된 bounds가 분리 전 크기다 — 합칠 때 이걸로 되돌린다.
    if (this.companionDetached) {
      this.preDetachBounds = settings.windowBounds ?? { ...DEFAULT_CHARACTER_WINDOW_BOUNDS };
    }
    const bounds = safeBounds(
      settings.windowBounds ?? { ...DEFAULT_CHARACTER_WINDOW_BOUNDS },
      "character",
    );
    this.characterWindow = new BrowserWindow({
      ...bounds,
      minWidth: WINDOW_MINIMUMS.character.width,
      minHeight: WINDOW_MINIMUMS.character.height,
      frame: false,
      transparent: true,
      resizable: true,
      alwaysOnTop: settings.alwaysOnTop,
      show: false,
      backgroundColor: "#00000000",
      ...(this.windowIcon ? { icon: this.windowIcon } : {}),
      webPreferences: {
        preload: join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.trackWindowBounds("character", this.characterWindow);
    // 분리 상태로 시작한 창도 대화 전용 크기로 연다 — 분리 중 변경은 저장하지 않으므로 영속 bounds는 그대로다.
    if (this.companionDetached) {
      this.characterWindow.setBounds({
        x: bounds.x, y: bounds.y,
        width: DETACHED_CHAT_BOUNDS.width, height: DETACHED_CHAT_BOUNDS.height,
      });
    }
    this.characterWindow.on("close", (event) => {
      if (!this.allowCharacterClose) {
        event.preventDefault();
        this.handleCharacterClose();
      }
    });
    this.characterWindow.on("closed", () => {
      this.characterWindow = undefined;
    });
    this.characterWindow.on("hide", () => {
      if (!this.allowCharacterClose) this.onCharacterWindowHidden();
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

  showHistoryWindow(): void {
    if (this.allowAuxiliaryClose) return;
    if (!this.historyWindow || this.historyWindow.isDestroyed()) {
      this.historyWindow = this.createAuxiliaryWindow("history", "대화 찾아보기");
      this.historyWindow.on("closed", () => {
        this.historyWindow = undefined;
      });
    }
    this.historyWindow.show();
    this.historyWindow.focus();
  }

  showManagementWindow(): void {
    if (this.allowAuxiliaryClose) return;
    if (!this.managementWindow || this.managementWindow.isDestroyed()) {
      this.managementWindow = this.createAuxiliaryWindow("management", "관리");
      this.managementWindow.on("closed", () => {
        this.managementWindow = undefined;
      });
    }
    this.managementWindow.show();
    this.managementWindow.focus();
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

  toggleCharacterWindow(): void {
    if (!this.characterWindow || this.characterWindow.isDestroyed()) return;
    // 펫 클릭은 펫이 포커스를 가져간 뒤 도착하므로 isFocused()는 기준이 못 된다 — 보이면 숨기기가 토글 계약이다.
    if (this.characterWindow.isVisible()) {
      this.characterWindow.hide();
      return;
    }
    this.characterWindow.show();
    this.characterWindow.focus();
  }

  /** 컴패니언 분리 모드 — 켜면 펫 창이 뜨고, 클릭 통과·항상 위는 펫 창 기준이 된다. */
  setCompanionDetached(detached: boolean): void {
    if (this.companionDetached === detached) return;
    this.companionDetached = detached;
    if (detached) {
      if (this.characterWindow && !this.characterWindow.isDestroyed()) {
        const normal = this.characterWindow.getNormalBounds();
        this.preDetachBounds = normal;
        this.characterWindow.setBounds({
          x: normal.x, y: normal.y,
          width: DETACHED_CHAT_BOUNDS.width, height: DETACHED_CHAT_BOUNDS.height,
        });
      }
      this.showPetWindow();
      this.applyPointerSettings();
      return;
    }
    // 대화 창에 잠시 빌려준 플래그를 되돌리고 펫 창을 닫는다.
    this.applyPointerSettings();
    if (this.characterWindow && !this.characterWindow.isDestroyed() && this.preDetachBounds) {
      this.characterWindow.setBounds(safeBounds(this.preDetachBounds, "character"));
    }
    this.closingPet = true;
    this.petWindow?.close();
    this.closingPet = false;
    this.showCharacterWindow();
  }

  isCompanionDetached(): boolean {
    return this.companionDetached;
  }

  showPetWindow(): void {
    if (this.allowAuxiliaryClose) return;
    if (!this.petWindow || this.petWindow.isDestroyed()) {
      const bounds = safeBounds(this.petWindowBounds, "pet");
      const window = new BrowserWindow({
        ...bounds,
        minWidth: WINDOW_MINIMUMS.pet.width,
        minHeight: WINDOW_MINIMUMS.pet.height,
        frame: false,
        transparent: true,
        resizable: false,
        alwaysOnTop: this.alwaysOnTop,
        skipTaskbar: true,
        show: false,
        backgroundColor: "#00000000",
        ...(this.windowIcon ? { icon: this.windowIcon } : {}),
        webPreferences: {
          preload: join(__dirname, "preload.js"),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      this.petWindow = window;
      this.trackWindowBounds("pet", window);
      window.on("close", (event) => {
        if (!this.allowAuxiliaryClose && !this.closingPet) {
          event.preventDefault();
          window.hide();
        }
      });
      window.on("closed", () => {
        if (this.petWindow === window) this.petWindow = undefined;
      });
      void loadRenderer(window, "pet");
    }
    this.applyPointerSettings();
    this.petWindow.show();
  }

  hidePetWindow(): void {
    this.petWindow?.hide();
  }

  /** 펫 드래그 — 커서 화면 좌표에서 눌렀을 때의 창 안 지점을 빼 새 위치를 잡는다.
   * Windows 투명·무프레임 창에서 setPosition은 호출마다 높이가 1px씩 커지는 버그가 있어
   * 고정 크기인 펫 창은 생성 크기를 명시한 setBounds로 이동한다. */
  movePetWindowTo(position: { screenX: number; screenY: number; offsetX: number; offsetY: number }): void {
    if (!this.petWindow || this.petWindow.isDestroyed()) return;
    this.petWindow.setBounds({
      x: Math.round(position.screenX - position.offsetX),
      y: Math.round(position.screenY - position.offsetY),
      width: this.petWindowBounds.width,
      height: this.petWindowBounds.height,
    });
  }

  getPetWindow(): BrowserWindow | undefined {
    return this.petWindow;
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
    if (window === this.petWindow) {
      window.hide();
      return;
    }
    window.close();
  }

  prepareForQuit(): void {
    this.flushPendingWindowBounds("character", this.characterWindow);
    this.flushPendingWindowBounds("activity", this.activityWindow);
    this.flushPendingWindowBounds("pet", this.petWindow);
    this.allowCharacterClose = true;
    this.allowAuxiliaryClose = true;
  }

  setCloseBehavior(value: CloseBehavior): void {
    this.closeBehavior = value;
  }

  setClickThrough(enabled: boolean): void {
    this.clickThrough = enabled;
    this.applyPointerSettings();
  }

  setAlwaysOnTop(enabled: boolean): void {
    this.alwaysOnTop = enabled;
    this.applyPointerSettings();
  }

  /** 클릭 통과·항상 위는 컴패니언 창에 붙는다 — 분리 중이면 펫, 아니면 캐릭터 창. */
  private applyPointerSettings(): void {
    const companion = this.companionDetached ? this.petWindow : this.characterWindow;
    const chat = this.companionDetached ? this.characterWindow : undefined;
    if (companion && !companion.isDestroyed()) {
      companion.setIgnoreMouseEvents(this.clickThrough, { forward: true });
      companion.setAlwaysOnTop(this.alwaysOnTop);
    }
    // 분리 중 대화 창은 일반 창 — 항상 위·클릭 통과를 펫에게 넘긴다.
    if (chat && !chat.isDestroyed()) {
      chat.setIgnoreMouseEvents(false);
      chat.setAlwaysOnTop(false);
    }
  }

  getCharacterWindow(): BrowserWindow | undefined {
    return this.characterWindow;
  }

  /**
   * 도킹 카드를 담을 수 있는지 본다. 보이는 것만으로는 부족하다 —
   * click-through가 켜진 창은 포인터를 무시해 도킹 카드 버튼을 누를 수 없다.
   * 분리 모드에서는 click-through가 펫 창으로 옮겨가므로 대화 창은 사용 가능하다.
   */
  isCharacterWindowUsable(): boolean {
    return Boolean(this.characterWindow && !this.characterWindow.isDestroyed() && this.characterWindow.isVisible())
      && (this.companionDetached || !this.clickThrough);
  }

  /**
   * 도킹 카드를 보여줄 수 있는지 본다 — isCharacterWindowUsable와 달리 숨김은 차단이 아니다.
   * 사용자가 명시적으로 여는 동작(펫 버블의 '열기')은 창을 띄운 뒤 도킹 카드를 보여줄 수 있다.
   */
  isCharacterWindowDockable(): boolean {
    return Boolean(this.characterWindow && !this.characterWindow.isDestroyed())
      && (this.companionDetached || !this.clickThrough);
  }

  getAllWindows(): BrowserWindow[] {
    return [this.characterWindow, this.petWindow, this.activityWindow, this.actionWindow, this.historyWindow, this.managementWindow].filter(
      (window): window is BrowserWindow => Boolean(window && !window.isDestroyed()),
    );
  }

  isClickThrough(): boolean {
    return this.clickThrough;
  }

  isAlwaysOnTop(): boolean {
    return this.alwaysOnTop;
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

  private trackWindowBounds(role: PersistedWindowRole, window: BrowserWindow): void {
    const schedule = () => {
      if (this.allowAuxiliaryClose) {
        return;
      }
      const pending = this.boundsSaveTimers.get(role);
      if (pending) {
        clearTimeout(pending);
      }
      this.boundsSaveTimers.set(role, setTimeout(() => {
        this.boundsSaveTimers.delete(role);
        this.persistWindowBounds(role, window);
      }, WINDOW_BOUNDS_DEBOUNCE_MS));
    };
    window.on("move", schedule);
    window.on("resize", schedule);
    window.on("close", () => this.flushPendingWindowBounds(role, window));
    window.on("closed", () => this.clearPendingWindowBounds(role));
  }

  private flushPendingWindowBounds(role: PersistedWindowRole, window?: BrowserWindow): void {
    if (!window || !this.boundsSaveTimers.has(role)) {
      return;
    }
    this.clearPendingWindowBounds(role);
    this.persistWindowBounds(role, window);
  }

  private clearPendingWindowBounds(role: PersistedWindowRole): void {
    const pending = this.boundsSaveTimers.get(role);
    if (pending) {
      clearTimeout(pending);
      this.boundsSaveTimers.delete(role);
    }
  }

  private persistWindowBounds(role: PersistedWindowRole, window: BrowserWindow): void {
    if (window.isDestroyed()) {
      return;
    }
    // 분리 중 대화 창의 크기·위치는 임시 상태다 — 저장된 windowBounds는 분리 전 값을 유지해 합치기 복귀에 쓴다.
    if (role === "character" && this.companionDetached) {
      this.clearPendingWindowBounds(role);
      return;
    }
    const rectangle = window.getNormalBounds();
    const bounds = { ...rectangle, displayId: screen.getDisplayMatching(rectangle).id };
    if (role === "activity") {
      this.activityWindowBounds = bounds;
    } else if (role === "pet") {
      this.petWindowBounds = bounds;
    }
    this.onWindowBoundsChanged(role, bounds);
  }

  private createAuxiliaryWindow(role: "activity" | "action" | "history" | "management", title: string): BrowserWindow {
    const activityBounds = role === "activity"
      ? safeBounds(this.activityWindowBounds, "activity")
      : undefined;
    const managementBounds = role === "management"
      ? this.managementWindowBounds()
      : undefined;
    const window = new BrowserWindow({
      ...(activityBounds ?? { width: 440, height: 360 }),
      ...(managementBounds ?? {}),
      ...(role === "action" ? { width: 440, height: 440, minWidth: 320, minHeight: 360 } : {}),
      ...(role === "history" ? { width: 560, height: 680, minWidth: 360, minHeight: 420 } : {}),
      ...(role === "activity"
        ? {
            minWidth: WINDOW_MINIMUMS.activity.width,
            minHeight: WINDOW_MINIMUMS.activity.height,
          }
        : {}),
      title,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      alwaysOnTop: role !== "activity",
      resizable: true,
      ...(this.windowIcon ? { icon: this.windowIcon } : {}),
      webPreferences: {
        preload: join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    if (role === "activity") {
      this.trackWindowBounds("activity", window);
    }
    if (role === "action" || role === "management") {
      window.on("close", (event) => {
        if (this.allowAuxiliaryClose) {
          return;
        }
        event.preventDefault();
        window.hide();
        // 관리 창은 파괴가 아니라 숨김이라 React 언마운트가 일어나지 않는다.
        // 숨긴 renderer는 타이머가 스로틀되므로 서버 측 정리는 main이 직접 하고,
        // renderer에는 UI 정리용으로만 알린다.
        if (role === "management") {
          this.onManagementWindowHidden();
          window.webContents.send("management-window:hidden");
        }
      });
    }
    void loadRenderer(window, role);
    return window;
  }

  private managementWindowBounds(): Electron.Rectangle & { minWidth: number; minHeight: number } {
    const characterBounds = this.characterWindow && !this.characterWindow.isDestroyed()
      ? this.characterWindow.getBounds()
      : undefined;
    const workArea = (
      characterBounds ? screen.getDisplayMatching(characterBounds) : screen.getPrimaryDisplay()
    ).workArea;
    const width = Math.min(MANAGEMENT_WINDOW_BOUNDS.width, workArea.width);
    const height = Math.min(MANAGEMENT_WINDOW_BOUNDS.height, workArea.height);
    return {
      x: workArea.x + Math.floor((workArea.width - width) / 2),
      y: workArea.y + Math.floor((workArea.height - height) / 2),
      width,
      height,
      minWidth: Math.min(WINDOW_MINIMUMS.management.width, workArea.width),
      minHeight: Math.min(WINDOW_MINIMUMS.management.height, workArea.height),
    };
  }
}

export function safeBounds(bounds: WindowBounds, role: PersistedWindowRole): Electron.Rectangle {
  const defaults = role === "character"
    ? DEFAULT_CHARACTER_WINDOW_BOUNDS
    : role === "pet"
      ? DEFAULT_PET_WINDOW_BOUNDS
      : DEFAULT_ACTIVITY_WINDOW_BOUNDS;
  const minimums = WINDOW_MINIMUMS[role];
  const primary = screen.getPrimaryDisplay();
  const displays = screen.getAllDisplays();
  const rawWidth = positiveInteger(bounds.width) ?? defaults.width;
  const rawHeight = positiveInteger(bounds.height) ?? defaults.height;
  const x = integer(bounds.x);
  const y = integer(bounds.y);
  const displayId = integer(bounds.displayId);
  const requested = { x: x ?? 0, y: y ?? 0, width: rawWidth, height: rawHeight };
  const intersectsDisplay = x !== undefined
    && y !== undefined
    && displays.some((display) => intersectionArea(requested, display.workArea) > 0);
  const storedDisplay = displayId === undefined
    ? undefined
    : displays.find((display) => display.id === displayId);
  const centerOnPrimary = !intersectsDisplay
    || (displayId !== undefined && !storedDisplay);
  const display = centerOnPrimary ? primary : storedDisplay ?? screen.getDisplayMatching(requested);
  const workArea = display.workArea;
  const width = Math.min(Math.max(rawWidth, minimums.width), workArea.width);
  const height = Math.min(Math.max(rawHeight, minimums.height), workArea.height);
  if (centerOnPrimary) {
    return {
      x: workArea.x + Math.floor((workArea.width - width) / 2),
      y: workArea.y + Math.floor((workArea.height - height) / 2),
      width,
      height,
    };
  }
  const restored = { x: x!, y: y!, width, height };
  if (displays.some((candidate) => intersectionArea(restored, candidate.workArea) > 0)) {
    return restored;
  }
  return {
    x: Math.max(workArea.x, Math.min(x!, workArea.x + workArea.width - width)),
    y: Math.max(workArea.y, Math.min(y!, workArea.y + workArea.height - height)),
    width,
    height,
  };
}

function intersectionArea(left: Electron.Rectangle, right: Electron.Rectangle): number {
  const width = Math.max(0, Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x));
  const height = Math.max(0, Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y));
  return width * height;
}

function positiveInteger(value: unknown): number | undefined {
  const normalized = integer(value);
  return normalized !== undefined && normalized > 0 ? normalized : undefined;
}

function integer(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined;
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
