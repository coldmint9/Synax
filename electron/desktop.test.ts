import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transpileModule } from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  app: {
    name: "Synax",
    isPackaged: false,
    getAppPath: vi.fn(() => process.cwd()),
    getPath: vi.fn(() => "/test-home"),
    getVersion: vi.fn(() => "0.1.2"),
    quit: vi.fn(),
  },
  Menu: {
    buildFromTemplate: vi.fn((template: unknown) => template),
    setApplicationMenu: vi.fn(),
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
    getFocusedWindow: vi.fn(() => null),
  },
  utilityProcess: { fork: vi.fn() },
  shell: { openExternal: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false },
}));
const spawn = vi.hoisted(() => vi.fn());
const stageRuntimeSidecar = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../scripts/stage-runtime-sidecar.js", () => ({ stageRuntimeSidecar }));
const stageCuaDriver = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../scripts/stage-cua-driver.js", () => ({ stageCuaDriver }));
const stagePythonRuntime = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../scripts/stage-python-runtime.js", () => ({ stagePythonRuntime }));
const validateCuaArtifact = vi.hoisted(() => vi.fn());
vi.mock("../scripts/validate-cua-artifact.js", () => ({ validateCuaArtifact }));
vi.mock("electron", () => electron);
vi.mock("node:child_process", () => ({
  spawn,
  execFile: vi.fn((_file, _args, _options, callback) =>
    callback(null, "\0/usr/bin:/bin\0", ""),
  ),
}));

import {
  buildAppMenu,
  setMenuLocale,
  updateMenuState,
} from "./menu.js";
import { buildAboutHtml } from "./about-window.js";
import {
  startSidecar,
  stopSidecar,
  getSidecarPort,
  onSidecarMessage,
  onSidecarReady,
  sendSidecarMessage,
} from "./lib/node-sidecar.js";
import { spawnProcess, waitForExit } from "../scripts/_shared.js";
import forgeConfig from "../forge.config.js";

it('makes only DMG installers on macOS while preserving Windows and Linux ZIPs', () => {
  const makers = forgeConfig.makers as Array<{ name: string; platforms: string[] }>;
  expect(makers.filter(maker => maker.platforms.includes('darwin')).map(maker => maker.name))
    .toEqual(['@electron-forge/maker-dmg']);
  expect(makers.find(maker => maker.name === '@electron-forge/maker-zip')?.platforms)
    .toEqual(['linux', 'win32']);
});

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const execPath = Object.getOwnPropertyDescriptor(process, "execPath")!;
const argv = process.argv;
const resourcesPath = Object.getOwnPropertyDescriptor(process, "resourcesPath");
const child = () =>
  Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
    send: vi.fn(),
  });

beforeEach(() => {
  vi.clearAllMocks();
  const readyChild = () => {
    const proc = child();
    queueMicrotask(() => proc.stdout.write("SYNAX_DESKTOP_READY:49152\n"));
    return proc;
  };
  spawn.mockImplementation(readyChild);
  electron.utilityProcess.fork.mockImplementation(readyChild);
  electron.app.isPackaged = false;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
});
afterEach(() => {
  stopSidecar();
  Object.defineProperty(process, "platform", platform);
  Object.defineProperty(process, "execPath", execPath);
  if (resourcesPath)
    Object.defineProperty(process, "resourcesPath", resourcesPath);
  else Reflect.deleteProperty(process, "resourcesPath");
  process.argv = argv;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("sidecar recovery", () => {
  afterEach(() => vi.useRealTimers());
  it("recovers an unexpected exit on the same port and cancels recovery on quit", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const old = child();
      spawn.mockImplementationOnce(() => { queueMicrotask(() => old.stdout.write("SYNAX_DESKTOP_READY:49152\n")); return old; });
      await startSidecar();
      old.emit("exit", 1);
      expect(getSidecarPort()).toBe(0);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(spawn).toHaveBeenCalledTimes(2);
      expect(spawn.mock.calls[1][2].env.PORT).toBe("49152");
      expect(getSidecarPort()).toBe(49152);
      const replacement = spawn.mock.results[1].value;
      replacement.emit("exit", 1);
      stopSidecar();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(spawn).toHaveBeenCalledTimes(2);
    } finally { log.mockRestore(); }
  });
  it("bounds repeated crashes instead of creating an endless process storm", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await startSidecar();
      for (const delay of [1_000, 2_000, 4_000]) {
        spawn.mock.results.at(-1)!.value.emit("exit", 1);
        await vi.advanceTimersByTimeAsync(delay);
      }
      spawn.mock.results.at(-1)!.value.emit("exit", 1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(spawn).toHaveBeenCalledTimes(4);
      expect(getSidecarPort()).toBe(0);
    } finally { log.mockRestore(); }
  });
});

