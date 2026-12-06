import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";













export const SESSION_HOME_NAME_MAX_LENGTH = 12;


export const CUA_DRIVER_SOCKET_SUFFIX = "Library/Caches/cua-driver/cua-driver.sock";








export const SHARED_CACHE_DIRECTORY = "cache";


export function sessionCacheRoot(dataRoot: string): string {
  return path.join(dataRoot, SHARED_CACHE_DIRECTORY);
}






export function sessionHomeName(sessionId: string): string {
  const trimmed = sessionId.trim();
  if (
    trimmed.length > 0 &&
    trimmed.length <= SESSION_HOME_NAME_MAX_LENGTH &&
    /^[A-Za-z0-9._-]+$/.test(trimmed) &&
    trimmed !== "." &&
    trimmed !== ".."
  ) {
    return trimmed;
  }
  return createHash("sha256")
    .update(sessionId)
    .digest("hex")
    .slice(0, SESSION_HOME_NAME_MAX_LENGTH);
}


export async function sessionHomeDir(
  dataRoot: string,
  sessionId: string,
): Promise<string> {
  const directory = path.join(dataRoot, "agent-home", sessionHomeName(sessionId));
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return directory;
}

const TOOLCHAIN_HOME_DIRECTORIES = [
  ["CARGO_HOME", ".cargo"],
  ["RUSTUP_HOME", ".rustup"],
] as const;







const toolchainHomesByHostHome = new Map<string, Record<string, string>>();

function hostToolchainHomes(originalHome: string): Record<string, string> {
  const memoized = toolchainHomesByHostHome.get(originalHome);
  if (memoized) return memoized;
  const resolved: Record<string, string> = {};
  for (const [variable, directory] of TOOLCHAIN_HOME_DIRECTORIES) {
    const candidate = path.join(originalHome, directory);
    if (existsSync(candidate)) resolved[variable] = candidate;
  }
  toolchainHomesByHostHome.set(originalHome, resolved);
  return resolved;
}





function sharedCacheEnvironment(cacheRoot: string): Record<string, string> {
  const shared = (name: string) => path.join(cacheRoot, name);
  return {
    
    npm_config_cache: shared("npm"),
    
    npm_config_store_dir: shared("pnpm-store"),
    pnpm_config_store_dir: shared("pnpm-store"),
    pnpm_config_cache_dir: shared("pnpm-cache"),
    UV_CACHE_DIR: shared("uv"),
    PIP_CACHE_DIR: shared("pip"),
    GOMODCACHE: shared("go-mod"),
    PLAYWRIGHT_BROWSERS_PATH: shared("ms-playwright"),
  };
}









export function sessionCommandEnvironment(
  home: string,
  inherited: NodeJS.ProcessEnv = process.env,
  hostToolchains = true,
  cacheRoot?: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...inherited, HOME: home };
  
  if (!hostToolchains) return env;
  const originalHome = inherited.HOME || os.homedir();
  for (const [variable, directory] of Object.entries(
    hostToolchainHomes(originalHome),
  )) {
    if (!env[variable]) env[variable] = directory;
  }
  if (!cacheRoot) return env;
  for (const [variable, directory] of Object.entries(
    sharedCacheEnvironment(cacheRoot),
  )) {
    if (!env[variable]) env[variable] = directory;
  }
  
  if (!env.CARGO_HOME) env.CARGO_HOME = path.join(cacheRoot, "cargo");
  if (!env.RUSTUP_HOME) env.RUSTUP_HOME = path.join(cacheRoot, "rustup");
  return env;
}
