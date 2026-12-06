import fs from "node:fs";
import path from "node:path";
import {
  canonicalWorkspaceDirectory,
  workspaceRootLocation,
} from "../project-workspace.js";
import { resolveSessionRepository } from "./session-environment.js";
import { agentRuntimeStore } from "./session-store.js";
import { runCommand } from "./tools/exec-async.js";
import {
  AgentNotFoundError,
  AgentRuntimeError,
  AgentValidationError,
} from "./runtime-errors.js";

const MAX_BUFFER = 8 * 1024 * 1024;
const MAX_HISTORY_SUBJECT_CHARS = 160;

const MAX_FILE_PATCH_CHARS = 1_200;

const PATCH_CHUNK_FILES = 48;

const PATCH_CHUNK_CONCURRENCY = 8;
const MAX_PATCH_BUFFER = 4 * 1024 * 1024;
const MAX_UNTRACKED_BYTES = 64 * 1024;


export interface CommitMessageFile {
  path: string;
  
  status: string;
  additions: number;
  deletions: number;
  binary: boolean;
  
  patch: string;
}

export interface CommitMessageContext {
  projectId: string;
  branch: string;
  stagedSummary: string;
  unstagedSummary: string;
  subjects: string[];
  
  files: CommitMessageFile[];
  totals: { files: number; additions: number; deletions: number };
}

interface StatusEntry {
  status: string;
  path: string;
  previousPath?: string;
}

async function readGit(
  cwd: string,
  args: string[],
  allowFailure = false,
  maxBufferBytes = MAX_BUFFER,
): Promise<string> {
  const result = await runCommand("git", args, {
    cwd,
    maxBufferBytes,
    timeoutMs: 30_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
  });
  if (result.status !== 0 || result.error || result.timedOut) {
    if (allowFailure) return "";
    throw new AgentRuntimeError(
      `git ${args[0]} failed: ${(result.stderr || result.error?.message || "Command timed out.").trim().slice(0, 400)}`,
      "GIT_COMMAND_FAILED",
      502,
    );
  }
  return result.stdout;
}


function nulFields(output: string): string[] {
  return output.split("\0").filter(Boolean);
}

function parseStatus(output: string): StatusEntry[] {
  const fields = nulFields(output);
  const entries: StatusEntry[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    if (!field) continue;
    const status = field.slice(0, 2);
    const filePath = field.slice(3);
    if (!filePath) continue;
    if (status.startsWith("R") || status.startsWith("C")) {
      
      entries.push({ status, path: filePath, previousPath: fields[index + 1] });
      index += 1;
      continue;
    }
    entries.push({ status, path: filePath });
  }
  return entries;
}

interface DiffStat {
  additions: number;
  deletions: number;
  binary: boolean;
}

function parseNumstat(output: string): Map<string, DiffStat> {
  const fields = nulFields(output);
  const stats = new Map<string, DiffStat>();
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    if (!field) continue;
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(field);
    if (!match) continue;
    let filePath = match[3];
    if (!filePath) {
      
      index += 1;
      filePath = fields[index + 1] ?? "";
      index += 1;
    }
    if (!filePath) continue;
    stats.set(filePath, {
      additions: match[1] === "-" ? 0 : Number(match[1]),
      deletions: match[2] === "-" ? 0 : Number(match[2]),
      binary: match[1] === "-" || match[2] === "-",
    });
  }
  return stats;
}


function blockPath(block: string, known: ReadonlySet<string>): string | null {
  for (const candidate of known) {
    if (
      block.startsWith(`diff --git a/${candidate} b/${candidate}`) ||
      block.includes(`\nrename to ${candidate}\n`) ||
      block.includes(`\ncopy to ${candidate}\n`)
    )
      return candidate;
  }
  const added = /^\+\+\+ b\/(.+)$/m.exec(block)?.[1];
  if (added && known.has(added)) return added;
  const removed = /^--- a\/(.+)$/m.exec(block)?.[1];
  if (removed && known.has(removed)) return removed;
  return null;
}