describe("native dialog options", () => {
  function registerDialogs(parent: unknown, trusted = true) {
    const handlers = new Map<string, (event: unknown, options: unknown) => unknown>();
    const dialog = {
      showOpenDialog: vi.fn().mockResolvedValue({ canceled: false, filePaths: ["/workspace"] }),
      showSaveDialog: vi.fn().mockResolvedValue({ canceled: false, filePath: "/export.txt" }),
    };
    const source = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
    const start = source.indexOf('  ipcMain.handle("dialog:open",');
    const end = source.indexOf('  ipcMain.handle("app:version",', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    runInNewContext(transpileModule(source.slice(start, end), {}).outputText, {
      ipcMain: { handle: (channel: string, handler: (event: unknown, options: unknown) => unknown) => handlers.set(channel, handler) },
      trustedNotificationSender: () => trusted,
      BrowserWindow: { fromWebContents: () => parent },
      dialog,
    });
    return { handlers, dialog };
  }

  it.each([true, false])("preserves directory selection options with parent=%s", async (hasParent) => {
    const parent = hasParent ? { id: 1 } : null;
    const { handlers, dialog } = registerDialogs(parent);
    const options = { properties: ["openDirectory"] };
    const result = await handlers.get("dialog:open")!({ sender: {} }, options);
    expect(dialog.showOpenDialog).toHaveBeenCalledExactlyOnceWith(...(parent ? [parent, options] : [options]));
    expect(result).toEqual({ canceled: false, filePaths: ["/workspace"] });
  });

  it.each([true, false])("preserves save options with parent=%s", async (hasParent) => {
    const parent = hasParent ? { id: 1 } : null;
    const { handlers, dialog } = registerDialogs(parent);
    const options = { defaultPath: "/export.txt", filters: [{ name: "Text", extensions: ["txt"] }] };
    await handlers.get("dialog:save")!({ sender: {} }, options);
    expect(dialog.showSaveDialog).toHaveBeenCalledExactlyOnceWith(...(parent ? [parent, options] : [options]));
  });

  it("rejects untrusted requests before opening a native dialog", () => {
    const { handlers, dialog } = registerDialogs({ id: 1 }, false);
    for (const channel of ["dialog:open", "dialog:save"]) {
      expect(() => handlers.get(channel)!({ sender: {} }, {})).toThrow("Untrusted dialog request");
    }
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
    expect(dialog.showSaveDialog).not.toHaveBeenCalled();
  });
});

function onPlatform(value: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { value });
}

function menuRoles(items: any[]): string[] {
  return items
    .flatMap((item) => [item.role, ...menuRoles(item.submenu ?? [])])
    .filter(Boolean);
}

function flattenMenuLabels(items: any[]): string[] {
  return items.flatMap((item) => [
    item.label,
    ...flattenMenuLabels(item.submenu ?? []),
  ]);
}

