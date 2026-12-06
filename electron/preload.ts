const { contextBridge, ipcRenderer } =
  require("electron") as typeof import("electron");

type NativeWindowState = { maximized: boolean; fullscreen: boolean; zoomFactor: number };
type NotificationTarget = import("../packages/contracts/session-notifications.js").SessionNotificationTarget;

function subscribeValue<T>(channel: string, callback: (value: T) => void) {
  const listener = (_event: Electron.IpcRendererEvent, value: T) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

if (process.isMainFrame)
  contextBridge.exposeInMainWorld("electronAPI", {
    platform: process.platform,
    minimizeWindow: () => ipcRenderer.invoke("window:minimize"),
    toggleMaximizeWindow: () => ipcRenderer.invoke("window:toggle-maximize"),
    closeWindow: () => ipcRenderer.invoke("window:close"),
    getWindowState: () => ipcRenderer.invoke("window:state"),
    alignWindowButtons: (centerY: number) => ipcRenderer.invoke("window:align-buttons", centerY),
    onWindowStateChanged: (callback: (state: NativeWindowState) => void) =>
      subscribeValue("window:state", callback),
    setKeepRunningOnLock: (enabled: unknown) =>
      ipcRenderer.invoke("app:keep-running-on-lock:set", enabled),
    showContextMenu: (request: unknown) => ipcRenderer.invoke("context-menu:show", request),
    onContextMenuAction: (callback: (requestId: string, actionId: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, requestId: string, actionId: string) => callback(requestId, actionId);
      ipcRenderer.on("context-menu:action", listener);
      return () => ipcRenderer.removeListener("context-menu:action", listener);
    },
    onContextMenuClosed: (callback: (requestId: string) => void) =>
      subscribeValue("context-menu:closed", callback),
    revealWorkspaceFile: (workspacePath: string, relativePath: string) =>
      ipcRenderer.invoke("context-menu:reveal", { workspacePath, relativePath }),
    copyWorkspaceFile: (workspacePath: string, relativePath: string) =>
      ipcRenderer.invoke("context-menu:copy-file", { workspacePath, relativePath }),
    copyImageToClipboard: (bytes: ArrayBuffer) =>
      ipcRenderer.invoke("clipboard:write-image", bytes),
    showDesktopNotification: (payload: import("../packages/contracts/session-notifications.js").SessionNotificationPayload) => ipcRenderer.invoke("notifications:show", payload),
    setDesktopNotificationsEnabled: (enabled: boolean, locale?: "zh" | "en") =>
      ipcRenderer.send(
        "notifications:enabled",
        enabled,
        locale === "zh" || locale === "en" ? locale : undefined,
      ),
    dismissDesktopNotification: (sessionId: string) =>
      ipcRenderer.send("notifications:dismiss", sessionId),
    onDesktopNotificationOpen: (callback: (target: NotificationTarget) => void) => {
      const unsubscribe = subscribeValue("notifications:open-session", callback);
      ipcRenderer.send("notifications:renderer-ready", true);
      return () => {
        unsubscribe();
        ipcRenderer.send("notifications:renderer-ready", false);
      };
    },
    setTerminalFocus: (focused: boolean) =>
      ipcRenderer.send("terminal:focus", focused),
    showOpenDialog: (options: Electron.OpenDialogOptions) =>
      ipcRenderer.invoke("dialog:open", options),
    showSaveDialog: (options: Electron.SaveDialogOptions) =>
      ipcRenderer.invoke("dialog:save", options),
    
    saveTextFile: (request: import("./lib/save-text-file.js").SaveTextFileRequest) => ipcRenderer.invoke("dialog:save-text", request),
    getAppVersion: () => ipcRenderer.invoke("app:version"),
    
    restartApp: () => ipcRenderer.invoke("app:restart"),
    getComputerUseStatus: () => ipcRenderer.invoke("app:computer-use-status"),
    getComputerUsePermissions: () => ipcRenderer.invoke("app:computer-use-permissions"),
    openComputerUsePermissions: (kind: 'accessibility' | 'screen-recording') =>
      ipcRenderer.invoke("app:computer-use-open-permissions", kind),
    getAccessibilitySupportEnabled: () =>
      ipcRenderer.invoke("app:accessibility-support-enabled"),
    onAccessibilitySupportChanged: (callback: (enabled: boolean) => void) =>
      subscribeValue("app:accessibility-support-changed", callback),
    getApiPort: () => ipcRenderer.invoke("app:api-port"),
    checkApiHealth: () => ipcRenderer.invoke("app:api-health") as Promise<boolean>,
    getRuntimeToken: () => ipcRenderer.invoke("app:runtime-token"),
    getRuntimeConnection: (sessionId: string, clientId: string, snapshot: boolean) =>
      ipcRenderer.invoke("app:runtime-connection", sessionId, clientId, snapshot),
    onDeepLink: (callback: (url: string) => void) => {
      ipcRenderer.on("deep-link", (_event, url) => callback(url));
    },
    onMenuNavigate: (callback: (path: string) => void) =>
      subscribeValue("menu:navigate", callback),
    onMenuAction: (callback: (action: string) => void) =>
      subscribeValue("menu:action", callback),
    updateMenuState: (state: import("./menu.js").DesktopMenuState) => ipcRenderer.send("menu:update-state", state),
    updateProjects: (projects: { id: string; name: string }[]) => {
      ipcRenderer.send("menu:update-projects", projects);
    },
  });
