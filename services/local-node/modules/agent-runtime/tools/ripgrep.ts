import { logger } from "../../../infrastructure/runtime/logger.js";
import fs from "node:fs";
import { runCommand } from "./exec-async.js";










const PROBE_TIMEOUT_MS = 3000;
const PACKAGED_RIPGREP_PACKAGE = "@vscode/ripgrep-universal";

export const RIPGREP_MISSING_HELP =
  "Synax's bundled ripgrep could not be started. The text search will fall back to grep; " +
  "if that also fails, reinstall Synax or set SYNAX_RG_PATH to a compatible rg binary.";

interface ResolveOptions {
  env?: NodeJS.ProcessEnv;
  
  packagedPath?: string;
}

async function packagedRipgrepPath(): Promise<string | null> {
  try {
    const mod = (await import(PACKAGED_RIPGREP_PACKAGE)) as {
      rgPath?: string;
      binPathFor?: (options: { os: NodeJS.Platform; arch: string }) => string;
    };
    
    if (mod.binPathFor)
      return mod.binPathFor({ os: process.platform, arch: process.arch });
    return typeof mod.rgPath === "string" ? mod.rgPath : null;
  } catch {
    return null;
  }
}

async function probeRipgrep(candidate: string): Promise<boolean> {
  const check = await runCommand(candidate, ["--version"], {
    timeoutMs: PROBE_TIMEOUT_MS,
  });
  return !check.error && check.status === 0;
}


export async function resolveRipgrepBinary(
  options: ResolveOptions = {},
): Promise<string | null> {
  const override = options.env?.SYNAX_RG_PATH ?? process.env.SYNAX_RG_PATH;
  if (override && (await probeRipgrep(override))) return override;

  const packaged = options.packagedPath ?? (await packagedRipgrepPath());
  if (packaged) {
    try {
      if (
        !fs.statSync(packaged).isDirectory() &&
        (await probeRipgrep(packaged))
      ) {
        return packaged;
      }
    } catch {
    }
  }

  logger.warn({ overrideConfigured: Boolean(override), packagedResolved: Boolean(packaged), platform: process.platform, arch: process.arch }, "Bundled ripgrep is unavailable; using bounded search fallback");
  return null;
}

let cachedResolution: Promise<string | null> | null = null;
let retryAfter = 0;


export function resolveRipgrep(): Promise<string | null> {
  if (!cachedResolution || retryAfter && Date.now() >= retryAfter) {
    retryAfter = 0;
    cachedResolution = resolveRipgrepBinary().catch(() => null).then(value => { if (!value) retryAfter = Date.now() + 60_000; return value; });
  }
  return cachedResolution;
}


export function resetRipgrepResolutionForTests(): void {
  cachedResolution = null;
  retryAfter = 0;
}