describe("desktop platform contract", () => {
  it("brands about and packaging as Synax while preserving upstream attribution", () => {
    const html = buildAboutHtml();
    expect(html).toContain("Synax");
    expect(html).toContain("Licensed from coldmint9's Synax open-source project");
    expect(html).toContain("Synax contributors");
    expect(html).toContain("https://github.com/coldmint9/Synax");
    expect(forgeConfig.packagerConfig?.appBundleId).toBe("com.synax.desktop");
    expect(forgeConfig.packagerConfig?.executableName).toBe("Synax");
    expect(forgeConfig.packagerConfig?.prune).toBe(false);
    expect(forgeConfig.rebuildConfig.types).toEqual([]);
  });
  it.each(["darwin", "win32"] as const)("uses native menus on %s", (target) => {
    onPlatform(target);
    buildAppMenu();
    const items = electron.Menu.buildFromTemplate.mock.lastCall![0] as any[];
    expect(items[0].label).toBe(target === "darwin" ? "Synax" : "文件");
    const roles = menuRoles(items);
    const labels = flattenMenuLabels(items);
    expect(labels).toContain("关于 Synax");
    const help = items.find((item) => item.label === "帮助");
    help.submenu.find((item: any) => item.label === "文档").click();
    expect(electron.shell.openExternal).toHaveBeenCalledWith("https://github.com/coldmint9/Synax");
    expect(roles).toContain("quit");
    for (const role of ["services", "hide", "hideOthers", "unhide", "front"]) {
      expect(roles.includes(role)).toBe(target === "darwin");
    }
    const views = items.find((item) => item.label === "视图").submenu;
    expect(views.map((item: any) => item.label)).not.toContain("Work");
    expect(views.filter((item: any) => item.id?.startsWith("view:")).map((item: any) => item.id)).toEqual(["view:conversation"]);
    expect(views.map((item: any) => item.label)).not.toContain("Coordinates");
  });

  it("runs the development sidecar without npx or a platform-specific shell", async () => {
    await startSidecar();
    expect(spawn).toHaveBeenCalledWith(
      process.execPath,
      expect.arrayContaining([
        expect.stringMatching(/tsx.*cli\.mjs$/),
        expect.stringMatching(/server\.ts$/),
      ]),
      expect.objectContaining({
        env: expect.objectContaining({
          ELECTRON_RUN_AS_NODE: "1",
          PORT: "0",
          SYNAX_DESKTOP_SIDECAR: "1",
        }),
      }),
    );
    stopSidecar();
    expect(spawn.mock.results[0].value.kill).toHaveBeenCalledOnce();
  });

  it("uses Electron utilityProcess for the installed backend", async () => {
    electron.app.isPackaged = true;
    Object.defineProperty(process, "resourcesPath", {
      value: "/test resources",
      configurable: true,
    });
    await startSidecar();
    expect(spawn).not.toHaveBeenCalled();
    expect(electron.utilityProcess.fork).toHaveBeenCalledWith(
      expect.stringContaining("server.cjs"),
      [],
      expect.objectContaining({ cwd: "/test resources" }),
    );
  });

  it.each([false, true])(
    "keeps draining sidecar logs after readiness with isPackaged=%s",
    async (isPackaged) => {
      electron.app.isPackaged = isPackaged;
      Object.defineProperty(process, "resourcesPath", {
        value: "/test resources",
        configurable: true,
      });
      const proc = child();
      const launch = () => {
        queueMicrotask(() => proc.stdout.write("SYNAX_DESKTOP_READY:54321\n"));
        return proc;
      };
      const launcher = isPackaged ? electron.utilityProcess.fork : spawn;
      launcher.mockImplementationOnce(launch);
      const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      try {
        expect(await startSidecar()).toBe(54321);
        
        const logChunk = Buffer.from(`${"x".repeat(8191)}\n`);
        stdout.mockClear();
        for (let i = 0; i < 128; i++) proc.stdout.write(logChunk);
        proc.stderr.write("backend diagnostic\n");
        await new Promise<void>((resolve) => setImmediate(resolve));

        expect(proc.stdout.isPaused()).toBe(false);
        expect(proc.stdout.readableLength).toBe(0);
        expect(proc.stdout.writableLength).toBe(0);
        expect(stdout).toHaveBeenCalledTimes(128);
        expect(stdout).toHaveBeenLastCalledWith(logChunk);
        expect(stderr).toHaveBeenCalledWith(Buffer.from("backend diagnostic\n"));
        expect(proc.stdout.listenerCount("data")).toBe(1);
        expect(await startSidecar()).toBe(54321);
        expect(proc.stdout.listenerCount("data")).toBe(1);
      } finally {
        stdout.mockRestore();
        stderr.mockRestore();
        proc.stdout.destroy();
        proc.stderr.destroy();
      }
    },
  );

  it("shares concurrent startup and waits for the bound port, including split output", async () => {
    const proc = child();
    spawn.mockImplementationOnce(() => {
      queueMicrotask(() => {
        proc.stdout.write(
          "ordinary log\nSYNAX_DESKTOP_READY:0\nSYNAX_DESKTOP_READY:99999\n",
        );
        proc.stdout.write("SYNAX_DESKTOP_");
        proc.stdout.write("READY:54321\n");
      });
      return proc;
    });
    const first = startSidecar();
    expect(startSidecar()).toBe(first);
    expect(await first).toBe(54321);
    expect(getSidecarPort()).toBe(54321);
    expect(spawn).toHaveBeenCalledOnce();
    proc.emit("exit", 0);
    expect(getSidecarPort()).toBe(0);
  });

  it("can retry after the backend exits before announcing its port", async () => {
    spawn.mockImplementationOnce(() => {
      const proc = child();
      queueMicrotask(() => proc.emit("exit", 1));
      return proc;
    });
    await expect(startSidecar()).rejects.toThrow("exited with code 1");
    expect(await startSidecar()).toBe(49152);
  });

  it("forwards optional runtime channels and re-announces readiness after a restart", async () => {
    const proc = child();
    spawn.mockImplementationOnce(() => {
      queueMicrotask(() => proc.stdout.write("SYNAX_DESKTOP_READY:49152\n"));
      return proc;
    });
    const received: unknown[] = [];
    const ready = vi.fn();
    const offMessage = onSidecarMessage((message) => received.push(message));
    const offReady = onSidecarReady(ready);
    try {
      expect(await startSidecar()).toBe(49152);
      
      expect(ready).toHaveBeenCalledOnce();
      const notice = {
        type: "synax:session-notification",
        payload: { id: "s1:completed:t1" },
      };
      proc.emit("message", notice);
      expect(received).toEqual([notice]);
      expect(
        sendSidecarMessage({ type: "synax:session-notifications", desktop: true }),
      ).toBe(true);
      expect(proc.send).toHaveBeenCalledWith({
        type: "synax:session-notifications",
        desktop: true,
      });
    } finally {
      offMessage();
      offReady();
    }
  });

  it("times out a backend that never announces readiness and permits retry", async () => {
    vi.useFakeTimers();
    const proc = child();
    spawn.mockImplementationOnce(() => proc);
    try {
      const starting = startSidecar();
      const rejected = expect(starting).rejects.toThrow("startup timed out");
      await vi.advanceTimersByTimeAsync(120_000);
      await rejected;
      expect(proc.kill).toHaveBeenCalledOnce();
      expect(getSidecarPort()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
    expect(await startSidecar()).toBe(49152);
  });

  it("allows existing-data recovery to finish after the former 30-second deadline", async () => {
    vi.useFakeTimers();
    const proc = child();
    spawn.mockImplementationOnce(() => proc);
    try {
      const starting = startSidecar();
      await vi.advanceTimersByTimeAsync(45_000);
      expect(proc.kill).not.toHaveBeenCalled();
      expect(getSidecarPort()).toBe(0);
      proc.stdout.write("SYNAX_DESKTOP_READY:49152\n");
      expect(await starting).toBe(49152);
    } finally { vi.useRealTimers(); }
  });

  it("rejects a broken sidecar immediately and cleans it up", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    const failed = child();
    spawn.mockImplementationOnce(() => {
      queueMicrotask(() => failed.emit("error", new Error("spawn failed")));
      return failed;
    });
    await expect(startSidecar()).rejects.toThrow("spawn failed");
    expect(failed.kill).toHaveBeenCalledOnce();
  });

  it("launches Windows npm wrappers through the platform-aware helper and reports errors", async () => {
    onPlatform("win32");
    const proc = spawnProcess(
      ["npx", "electronmon", "."],
      "C:\\Project Files\\Synax",
    );
    expect(spawn).toHaveBeenCalledWith(
      "npx",
      ["electronmon", "."],
      expect.objectContaining({ shell: true, cwd: "C:\\Project Files\\Synax" }),
    );
    const done = waitForExit(proc);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    proc.emit("error", new Error("not installed"));
    expect(await done).toBe(1);
    log.mockRestore();
  });

  it("does not expose host IPC in any preview subframe", () => {
    const exposeInMainWorld = vi.fn();
    const source = readFileSync(
      new URL("./preload.ts", import.meta.url),
      "utf8",
    );
    runInNewContext(transpileModule(source, {}).outputText, {
      process: { platform: "darwin", isMainFrame: false },
      require: () => ({
        ipcRenderer: new EventEmitter(),
        contextBridge: { exposeInMainWorld },
      }),
    });
    expect(exposeInMainWorld).not.toHaveBeenCalled();
  });

  it("forwards the screen-lock switch to the shell over one channel", async () => {
    const ipc = Object.assign(new EventEmitter(), {
      send: vi.fn(),
      invoke: vi.fn(async () => true),
    });
    let api: any;
    const source = readFileSync(
      new URL("./preload.ts", import.meta.url),
      "utf8",
    );
    runInNewContext(transpileModule(source, {}).outputText, {
      process: { platform: "darwin", isMainFrame: true },
      require: () => ({
        ipcRenderer: ipc,
        contextBridge: {
          exposeInMainWorld: (_name: string, value: unknown) => {
            api = value;
          },
        },
      }),
    });
    await api.setKeepRunningOnLock(true);
    expect(ipc.invoke).toHaveBeenCalledWith("app:keep-running-on-lock:set", true);
  });

  it("unsubscribes native menu callbacks instead of accumulating them on navigation", () => {
    const ipc = new EventEmitter();
    let api: any;
    const source = readFileSync(
      new URL("./preload.ts", import.meta.url),
      "utf8",
    );
    runInNewContext(transpileModule(source, {}).outputText, {
      process: { platform: "win32", isMainFrame: true },
      require: () => ({
        ipcRenderer: ipc,
        contextBridge: {
          exposeInMainWorld: (_name: string, value: unknown) => {
            api = value;
          },
        },
      }),
    });
    expect(api.platform).toBe("win32");
    expect(api).not.toHaveProperty("appearance");
    for (const [method, event] of [
      ["onMenuNavigate", "menu:navigate"],
      ["onMenuAction", "menu:action"],
    ]) {
      const listener = vi.fn();
      const off = api[method](listener);
      ipc.emit(event, {}, "value");
      expect(listener).toHaveBeenCalledWith("value");
      off();
      ipc.emit(event, {}, "value");
      expect(listener).toHaveBeenCalledOnce();
      expect(ipc.listenerCount(event)).toBe(0);
    }
  });

  it("exposes bounded notification IPC and subscribes before announcing renderer readiness", async () => {
    const ipc = Object.assign(new EventEmitter(), {
      send: vi.fn(),
      invoke: vi.fn(async () => true),
    });
    let api: any;
    runInNewContext(
      transpileModule(
        readFileSync(new URL("./preload.ts", import.meta.url), "utf8"),
        {},
      ).outputText,
      {
        process: { platform: "darwin", isMainFrame: true },
        require: () => ({
          ipcRenderer: ipc,
          contextBridge: {
            exposeInMainWorld: (_name: string, value: unknown) => {
              api = value;
            },
          },
        }),
      },
    );
    const target = { projectId: "p", sessionId: "s", kind: "input" };
    const callback = vi.fn();
    ipc.send.mockImplementation((channel, ready) => {
      if (channel === "notifications:renderer-ready" && ready)
        ipc.emit("notifications:open-session", {}, target);
    });
    const off = api.onDesktopNotificationOpen(callback);
    expect(callback).toHaveBeenCalledExactlyOnceWith(target);
    api.setDesktopNotificationsEnabled(false);
    api.dismissDesktopNotification("s");
    await api.showDesktopNotification({
      ...target,
      id: "e",
      title: "Title",
      body: "Question",
    });
    expect(ipc.send).toHaveBeenCalledWith(
      "notifications:enabled",
      false,
      undefined,
    );
    expect(ipc.send).toHaveBeenCalledWith("notifications:dismiss", "s");
    expect(ipc.invoke).toHaveBeenCalledWith(
      "notifications:show",
      expect.objectContaining(target),
    );
    off();
    expect(ipc.listenerCount("notifications:open-session")).toBe(0);
    expect(ipc.send).toHaveBeenLastCalledWith(
      "notifications:renderer-ready",
      false,
    );
  });

  it.each([
    ["win32", /cua-driver[/\\]cua-driver\.exe$/],
    ["darwin", /cua-driver[/\\]cua-driver$/],
    ["linux", /cua-driver[/\\]cua-driver$/],
  ] as const)("validates %s driver paths and rejects mismatched native modules", async (hostPlatform, driverPath) => {
    Object.defineProperty(process, "platform", { value: hostPlatform });
    const prePackage = forgeConfig.hooks!.prePackage as (
      ...args: any[]
    ) => Promise<void>;
    await expect(
      prePackage({}, process.platform, process.arch),
    ).resolves.toBeUndefined();
    expect(stageRuntimeSidecar).toHaveBeenCalledExactlyOnceWith(process.platform, process.arch);
    expect(stagePythonRuntime).toHaveBeenCalledExactlyOnceWith(process.platform, process.arch);
    expect(stageCuaDriver).toHaveBeenCalledExactlyOnceWith(
      process.platform,
      process.arch,
    );
    expect(validateCuaArtifact).toHaveBeenCalledExactlyOnceWith({
      helperRoot: expect.stringMatching(/synax-computer-use-dist$/),
      driverPath: expect.stringMatching(driverPath),
      platform: process.platform,
      arch: process.arch,
    });
    const other = process.platform === "win32" ? "darwin" : "win32";
    await expect(prePackage({}, other, process.arch)).rejects.toThrow(
      "Native dependencies",
    );
    await expect(
      prePackage(
        {},
        process.platform,
        process.arch === "arm64" ? "x64" : "arm64",
      ),
    ).rejects.toThrow("Native dependencies");
    expect(validateCuaArtifact).toHaveBeenCalledTimes(1);
  });

  it("allows stable macOS packages without a signing identity", async () => {
    vi.stubEnv("SYNAX_MAC_SIGN_IDENTITY", undefined);
    Object.defineProperty(process, "platform", { value: "darwin" });
    const prePackage = forgeConfig.hooks!.prePackage as (
      ...args: any[]
    ) => Promise<void>;
    await expect(prePackage({}, "darwin", process.arch)).resolves.toBeUndefined();
    expect(stageRuntimeSidecar).toHaveBeenCalledExactlyOnceWith(process.platform, process.arch);
    expect(stageCuaDriver).toHaveBeenCalledExactlyOnceWith("darwin", process.arch);
    expect(validateCuaArtifact).toHaveBeenCalledExactlyOnceWith({
      helperRoot: expect.stringMatching(/synax-computer-use-dist$/),
      driverPath: expect.stringMatching(/cua-driver[/\\]cua-driver$/),
      platform: "darwin",
      arch: process.arch,
    });
  });

  it.each([undefined, "Developer ID Application: Synax (TESTTEAM)"])(
    "uses ad-hoc signing unless a macOS identity is provided: %s",
    async (identity) => {
      vi.stubEnv("SYNAX_MAC_SIGN_IDENTITY", identity);
      vi.resetModules();
      const { default: config } = await import("../forge.config.js");
      expect(config.packagerConfig?.osxSign).toEqual(
        identity ? { identity } : {
          identity: "-", identityValidation: false,
          preAutoEntitlements: false, gatekeeperAssess: false,
          optionsForFile: expect.any(Function),
        },
      );
      if (!identity) {
        const signing = config.packagerConfig!.osxSign as {
          optionsForFile: (filePath?: string) => {
            hardenedRuntime: boolean;
            signatureFlags: string;
            requirements?: string;
          };
        };
        expect(signing.optionsForFile()).toEqual({ hardenedRuntime: false, signatureFlags: "0" });
        
        
        expect(
          signing.optionsForFile("/build/out/Synax-darwin-arm64/Synax.app"),
        ).toEqual({
          hardenedRuntime: false,
          signatureFlags: "0",
          requirements: '=designated => identifier "com.synax.desktop"',
        });
        
        
        expect(
          signing.optionsForFile(
            "/build/out/Synax-darwin-arm64/Synax.app/Contents/Frameworks/Synax Helper.app",
          ),
        ).toEqual({ hardenedRuntime: false, signatureFlags: "0" });
      }
    },
  );
});

it("keeps desktop commands contextual and uses the import dialog instead of a fake project route", () => {
  updateMenuState({
    projectId: null,
    hasSession: false,
    hasViewer: false,
    inWork: false,
    dark: false,
    locale: "zh",
  });
  const get = (id: string): any => {
    const flatten = (items: any[]): any[] =>
      items.flatMap((item) => [item, ...flatten(item.submenu ?? [])]);
    return flatten(
      electron.Menu.buildFromTemplate.mock.lastCall![0] as any[],
    ).find((item) => item.id === id);
  };
  expect(get("session:new").enabled).toBe(false);
  expect(get("terminal:new").enabled).toBe(false);
  expect(get("terminal:toggle").enabled).toBe(false);
  expect(get("view:conversation").enabled).toBe(false);
  expect(get("project:import").accelerator).toBe("CmdOrCtrl+O");
  updateMenuState({
    projectId: "p",
    hasSession: true,
    hasViewer: true,
    inWork: true,
    dark: true,
    locale: "zh",
  });
  expect(get("session:new").enabled).toBe(true);
  expect(get("terminal:new").enabled).toBe(true);
  expect(get("terminal:toggle").enabled).toBe(true);
  expect(get("view:conversation").enabled).toBe(true);
  expect(get("workspace:refresh").enabled).toBe(true);
  expect(get("theme:toggle").checked).toBe(true);
});

describe("desktop menu layout", () => {
  const template = () =>
    electron.Menu.buildFromTemplate.mock.lastCall![0] as any[];
  const topLevel = (label: string) =>
    template().find((item) => item.label === label);

  it.each(["darwin", "win32"] as const)(
    "exposes the close command exactly once on %s",
    (target) => {
      onPlatform(target);
      buildAppMenu();
      const labels = flattenMenuLabels(template()).filter(Boolean);
      expect(labels.filter((label) => label === "关闭窗口")).toHaveLength(1);
    },
  );

  it.each(["darwin", "win32"] as const)(
    "binds Cmd+W to the active tab and only closes the window on Cmd+Shift+W on %s",
    (target) => {
      onPlatform(target);
      buildAppMenu();
      const all = (items: any[]): any[] =>
        items.flatMap((item) => [item, ...all(item.submenu ?? [])]);
      const items = all(template());
      expect(items.find((item) => item.id === "tab:close")).toMatchObject({
        label: "关闭页签",
        accelerator: "CmdOrCtrl+W",
        enabled: true,
      });
      const closeWindow = items.filter((item) => item.role === "close");
      expect(closeWindow).toHaveLength(1);
      expect(closeWindow[0].accelerator).toBe("CmdOrCtrl+Shift+W");
    },
  );

  it("keeps inspection tools out of packaged builds", () => {
    onPlatform("darwin");
    electron.app.isPackaged = true;
    buildAppMenu();
    expect(menuRoles(template())).not.toContain("toggleDevTools");
    electron.app.isPackaged = false;
    buildAppMenu();
    expect(menuRoles(template())).toContain("toggleDevTools");
  });

  it("adds session search and app zoom shortcuts", () => {
    onPlatform("darwin");
    buildAppMenu();
    const edit = topLevel("编辑");
    expect(
      edit.submenu.find((item: any) => item.id === "search:sessions"),
    ).toMatchObject({
      label: "查找会话…",
      accelerator: "CmdOrCtrl+F",
      enabled: true,
    });
    const view = topLevel("视图");
    expect(menuRoles(view.submenu)).toEqual(
      expect.arrayContaining(["zoomIn", "zoomOut", "resetZoom"]),
    );
    expect(
      view.submenu
        .filter((item: any) => ["zoomIn", "zoomOut", "resetZoom"].includes(item.role))
        .map((item: any) => item.accelerator),
    ).toEqual(["CmdOrCtrl+=", "CmdOrCtrl+-", "CmdOrCtrl+0"]);
  });

  it.each(["darwin", "win32"] as const)(
    "exposes the full-screen command exactly once on %s",
    (target) => {
      onPlatform(target);
      buildAppMenu();
      const view = topLevel("视图").submenu;
      const fullScreen = view.filter(
        (item: any) => item.role === "togglefullscreen",
      );
      
      
      expect(fullScreen).toHaveLength(target === "darwin" ? 0 : 1);
      expect(
        view.some(
          (item: any, index: number) =>
            index > 0 &&
            item.type === "separator" &&
            view[index - 1].type === "separator",
        ),
      ).toBe(false);
    },
  );
});

describe("desktop menu language", () => {
  const template = () =>
    electron.Menu.buildFromTemplate.mock.lastCall![0] as any[];
  const labels = () =>
    flattenMenuLabels(template()).filter(
      (label): label is string => typeof label === "string",
    );
  const state = (locale: "zh" | "en") => ({
    projectId: "p",
    hasSession: true,
    hasViewer: true,
    inWork: true,
    dark: false,
    locale,
  });

  afterEach(() => updateMenuState(state("zh")));

  it("renders the whole menu in English for an English preference", () => {
    onPlatform("darwin");
    updateMenuState(state("en"));
    expect(labels()).toEqual(
      expect.arrayContaining([
        "About Synax",
        "File",
        "New Task",
        "Close Tab",
        "Close Window",
        "Find Sessions…",
        "View",
        "Window",
        "Help",
        "Quit Synax",
      ]),
    );
    expect(labels().some((label) => /[\u4e00-\u9fff]/.test(label))).toBe(false);
  });

  it("follows the OS language until the renderer reports its preference", () => {
    onPlatform("darwin");
    updateMenuState(state("zh"));
    setMenuLocale("en-US");
    expect(labels()).toContain("File");
    setMenuLocale("zh-CN");
    expect(labels()).toContain("文件");
  });
});
