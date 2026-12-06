import { createRuntimeConnectionBroker } from "./lib/runtime-connection.js";
import {
  SessionNotifications,
  isTrustedNotificationSender,
} from "./lib/session-notifications.js";
import { SessionNotificationBridge } from "./lib/session-notification-bridge.js";
import { isTerminalSystemShortcut } from "./lib/terminal-shortcuts.js";
import fs from "node:fs/promises";
import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  protocol,
  net,
  nativeTheme,
  powerSaveBlocker,
  Menu,
  shell,
  clipboard,
  ClipboardItem,
} from "electron";
import path from "node:path";
import { nativeTemplate, parseContextMenu, resolveRevealTarget, textContextTemplate } from "./lib/context-menu.js";
import { copyFileToSystemClipboard } from "./lib/file-clipboard.js";
import { clipboardImageBuffer } from "./lib/image-clipboard.js";
import { normalizeSaveTextRequest, saveTextFile } from "./lib/save-text-file.js";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  onSidecarMessage,
  onSidecarReady,
  sendSidecarMessage,
  startSidecar,
  stopSidecarGracefully,
  setSidecarCuaConnection,
  recordDesktopDiagnostic,
  resendSidecarCuaConnection,
} from "./lib/node-sidecar.js";
import { CuaRuntimeManager } from "./lib/cua-runtime.js";
import { probeRuntimeHealth } from "./lib/runtime-health.js";
import { isCuaConnectionRequest } from "./lib/cua-connection-contracts.js";
import { resolveDesktopProfile } from "./lib/app-profile.js";
import { getDataRoot, getResourcePath } from "./lib/data-paths.js";
import { loadWindowState, saveWindowState } from "./lib/window-state.js";
import { alignMacWindowButtons, DEFAULT_TRAFFIC_LIGHT_POSITION } from "./lib/window-controls.js";
import {
  buildAppMenu,
  setMenuLocale,
  updateMenuState,
  updateProjectsMenu,
} from "./menu.js";
import { resolveMenuLocale } from "./menu-copy.js";
import {
  KeepRunningOnLock,
  runningSessionsFromMessage,
} from "./lib/keep-running-on-lock.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isDev = !app.isPackaged;
app.setName("Synax");




const desktopProfile = resolveDesktopProfile({
  isPackaged: app.isPackaged,
  appDataDir: app.getPath("appData"),
  homeDir: app.getPath("home"),
  env: process.env,
  argv: process.argv,
});
if (desktopProfile.userDataDir) app.setPath("userData", desktopProfile.userDataDir);
process.env.DATA_ROOT = desktopProfile.dataRoot;
console.log(
  `[desktop] profile=${desktopProfile.profile} userData=${app.getPath("userData")} dataRoot=${desktopProfile.dataRoot}`,
);


const runtimeConnectionBroker = createRuntimeConnectionBroker(getDataRoot());
let mainWindow: BrowserWindow | null = null;

const keepRunningOnLock = new KeepRunningOnLock(powerSaveBlocker);
let windowDarkTheme = nativeTheme.shouldUseDarkColors;

function windowBackgroundColor(dark: boolean): string {
  return dark ? "#0f141d" : "#f9f9f9";
}
let windowOpening: Promise<void> | null = null;
async function ensureMainWindow(): Promise<BrowserWindow | null> {
  if (!mainWindow || mainWindow.isDestroyed()) {
    windowOpening ??= bootstrap().finally(() => {
      windowOpening = null;
    });
    await windowOpening;
  }
  return mainWindow;
}


const appIconPath = isDev
  ? getResourcePath("electron", "resources", "synax-icon.png")
  : getResourcePath("synax-icon.png");
const sessionNotifications = new SessionNotifications(
  () => mainWindow,
  ensureMainWindow,
  appIconPath,
);


const sessionNotificationBridge = new SessionNotificationBridge(
  sendSidecarMessage,
  {
    show: (payload) => sessionNotifications.show(payload),
  },
);
onSidecarMessage((message) => sessionNotificationBridge.receive(message));
onSidecarReady(() => sessionNotificationBridge.publish());


onSidecarMessage((message) => {
  const running = runningSessionsFromMessage(message);
  if (running !== null) keepRunningOnLock.setRunningSessions(running);
});


