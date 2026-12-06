import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  DEFAULT_ELECTRON_BUILDER_BINARIES_MIRROR,
  configureBuilderBinariesMirror,
  nsisConfiguration,
  stageTraditionalInstallerAlias,
} from "./build-nsis-installer.js";

afterEach(() => vi.unstubAllEnvs());
it("routes electron-builder binaries through gh-proxy by default", () => {
  const env: NodeJS.ProcessEnv = {};
  expect(configureBuilderBinariesMirror(env)).toBe(DEFAULT_ELECTRON_BUILDER_BINARIES_MIRROR);
  expect(env.ELECTRON_BUILDER_BINARIES_MIRROR).toBe(DEFAULT_ELECTRON_BUILDER_BINARIES_MIRROR);
  expect(configureBuilderBinariesMirror({ ELECTRON_BUILDER_BINARIES_MIRROR: "https://mirror.example/" }))
    .toBe("https://mirror.example/");
  const direct: NodeJS.ProcessEnv = { ELECTRON_BUILDER_BINARIES_MIRROR: "direct" };
  expect(configureBuilderBinariesMirror(direct)).toBeUndefined();
  expect(direct.ELECTRON_BUILDER_BINARIES_MIRROR).toBeUndefined();
});

it("preserves user data when uninstalling the NSIS package", () => {
  const config = nsisConfiguration("1.12.0", "x64");
  expect(config.appId).toBe("com.synax.desktop");
  expect(config.artifactName).toBe("Synax-1.12.0-win32-x64-NSIS.exe");
  expect(config.directories?.output).toBe("out/make/nsis");
  expect(config.nsis).toMatchObject({
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    deleteAppDataOnUninstall: false,
    differentialPackage: false,
  });
  expect(config.publish).toBeNull();
});
it("stages the standalone installer under the Setup.exe name", async () => {
  const root = await fs.mkdtemp(`${os.tmpdir()}/synax-nsis-`);
  try {
    const make = `${root}/out/make`;
    const nsis = `${make}/nsis`;
    await fs.mkdir(nsis, { recursive: true });
    const bytes = Buffer.from("traditional installer");
    await fs.writeFile(`${nsis}/Synax-1.12.0-win32-x64-NSIS.exe`, bytes);
    const originalCwd = process.cwd();
    process.chdir(root);
    try {
      const alias = await stageTraditionalInstallerAlias(nsis, "1.12.0", "x64");
      expect(path.basename(alias)).toBe("Synax-1.12.0-win32-x64-Setup.exe");
      expect(await fs.realpath(alias)).toBe(await fs.realpath(`${make}/Synax-1.12.0-win32-x64-Setup.exe`));
      await expect(fs.readFile(alias)).resolves.toEqual(bytes);
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
it("retains the configured Windows publisher for signature verification", () => {
  vi.stubEnv("SYNAX_WINDOWS_PUBLISHER", "Existing Publisher");
  expect(nsisConfiguration("1.12.0", "arm64").win?.signtoolOptions?.publisherName).toBe("Existing Publisher");
});
it("rejects invalid version and unsupported architecture", () => {
  expect(() => nsisConfiguration("../escape", "x64")).toThrow();
  expect(() => nsisConfiguration("1.12.0", "ia32")).toThrow();
});
