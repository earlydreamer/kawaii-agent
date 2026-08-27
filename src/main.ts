import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Tray,
} from "electron";
import type { HarnessEvent } from "./shared/events";
import type { ApprovalChoice, ConnectionDraft } from "./shared/protocol";
import { AgentController } from "./main/controller";
import { WindowManager } from "./main/windows";

let controller: AgentController;
let windows: WindowManager;
let tray: Tray | undefined;
const recentEvents: HarnessEvent[] = [];
let pendingActionRunId: string | undefined;

void app.whenReady().then(async () => {
  windows = new WindowManager();
  controller = new AgentController(broadcastEvent);
  await controller.initialize();

  const settings = controller.getSettings();
  const characterWindow = windows.createCharacterWindow(settings, () => {
    const bounds = windows.getCharacterBounds();
    if (bounds) {
      void controller.persistWindowState(bounds);
    }
  });
  registerIpcHandlers();
  createTray();
  windows.setClickThrough(settings.clickThrough);
  characterWindow.show();
  if (controller.shouldAutoConnect()) {
    void controller.connect().catch(() => undefined);
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  windows?.prepareForQuit();
});

app.on("activate", () => {
  const characterWindow = windows?.getCharacterWindow();
  if (characterWindow && !characterWindow.isDestroyed()) {
    characterWindow.show();
  }
});

function registerIpcHandlers(): void {
  ipcMain.handle("settings:get", () => controller.getSettings());
  ipcMain.handle("events:recent", () => [...recentEvents]);
  ipcMain.handle("connection:summary", () => controller.getConnectionSummary());
  ipcMain.handle("connection:save", async (_event, payload: {
    connection: ConnectionDraft;
    apiKey?: string;
  }) => {
    await controller.saveConnection(payload.connection, payload.apiKey);
  });
  ipcMain.handle("connection:connect", () => controller.connect());
  ipcMain.handle("connection:disconnect", () => controller.disconnect());
  ipcMain.handle("run:send", (_event, text: string) => controller.sendMessage(text));
  ipcMain.handle("session:create", () => controller.createSession());
  ipcMain.handle("session:switch", (_event, sessionId: string) => controller.switchSession(sessionId));
  ipcMain.handle("session:fork", () => controller.forkSession());
  ipcMain.handle("session:load-older", () => controller.loadOlderMessages());
  ipcMain.handle("run:stop", () => controller.stopActiveRun());
  ipcMain.handle("run:approval", (_event, payload: {
    choice: ApprovalChoice;
    resolveAll?: boolean;
  }) => controller.resolveApproval(payload.choice, payload.resolveAll));
  ipcMain.handle("window:click-through", async (_event, enabled: boolean) => {
    windows.setClickThrough(enabled);
    await controller.setClickThrough(enabled);
  });
  ipcMain.handle("window:always-on-top", async (_event, enabled: boolean) => {
    windows.setAlwaysOnTop(enabled);
    await controller.setAlwaysOnTop(enabled);
  });
  ipcMain.handle("window:activity", () => windows.showActivityWindow());
  ipcMain.handle("window:close-current", (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window) {
      windows.closeCurrentWindow(window);
    }
  });
}

function broadcastEvent(event: HarnessEvent): void {
  recentEvents.push(event);
  if (recentEvents.length > 200) {
    recentEvents.splice(0, recentEvents.length - 200);
  }
  if (event.type === "action.required") {
    pendingActionRunId = event.runId;
    windows.showActionWindow();
  }
  for (const window of windows.getAllWindows()) {
    window.webContents.send("harness:event", event);
  }
  if (event.type === "action.resolved" || event.type === "run.completed" || event.type === "run.failed" || event.type === "run.cancelled") {
    if (event.type === "action.resolved" || event.runId === pendingActionRunId) {
      pendingActionRunId = undefined;
    }
    windows.hideActionWindow();
  }
  tray?.setContextMenu(createTrayMenu());
}

function createTray(): void {
  const pixel = nativeImage.createFromDataURL(
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  );
  tray = new Tray(pixel);
  tray.setToolTip("Agent Surface");
  tray.setContextMenu(createTrayMenu());
}

function createTrayMenu(): Electron.Menu {
  return Menu.buildFromTemplate([
    {
      label: "캐릭터 창 열기",
      click: () => windows.showCharacterWindow(),
    },
    {
      label: "Activity 열기",
      click: () => void windows.showActivityWindow(),
    },
    {
      label: "대기 중인 조치 열기",
      enabled: Boolean(pendingActionRunId),
      click: () => windows.showActionWindow(),
    },
    {
      label: "클릭스루 전환",
      click: () => {
        const enabled = !windows.isClickThrough();
        windows.setClickThrough(enabled);
        void controller.setClickThrough(enabled);
      },
    },
    {
      label: "항상 위 전환",
      click: () => {
        const characterWindow = windows.getCharacterWindow();
        if (!characterWindow) return;
        const enabled = !characterWindow.isAlwaysOnTop();
        windows.setAlwaysOnTop(enabled);
        void controller.setAlwaysOnTop(enabled);
      },
    },
    { type: "separator" },
    {
      label: "연결",
      click: () => void controller.connect().catch((error) => {
        void dialog.showMessageBox({
          type: "error",
          title: "Hermes 연결 실패",
          message: error instanceof Error ? error.message : String(error),
        });
      }),
    },
    { type: "separator" },
    { label: "종료", role: "quit" },
  ]);
}