function splitDiffBlocks(output: string): string[] {
  if (!output.trim()) return [];
  return output
    .split(/(?=^diff --git )/m)
    .map((block) => block.trim())
    .filter(Boolean);
}


async function mapBounded<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item === undefined) return;
      results[index] = await task(item);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}






async function readTrackedPatches(
  cwd: string,
  paths: string[],
): Promise<Map<string, string>> {
  const chunks: string[][] = [];
  for (let start = 0; start < paths.length; start += PATCH_CHUNK_FILES)
    chunks.push(paths.slice(start, start + PATCH_CHUNK_FILES));
  const reads = await mapBounded(chunks, PATCH_CHUNK_CONCURRENCY, async (chunk) => {
    const known = new Set(chunk);
    const output = await readGit(
      cwd,
      [
        "-c",
        "core.quotePath=false",
        "diff",
        "HEAD",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--unified=1",
        "--",
        ...chunk,
      ],
      true,
      MAX_PATCH_BUFFER,
    );
    const found = new Map<string, string>();
    for (const block of splitDiffBlocks(output)) {
      const filePath = blockPath(block, known);
      if (!filePath) continue;
      if (/^Binary files .* differ$/m.test(block) || /^GIT binary patch$/m.test(block))
        continue;
      const patch = block.slice(0, MAX_FILE_PATCH_CHARS);
      if (!patch || found.has(filePath)) continue;
      found.set(filePath, patch);
    }
    return found;
  });
  const patches = new Map<string, string>();
  for (const found of reads)
    for (const [filePath, patch] of found)
      if (!patches.has(filePath)) patches.set(filePath, patch);
  return patches;
}

