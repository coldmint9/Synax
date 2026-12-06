import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);









const DEFAULT_MAX_DEPTH = 3;

const DEFAULT_MAX_REPOS = 400;
const DEFAULT_BUDGET_MS = 5_000;

const SKIPPED_DIRECTORIES = new Set(["node_modules", "vendor", "target", "build", "dist", "Pods"]);

export interface GitRunResult {
  stdout: string;
  stderr?: string;
}


export type GitRunner = (args: string[], cwd: string) => Promise<GitRunResult>;

export interface LocalCloneMatch {
  
  path: string;
  
  repoUrl: string;
  
  clean: boolean;
}

export interface FindLocalCloneInput {
  
  repoUrl: string;
  
  preferredName?: string;
  roots?: string[];
  maxDepth?: number;
  maxRepos?: number;
  budgetMs?: number;
  run?: GitRunner;
  now?(): number;
}







export function localCloneRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const configured = (env.SYNAX_LOCAL_CLONE_ROOTS ?? "")
    .split(path.delimiter)
    .map(item => item.trim())
    .filter(Boolean);
  if (configured.length) return configured;
  const home = realHomeDirectory();
  return ["IdeaProjects", "Projects", "projects", "workspace", "Workspace", "code", "Code", "git", "dev", "Documents/GitHub"]
    .map(name => path.join(home, name));
}

function realHomeDirectory(): string {
  try {
    return userInfo().homedir || homedir();
  } catch {
    return homedir();
  }
}









export function normalizeRepoUrl(repoUrl: string): string | null {
  const raw = repoUrl.trim();
  if (!raw) return null;
  let host: string;
  let pathname: string;
  const scp = /^[^@/\s]+@([^:/\s]+):(.+)$/.exec(raw);
  if (scp) {
    host = scp[1];
    pathname = scp[2];
  } else {
    try {
      const parsed = new URL(raw);
      if (!parsed.hostname) return null;
      host = parsed.hostname;
      pathname = parsed.pathname;
    } catch {
      
      const bare = /^([^/\s:.]+\.[^/\s:]+)\/(.+)$/.exec(raw);
      if (!bare) return null;
      host = bare[1];
      pathname = bare[2];
    }
  }
  const segments = pathname.toLowerCase().replace(/\/+$/, "").replace(/\.git$/, "").split("/").filter(Boolean);
  const normalizedHost = host.toLowerCase().replace(/^www\./, "");
  return segments.length ? `${normalizedHost}/${segments.join("/")}` : normalizedHost;
}


export function parseRemoteUrls(config: string): string[] {
  const urls: string[] = [];
  let inRemote = false;
  for (const line of config.split(/\r?\n/)) {
    const section = /^\s*\[([^\]]+)\]/.exec(line);
    if (section) {
      inRemote = /^remote\b/i.test(section[1].trim());
      continue;
    }
    if (!inRemote) continue;
    const url = /^\s*url\s*=\s*(.+)$/i.exec(line)?.[1]?.trim();
    if (url) urls.push(url);
  }
  return urls;
}








export async function readRemoteUrls(repoDir: string): Promise<string[]> {
  const configPath = await gitConfigPath(repoDir);
  if (!configPath) return [];
  const content = await readFile(configPath, "utf8").catch(() => "");
  return parseRemoteUrls(content);
}

async function gitConfigPath(repoDir: string): Promise<string | null> {
  const dotGit = path.join(repoDir, ".git");
  const info = await stat(dotGit).catch(() => null);
  if (!info) return null;
  if (info.isDirectory()) return path.join(dotGit, "config");
  if (!info.isFile()) return null;
  const pointer = await readFile(dotGit, "utf8").catch(() => "");
  const target = /^gitdir:\s*(.+)$/im.exec(pointer)?.[1]?.trim();
  if (!target) return null;
  const gitDir = path.resolve(repoDir, target);
  const parent = path.dirname(gitDir);
  return path.basename(parent) === "worktrees" ? path.join(path.dirname(parent), "config") : path.join(gitDir, "config");
}









export async function findLocalClone(input: FindLocalCloneInput): Promise<LocalCloneMatch | null> {
  const wanted = normalizeRepoUrl(input.repoUrl);
  if (!wanted) return null;
  const roots = [...new Set((input.roots ?? localCloneRoots()).filter(Boolean))];
  if (!roots.length) return null;

  const maxDepth = input.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxRepos = input.maxRepos ?? DEFAULT_MAX_REPOS;
  const now = input.now ?? Date.now;
  const deadline = now() + (input.budgetMs ?? DEFAULT_BUDGET_MS);
  const matches: Array<{ path: string; repoUrl: string }> = [];
  const queue = roots.map(root => ({ dir: root, depth: 0 }));

  while (queue.length) {
    if (matches.length >= maxRepos || now() > deadline) break;
    const { dir, depth } = queue.shift()!;
    const remotes = await readRemoteUrls(dir).catch(() => []);
    if (remotes.length) {
      const match = remotes.find(remote => normalizeRepoUrl(remote) === wanted);
      if (match) matches.push({ path: dir, repoUrl: match });
      
      continue;
    }
    if (depth >= maxDepth) continue;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || SKIPPED_DIRECTORIES.has(entry.name)) continue;
      queue.push({ dir: path.join(dir, entry.name), depth: depth + 1 });
    }
  }
  if (!matches.length) return null;

  const preferred = input.preferredName?.trim().toLowerCase();
  const ranked = [...matches].sort((a, b) => {
    const byName = Number(path.basename(b.path).toLowerCase() === preferred) - Number(path.basename(a.path).toLowerCase() === preferred);
    return byName || a.path.length - b.path.length;
  });
  const run = input.run ?? defaultGitRunner;
  for (const candidate of ranked) {
    if (await isCleanWorkTree(candidate.path, run)) return { ...candidate, clean: true };
  }
  
  return { ...ranked[0], clean: false };
}

const defaultGitRunner: GitRunner = async (args, cwd) => {
  const { stdout, stderr } = await execFileAsync("git", args, {
    cwd,
    timeout: 10_000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return { stdout, stderr };
};

async function isCleanWorkTree(repoPath: string, run: GitRunner): Promise<boolean> {
  try {
    
    const { stdout } = await run(
      ["status", "--porcelain", "--ignore-submodules=dirty", "-uno"],
      repoPath,
    );
    return stdout.trim() === "";
  } catch {
    
    return false;
  }
}
