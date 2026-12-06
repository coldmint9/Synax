import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, Platform, Arch, type Configuration } from "electron-builder";
import { ensureWindowsSigning, installerIncludePath, prepareWindowsSigning } from "./prepare-windows-signing.js";

export const DEFAULT_ELECTRON_BUILDER_BINARIES_MIRROR =
  "https://gh-proxy.com/https://github.com/electron-userland/electron-builder-binaries/releases/download/";

export function configureBuilderBinariesMirror(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const configured = env.ELECTRON_BUILDER_BINARIES_MIRROR?.trim();
  if (configured === "direct" || configured === "off") {
    delete env.ELECTRON_BUILDER_BINARIES_MIRROR;
    return undefined;
  }
  const mirror = configured || DEFAULT_ELECTRON_BUILDER_BINARIES_MIRROR;
  env.ELECTRON_BUILDER_BINARIES_MIRROR = mirror;
  return mirror;
}

export function nsisConfiguration(version: string, arch: string): Configuration {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !["x64", "arm64"].includes(arch))
    throw new Error("Invalid NSIS target");
  return {
    appId: "com.synax.desktop",
    productName: "Synax",
    directories: { output: "out/make/nsis" },
    artifactName: `Synax-${version}-win32-${arch}-NSIS.exe`,
    publish: null,
    forceCodeSigning: Boolean(process.env.CSC_LINK),
    win: {
      target: ["nsis"],
      icon: "electron/resources/synax-icon.ico",
      signtoolOptions: {
        signingHashAlgorithms: ["sha256"],
        publisherName: process.env.SYNAX_WINDOWS_PUBLISHER || undefined,
      },
    },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      deleteAppDataOnUninstall: false,
      differentialPackage: false,
      runAfterFinish: true,
      
      shortcutName: "Synax",
      ...(existsSync(installerIncludePath) ? { include: installerIncludePath } : {}),
    },
  };
}

export async function stageTraditionalInstallerAlias(
  output: string,
  version: string,
  arch: string,
): Promise<string> {
  const nsisName = `Synax-${version}-win32-${arch}-NSIS.exe`;
  const setupName = `Synax-${version}-win32-${arch}-Setup.exe`;
  const nsisInstaller = path.join(output, nsisName);
  await fs.access(nsisInstaller);

  const alias = path.resolve("out/make", setupName);
  await fs.copyFile(nsisInstaller, alias);
  return alias;
}

export async function buildNsisInstaller(): Promise<void> {
  if (process.platform !== "win32") throw new Error("Build NSIS on the Windows native runner.");
  configureBuilderBinariesMirror();
  prepareWindowsSigning();
  ensureWindowsSigning();
  const { version } = JSON.parse(await fs.readFile("package.json", "utf8"));
  const packaged = path.resolve(`out/Synax-win32-${process.arch}`);
  await fs.access(path.join(packaged, "Synax.exe"));
  await build({
    prepackaged: packaged,
    targets: Platform.WINDOWS.createTarget("nsis", process.arch === "arm64" ? Arch.arm64 : Arch.x64),
    config: nsisConfiguration(version, process.arch),
    publish: "never",
  });
  
  const output = path.resolve("out/make/nsis");
  const expected = `Synax-${version}-win32-${process.arch}-NSIS.exe`;
  for (const entry of await fs.readdir(output)) {
    if (entry !== expected) await fs.rm(path.join(output, entry), { recursive: true, force: true });
  }
  await fs.access(path.join(output, expected));
  await stageTraditionalInstallerAlias(output, version, process.arch);
}

if (process.platform === "win32" && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await buildNsisInstaller();