function setRendererNotificationReady(ready: boolean): void {
  sessionNotifications.setRendererReady(ready);
  sessionNotificationBridge.configure({ rendererReady: ready });
}
let terminalFocused = false;
const cuaRuntime = new CuaRuntimeManager(
  setSidecarCuaConnection,
  recordDesktopDiagnostic,
);



onSidecarMessage((message) => {
  if (!isCuaConnectionRequest(message)) return;
  recordDesktopDiagnostic('cua.connection_requested');
  void cuaRuntime.start().then((connection) => {
    
    
    if (connection) resendSidecarCuaConnection();
  });
});
const terminalAccessibilitySupportEnabled = (
  systemEnabled = app.accessibilitySupportEnabled,
) => process.env.SYNAX_E2E_TERMINAL === "1" || systemEnabled;


protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

if (process.platform === "win32")
  app.setAppUserModelId("com.synax.desktop");
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  console.error(
    `[desktop] another ${app.getName()} instance owns this profile: ${app.getPath("userData")}`,
  );
  app.quit();
}

app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

function createWindow(): BrowserWindow {
  terminalFocused = false;
  const state = loadWindowState();

  const win = new BrowserWindow({
    ...state,
    title: "Synax",
    minWidth: 800,
    minHeight: 600,
    icon: isDev
      ? getResourcePath(
          "electron",
          "resources",
          process.platform === "win32" ? "synax-icon.ico" : "synax-icon.png",
        )
      : getResourcePath(
          process.platform === "win32" ? "synax-icon.ico" : "synax-icon.png",
        ),
    
    
    ...(process.platform === "win32" ? { frame: false, thickFrame: true } : {}),
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: DEFAULT_TRAFFIC_LIGHT_POSITION,
        }
      : {}),
    show: false,
    backgroundColor: windowBackgroundColor(windowDarkTheme),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
    },
  });

  keepRunningOnLock.applyTo(win.webContents);

  
  win.webContents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !["about:blank", "about:srcdoc"].includes(event.url)) event.preventDefault();
  });

  win.webContents.on("did-start-loading", () =>
    setRendererNotificationReady(false),
  );
  win.on("closed", () => setRendererNotificationReady(false));
  win.on("focus", () => sessionNotifications.clearBadge());

  
  
  const windowState = () => ({
    maximized: win.isMaximized(),
    fullscreen: win.isFullScreen(),
    zoomFactor: win.webContents.getZoomFactor(),
  });
  const publishWindowState = () => {
    if (!win.isDestroyed()) {
      win.webContents.send("window:state", windowState());
    }
  };
  win.on("maximize", publishWindowState);
  win.on("unmaximize", publishWindowState);
  win.on("restore", publishWindowState);
  win.on("enter-full-screen", publishWindowState);
  win.on("leave-full-screen", publishWindowState);
  win.webContents.on("zoom-changed", publishWindowState);

  win.webContents.on("context-menu", (_event, params) => {
    const template = textContextTemplate(params.isEditable, Boolean(params.selectionText));
    if (template) Menu.buildFromTemplate(template).popup({ window: win, frame: params.frame ?? undefined });
  });

  win.webContents.on("before-input-event", (_event, input) => {
    win.webContents.setIgnoreMenuShortcuts(
      terminalFocused && !isTerminalSystemShortcut(input),
    );
  });
  const showWindow = () => {
    if (!win.isDestroyed() && !win.isVisible()) {
      win.show();
    }
  };

  win.on("ready-to-show", showWindow);
  win.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, validatedURL) => {
      console.error("[electron] renderer failed to load", {
        errorCode,
        errorDescription,
        validatedURL,
      });
      showWindow();
    },
  );
  win.webContents.on("render-process-gone", (_event, details) => {
    console.error("[electron] renderer process gone", details);
    showWindow();
  });

  const fallbackTimer = setTimeout(showWindow, 5000);
  fallbackTimer.unref?.();

  win.on("close", () => {
    const bounds = win.getNormalBounds();
    saveWindowState({ ...bounds, isMaximized: win.isMaximized() });
  });

  if (state.isMaximized) win.maximize();
  return win;
}

