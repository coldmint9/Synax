import { execFile } from "node:child_process";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);













const SPOTLIGHT_MARKER = ".metadata_never_index";

export async function ensureNoSpotlightIndex(directory: string): Promise<void> {
  if (process.platform !== "darwin") return;
  try {
    await writeFile(path.join(directory, SPOTLIGHT_MARKER), "");
    await excludeSpotlightMarker(directory);
  } catch {
    
  }
}





async function excludeSpotlightMarker(directory: string): Promise<void> {
  const { stdout } = await execFileAsync(
    "git",
    ["rev-parse", "--git-path", "info/exclude"],
    { cwd: directory, windowsHide: true, timeout: 5_000, maxBuffer: 64 * 1024 },
  );
  const relative = stdout.trim();
  if (!relative) return;
  const file = path.resolve(directory, relative);
  let current = "";
  try {
    current = await readFile(file, "utf8");
  } catch {
    
  }
  if (current.split(/\r?\n/).includes(SPOTLIGHT_MARKER)) return;
  await mkdir(path.dirname(file), { recursive: true });
  const separator = current && !current.endsWith("\n") ? "\n" : "";
  await appendFile(file, `${separator}${SPOTLIGHT_MARKER}\n`);
}

export interface RepoStatusMode {
  
  untrackedCache: boolean;
  
  fsmonitor: boolean;
}



const PROBE_TTL_MS = 5 * 60_000;
const PROBE_CACHE_LIMIT = 64;
const probes = new Map<string, { at: number; mode: RepoStatusMode }>();

export async function probeRepoStatusMode(repository: string): Promise<RepoStatusMode> {
  const key = path.resolve(repository);
  const cached = probes.get(key);
  if (cached && Date.now() - cached.at < PROBE_TTL_MS) return cached.mode;

  const read = async (name: string): Promise<string> => {
    try {
      const { stdout } = await execFileAsync("git", ["config", "--get", name], {
        cwd: repository,
        windowsHide: true,
        timeout: 5_000,
        maxBuffer: 64 * 1024,
      });
      return stdout.trim();
    } catch {
      
      return "";
    }
  };

  const [untracked, fsmonitor] = await Promise.all([
    read("core.untrackedCache"),
    read("core.fsmonitor"),
  ]);
  const mode: RepoStatusMode = {
    untrackedCache: untracked === "true",
    fsmonitor: fsmonitor !== "" && fsmonitor !== "false",
  };
  probes.set(key, { at: Date.now(), mode });
  if (probes.size > PROBE_CACHE_LIMIT) {
    const oldest = [...probes.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) probes.delete(oldest[0]);
  }
  return mode;
}






export function statusOverrides(mode: RepoStatusMode): string[] {
  return mode.untrackedCache ? [] : ["-c", "core.untrackedCache=true"];
}


export function resetRepoStatusProbeCache(): void {
  probes.clear();
}
