import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";


export const DATA_ROOT_DIRNAME = "v3";

export const V2_ROOT_DIRNAME = "v2";

export const SYNAX_HOME_DIRNAME = ".synax";

export const UPGRADED_MARKER_NAME = "upgraded-to-v3.json";


export const V3_SKELETON_DIRS = [
  "logs",
  "cache",
  "session-search",
  "runtime-sidecar/sessions",
  "runtime-sidecar/blobs",
  "runtime-sidecar/metrics",
] as const;


export const SHARED_ENV_DIRS = ["agent-home", "worktrees"] as const;

export interface BootstrapDataRootOptions {
  
  dataRoot?: string;
  
  v2Root?: string;
  env?: NodeJS.ProcessEnv;
  
  pid?: number;
  
  version?: string;
}

export interface DataRootBootstrap {
  dataRoot: string;
  v2Root: string;
  
  created: string[];
  
  warnings: string[];
}

function optionalEntry(
  env: NodeJS.ProcessEnv,
  key: string,
): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

function isTestProcess(env: NodeJS.ProcessEnv): boolean {
  return (
    env.NODE_ENV === "test" ||
    Boolean(env.VITEST_WORKER_ID) ||
    Boolean(env.VITEST)
  );
}


export function resolveDataRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = optionalEntry(env, "DATA_ROOT");
  if (override) return path.resolve(override);
  if (isTestProcess(env)) {
    return path.join(
      os.tmpdir(),
      `Synax-vitest-${env.VITEST_WORKER_ID ?? "worker"}-${process.pid}`,
    );
  }
  return path.join(os.homedir(), SYNAX_HOME_DIRNAME, DATA_ROOT_DIRNAME);
}


export function resolveV2Root(
  dataRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const override = optionalEntry(env, "SYNAX_V2_ROOT");
  if (override) return path.resolve(override);
  return path.join(path.dirname(path.resolve(dataRoot)), V2_ROOT_DIRNAME);
}








export function resolveMigrationSourceRoot(
  dataRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const override = optionalEntry(env, "SYNAX_V2_ROOT");
  if (override) return path.resolve(override);
  const root = path.resolve(dataRoot);
  return path.basename(root) === DATA_ROOT_DIRNAME
    ? path.join(path.dirname(root), V2_ROOT_DIRNAME)
    : null;
}


export function assertInsideV3(dataRoot: string, target: string): string {
  const root = path.resolve(dataRoot);
  const resolved = path.resolve(target);
  const relative = path.relative(root, resolved);
  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
    return resolved;
  }
  throw new Error(
    `Refusing to write outside the v3 data root: ${resolved} (data root ${root})`,
  );
}

async function ensureDir(dir: string): Promise<boolean> {
  
  return (await fs.mkdir(dir, { recursive: true })) !== undefined;
}

async function lstatOrNull(target: string): Promise<Awaited<ReturnType<typeof fs.lstat>> | null> {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}


async function writeJsonAtomic(target: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.tmp-${process.pid}-${randomUUID()}`;
  await fs.writeFile(temp, `${JSON.stringify(value)}\n`, "utf8");
  await fs.rename(temp, target);
}





export async function bootstrapDataRoot(
  options: BootstrapDataRootOptions = {},
): Promise<DataRootBootstrap> {
  const env = options.env ?? process.env;
  const dataRoot = path.resolve(options.dataRoot ?? resolveDataRoot(env));
  const v2Root = path.resolve(options.v2Root ?? resolveV2Root(dataRoot, env));
  const pid = options.pid ?? process.pid;
  const version = options.version ?? optionalEntry(env, "SYNAX_VERSION") ?? "unknown";
  const created: string[] = [];
  const warnings: string[] = [];

  for (const dir of V3_SKELETON_DIRS) {
    const target = assertInsideV3(dataRoot, path.join(dataRoot, dir));
    if (await ensureDir(target)) created.push(target);
  }

  for (const name of SHARED_ENV_DIRS) {
    const linkPath = assertInsideV3(dataRoot, path.join(dataRoot, name));
    const sharedPath = path.join(v2Root, name);
    if (await ensureDir(sharedPath)) created.push(sharedPath);
    const existing = await lstatOrNull(linkPath);
    if (existing) {
      if (!existing.isSymbolicLink()) {
        warnings.push(`${linkPath} is a real directory; kept as-is instead of linking to ${sharedPath}`);
      }
      continue;
    }
    try {
      await fs.symlink(sharedPath, linkPath, "dir");
      created.push(linkPath);
    } catch (error) {
      warnings.push(
        `cannot link ${linkPath} -> ${sharedPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  await writeJsonAtomic(path.join(v2Root, "readonly.lock"), {
    pid,
    version,
    at: new Date().toISOString(),
    root: dataRoot,
  });

  const marker = path.join(dataRoot, UPGRADED_MARKER_NAME);
  if (!(await lstatOrNull(marker))) {
    await writeJsonAtomic(marker, { version, at: new Date().toISOString() });
    created.push(marker);
  }

  return { dataRoot, v2Root, created, warnings };
}