function readUntrackedPatches(
  cwd: string,
  paths: string[],
): Map<string, string> {
  const patches = new Map<string, string>();
  for (const file of paths) {
    const absolute = path.join(cwd, file);
    let bytes: Buffer;
    try {
      const stat = fs.statSync(absolute);
      if (!stat.isFile()) continue;
      const fd = fs.openSync(absolute, "r");
      try {
        const length = Math.min(stat.size, MAX_UNTRACKED_BYTES);
        bytes = Buffer.alloc(length);
        fs.readSync(fd, bytes, 0, length, 0);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      continue;
    }
    if (bytes.includes(0)) continue;
    const header = [
      `diff --git a/${file} b/${file}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${file}`,
    ].join("\n");
    const body = `${header}\n${bytes
      .toString("utf8")
      .split(/\r?\n/)
      .map((line) => `+${line}`)
      .join("\n")}`;
    patches.set(file, body.slice(0, MAX_FILE_PATCH_CHARS));
  }
  return patches;
}

function isCommitEligiblePath(file: string): boolean {
  return file.split(/[\\/]/).at(-1) !== ".DS_Store";
}


export async function collectCommitMessageContext(
  sessionId: string,
  rootId?: string,
  includeUntracked = true,
  targetBranch?: string,
): Promise<CommitMessageContext> {
  let session: ReturnType<typeof agentRuntimeStore.getSession>;
  try {
    session = agentRuntimeStore.getSession(sessionId);
  } catch {
    throw new AgentNotFoundError(sessionId);
  }
  const root = resolveSessionRepository(
    sessionId,
    session.projectId,
    rootId,
    true,
  );
  const location = workspaceRootLocation(root);
  
  
  
  const requested = targetBranch?.trim() || "";
  const [topLevel, currentBranch, status, historyRead, head, target] =
    await Promise.all([
      readGit(root.path, ["rev-parse", "--show-toplevel"]),
      readGit(root.path, ["branch", "--show-current"]),
      readGit(root.path, ["-c", "core.quotePath=false", "status", "--porcelain=v1", "-z", "-uall"]),
      readGit(
        root.path,
        ["log", "-20", "--format=%s", ...(requested ? [`refs/heads/${requested}`] : [])],
      ).then(
        (output) => ({ output }),
        (error: unknown) => ({ error }),
      ),
      readGit(root.path, ["rev-parse", "--verify", "HEAD"], true),
      requested
        ? readGit(root.path, ["rev-parse", "--verify", `refs/heads/${requested}`], true)
        : Promise.resolve(""),
    ]);
  const matches =
    location.kind === "wsl"
      ? path.posix.normalize(topLevel.trim()) === path.posix.normalize(location.path)
      : Boolean(topLevel.trim()) &&
        canonicalWorkspaceDirectory(topLevel.trim()) === root.path;
  if (!matches)
    throw new AgentValidationError(
      "The selected project must be a Git repository root.",
    );
  if (!currentBranch.trim())
    throw new AgentValidationError(
      "Cannot generate: the workspace is in a detached HEAD state.",
    );
  const branch = targetBranch?.trim() || currentBranch.trim();
  if (targetBranch && targetBranch !== branch)
    throw new AgentValidationError("The target branch name cannot contain surrounding spaces.");
  if (targetBranch && targetBranch !== currentBranch.trim() && !target.trim())
    throw new AgentValidationError("The selected target branch does not exist locally.");
  const statusEntries = parseStatus(status).filter(
    (entry) =>
      isCommitEligiblePath(entry.path) &&
      (includeUntracked || !entry.status.startsWith("??")),
  );
  if (!statusEntries.length)
    throw new AgentRuntimeError(
      "There is nothing to commit.",
      "GIT_NOTHING_TO_COMMIT",
      409,
    );

  const untracked = new Set(
    statusEntries
      .filter((entry) => entry.status.startsWith("??"))
      .map((entry) => entry.path),
  );
  const trackedPaths = statusEntries
    .filter((entry) => !untracked.has(entry.path))
    .map((entry) => entry.path);
  
  
  const [stagedSummary, unstagedSummary, numstat, trackedPatches, untrackedPatches] =
    await Promise.all([
      readGit(root.path, ["diff", "--cached", "--stat"]),
      readGit(root.path, ["diff", "--stat"]),
      trackedPaths.length
        ? readGit(
            root.path,
            [
              "-c",
              "core.quotePath=false",
              "diff",
              "HEAD",
              "--numstat",
              "-z",
              "--",
              ...trackedPaths,
            ],
            true,
          ).then(parseNumstat)
        : Promise.resolve(new Map<string, DiffStat>()),
      readTrackedPatches(root.path, trackedPaths),
      readUntrackedPatches(root.path, [...untracked]),
    ]);

  const files: CommitMessageFile[] = statusEntries.map((entry) => {
    const stat = numstat.get(entry.path);
    const patch = trackedPatches.get(entry.path) ?? untrackedPatches.get(entry.path) ?? "";
    const untrackedAdditions =
      entry.status.startsWith("??") && patch
        ? patch.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).length
        : 0;
    return {
      path: entry.path,
      status: entry.status.trim() || "M",
      additions: stat?.additions ?? untrackedAdditions,
      deletions: stat?.deletions ?? 0,
      binary: stat?.binary === true,
      patch: stat?.binary ? "" : patch,
    };
  });

  
  let history = "";
  if ("output" in historyRead) history = historyRead.output;
  else if (head.trim()) throw historyRead.error;
  return {
    projectId: session.projectId,
    branch,
    stagedSummary: stagedSummary.slice(0, 2_000),
    unstagedSummary: unstagedSummary.slice(0, 2_000),
    subjects: history
      .split(/\r?\n/)
      .map((line) => line.trim().slice(0, MAX_HISTORY_SUBJECT_CHARS))
      .filter(Boolean)
      .slice(0, 20),
    files,
    totals: {
      files: files.length,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    },
  };
}
