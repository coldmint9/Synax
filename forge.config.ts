import type { ForgeConfig } from "@electron-forge/shared-types";
import path from "node:path";
import fs from "node:fs/promises";
import { stageRuntimeSidecar } from "./scripts/stage-runtime-sidecar.js";
import { stageCuaDriver } from "./scripts/stage-cua-driver.js";
import { stagePythonRuntime } from "./scripts/stage-python-runtime.js";
import { fileURLToPath } from "node:url";
import { ensureDmgNative } from "./scripts/prepare-dmg-native.js";
import { validateCuaArtifact } from "./scripts/validate-cua-artifact.js";
import {
  ensureWindowsSigning,
} from "./scripts/prepare-windows-signing.js";
import {
  desktopProduct,
  desktopIcon,
  desktopDownloadName,
  normalizeDesktopArtifacts,
  windowsMetadata,
} from "./scripts/desktop-branding.js";




const electronMirror = process.env.ELECTRON_MIRROR?.trim();
if (electronMirror) process.env.npm_config_electron_mirror = electronMirror;

const windowsSigning = ensureWindowsSigning();
const windowsSign = windowsSigning ? { certificateFile: windowsSigning.pfxPath } : undefined;

const icon = desktopIcon(process.platform);
const dmgInstallHelp = fileURLToPath(new URL("./scripts/dmg", import.meta.url));
export const APP_BUNDLE_ID = "com.synax.desktop";









const adHocDesignatedRequirement = `=designated => identifier "${APP_BUNDLE_ID}"`;
const mainAppBundle = `${desktopProduct.productName}.app`;
export const adHocMacSigning = {
  identity: "-",
  identityValidation: false,
  preAutoEntitlements: false,
  
  gatekeeperAssess: false,
  
  
  optionsForFile: (filePath: string) => ({
    hardenedRuntime: false,
    signatureFlags: "0",
    ...(typeof filePath === "string" && path.basename(filePath) === mainAppBundle
      ? { requirements: adHocDesignatedRequirement }
      : {}),
  }),
};

const config: ForgeConfig = {
  hooks: {
    preMake: async () => {
      await fs.rm(path.resolve("out/make"), { recursive: true, force: true });
      ensureDmgNative();
    },
    prePackage: async (_config, platform, arch) => {
      if (platform !== process.platform || arch !== process.arch) {
        throw new Error(
          `Native dependencies must be built on ${platform}/${arch}; use the matching desktop CI runner, not ${process.platform}/${process.arch}.`,
        );
      }
      await stageRuntimeSidecar(platform, arch);
      await stageCuaDriver(platform, arch);
      await stagePythonRuntime(platform as NodeJS.Platform, arch);
      validateCuaArtifact({
        helperRoot: path.resolve("synax-computer-use-dist"),
        driverPath: path.resolve("dist/cua-driver", platform === "win32" ? "cua-driver.exe" : "cua-driver"),
        platform,
        arch,
      });
    },
    postMake: async (_config, results) => normalizeDesktopArtifacts(results),
  },
  rebuildConfig: {
    
    
    types: [],
  },
  packagerConfig: {
    
    
    
    prune: false,
    name: desktopProduct.productName,
    executableName: desktopProduct.productName,
    appVersion: desktopProduct.version,
    appCopyright: "Copyright (c) 2026 Synax contributors",
    appCategoryType: "public.app-category.developer-tools",
    win32metadata: windowsMetadata(),
    windowsSign,
    appBundleId: APP_BUNDLE_ID,
    osxSign: process.env.SYNAX_MAC_SIGN_IDENTITY ? {
      identity: process.env.SYNAX_MAC_SIGN_IDENTITY,
    } : adHocMacSigning,
    ...(process.env.SYNAX_MAC_SIGN_IDENTITY && process.env.SYNAX_APPLE_ID && process.env.SYNAX_APPLE_APP_PASSWORD && process.env.SYNAX_APPLE_TEAM_ID ? {
      osxNotarize: {
        appleId: process.env.SYNAX_APPLE_ID,
        appleIdPassword: process.env.SYNAX_APPLE_APP_PASSWORD,
        teamId: process.env.SYNAX_APPLE_TEAM_ID,
      },
    } : {}),
    icon,
    asar: { unpack: "**/*.{node,dylib,dll,so}" },
    extraResource: [
      "./server-dist",
      "./python-runtime",
      "./dist/cua-driver",
      "./electron/resources/mcp",
      "./synax-computer-use-dist",
      "./client/dist",
      "./electron/resources/synax-icon.png",
      "./electron/resources/synax-icon.ico",
    ],
    ignore: (file: string) => {
      if (!file) return false;
      if (file === "/package.json") return false;
      if (file.startsWith("/dist-electron")) return false;
      return true;
    },
  },
  makers: [
    {
      name: "@electron-forge/maker-dmg",
      platforms: ["darwin"],
      config: (arch: string) => ({
        format: "ULFO",
        contents: (options) => [
          { x: 192, y: 344, type: "file", path: options.appPath },
          { x: 448, y: 344, type: "link", path: "/Applications" },
          {
            x: 192,
            y: 128,
            type: "file",
            path: path.join(dmgInstallHelp, "安装说明.txt"),
          },
        ],
        name: path.basename(
          desktopDownloadName(desktopProduct.version, "darwin", arch, "dmg"),
          ".dmg",
        ),
      }),
    },
    {
      name: "@electron-forge/maker-zip",
      config: {},
      platforms: ["linux", "win32"],
    },
  ],
};

export default config;
