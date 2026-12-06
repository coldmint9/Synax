import fs from "node:fs/promises";
import { expect, it } from "vitest";
import {
  makeDesktopScripts,
  npmInvocation,
  resolveMakeDesktopScript,
  runMakeDesktop,
} from "./make-desktop.mjs";

const readScripts = async () => {
  const manifest = JSON.parse(
    await fs.readFile(new URL("../package.json", import.meta.url), "utf8"),
  ) as { scripts: Record<string, string> };
  return manifest.scripts;
};

it("routes each host platform to its own make script", async () => {
  expect(resolveMakeDesktopScript("darwin")).toBe("make:desktop:mac");
  expect(resolveMakeDesktopScript("win32")).toBe("make:desktop:win");
  expect(resolveMakeDesktopScript("linux")).toBe("make:desktop:linux");

  const scripts = await readScripts();
  for (const script of Object.values(makeDesktopScripts)) {
    expect(scripts[script], script).toBeTruthy();
  }
  expect(scripts["make:desktop"]).toBe("node scripts/make-desktop.mjs");
});

it("refuses a host the desktop packaging cannot target", () => {
  expect(() => resolveMakeDesktopScript("aix")).toThrow(/不支持当前平台 aix/);
});

it("keeps Windows-only steps out of the macOS and Linux scripts", async () => {
  const scripts = await readScripts();
  for (const script of ["make:desktop:mac", "make:desktop:linux"]) {
    expect(scripts[script], script).not.toContain("prepare:windows-signing");
    expect(scripts[script], script).not.toContain("build-nsis-installer");
  }
  const windows = scripts["make:desktop:win"]!.split(" && ");
  expect(windows[0]).toBe("npm run prepare:windows-signing");
  expect(windows.at(-1)).toBe("tsx scripts/build-nsis-installer.ts");
});

it("runs the platform script through npm and forwards its exit code", () => {
  const calls: string[][] = [];
  const logged: string[] = [];
  const status = runMakeDesktop({
    platform: "darwin",
    argv: [],
    env: { npm_execpath: "/npm/cli.js" },
    log: (line: string) => logged.push(line),
    spawn: (command: string, args: string[]) => {
      calls.push([command, ...args]);
      return { status: 7 };
    },
  });

  expect(calls).toEqual([[process.execPath, "/npm/cli.js", "run", "make:desktop:mac"]]);
  expect(logged).toEqual(["[make:desktop] darwin → npm run make:desktop:mac"]);
  expect(status).toBe(7);
});

it("falls back to the platform npm wrapper outside npm run", () => {
  expect(npmInvocation("make:desktop:win", { platform: "win32", npmExecPath: undefined })).toEqual({
    command: "npm.cmd",
    args: ["run", "make:desktop:win"],
    shell: true,
  });
  expect(npmInvocation("make:desktop:mac", { platform: "darwin", npmExecPath: "" })).toEqual({
    command: "npm",
    args: ["run", "make:desktop:mac"],
    shell: false,
  });
});

it("rejects arguments instead of silently dropping them", () => {
  expect(() =>
    runMakeDesktop({
      platform: "darwin",
      argv: ["--arch=arm64"],
      log: () => {},
      spawn: () => ({ status: 0 }),
    }),
  ).toThrow(/无需参数/);
});