let protocolRegistered = false;
let ipcRegistered = false;
function registerIPC(): void {
  if (ipcRegistered) return;
  ipcRegistered = true;
  const trustedNotificationSender = (
    event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent,
  ) =>
    isTrustedNotificationSender(
      event,
      mainWindow,
      isDev,
      process.env.WEB_PORT ?? "5173",
    );
  ipcMain.handle(
    "notifications:show",
    (event, payload) =>
      trustedNotificationSender(event) && sessionNotifications.show(payload),
  );
  ipcMain.on("notifications:enabled", (event, enabled, locale) => {
    if (!trustedNotificationSender(event) || typeof enabled !== "boolean") return;
    sessionNotifications.setEnabled(enabled);
    
    sessionNotificationBridge.configure({ enabled, locale });
  });
  ipcMain.on("notifications:renderer-ready", (event, ready) => {
    if (trustedNotificationSender(event) && typeof ready === "boolean")
      setRendererNotificationReady(ready);
  });
  ipcMain.on("notifications:dismiss", (event, sessionId) => {
    if (trustedNotificationSender(event) && typeof sessionId === "string")
      sessionNotifications.dismiss(sessionId);
  });
  let activeContextMenu: Electron.Menu | null = null;
  ipcMain.handle("context-menu:show", (event, raw: unknown) => {
    if (!trustedNotificationSender(event) || !mainWindow) return false;
    const request = parseContextMenu(raw);
    if (!request) return false;
    activeContextMenu?.closePopup(mainWindow);
    const window = mainWindow;
    let selectedAction: string | null = null;
    const menu = Menu.buildFromTemplate(nativeTemplate(request.entries, (id) => {
      selectedAction = id;
    }));
    activeContextMenu = menu;
    const { width, height } = window.getContentBounds();
    menu.popup({
      window,
      x: Math.min(Math.max(0, Math.round(request.x)), Math.max(0, width - 1)),
      y: Math.min(Math.max(0, Math.round(request.y)), Math.max(0, height - 1)),
      callback: () => {
        if (activeContextMenu === menu) activeContextMenu = null;
        if (window.isDestroyed()) return;
        if (selectedAction) window.webContents.send("context-menu:action", request.requestId, selectedAction);
        window.webContents.send("context-menu:closed", request.requestId);
      },
    });
    return true;
  });
  ipcMain.handle("context-menu:reveal", (event, value: unknown) => {
    if (!trustedNotificationSender(event)) return false;
    const target = resolveRevealTarget(value);
    if (!target) return false;
    shell.showItemInFolder(target);
    return true;
  });
  ipcMain.handle("context-menu:copy-file", async (event, value: unknown) => {
    if (!trustedNotificationSender(event)) return false;
    const target = resolveRevealTarget(value);
    if (!target) return false;
    await copyFileToSystemClipboard(target);
    return true;
  });
  
  
  ipcMain.handle("clipboard:write-image", async (event, bytes: unknown) => {
    if (!trustedNotificationSender(event)) return false;
    const buffer = clipboardImageBuffer(bytes);
    if (!buffer) return false;
    try {
      
      
      const png = new Uint8Array(buffer);
      await clipboard.write([
        new ClipboardItem({ "image/png": new Blob([png], { type: "image/png" }) }),
      ]);
      return true;
    } catch {
      return false;
    }
  });
  ipcMain.handle("dialog:open", (event, options: Electron.OpenDialogOptions) => {
    if (!trustedNotificationSender(event)) throw new Error("Untrusted dialog request");
    const parent = BrowserWindow.fromWebContents(event.sender);
    return parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options);
  });
  ipcMain.handle("dialog:save", (event, options: Electron.SaveDialogOptions) => {
    if (!trustedNotificationSender(event)) throw new Error("Untrusted dialog request");
    const parent = BrowserWindow.fromWebContents(event.sender);
    return parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options);
  });
  ipcMain.handle("app:version", () => app.getVersion());
  
  
  
  ipcMain.handle("app:restart", (event) => {
    if (!trustedNotificationSender(event)) return false;
    setTimeout(() => {
      app.relaunch();
      void app.quit();
    }, 120);
    return true;
  });
  ipcMain.handle("dialog:save-text", async (event, value: unknown) => {
    if (!trustedNotificationSender(event)) throw new Error("Untrusted dialog request");
    const request = normalizeSaveTextRequest(value);
    if (!request) throw new Error("Invalid save request");
    return saveTextFile(request, {
      dialogs: {
        showSaveDialog: (options) => dialog.showSaveDialog(options),
        showSaveDialogWithParent: (parent, options) =>
          dialog.showSaveDialog(parent as BrowserWindow, options),
      },
      writeFile: (filePath, contents) => fs.writeFile(filePath, contents, "utf8"),
      parent: BrowserWindow.fromWebContents(event.sender),
    });
  });
  ipcMain.handle("window:minimize", (event) => {
    if (!trustedNotificationSender(event) || !mainWindow || mainWindow.isDestroyed())
      return false;
    mainWindow.minimize();
    return true;
  });
  ipcMain.handle("window:toggle-maximize", (event) => {
    if (!trustedNotificationSender(event) || !mainWindow || mainWindow.isDestroyed())
      return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return true;
  });
  ipcMain.handle("window:close", (event) => {
    if (!trustedNotificationSender(event) || !mainWindow || mainWindow.isDestroyed())
      return false;
    mainWindow.close();
    return true;
  });
  ipcMain.handle("window:state", (event) => {
    if (!trustedNotificationSender(event) || !mainWindow || mainWindow.isDestroyed())
      return { maximized: false, fullscreen: false, zoomFactor: 1 };
    return {
      maximized: mainWindow.isMaximized(),
      fullscreen: mainWindow.isFullScreen(),
      zoomFactor: mainWindow.webContents.getZoomFactor(),
    };
  });
  ipcMain.handle("window:align-buttons", (event, centerY: unknown) => {
    if (!trustedNotificationSender(event) || !mainWindow) return false;
    return alignMacWindowButtons(mainWindow, centerY);
  });
  ipcMain.handle("app:keep-running-on-lock:set", (event, value: unknown) => {
    if (!trustedNotificationSender(event))
      throw new Error("Untrusted keep-running request");
    const enabled = keepRunningOnLock.setEnabled(value);
    if (mainWindow && !mainWindow.isDestroyed())
      keepRunningOnLock.applyTo(mainWindow.webContents);
    return enabled;
  });
  ipcMain.handle("app:computer-use-status", (event) => {
    if (!trustedNotificationSender(event)) throw new Error("Untrusted Computer Use status request");
    return cuaRuntime.status();
  });
  ipcMain.handle("app:computer-use-permissions", async (event) => {
    if (!trustedNotificationSender(event)) throw new Error("Untrusted Computer Use permissions status request");
    const permissions = await cuaRuntime.permissions();
    const systemVersion = process.platform === 'darwin' ? process.getSystemVersion() : null;
    const macOSMajorVersion = systemVersion ? Number.parseInt(systemVersion.split('.')[0] ?? '', 10) || null : null;
    return { ...permissions, platform: process.platform, macOSMajorVersion };
  });
  ipcMain.handle("app:computer-use-open-permissions", async (event, kind: unknown) => {
    if (!trustedNotificationSender(event) || process.platform !== 'darwin')
      throw new Error('Untrusted Computer Use permissions request');
    if (kind !== 'accessibility' && kind !== 'screen-recording') throw new Error('Invalid permission type');
    const majorVersion = process.getSystemVersion ? Number.parseInt(process.getSystemVersion().split('.')[0] ?? '', 10) : 0;
    const pane = majorVersion >= 26
      ? 'com.apple.settings.PrivacySecurity.extension'
      : 'com.apple.preference.security';
    const setting = kind === 'accessibility' ? 'Privacy_Accessibility' : 'Privacy_ScreenCapture';
    await shell.openExternal(`x-apple.systempreferences:${pane}?${setting}`);
  });
  ipcMain.handle("app:accessibility-support-enabled", () =>
    terminalAccessibilitySupportEnabled(),
  );
  ipcMain.handle("app:api-port", async (event) => {
    if (!trustedNotificationSender(event))
      throw new Error("Untrusted runtime port request.");
    const port =
      process.env.ELECTRON_SKIP_SIDECAR === "1"
        ? Number(process.env.PORT || "3210")
        : await startSidecar();
    return port;
  });
  
  ipcMain.handle("app:api-health", async (event) => {
    if (!trustedNotificationSender(event))
      throw new Error("Untrusted runtime health request.");
    try {
      const port =
        process.env.ELECTRON_SKIP_SIDECAR === "1"
          ? Number(process.env.PORT || "3210")
          : await startSidecar();
      return await probeRuntimeHealth(port);
    } catch (error) {
      recordDesktopDiagnostic("api.health_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  });
  ipcMain.handle("app:runtime-connection", async (event, sessionId, clientId, snapshot) => {
    if (!trustedNotificationSender(event)) throw new Error("Untrusted runtime connection request.");
    return runtimeConnectionBroker.connection({ sessionId, clientId, snapshot });
  });
  ipcMain.handle("app:runtime-token", async (event) => {
    const url = event.senderFrame?.url ?? "";
    const trusted =
      url.startsWith("app://./") ||
      url.startsWith(`http://localhost:${process.env.WEB_PORT ?? "5173"}/`);
    if (!mainWindow || event.sender !== mainWindow.webContents || !trusted)
      throw new Error("Untrusted runtime credential request.");
    
    return runtimeConnectionBroker.token();
  });
  ipcMain.on("terminal:focus", (event, focused) => {
    if (event.sender === mainWindow?.webContents) {
      terminalFocused = focused === true;
      event.sender.setIgnoreMenuShortcuts(terminalFocused);
    }
  });
  ipcMain.on("menu:update-projects", (event, projects) => {
    if (event.sender !== mainWindow?.webContents || !Array.isArray(projects))
      return;
    updateProjectsMenu(
      projects
        .filter(
          (item) =>
            item &&
            typeof item.id === "string" &&
            typeof item.name === "string",
        )
        .slice(0, 250),
    );
  });
  ipcMain.on("menu:update-state", (event, state) => {
    if (
      event.sender !== mainWindow?.webContents ||
      !state ||
      typeof state !== "object"
    )
      return;
    
    windowDarkTheme = state.dark === true;
    const backgroundColor = windowBackgroundColor(windowDarkTheme);
    if (mainWindow?.getBackgroundColor().toLowerCase() !== backgroundColor)
      mainWindow?.setBackgroundColor(backgroundColor);
    updateMenuState({
      projectId: typeof state.projectId === "string" ? state.projectId : null,
      hasSession: state.hasSession === true,
      hasViewer: state.hasViewer === true,
      inWork: state.inWork === true,
      dark: state.dark === true,
      locale: resolveMenuLocale(state.locale),
    });
  });
}

async function bootstrap(): Promise<void> {
  registerIPC();
  
  
  setMenuLocale(app.getLocale?.());
  buildAppMenu();
  
  
  if (!protocolRegistered) {
    protocol.handle("app", async (request) => {
      const url = new URL(request.url);
      const root = path.resolve(getResourcePath("dist"));
      const filePath = path.resolve(
        root,
        decodeURIComponent(url.pathname).replace(/^\/+/, ""),
      );
      if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`))
        return new Response("Forbidden", { status: 403 });
      try {
        if ((await fs.stat(filePath)).isFile())
          return net.fetch(pathToFileURL(filePath).href);
      } catch {
        
      }
      if (!path.extname(filePath) || filePath === root)
        return net.fetch(pathToFileURL(path.join(root, "index.html")).href);
      return new Response("Not found", { status: 404 });
    });
    protocolRegistered = true;
  }

  
  
  mainWindow = createWindow();
  
  mainWindow.webContents.once("did-finish-load", () => {
    setImmediate(() => { void cuaRuntime.start(); });
  });

  if (isDev) {
    const webPort = process.env.WEB_PORT || "5173";
    mainWindow.loadURL(`http://localhost:${webPort}`);
    mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    await mainWindow.loadURL("app://./index.html");
  }
}

if (gotLock)
  app
    .whenReady()
    .then(ensureMainWindow)
    .catch((err) => {
      console.error("[electron] failed to bootstrap", err);
      dialog.showErrorBox(
        "Synax failed to start",
        err instanceof Error ? (err.stack ?? err.message) : String(err),
      );
      app.quit();
    });

app.on(
  "accessibility-support-changed",
  (_event, accessibilitySupportEnabled) => {
    const win = mainWindow;
    if (win && !win.isDestroyed())
      win.webContents.send(
        "app:accessibility-support-changed",
        terminalAccessibilitySupportEnabled(accessibilitySupportEnabled),
      );
  },
);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (gotLock && BrowserWindow.getAllWindows().length === 0) {
    void ensureMainWindow().catch((error) => {
      console.error("[electron] failed to reopen the window", error);
    });
  }
});

let exiting = false;
let cleanupComplete = false;
app.on("before-quit", (event) => {
  if (cleanupComplete) return;
  event.preventDefault();
  if (exiting) return;
  exiting = true;
  sessionNotifications.dispose();
  keepRunningOnLock.dispose();
  void (async () => {
    try {
      await stopSidecarGracefully();
      await cuaRuntime.stop();
    } catch (error) { console.error('[cua] shutdown failed', error); }
    finally {
      cleanupComplete = true;
      app.quit();
    }
  })();
});
