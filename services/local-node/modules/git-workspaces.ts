import type {
  GitBranchSummary,
  GitRemoteBranchSummary,
  GitCommitSummary,
  GitRemoteSyncCommit,
  GitRemoteSyncPreview,
  GitRemoteSyncInput,
  GitRemoteSyncResult,
} from "../../../packages/contracts/git-workspace.js";
export type {
  GitRemoteSyncStatus,
  GitBranchSummary,
  GitRemoteBranchSummary,
  GitCommitSummary,
  GitRemoteSyncCommit,
  GitRemoteSyncPreview,
  GitRemoteSyncInput,
  GitRemoteSyncResult,
} from "../../../packages/contracts/git-workspace.js";

import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { access, lstat, mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { DATA_ROOT } from "../infrastructure/runtime/env.js";
import {
  canonicalizeWorkspaceLocation,
  type WorkspaceLocation,
} from "./workspace-location.js";
import { decodeWslOutput, wslCommandSpec, wslHomeDirectory } from "../infrastructure/wsl/wsl.js";
import type { GitHistoryRef, GitHistoryPage, GitCommitDetail } from "./git-history-contracts.js";
import type { GitActionInput, GitActionResult } from "./git-history-contracts.js";
import { appendSynaxCoAuthorTrailer } from "./git-commit-trailer.js";
import { ensureNoSpotlightIndex } from "./git-repo-tuning.js";
import { MAX_COMMIT_SESSION_LINKS } from "./git-commit-session-links.js";
import type {
  GitCommitInput,
  GitCommitPreview,
  GitCommitResult,
  GitPushInput,
  GitPushResult,
  GitPushReview,
  GitWorktreeChange,
} from "./git-sync-contracts.js";
import type { MergeRequest, MergeFile, MergeFileSave, MergeFileSlice, MergeFileSliceInput } from "./git-mr/contracts.js";
import { readFile as readMergeFile, readFileSlice as readMergeFileSlice, writeFile as writeMergeFile, fileId } from "./git-mr/files.js";
import { GitMrStore } from "./git-mr/store.js";
import { cleanupReasons, MAX_WORKTREE_CLEANUP_PATHS, MAX_WORKTREE_CHANGE_ENTRIES, WORKTREE_DIRTY_REASON, type GitWorktreeSummary, type GitWorktreeChanges, type GitWorktreeCleanupPreview, type GitWorktreeCleanupResponse } from "./git-worktree-management-contracts.js";
export type { GitWorktreeSummary } from "./git-worktree-management-contracts.js";

const execFileAsync = promisify(execFile);
const operationQueues = new Map<string, Promise<void>>();

type RepositoryInput = string | WorkspaceLocation;

export type GitWorkspaceSelection =
  | { kind: "default" }
  | { kind: "new-worktree" }
  | { kind: "worktree"; path: string }
  | { kind: "branch"; branch: string };

export interface GitWorkspaceSummary {
  repositoryRoot: string;
  defaultPath: string;
  

  checkout: GitCheckoutSummary;
  branches: GitBranchSummary[];
  

  remoteBranches?: GitRemoteBranchSummary[];
  commits: GitCommitSummary[];
  worktrees: GitWorktreeSummary[];
}

export interface GitCheckoutSummary {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  
  behind: number;
}

function parseHistoryRefs(raw: string): GitHistoryRef[] {
  return raw.trim().split("\n").filter(Boolean).map((line) => {
    const [fullName, object, peeled] = line.split("\0");
    const kind = fullName.startsWith("refs/heads/") ? "local" : fullName.startsWith("refs/remotes/") ? "remote" : "tag";
    return { fullName, name: fullName.replace(/^refs\/(heads|remotes|tags)\//, ""), head: peeled || object, kind };
  });
}
const historyRefArgs = ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(*objectname)", "refs/heads", "refs/remotes", "refs/tags"];


export async function gitHistoryRefs(repository: RepositoryInput): Promise<GitHistoryRef[]> {
  const context = await assertRepository(repository);
  return parseHistoryRefs((await git(context.location, context.root, historyRefArgs)).stdout);
}


async function resolveHistoryHead(
  context: RepositoryContext,
  ref: string,
): Promise<string> {
  if (ref.startsWith("-") || /[\0\r\n]/.test(ref))
    throw new GitWorkspaceError("Unknown branch or ref for history.", 404);
  try {
    const { stdout } = await git(context.location, context.root, [
      "rev-parse",
      "--verify",
      `${ref}^{commit}`,
    ]);
    return stdout.trim();
  } catch {
    throw new GitWorkspaceError("Unknown branch or ref for history.", 404);
  }
}


export async function gitHistoryPage(
  repository: RepositoryInput,
  input: { offset?: number; limit?: number; snapshot?: string; ref?: string } = {},
): Promise<GitHistoryPage> {
  const context = await assertRepository(repository);
  const run = (args: string[]) => git(context.location, context.root, args);
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200)
    throw new GitWorkspaceError("Invalid history page.");
  const scopeRef = input.ref?.trim() || null;
  if (input.ref !== undefined && !scopeRef) throw new GitWorkspaceError("Invalid history ref.");
  const readRefs = async () => (await run(historyRefArgs)).stdout;
  const readHead = async () => {
    try { return (await run(["rev-parse", "--verify", "HEAD"])).stdout.trim(); }
    catch { return ""; }
  };
  const [raw, head] = await Promise.all([readRefs(), readHead()]);
  const scopedHead = scopeRef ? await resolveHistoryHead(context, scopeRef) : null;
  const snapshot = createHash("sha256").update(raw).update(head).update(scopedHead ?? "").digest("hex");
  if (input.snapshot && input.snapshot !== snapshot)
    throw new GitWorkspaceError("Git history changed. Refresh the history to continue.", 409);
  const refs = parseHistoryRefs(raw);
  const refsByHead = new Map<string, string[]>();
  for (const ref of refs) refsByHead.set(ref.head, [...(refsByHead.get(ref.head) ?? []), ref.fullName]);
  if (!refs.length && !head) return { commits: [], refs, snapshot, nextOffset: null };
  const output = await run(scopedHead
    ? ["log", scopedHead, "--topo-order", `--skip=${offset}`, `--max-count=${limit + 1}`, "--format=%H%x00%P%x00%s%x00%an%x00%aI%x00", "--"]
    : ["log", "--all", ...(head ? ["HEAD"] : []), "--topo-order", `--skip=${offset}`, `--max-count=${limit + 1}`, "--format=%H%x00%P%x00%s%x00%an%x00%aI%x00", "--"]);
  const fields = output.stdout.split("\0");
  const commits: GitCommitSummary[] = [];
  for (let i = 0; i + 4 < fields.length; i += 5) {
    const id = fields[i].trim();
    if (!id) continue;
    commits.push({ id, parents: fields[i + 1].split(" ").filter(Boolean), subject: fields[i + 2], author: fields[i + 3], authoredAt: fields[i + 4], refs: refsByHead.get(id) ?? [], rebase: false });
  }
  
  const [currentRaw, currentHead] = await Promise.all([readRefs(), readHead()]);
  if (raw !== currentRaw || currentHead !== head)
    throw new GitWorkspaceError("Git history changed. Refresh the history to continue.", 409);
  return { commits: commits.slice(0, limit), refs, snapshot, nextOffset: commits.length > limit ? offset + limit : null };
}



export async function gitCommitFilePaths(
  repository: RepositoryInput,
  shas: string[],
): Promise<Map<string, string[]>> {
  const unique = [...new Set(shas)];
  if (!unique.length) return new Map();
  if (
    unique.length > MAX_COMMIT_SESSION_LINKS ||
    unique.some((sha) => !/^[a-f0-9]{7,64}$/i.test(sha))
  )
    throw new GitWorkspaceError("Invalid commit list.");
  const context = await assertRepository(repository);
  const output = await git(context.location, context.root, [
    "log", "--no-walk=unsorted", "--format=%x01%H", "-z", "--name-status", "-M", ...unique, "--",
  ]);
  const paths = new Map<string, string[]>();
  for (const chunk of output.stdout.split("\x01")) {
    const tokens = chunk.split("\0");
    const sha = tokens[0]?.trim();
    if (!sha) continue;
    const files: string[] = [];
    for (let index = 1; index < tokens.length; index++) {
      
      const status = tokens[index].replace(/^\n/, "");
      if (!status) break;
      const first = tokens[++index];
      const renamed = status.startsWith("R") || status.startsWith("C");
      const second = renamed ? tokens[++index] : undefined;
      if (first) files.push(first);
      if (second) files.push(second);
    }
    paths.set(sha, [...new Set(files)]);
  }
  return paths;
}

export async function gitCommitDetail(repository: RepositoryInput, id: string): Promise<GitCommitDetail> {
  if (!/^[a-f0-9]{40,64}$/i.test(id)) throw new GitWorkspaceError("A full commit SHA is required.");
  const context = await assertRepository(repository);
  const run = (args: string[]) => git(context.location, context.root, args);
  const metadata = await run(["show", "-s", "--format=%H%x00%P%x00%s%x00%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%B", id, "--"]);
  const [sha, parents, subject, author, authorEmail, authoredAt, committer, committerEmail, committedAt, ...message] = metadata.stdout.split("\0");
  const names = await run(["diff-tree", "--root", "--no-commit-id", "-r", "--name-status", "-z", "-M", ...(parents ? [parents.split(" ")[0], id] : [id]), "--"]);
  const tokens = names.stdout.split("\0");
  const files: GitCommitDetail["files"] = [];
  for (let i = 0; tokens[i];) {
    const status = tokens[i++];
    const first = tokens[i++];
    if (status.startsWith("R") || status.startsWith("C")) files.push({ status, previousPath: first, path: tokens[i++] });
    else files.push({ status, path: first });
  }
  const diff = parents
    ? await run(["diff", "--no-ext-diff", "--no-textconv", "-M", parents.split(" ")[0], id, "--"])
    : await run(["show", "--format=", "--no-ext-diff", "--no-textconv", "-M", id, "--"]);
  return { id: sha, parents: parents.split(" ").filter(Boolean), subject, author, authorEmail, authoredAt, committer, committerEmail, committedAt, message: message.join("\0").replace(/\n$/, ""), refs: [], rebase: false, files, diff: diff.stdout };
}

export class GitWorkspaceError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "GitWorkspaceError";
  }
}

async function historyOperation(context: RepositoryContext): Promise<GitActionResult["operation"]> {
  const gitDir = (await git(context.location, context.root, ["rev-parse", "--absolute-git-dir"])).stdout.trim();
  const markers = [["rebase-merge", "rebase"], ["rebase-apply", "rebase"], ["MERGE_HEAD", "merge"], ["CHERRY_PICK_HEAD", "cherry-pick"]] as const;
  const exists = await Promise.all(markers.map(([marker]) => pathExists(context.location, context.root, pathApi(context.location).join(gitDir, marker))));
  for (let index = 0; index < markers.length; index++) if (exists[index]) return markers[index][1];
  return null;
}

export async function gitHistoryState(repository: RepositoryInput): Promise<GitActionResult> {
  const context = await assertRepository(repository);
  const run = (args: string[]) => git(context.location, context.root, args);
  let head = "";
  try { head = (await run(["rev-parse", "--verify", "HEAD"])).stdout.trim(); } catch {  }
  return { head, branch: (await run(["branch", "--show-current"])).stdout.trim(), operation: await historyOperation(context), conflicts: (await run(["diff", "--name-only", "--diff-filter=U", "-z"])).stdout.split("\0").filter(Boolean), output: "" };
}


export function gitHistoryConflict(repository: RepositoryInput, filename: string, save?: MergeFileSave, slice?: undefined, signal?: AbortSignal): Promise<MergeFile>;
export function gitHistoryConflict(repository: RepositoryInput, filename: string, save: undefined, slice: MergeFileSliceInput, signal?: AbortSignal): Promise<MergeFileSlice>;
export async function gitHistoryConflict(repository: RepositoryInput, filename: string, save?: MergeFileSave, slice?: MergeFileSliceInput, signal?: AbortSignal) {
  const context = await assertRepository(repository);
  return withRepositoryLock(context, async () => {
    const run = (args: string[]) => git(context.location, context.root, args);
    const [head, branch, operation, unmerged] = await Promise.all([
      run(['rev-parse', '--verify', 'HEAD']), run(['branch', '--show-current']), historyOperation(context),
      run(['--literal-pathspecs', 'ls-files', '--unmerged', '-z', '--', filename]),
    ]);
    const state = { head: head.stdout.trim(), branch: branch.stdout.trim(), operation };
    if (!state.operation || !unmerged.stdout) throw new GitWorkspaceError('Active conflict not found.', 404);
    const source = (await run(["rev-parse", state.operation === "merge" ? "MERGE_HEAD" : state.operation === "rebase" ? "REBASE_HEAD" : "CHERRY_PICK_HEAD"])).stdout.trim().split("\n")[0];
    const id = createHash("sha256").update(JSON.stringify(context)).update(state.head).update(source).update(filename).digest("hex");
    const manifestId = createHash('sha256').update(JSON.stringify(context)).update(state.head).update(source).digest('hex');
    const mr: MergeRequest = { id: manifestId, projectId: "git-workbench", title: "Working tree conflict", target: state.branch || "HEAD", targetOid: state.head, strategy: "merge_commit", steps: [{ branch: "incoming", oid: source, status: "conflicted" }], status: "conflicted", version: 1, currentStep: 0, worktree: context.root, location: context.location, repository: context.root, commonDir: context.root, autoFinalize: false, allowCheckedOutTarget: true, events: [], createdAt: "", updatedAt: "" };
    const store = new GitMrStore();
    try {
      if (slice) {
        const result = await readMergeFileSlice(mr, fileId(filename), slice, signal);
        if (result.revision !== slice.expectedRevision) throw new GitWorkspaceError('Conflict file changed. Reload before reading another page.', 409);
        return result;
      }
      if (save) {
        const previous = await writeMergeFile(mr, fileId(filename), save);
        if (save.resolve) return { ...previous, conflicted: false, result: save.content ?? (save.choice === "target" ? previous.target : save.choice === "source" ? previous.source : "") };
      }
      const result = await readMergeFile(mr, fileId(filename), false, signal);
      result.targetLabel = state.operation === "rebase" ? "当前基底 · stage 2" : `${state.branch || "HEAD"} · 本地`;
      result.sourceLabel = state.operation === "rebase" ? "重放提交 · stage 3" : `${source.slice(0, 8)} · 来源`;
      if (save?.resolutionState) await store.write("history-drafts", { id, projectId: "git-workbench", revision: result.revision, resolutionState: save.resolutionState });
      else if (!save) {
        const draft = await store.read<{ revision: string; resolutionState: unknown }>("history-drafts", id).catch(() => null);
        if (draft?.revision === result.revision) result.resolutionState = draft.resolutionState;
      }
      return result;
    } catch (error) {
      if (error instanceof Error && "status" in error) throw new GitWorkspaceError(error.message, Number(error.status));
      throw error;
    }
  });
}

export async function gitHistoryAction(repository: RepositoryInput, input: GitActionInput): Promise<GitActionResult> {
  const context = await assertRepository(repository);
  return withRepositoryLock(context, async () => {
    const run = (args: string[]) => git(context.location, context.root, ["-c", "core.editor=true", "-c", "sequence.editor=true", ...args]);
    const head = (await run(["rev-parse", "HEAD"])).stdout.trim();
    if (head !== input.expectedHead) throw new GitWorkspaceError("HEAD changed. Refresh before performing this operation.", 409);
    const operation = await historyOperation(context);
    let args: string[];
    if (input.action === "continue" || input.action === "abort") {
      if (!operation) throw new GitWorkspaceError("No Git operation is in progress.", 409);
      if (input.action === "abort" && !input.confirmed) throw new GitWorkspaceError("Confirm aborting this operation.");
      args = [operation, `--${input.action}`];
    } else if (input.action === "fetch") {
      args = ["fetch", "--all", "--prune"];
    } else {
      await assertCheckoutSafe(context);
      if (!input.confirmed) throw new GitWorkspaceError("Confirm the target and working tree before changing Git state.");
      if (!input.target || (!/^[a-f0-9]{40,64}$/i.test(input.target) && !/^refs\/(heads|remotes|tags)\//.test(input.target)))
        throw new GitWorkspaceError("Select a full commit SHA or fully qualified ref.");
      const target = (await run(["rev-parse", "--verify", "--end-of-options", `${input.target}^{commit}`])).stdout.trim();
      if (input.action === "reset") {
        if (!["soft", "mixed", "hard"].includes(input.resetMode ?? "")) throw new GitWorkspaceError("Select a reset mode.");
        args = ["reset", `--${input.resetMode}`, target];
      } else if (input.action === "track") {
        if (!input.target.startsWith("refs/remotes/") || !input.branch) throw new GitWorkspaceError("Select a remote branch and a local branch name.");
        await assertBranchName(context, input.branch);
        if (await branchExists(context, input.branch)) throw new GitWorkspaceError("Local branch already exists.", 409);
        args = ["switch", "-c", input.branch, "--track", input.target];
      } else if (input.action === "merge") args = ["merge", "--no-edit", target];
      else if (input.action === "rebase") args = ["rebase", target];
      else if (input.action === "cherry-pick") args = ["cherry-pick", target];
      else throw new GitWorkspaceError("Unknown Git action.");
    }
    let output = "";
    try { const result = await run(args); output = result.stdout + result.stderr; }
    catch (error) {
      if (!await historyOperation(context)) throw error;
      output = error instanceof Error ? error.message : String(error);
    }
    return {
      head: (await run(["rev-parse", "HEAD"])).stdout.trim(),
      branch: (await run(["branch", "--show-current"])).stdout.trim(),
      operation: await historyOperation(context),
      conflicts: (await run(["diff", "--name-only", "--diff-filter=U", "-z"])).stdout.split("\0").filter(Boolean),
      output,
    };
  });
}

interface RawWorktree {
  path: string;
  head: string;
  branch: string | null;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
}

interface GitOutput {
  stdout: string;
  stderr: string;
}
interface RepositoryContext {
  location: WorkspaceLocation;
  root: string;
}

const asLocation = (input: RepositoryInput): WorkspaceLocation =>
  typeof input === "string" ? { kind: "host", path: input } : input;
const pathApi = (location: WorkspaceLocation) =>
  location.kind === "wsl" ? path.posix : path;

async function execute(
  location: WorkspaceLocation,
  cwd: string,
  command: string,
  args: string[],
): Promise<GitOutput> {
  try {
    if (location.kind === "wsl") {
      const spec = wslCommandSpec(location.distribution, cwd, command, args);
      const result = await execFileAsync(spec.command, spec.args, {
        encoding: "buffer",
        maxBuffer: 4 * 1024 * 1024,
        timeout: 30_000,
        windowsHide: true,
      });
      return {
        stdout: decodeWslOutput(result.stdout as unknown as Buffer),
        stderr: decodeWslOutput(result.stderr as unknown as Buffer),
      };
    }
    const result = await execFileAsync(command, args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
      timeout: 30_000,
      windowsHide: true,
    });
    return { stdout: String(result.stdout), stderr: String(result.stderr) };
  } catch (error) {
    const typed = error as Error & {
      stderr?: string | Buffer;
      code?: string | number;
    };
    const stderr = Buffer.isBuffer(typed.stderr)
      ? decodeWslOutput(typed.stderr)
      : typed.stderr;
    const detail = stderr?.trim() || typed.message;
    throw new GitWorkspaceError(
      detail || "Git command failed.",
      typed.code === "ENOENT" ? 503 : 400,
    );
  }
}

const git = (location: WorkspaceLocation, cwd: string, args: string[]) =>
  execute(location, cwd, "git", args);

async function canonical(
  location: WorkspaceLocation,
  input: string,
): Promise<string> {
  if (location.kind === "wsl") {
    const normalized = await canonicalizeWorkspaceLocation({
      ...location,
      path: input,
    });
    return normalized.path;
  }
  return path.normalize(await realpath(input));
}

function normalized(location: WorkspaceLocation, input: string): string {
  const api = pathApi(location);
  return api.normalize(api.resolve(input));
}

function samePath(
  location: WorkspaceLocation,
  left: string,
  right: string,
): boolean {
  const api = pathApi(location);
  const a = api.normalize(left);
  const b = api.normalize(right);
  return location.kind === "host" && process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function isInside(
  location: WorkspaceLocation,
  parent: string,
  child: string,
): boolean {
  const api = pathApi(location);
  const relative = api.relative(parent, child);
  return (
    relative === "" || (!relative.startsWith("..") && !api.isAbsolute(relative))
  );
}

async function pathExists(
  location: WorkspaceLocation,
  cwd: string,
  candidate: string,
): Promise<boolean> {
  if (location.kind === "wsl") {
    try {
      await execute(location, cwd, "test", ["-e", candidate]);
      return true;
    } catch {
      return false;
    }
  }
  return access(path.resolve(cwd, candidate)).then(
    () => true,
    () => false,
  );
}

function parseWorktrees(
  output: string,
  location: WorkspaceLocation,
): RawWorktree[] {
  const records: RawWorktree[] = [];
  let current: Partial<RawWorktree> = {};
  const flush = () => {
    if (current.path && current.head)
      records.push({
        path: pathApi(location).normalize(current.path),
        head: current.head,
        branch: current.branch ?? null,
        detached: current.detached ?? false,
        locked: current.locked ?? false,
        prunable: current.prunable ?? false,
      });
    current = {};
  };
  for (const field of output.split("\0")) {
    if (!field) {
      flush();
      continue;
    }
    const space = field.indexOf(" ");
    const key = space === -1 ? field : field.slice(0, space);
    const value = space === -1 ? "" : field.slice(space + 1);
    if (key === "worktree") current.path = value;
    else if (key === "HEAD") current.head = value;
    else if (key === "branch")
      current.branch = value.replace(/^refs\/heads\//, "");
    else if (key === "detached") current.detached = true;
    else if (key === "locked") current.locked = true;
    else if (key === "prunable") current.prunable = true;
  }
  flush();
  return records;
}

async function rawWorktrees(
  context: RepositoryContext,
): Promise<RawWorktree[]> {
  const { stdout } = await git(context.location, context.root, [
    "worktree",
    "list",
    "--porcelain",
    "-z",
  ]);
  return Promise.all(
    parseWorktrees(stdout, context.location).map(async (item) => ({
      ...item,
      path: item.prunable
        ? normalized(context.location, item.path)
        : await canonical(context.location, item.path).catch(() =>
            normalized(context.location, item.path),
          ),
    })),
  );
}

async function assertRepository(
  input: RepositoryInput,
): Promise<RepositoryContext> {
  let location: WorkspaceLocation;
  try {
    location = await canonicalizeWorkspaceLocation(asLocation(input));
  } catch {
    throw new GitWorkspaceError("The project workspace does not exist.", 404);
  }
  const { stdout } = await git(location, location.path, [
    "rev-parse",
    "--show-toplevel",
  ]);
  if (!stdout.trim())
    throw new GitWorkspaceError(
      "The project workspace is not a Git repository.",
      409,
    );
  const root = await canonical(location, stdout.trim());
  return { location: { ...location, path: root }, root };
}

async function assertBranchName(
  context: RepositoryContext,
  branch: string,
): Promise<void> {
  if (!branch.trim() || branch.trim() !== branch)
    throw new GitWorkspaceError("Branch name is invalid.");
  await git(context.location, context.root, [
    "check-ref-format",
    "--branch",
    branch,
  ]);
}

async function branchExists(
  context: RepositoryContext,
  branch: string,
): Promise<boolean> {
  try {
    await git(context.location, context.root, [
      "show-ref",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ]);
    return true;
  } catch {
    return false;
  }
}

async function managedWorktreePath(
  location: WorkspaceLocation,
  projectId: string,
  branch: string,
): Promise<string> {
  const slug =
    branch
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "branch";
  const suffix = createHash("sha256").update(branch).digest("hex").slice(0, 8);
  if (location.kind === "wsl") {
    const home = await wslHomeDirectory(location.distribution);
    return path.posix.join(
      home,
      ".local",
      "share",
      "synax",
      "worktrees",
      projectId,
      `${slug}-${suffix}`,
    );
  }
  return path.resolve(DATA_ROOT, "worktrees", projectId, `${slug}-${suffix}`);
}

async function ensureParent(
  location: WorkspaceLocation,
  destination: string,
): Promise<void> {
  const parent = pathApi(location).dirname(destination);
  if (location.kind === "wsl")
    await execute(location, "/", "mkdir", ["-p", "--", parent]);
  else await mkdir(parent, { recursive: true });
}

async function withRepositoryLock<T>(
  context: RepositoryContext,
  action: () => Promise<T>,
): Promise<T> {
  const key = `${context.location.kind}:${context.location.kind === "wsl" ? context.location.distribution.toLowerCase() : ""}:${context.root}`;
  const previous = operationQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = previous.then(() => current);
  operationQueues.set(key, queued);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (operationQueues.get(key) === queued) operationQueues.delete(key);
  }
}


const STATUS_READER_LIMIT = 4;

const STATUS_SLOT_WAIT_MS = 30_000;
let statusReaders = 0;
const statusWaiters: Array<() => void> = [];


function acquireStatusSlot(signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (statusReaders < STATUS_READER_LIMIT) {
    statusReaders++;
    return Promise.resolve(true);
  }
  return new Promise<boolean>(resolve => {
    const settle = (acquired: boolean) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abandon);
      resolve(acquired);
    };
    
    const grant = () => settle(true);
    const abandon = () => {
      const index = statusWaiters.indexOf(grant);
      if (index >= 0) statusWaiters.splice(index, 1);
      settle(false);
    };
    const timer = setTimeout(abandon, STATUS_SLOT_WAIT_MS);
    timer.unref?.();
    signal?.addEventListener("abort", abandon, { once: true });
    statusWaiters.push(grant);
  });
}

function releaseStatusSlot(): void {
  const next = statusWaiters.shift();
  if (next) next(); else statusReaders--;
}

async function inspectWorktreeStatus(context: RepositoryContext, worktreePath: string, signal?: AbortSignal): Promise<boolean | null> {
  if (!(await acquireStatusSlot(signal))) return null;
  try {
    if (signal?.aborted) return null;
    const result = await git(context.location, worktreePath, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal"]);
    return Boolean(result.stdout.trim());
  } catch { return null; }
  finally { releaseStatusSlot(); }
}


export function statusGateStateForTests() {
  return { readers: statusReaders, waiters: statusWaiters.length };
}

export async function listGitWorkspaces(
  repositoryPath: RepositoryInput,
  projectId: string,
  sessionCounts: ReadonlyMap<string, number> = new Map(),
  activeSessionCounts: ReadonlyMap<string, number> = sessionCounts,
  options: {
    includeHistory?: boolean;
    inspectStatus?: boolean;
    includeRemoteBranches?: boolean;
    
    signal?: AbortSignal;
  } = {},
): Promise<GitWorkspaceSummary> {
  const context = await assertRepository(repositoryPath);
  const worktrees = await rawWorktrees(context);
  if (!worktrees.length)
    throw new GitWorkspaceError("Git did not report any worktrees.", 409);
  const managedRootInput = pathApi(context.location).dirname(
    await managedWorktreePath(context.location, projectId, "branch"),
  );
  const managedRoot = await canonical(context.location, managedRootInput).catch(
    () => normalized(context.location, managedRootInput),
  );
  const canonicalSessionCounts = new Map<string, number>();
  const canonicalActiveCounts = new Map<string, number>();
  await Promise.all([...activeSessionCounts].map(async ([workDir, count]) => {
    const key = await canonical(context.location, workDir).catch(() => normalized(context.location, workDir));
    canonicalActiveCounts.set(key, (canonicalActiveCounts.get(key) ?? 0) + count);
  }));
  await Promise.all(
    [...sessionCounts].map(async ([workDir, count]) => {
      const key = await canonical(context.location, workDir).catch(() =>
        normalized(context.location, workDir),
      );
      canonicalSessionCounts.set(
        key,
        (canonicalSessionCounts.get(key) ?? 0) + count,
      );
    }),
  );
  const branchPaths = new Map(
    worktrees
      .filter((item) => item.branch)
      .map((item) => [item.branch!, item.path]),
  );
  const { stdout } = await git(context.location, context.root, [
    "for-each-ref",
    "--format=%(refname:short)%00%(objectname)%00%(upstream:short)",
    "refs/heads",
  ]);
  const branches = stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [name, head, upstream = ""] = line.split("\0");
      return {
        name,
        head,
        upstream: upstream || null,
        checkedOutPath: branchPaths.get(name) ?? null,
      };
    });
  const checkoutBranch = branches.find(
    (branch) => branch.checkedOutPath === context.root,
  );
  let ahead = 0;
  let behind = 0;
  if (checkoutBranch?.upstream) {
    try {
      ahead = Number(
        (
          await git(context.location, context.root, [
            "rev-list",
            "--count",
            `${checkoutBranch.upstream}..${checkoutBranch.name}`,
          ])
        ).stdout.trim() || "0",
      );
    } catch {
      
      ahead = 0;
    }
    try {
      behind = Number(
        (
          await git(context.location, context.root, [
            "rev-list",
            "--count",
            `HEAD..${checkoutBranch.upstream}`,
          ])
        ).stdout.trim() || "0",
      );
    } catch {
      
      behind = 0;
    }
  }
  const commitLog = options.includeHistory === false ? { stdout: "" } : await git(context.location, context.root, [
    "log",
    "--branches",
    "--full-history",
    "--topo-order",
    "-n",
    "180",
    "--date=iso-strict",
    "--format=%H%x00%P%x00%s%x00%an%x00%aI%x1e",
  ]);
  let rebaseIds = new Set<string>();
  try {
    if (options.includeHistory !== false) {
    const reflog = await git(context.location, context.root, [
      "reflog",
      "--all",
      "--date=iso-strict",
      "--format=%H%x00%gs%x1e",
      "-n",
      "300",
    ]);
    rebaseIds = new Set(
      reflog.stdout
        .split("\x1e")
        .map((record) => record.trim())
        .filter(Boolean)
        .filter((record) => /\brebase\b/i.test(record))
        .map((record) => record.split("\0", 1)[0]),
    );
    }
  } catch {
  }
  const commits = commitLog.stdout
    .split("\x1e")
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [id, parents = "", subject, author, authoredAt] = record.split("\0");
      return {
        id,
        parents: parents ? parents.split(" ") : [],
        subject,
        author,
        authoredAt,
        refs: branches.filter((branch) => branch.head === id).map((branch) => branch.name),
        rebase: rebaseIds.has(id),
      };
    });
  const dirtyResults = await Promise.all(worktrees.map(item =>
    options.inspectStatus === false || item.prunable
      ? Promise.resolve(null)
      : inspectWorktreeStatus(context, item.path, options.signal),
  ));
  const remoteBranches = options.includeRemoteBranches
    ? await listGitRemoteBranches(context.location)
    : [];
  return {
    repositoryRoot: worktrees[0].path,
    defaultPath: context.root,
    checkout: {
      branch: checkoutBranch?.name ?? null,
      upstream: checkoutBranch?.upstream ?? null,
      ahead,
      behind,
    },
    branches,
    ...(options.includeRemoteBranches ? { remoteBranches } : {}),
    commits,
    worktrees: worktrees.map((item, index) => ({
      ...item,
      primary: index === 0,
      managed: isInside(context.location, managedRoot, item.path),
      dirty: dirtyResults[index] ?? false,
      statusKnown: dirtyResults[index] !== null,
      activeSessionCount: [...canonicalActiveCounts].reduce((total, [candidate, count]) =>
        total + (samePath(context.location, item.path, candidate) || isInside(context.location, item.path, candidate) ? count : 0), 0),
      sessionCount:
        canonicalSessionCounts.get(
          pathApi(context.location).normalize(item.path),
        ) ?? 0,
    })),
  };
}






export async function listGitRemoteBranches(
  repositoryPath: RepositoryInput,
): Promise<GitRemoteBranchSummary[]> {
  const context = await assertRepository(repositoryPath);
  const { stdout } = await git(context.location, context.root, [
    "for-each-ref",
    "--format=%(refname:short)%00%(symref)",
    "refs/remotes",
  ]);
  return stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .flatMap((line): GitRemoteBranchSummary[] => {
      const [name, symref = ""] = line.split("\0");
      const separator = name.indexOf("/");
      if (symref || separator <= 0) return [];
      return [
        {
          name,
          remote: name.slice(0, separator),
          branch: name.slice(separator + 1),
        },
      ];
    });
}




export async function setGitBranchUpstream(
  repositoryPath: RepositoryInput,
  branch: string,
  upstream: string,
): Promise<void> {
  const context = await assertRepository(repositoryPath);
  return withRepositoryLock(context, async () => {
    await assertBranchName(context, branch);
    if (!(await branchExists(context, branch)))
      throw new GitWorkspaceError(`Branch "${branch}" does not exist.`, 404);
    if (!/^[^/\s]+\/\S+$/.test(upstream))
      throw new GitWorkspaceError(`"${upstream}" is not a remote branch.`, 400);
    const known = (await listGitRemoteBranches(repositoryPath)).some(
      (item) => item.name === upstream,
    );
    if (!known)
      throw new GitWorkspaceError(
        `Remote branch "${upstream}" was not found. Fetch the remote first.`,
        404,
      );
    await git(context.location, context.root, [
      "branch",
      `--set-upstream-to=${upstream}`,
      branch,
    ]);
  });
}

export async function createGitWorktree(
  repositoryPath: RepositoryInput,
  projectId: string,
  input: { branch: string; createBranch?: boolean; startPoint?: string },
): Promise<GitWorktreeSummary> {
  const context = await assertRepository(repositoryPath);
  return withRepositoryLock(context, async () => {
    await assertBranchName(context, input.branch);
    const existing = await rawWorktrees(context);
    if (existing.some((item) => item.branch === input.branch))
      throw new GitWorkspaceError(
        `Branch "${input.branch}" is already checked out in a worktree.`,
        409,
      );
    const exists = await branchExists(context, input.branch);
    if (input.createBranch && exists)
      throw new GitWorkspaceError(
        `Branch "${input.branch}" already exists.`,
        409,
      );
    if (!input.createBranch && !exists)
      throw new GitWorkspaceError(
        `Branch "${input.branch}" does not exist.`,
        404,
      );
    const destination = await managedWorktreePath(
      context.location,
      projectId,
      input.branch,
    );
    await ensureParent(context.location, destination);
    const args = ["worktree", "add"];
    if (input.createBranch) args.push("-b", input.branch);
    args.push(
      destination,
      input.createBranch ? input.startPoint?.trim() || "HEAD" : input.branch,
    );
    await git(context.location, context.root, args);
    if (context.location.kind !== "wsl") await ensureNoSpotlightIndex(destination);
    const canonicalDestination = await canonical(context.location, destination);
    const summary = await listGitWorkspaces(context.location, projectId, undefined, undefined, { includeHistory: false });
    const created = summary.worktrees.find((item) =>
      samePath(context.location, item.path, canonicalDestination),
    );
    if (!created)
      throw new GitWorkspaceError(
        "Git created the worktree but it could not be listed.",
        500,
      );
    return created;
  });
}


export async function createDetachedGitWorktree(
  repositoryPath: RepositoryInput,
  projectId: string,
): Promise<GitWorktreeSummary> {
  const context = await assertRepository(repositoryPath);
  return withRepositoryLock(context, async () => {
    const destination = await managedWorktreePath(
      context.location,
      projectId,
      `session-${randomUUID()}`,
    );
    await ensureParent(context.location, destination);
    await git(context.location, context.root, [
      "worktree", "add", "--detach", destination, "HEAD",
    ]);
    if (context.location.kind !== "wsl") await ensureNoSpotlightIndex(destination);
    const canonicalDestination = await canonical(context.location, destination);
    const summary = await listGitWorkspaces(context.location, projectId, undefined, undefined, { includeHistory: false });
    const created = summary.worktrees.find((item) =>
      samePath(context.location, item.path, canonicalDestination),
    );
    if (!created)
      throw new GitWorkspaceError(
        "Git created the worktree but it could not be listed.", 500,
      );
    return created;
  });
}

export interface WorktreeSessionUsage {
  sessionCounts: ReadonlyMap<string, number>;
  activeSessionCounts: ReadonlyMap<string, number>;
}
export type ReadWorktreeSessionUsage = () => WorktreeSessionUsage | Promise<WorktreeSessionUsage>;

export async function previewGitWorktreePath(repository: RepositoryInput, projectId: string, branch: string): Promise<{ path: string }> {
  const context = await assertRepository(repository);
  await assertBranchName(context, branch);
  return { path: await managedWorktreePath(context.location, projectId, branch) };
}

export async function previewGitWorktreeCleanup(repository: RepositoryInput, projectId: string, readUsage?: ReadWorktreeSessionUsage): Promise<GitWorktreeCleanupPreview> {
  const usage = await readUsage?.();
  const summary = await listGitWorkspaces(repository, projectId, usage?.sessionCounts, usage?.activeSessionCounts, { includeHistory: false });
  const result: GitWorktreeCleanupPreview = { candidates: [], retained: [] };
  for (const worktree of summary.worktrees) {
    const reasons = cleanupReasons(worktree);
    if (reasons.length) result.retained.push({ worktree, reasons });
    else result.candidates.push(worktree);
  }
  return result;
}

function validateCleanupPaths(paths: string[]): void {
  if (!Array.isArray(paths) || paths.length > MAX_WORKTREE_CLEANUP_PATHS || paths.some(value => typeof value !== "string" || !value.length || value.length > 4096 || value.includes("\0")))
    throw new GitWorkspaceError("Invalid worktree path list.");
}

const DIRTY_REMOVAL_REFUSAL = /contains modified or untracked files/i;










export async function cleanupGitWorktrees(repository: RepositoryInput, projectId: string, paths: string[], readUsage?: ReadWorktreeSessionUsage): Promise<GitWorktreeCleanupResponse> {
  validateCleanupPaths(paths);
  const requested = [...new Set(paths)];
  const results: GitWorktreeCleanupResponse["results"] = [];
  if (!requested.length) return { results };
  const context = await assertRepository(repository);
  await withRepositoryLock(context, async () => {
    const usage = await readUsage?.();
    const summary = await listGitWorkspaces(context.location, projectId, usage?.sessionCounts, usage?.activeSessionCounts, { includeHistory: false, inspectStatus: false });
    for (const worktreePath of requested) {
      const requestedPath = await canonical(context.location, worktreePath).catch(() => normalized(context.location, worktreePath));
      const target = summary.worktrees.find(item => samePath(context.location, item.path, requestedPath));
      if (!target) {
        results.push({ path: worktreePath, branch: null, status: "skipped", reason: "该路径不是本仓库的工作树。" });
        continue;
      }
      const blocked = target.primary
        ? "主工作树不可删除"
        : target.locked
          ? "工作树已锁定"
          : target.prunable
            ? "工作树目录缺失，请改用清理记录"
            : (target.activeSessionCount ?? 0) > 0
              ? "工作树仍被活跃会话占用"
              : null;
      if (blocked) {
        results.push({ path: worktreePath, branch: target.branch, status: "skipped", reason: blocked });
        continue;
      }
      try {
        await git(context.location, context.root, ["worktree", "remove", "--", target.path]);
        results.push({ path: worktreePath, branch: target.branch, status: "removed" });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        results.push(DIRTY_REMOVAL_REFUSAL.test(detail)
          ? { path: worktreePath, branch: target.branch, status: "skipped", reason: "工作树在确认后出现了未提交修改，已跳过。" }
          : { path: worktreePath, branch: target.branch, status: "failed", reason: detail });
      }
    }
  });
  return { results };
}

export async function removeGitWorktree(
  repositoryPath: RepositoryInput,
  projectId: string,
  worktreePath: string,
  options: { force?: boolean; inUsePaths?: ReadonlySet<string>; readUsage?: ReadWorktreeSessionUsage; onTarget?: (target: GitWorktreeSummary) => void } = {},
): Promise<void> {
  const context = await assertRepository(repositoryPath);
  await withRepositoryLock(context, async () => {
    const requested = await canonical(context.location, worktreePath).catch(
      () => normalized(context.location, worktreePath),
    );
    const usage = await options.readUsage?.();
    const summary = await listGitWorkspaces(context.location, projectId, usage?.sessionCounts, usage?.activeSessionCounts, { includeHistory: false });
    const target = summary.worktrees.find((item) =>
      samePath(context.location, item.path, requested),
    );
    if (!target)
      throw new GitWorkspaceError(
        "The selected path is not a worktree of this project.",
        404,
      );
    options.onTarget?.(target);
    
    const reasons = cleanupReasons(target).filter((reason) =>
      !(options.force && reason === WORKTREE_DIRTY_REASON),
    );
    if (reasons.length) throw new GitWorkspaceError(reasons.join("；"), 409);
    const latestUsage = await options.readUsage?.();
    const livePaths = [...(latestUsage?.activeSessionCounts ?? [])].filter(([, count]) => count > 0).map(([candidate]) => candidate);
    const inUsePaths = await Promise.all(
      [...(options.inUsePaths ?? []), ...livePaths].map((candidate) =>
        canonical(context.location, candidate).catch(() =>
          normalized(context.location, candidate),
        ),
      ),
    );
    if (
      inUsePaths.some((candidate) =>
        samePath(context.location, candidate, target.path) || isInside(context.location, target.path, candidate),
      )
    )
      throw new GitWorkspaceError(
        "This worktree is referenced by one or more sessions.",
        409,
      );
    await git(context.location, context.root, [
      "worktree",
      "remove",
      ...(options.force ? ["--force"] : []),
      "--",
      target.path,
    ]);
  });
}


export async function listWorktreeChanges(repository: RepositoryInput, worktreePath: string): Promise<GitWorktreeChanges> {
  const context = await assertRepository(repository);
  const requested = await canonical(context.location, worktreePath).catch(() => normalized(context.location, worktreePath));
  const target = (await rawWorktrees(context)).find((item) => samePath(context.location, item.path, requested));
  if (!target) throw new GitWorkspaceError("The selected path is not a worktree of this project.", 404);
  if (target.prunable) throw new GitWorkspaceError("The worktree directory is missing.", 409);
  const { stdout } = await git(context.location, target.path, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=normal"]);
  const entries = stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => ({ code: line.slice(0, 2).trim() || "?", path: line.slice(3) }));
  return {
    path: worktreePath,
    entries: entries.slice(0, MAX_WORKTREE_CHANGE_ENTRIES),
    total: entries.length,
    truncated: entries.length > MAX_WORKTREE_CHANGE_ENTRIES,
  };
}


export async function removeMissingGitWorktree(repositoryPath: RepositoryInput, worktreePath: string): Promise<void> {
  const context = await assertRepository(repositoryPath);
  await withRepositoryLock(context, async () => {
    const requested = normalized(context.location, worktreePath);
    const worktrees = await rawWorktrees(context);
    const index = worktrees.findIndex(item => samePath(context.location, item.path, requested));
    if (index < 0) throw new GitWorkspaceError('The selected path is not a worktree of this project.', 404);
    const target = worktrees[index];
    if (index === 0) throw new GitWorkspaceError('主工作树不可删除', 409);
    if (target.locked) throw new GitWorkspaceError('工作树已锁定', 409);
    let exists: boolean;
    if (context.location.kind === 'wsl') {
      const result = await execute(context.location, context.root, 'sh', ['-c', 'if [ -e "$1" ] || [ -L "$1" ]; then printf present; else printf missing; fi', 'worktree-exists', target.path]);
      exists = result.stdout !== 'missing';
    } else {
      exists = await lstat(target.path).then(() => true, error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
      });
    }
    if (exists || !target.prunable) throw new GitWorkspaceError('工作树目录仍存在，请刷新后使用普通删除。', 409);
    
    await git(context.location, context.root, ['worktree', 'remove', '--', target.path]);
  });
}

export async function pruneGitWorktrees(
  repositoryPath: RepositoryInput,
  confirmedPaths?: string[],
  readUsage?: ReadWorktreeSessionUsage,
): Promise<void> {
  if (!confirmedPaths) throw new GitWorkspaceError("Preview and confirm the complete prune path list first.", 409);
  validateCleanupPaths(confirmedPaths);
  const context = await assertRepository(repositoryPath);
  await withRepositoryLock(context, async () => {
    const current = (await rawWorktrees(context)).filter(item => item.prunable && !item.locked);
    const expected = new Set(confirmedPaths.map(value => normalized(context.location, value)));
    if (expected.size !== current.length || current.some(item => !expected.has(normalized(context.location, item.path))))
      throw new GitWorkspaceError("Prune preview changed. Refresh and confirm the complete list.", 409);
    const usage = await readUsage?.();
    for (const [candidate, count] of usage?.activeSessionCounts ?? []) {
      const canonicalCandidate = await canonical(context.location, candidate).catch(() => normalized(context.location, candidate));
      if (count > 0 && current.some(item => samePath(context.location, item.path, canonicalCandidate) || isInside(context.location, item.path, canonicalCandidate)))
        throw new GitWorkspaceError("A prunable worktree is still used by an active session.", 409);
    }
    if (current.length) await git(context.location, context.root, ["worktree", "prune", "--expire", "now"]);
  });
}

export async function previewGitWorktreePrune(repository: RepositoryInput): Promise<{ paths: string[] }> {
  const context = await assertRepository(repository);
  return { paths: (await rawWorktrees(context)).filter(item => item.prunable && !item.locked).map(item => item.path) };
}

export async function resolveGitWorkspaceSelection(
  repositoryPath: RepositoryInput,
  projectId: string,
  selection: GitWorkspaceSelection,
): Promise<{
  workDir: string;
  branch: string | null;
  kind: GitWorkspaceSelection["kind"];
  location?: WorkspaceLocation;
}> {
  const context = await assertRepository(repositoryPath);
  if (selection.kind === "default") {
    const summary = await listGitWorkspaces(context.location, projectId, undefined, undefined, { includeHistory: false });
    return {
      workDir: context.root,
      branch:
        summary.worktrees.find((item) =>
          samePath(context.location, item.path, context.root),
        )?.branch ?? null,
      kind: "default",
      location: context.location,
    };
  }
  if (selection.kind === "new-worktree") {
    const created = await createDetachedGitWorktree(context.location, projectId);
    return {
      workDir: created.path,
      branch: null,
      kind: "new-worktree",
      location: { ...context.location, path: created.path },
    };
  }
  if (selection.kind === "worktree") {
    const requested = await canonical(context.location, selection.path).catch(
      () => {
        throw new GitWorkspaceError(
          "The selected worktree does not exist.",
          404,
        );
      },
    );
    const summary = await listGitWorkspaces(context.location, projectId, undefined, undefined, { includeHistory: false });
    const worktree = summary.worktrees.find((item) =>
      samePath(context.location, item.path, requested),
    );
    if (!worktree)
      throw new GitWorkspaceError(
        "The selected path is not a worktree of this project.",
        400,
      );
    if (worktree.prunable)
      throw new GitWorkspaceError(
        "The selected worktree is no longer available.",
        409,
      );
    return {
      workDir: worktree.path,
      branch: worktree.branch,
      kind: "worktree",
      location: { ...context.location, path: worktree.path },
    };
  }
  await assertBranchName(context, selection.branch);
  const summary = await listGitWorkspaces(context.location, projectId, undefined, undefined, { includeHistory: false });
  const branch = summary.branches.find(
    (item) => item.name === selection.branch,
  );
  if (!branch) {
    const remote = (await listGitRemoteBranches(context.location)).find(
      (item) => item.name === selection.branch,
    );
    if (!remote)
      throw new GitWorkspaceError(
        `Branch "${selection.branch}" does not exist.`,
        404,
      );
    const createdRemote = await createGitWorktree(context.location, projectId, {
      branch: remote.branch,
      createBranch: true,
      startPoint: remote.name,
    });
    return {
      workDir: createdRemote.path,
      branch: createdRemote.branch,
      kind: "branch",
      location: { ...context.location, path: createdRemote.path },
    };
  }
  if (branch.checkedOutPath)
    return {
      workDir: branch.checkedOutPath,
      branch: branch.name,
      kind: "branch",
      location: { ...context.location, path: branch.checkedOutPath },
    };
  const created = await createGitWorktree(context.location, projectId, {
    branch: branch.name,
  });
  return {
    workDir: created.path,
    branch: created.branch,
    kind: "branch",
    location: { ...context.location, path: created.path },
  };
}


export async function countGitCheckoutChanges(
  repositoryPath: RepositoryInput,
): Promise<number> {
  const context = await assertRepository(repositoryPath);
  const { stdout } = await git(context.location, context.root, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
  ]);
  const records = stdout.split("\0").filter(Boolean);
  let count = 0;
  for (let index = 0; index < records.length; index++) {
    const status = records[index].slice(0, 2);
    if (status.includes("R") || status.includes("C")) index++;
    count++;
  }
  return count;
}

async function assertCheckoutSafe(context: RepositoryContext): Promise<void> {
  if (await countGitCheckoutChanges(context.location))
    throw new GitWorkspaceError(
      "Commit or stash uncommitted changes before switching branches.",
      409,
    );
  await assertNoGitOperation(context);
}

async function assertNoGitOperation(context: RepositoryContext): Promise<void> {
  for (const marker of [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "rebase-merge",
    "rebase-apply",
    "BISECT_LOG",
    "sequencer",
  ]) {
    const location = (
      await git(context.location, context.root, ["rev-parse", "--git-path", marker])
    ).stdout.trim();
    if (await pathExists(context.location, context.root, location))
      throw new GitWorkspaceError(
        "A Git operation is in progress. Finish it before switching branches.",
        409,
      );
  }
}


export async function createAndSwitchGitBranch(
  repositoryPath: RepositoryInput,
  branch: string,
  
  startPoint?: string,
): Promise<string> {
  const context = await assertRepository(repositoryPath);
  return withRepositoryLock(context, async () => {
    await assertBranchName(context, branch);
    if (await branchExists(context, branch))
      throw new GitWorkspaceError(`Branch "${branch}" already exists.`, 409);
    await assertNoGitOperation(context);
    
    let base: string | null | undefined;
    if (startPoint) {
      if (!(await branchExists(context, startPoint)))
        throw new GitWorkspaceError(
          `Branch "${startPoint}" does not exist.`,
          400,
        );
      base = startPoint;
    } else {
      base = /^(feature(?:\/|$)|codex\/)/.test(branch)
        ? await branchExists(context, "master") ? "master" : await branchExists(context, "main") ? "main" : null
        : undefined;
    }
    if (base === null) throw new GitWorkspaceError("Feature branches require a local master or main production baseline.", 409);
    await git(context.location, context.root, ["switch", "-c", branch, ...(base ? [base] : [])]);
    return (
      await git(context.location, context.root, ["branch", "--show-current"])
    ).stdout.trim();
  });
}


export async function attachDetachedGitBranch(
  repositoryPath: RepositoryInput,
  branch: string,
): Promise<string> {
  const context = await assertRepository(repositoryPath);
  return withRepositoryLock(context, async () => {
    await assertBranchName(context, branch);
    const current = (
      await git(context.location, context.root, ["branch", "--show-current"])
    ).stdout.trim();
    if (current)
      throw new GitWorkspaceError("This worktree already has a branch.", 409);
    if (await branchExists(context, branch))
      throw new GitWorkspaceError(`Branch "${branch}" already exists.`, 409);
    await assertNoGitOperation(context);
    await git(context.location, context.root, ["switch", "-c", branch]);
    return branch;
  });
}

const REMOTE_NAME = /^[A-Za-z0-9._-]+$/;





async function fetchRemoteRefs(
  context: RepositoryContext,
  remote: string,
): Promise<void> {
  if (!REMOTE_NAME.test(remote))
    throw new GitWorkspaceError("Remote name is invalid.");
  try {
    await git(context.location, context.root, [
      "fetch",
      "--prune",
      "--no-tags",
      remote,
    ]);
  } catch (error) {
    throw new GitWorkspaceError(
      `Could not refresh remote "${remote}" before using it. ${error instanceof Error ? error.message : String(error)}`,
      502,
    );
  }
}

export async function fetchGitRemote(
  repositoryPath: RepositoryInput,
  remote: string,
): Promise<void> {
  await fetchRemoteRefs(await assertRepository(repositoryPath), remote);
}

const statusArgs = [
  "--no-optional-locks",
  "status",
  "--porcelain",
  "-z",
  "--untracked-files=normal",
  "--no-renames",
];



function syncPath(candidate: string): string {
  const value = candidate.trim();
  if (
    !value ||
    value.length > 4096 ||
    value.startsWith("-") ||
    value.startsWith("/") ||
    /^[a-zA-Z]:[\\/]/.test(value) ||
    value.split(/[\\/]/).includes("..") ||
    /[\0\r\n]/.test(value)
  )
    throw new GitWorkspaceError("提交文件路径无效。");
  return value;
}

function parsePorcelainChanges(stdout: string): GitWorktreeChange[] {
  return stdout
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const code = entry.slice(0, 2);
      return {
        path: entry.slice(3),
        code: code.trim() || "?",
        staged: code[0] !== " " && code[0] !== "?",
      };
    });
}

interface CheckoutSyncState {
  head: string;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
}


async function readCheckoutSyncState(
  context: RepositoryContext,
): Promise<CheckoutSyncState> {
  const run = (args: string[]) => git(context.location, context.root, args);
  const head = await run(["rev-parse", "--verify", "HEAD"])
    .then((result) => result.stdout.trim())
    .catch(() => "");
  const branch = (await run(["branch", "--show-current"])).stdout.trim() || null;
  const upstream = branch
    ? await run([
        "for-each-ref",
        "--format=%(upstream:short)",
        `refs/heads/${branch}`,
      ])
        .then((result) => result.stdout.trim() || null)
        .catch(() => null)
    : null;
  const [ahead, behind] =
    upstream && head
      ? await Promise.all([
          countCommitsBetween(context, `${upstream}..${head}`),
          countCommitsBetween(context, `${head}..${upstream}`),
        ])
      : [0, 0];
  return { head, branch, upstream, ahead, behind };
}


async function pushCheckout(
  context: RepositoryContext,
  target: { head: string; upstream: string },
): Promise<{ pushed: number; output: string }> {
  const separator = target.upstream.indexOf("/");
  const remote = separator > 0 ? target.upstream.slice(0, separator) : "";
  const remoteBranch = separator > 0 ? target.upstream.slice(separator + 1) : "";
  if (!REMOTE_NAME.test(remote) || !remoteBranch)
    throw new GitWorkspaceError("上游分支名无效。", 409);
  const run = (args: string[]) => git(context.location, context.root, args);
  const pushed = Number(
    (
      await run(["rev-list", "--count", `${target.upstream}..${target.head}`])
    ).stdout.trim() || "0",
  );
  if (!pushed) throw new GitWorkspaceError("当前分支没有待推送的提交。", 409);
  try {
    const result = await run([
      "push",
      "--porcelain",
      "--no-follow-tags",
      remote,
      `${target.head}:refs/heads/${remoteBranch}`,
    ]);
    return { pushed, output: `${result.stdout}${result.stderr}`.trim() };
  } catch (error) {
    throw new GitWorkspaceError(
      `推送失败：${error instanceof Error ? error.message : String(error)}`,
      502,
    );
  }
}


export async function gitCommitPreview(
  repository: RepositoryInput,
): Promise<GitCommitPreview> {
  const context = await assertRepository(repository);
  const state = await readCheckoutSyncState(context);
  const { stdout } = await git(context.location, context.root, statusArgs);
  const changes = parsePorcelainChanges(stdout);
  return {
    ...state,
    files: changes.slice(0, MAX_WORKTREE_CHANGE_ENTRIES),
    truncated: changes.length > MAX_WORKTREE_CHANGE_ENTRIES,
  };
}


export async function commitGitWorktree(
  repository: RepositoryInput,
  input: GitCommitInput,
): Promise<GitCommitResult> {
  const rawMessage = input.message.trim();
  if (!rawMessage) throw new GitWorkspaceError("请先填写提交说明。");
  if (rawMessage.length > 20_000) throw new GitWorkspaceError("提交说明过长。");
  const message = appendSynaxCoAuthorTrailer(rawMessage);
  const paths =
    input.paths === undefined ? null : [...new Set(input.paths.map(syncPath))];
  if (paths && (!paths.length || paths.length > MAX_WORKTREE_CHANGE_ENTRIES))
    throw new GitWorkspaceError("选择要提交的文件。");
  const context = await assertRepository(repository);
  return withRepositoryLock(context, async () => {
    const run = (args: string[]) => git(context.location, context.root, args);
    const state = await readCheckoutSyncState(context);
    if (!state.head || !state.branch)
      throw new GitWorkspaceError("请先切换到一个具名分支再提交。", 409);
    if (state.head !== input.expectedHead)
      throw new GitWorkspaceError("HEAD 已变化，请刷新后重试。", 409);
    const operation = await historyOperation(context);
    if (operation)
      throw new GitWorkspaceError(
        `请先完成或中止进行中的 ${operation} 操作。`,
        409,
      );
    if (paths) await run(["add", "--all", "--", ...paths]);
    else await run(["add", "--all"]);
    const staged = (await run(["diff", "--cached", "--name-only", "-z"])).stdout
      .split("\0")
      .filter(Boolean);
    if (!staged.length) throw new GitWorkspaceError("没有可提交的改动。", 409);
    
    if (paths) await run(["commit", "--quiet", "-m", message, "--", ...paths]);
    else await run(["commit", "--quiet", "-m", message]);
    const head = (await run(["rev-parse", "HEAD"])).stdout.trim();
    const files = (
      await run(["show", "--pretty=format:", "--name-only", "-z", "--no-renames", "HEAD"])
    ).stdout
      .split("\0")
      .filter(Boolean).length;
    let pushed = false;
    let output = "";
    if (input.push && state.upstream) {
      const publish = await pushCheckout(context, {
        head,
        upstream: state.upstream,
      });
      pushed = true;
      output = publish.output;
    }
    return {
      head,
      branch: state.branch,
      upstream: state.upstream,
      files,
      pushed,
      output,
    };
  });
}


export async function reviewGitPush(
  repository: RepositoryInput,
): Promise<GitPushReview> {
  const context = await assertRepository(repository);
  const state = await readCheckoutSyncState(context);
  if (!state.branch)
    throw new GitWorkspaceError("请先切换到一个具名分支再推送。", 409);
  if (!state.upstream)
    throw new GitWorkspaceError(
      `分支 ${state.branch} 还没有上游分支，请先设置上游后再推送。`,
      409,
    );
  const { stdout } = await git(context.location, context.root, [
    "log",
    "--format=%H%x00%an%x00%aI%x00%s%x1e",
    `${state.upstream}..HEAD`,
  ]);
  const commits = stdout
    .split("\x1e")
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [id, author, authoredAt, subject] = record.split("\0");
      return {
        id,
        subject: subject ?? "",
        author: author ?? "",
        authoredAt: authoredAt ?? "",
      };
    });
  return {
    branch: state.branch,
    upstream: state.upstream,
    head: state.head,
    commits,
  };
}


export async function pushGitWorktree(
  repository: RepositoryInput,
  input: GitPushInput,
): Promise<GitPushResult> {
  const context = await assertRepository(repository);
  return withRepositoryLock(context, async () => {
    const run = (args: string[]) => git(context.location, context.root, args);
    const state = await readCheckoutSyncState(context);
    if (
      !state.head ||
      state.head !== input.expectedHead ||
      state.branch !== input.expectedBranch ||
      state.upstream !== input.expectedUpstream
    )
      throw new GitWorkspaceError(
        "分支或待推送提交已变化，请刷新后重新审阅。",
        409,
      );
    const operation = await historyOperation(context);
    if (operation)
      throw new GitWorkspaceError(
        `请先完成或中止进行中的 ${operation} 操作。`,
        409,
      );
    const publish = await pushCheckout(context, {
      head: state.head,
      upstream: input.expectedUpstream,
    });
    return {
      head: (await run(["rev-parse", "HEAD"])).stdout.trim(),
      branch: input.expectedBranch,
      upstream: input.expectedUpstream,
      pushed: publish.pushed,
      output: publish.output,
    };
  });
}



async function remoteCheckoutBranch(
  context: RepositoryContext,
  remoteRef: string,
): Promise<string> {
  const separator = remoteRef.indexOf("/");
  if (separator <= 0)
    throw new GitWorkspaceError("Remote branch name is invalid.");
  const local = remoteRef.slice(separator + 1);
  await assertBranchName(context, local);
  
  await fetchRemoteRefs(context, remoteRef.slice(0, separator));
  try {
    await git(context.location, context.root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/remotes/${remoteRef}`,
    ]);
  } catch {
    throw new GitWorkspaceError("Remote branch does not exist.", 404);
  }
  if (await branchExists(context, local))
    throw new GitWorkspaceError(`Local branch "${local}" already exists.`, 409);
  return local;
}





export async function switchGitBranch(
  repositoryPath: RepositoryInput,
  branch: string,
  options: { transferChanges?: boolean; remote?: boolean } = {},
): Promise<string> {
  const context = await assertRepository(repositoryPath);
  return withRepositoryLock(context, async () => {
    const target = options.remote
      ? await remoteCheckoutBranch(context, branch)
      : branch;
    await assertBranchName(context, target);
    
    if (!options.remote && !(await branchExists(context, target)))
      throw new GitWorkspaceError("Local branch does not exist.", 404);
    const current = (
      await git(context.location, context.root, ["branch", "--show-current"])
    ).stdout.trim();
    if (current === target) return current;
    await assertNoGitOperation(context);
    const occupied = (await rawWorktrees(context)).find(
      (item) =>
        item.branch === target &&
        !samePath(context.location, item.path, context.root),
    );
    if (occupied)
      throw new GitWorkspaceError(
        "This branch is already checked out in another worktree.",
        409,
      );
    const dirty = await countGitCheckoutChanges(context.location);
    let stashRef: string | undefined;
    if (dirty && !options.transferChanges)
      throw new GitWorkspaceError(
        "Commit or stash uncommitted changes before switching branches.",
        409,
      );
    if (dirty) {
      const marker = `synax-branch-transfer-${randomUUID()}`;
      await git(context.location, context.root, ["stash", "push", "-u", "-m", marker]);
      const stashList = await git(context.location, context.root, [
        "stash",
        "list",
        "--format=%H%x00%s",
        "-1",
      ]);
      const entry = stashList.stdout.split("\0")[0]?.trim();
      if (!entry || !stashList.stdout.includes(marker))
        throw new GitWorkspaceError(
          "Git created no identifiable temporary stash for the branch transfer.",
          500,
        );
      
      stashRef = "stash@{0}";
    }
    try {
      await git(
        context.location,
        context.root,
        options.remote
          ? ["switch", "--no-guess", "-c", target, "--track", branch]
          : ["switch", "--no-guess", target],
      );
      if (stashRef) {
        try {
          await git(context.location, context.root, ["stash", "apply", "--index", stashRef]);
        } catch (error) {
          throw new GitWorkspaceError(
            `已切换到分支“${target}”，但未能完整恢复未提交改动或暂存状态。改动备份仍保留在 ${stashRef}。请先检查 git status 并解决已有冲突；确认工作区状态前，请勿重复应用该 stash。 / Switched to branch "${target}", but restoring local changes or the index failed. The backup remains in ${stashRef}. Inspect git status and resolve any existing conflicts before attempting recovery; do not reapply the stash without checking the working tree. ${error instanceof Error ? error.message : String(error)}`,
            409,
          );
        }
        try {
          await git(context.location, context.root, ["stash", "drop", stashRef]);
        } catch (error) {
          throw new GitWorkspaceError(
            `已切换分支并恢复改动，但未能删除临时备份 ${stashRef}，请勿重复应用。 / The branch changed and local changes were restored, but temporary backup ${stashRef} could not be removed. Do not reapply it. ${error instanceof Error ? error.message : String(error)}`,
            409,
          );
        }
      }
    } catch (error) {
      if (stashRef && error instanceof GitWorkspaceError && error.status === 409)
        throw error;
      throw error;
    }
    return (
      await git(context.location, context.root, ["branch", "--show-current"])
    ).stdout.trim();
  });
}

export type GitUpstreamSyncResult =
  | { status: "up-to-date" }
  | { status: "merged" }
  | { status: "conflicted"; files: string[] };

async function unmergedFiles(context: RepositoryContext): Promise<string[]> {
  try {
    const { stdout } = await git(context.location, context.root, [
      "diff",
      "--name-only",
      "--diff-filter=U",
      "-z",
    ]);
    return stdout.split("\0").filter(Boolean);
  } catch {
    return [];
  }
}








async function mergeRef(
  context: RepositoryContext,
  ref: string,
): Promise<GitUpstreamSyncResult> {
  await assertNoGitOperation(context);
  const before = (
    await git(context.location, context.root, ["rev-parse", "HEAD"])
  ).stdout.trim();
  try {
    await git(context.location, context.root, ["merge", "--no-edit", ref]);
  } catch (error) {
    const conflicts = await unmergedFiles(context);
    if (conflicts.length) return { status: "conflicted", files: conflicts };
    throw error;
  }
  const after = (
    await git(context.location, context.root, ["rev-parse", "HEAD"])
  ).stdout.trim();
  return before === after ? { status: "up-to-date" } : { status: "merged" };
}

export async function mergeGitUpstream(
  repositoryPath: RepositoryInput,
  upstream: string,
): Promise<GitUpstreamSyncResult> {
  const context = await assertRepository(repositoryPath);
  return withRepositoryLock(context, async () => {
    try {
      await git(context.location, context.root, [
        "rev-parse",
        "--verify",
        "--quiet",
        `${upstream}^{commit}`,
      ]);
    } catch {
      return { status: "up-to-date" };
    }
    return mergeRef(context, upstream);
  });
}


async function countCommitsBetween(
  context: RepositoryContext,
  range: string,
): Promise<number> {
  try {
    const value = Number(
      (
        await git(context.location, context.root, [
          "rev-list",
          "--count",
          range,
        ])
      ).stdout.trim(),
    );
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}


async function readDirtyPaths(context: RepositoryContext): Promise<string[]> {
  try {
    const { stdout } = await git(context.location, context.root, [
      "status",
      "--porcelain",
      "-z",
      "--untracked-files=normal",
    ]);
    const entries = stdout.split("\0").filter(Boolean);
    const paths: string[] = [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      paths.push(entry.slice(3));
      if (entry[0] === "R" || entry[0] === "C" || entry[1] === "R") {
        const source = entries[index + 1];
        if (source) {
          paths.push(source);
          index += 1;
        }
      }
    }
    return paths;
  } catch {
    return [];
  }
}

async function readIncomingCommits(
  context: RepositoryContext,
  upstream: string,
  limit = 20,
): Promise<GitRemoteSyncCommit[]> {
  try {
    const { stdout } = await git(context.location, context.root, [
      "log",
      "--format=%H%x00%s%x00%an%x00%aI%x1e",
      `-n`,
      String(limit),
      `HEAD..${upstream}`,
    ]);
    return stdout
      .split("\x1e")
      .map((record) => record.trim())
      .filter(Boolean)
      .map((record) => {
        const [id, subject = "", author = "", authoredAt = ""] =
          record.split("\0");
        return { id, subject, author, authoredAt };
      });
  } catch {
    return [];
  }
}





export async function gitRemoteSyncPreview(
  repository: RepositoryInput,
): Promise<GitRemoteSyncPreview> {
  const context = await assertRepository(repository);
  const state = await readCheckoutSyncState(context);
  const dirtyFiles = await readDirtyPaths(context);
  const commits =
    state.upstream && state.behind > 0
      ? await readIncomingCommits(context, state.upstream)
      : [];
  return { ...state, dirtyFiles, commits };
}








export async function syncGitCheckout(
  repository: RepositoryInput,
  input: GitRemoteSyncInput = {},
): Promise<GitRemoteSyncResult> {
  const context = await assertRepository(repository);
  return withRepositoryLock(context, async () => {
    const headBefore = (
      await git(context.location, context.root, ["rev-parse", "HEAD"])
    ).stdout.trim();
    if (input.expectedHead && headBefore !== input.expectedHead)
      throw new GitWorkspaceError(
        "HEAD changed. Refresh before syncing the branch.",
        409,
      );
    await assertNoGitOperation(context);
    const initial = await readCheckoutSyncState(context);
    if (!initial.upstream)
      throw new GitWorkspaceError(
        "当前分支没有关联远端分支，无法拉取。 / The current branch has no upstream to pull from.",
        409,
      );
    const remote = initial.upstream.split("/")[0] ?? "";
    if (REMOTE_NAME.test(remote)) await fetchRemoteRefs(context, remote);
    const state = await readCheckoutSyncState(context);
    if (state.behind === 0)
      return {
        status: "up-to-date" as const,
        ...state,
        head: headBefore,
        files: [],
      };
    if (state.ahead > 0 && input.strategy !== "merge")
      throw new GitWorkspaceError(
        `本地与远端已分叉（落后 ${state.behind}、领先 ${state.ahead}），需要选择合并更新。 / Diverged from the upstream (${state.behind} behind, ${state.ahead} ahead). Choose a merge update.`,
        409,
      );
    const upstream = state.upstream;
    if (!upstream)
      throw new GitWorkspaceError(
        "当前分支没有关联远端分支，无法拉取。 / The current branch has no upstream to pull from.",
        409,
      );
    const merge = await mergeRef(context, upstream);
    if (merge.status === "conflicted")
      return {
        status: "conflicted" as const,
        ...state,
        head: (
          await git(context.location, context.root, ["rev-parse", "HEAD"])
        ).stdout.trim(),
        files: merge.files,
      };
    const after = await readCheckoutSyncState(context);
    return {
      status: state.ahead === 0 ? ("fast-forward" as const) : ("merged" as const),
      ...after,
      head: (
        await git(context.location, context.root, ["rev-parse", "HEAD"])
      ).stdout.trim(),
      files: [],
    };
  });
}


export async function fetchGitWorkspace(
  repository: RepositoryInput,
): Promise<{ fetchedAt: string }> {
  const context = await assertRepository(repository);
  return withRepositoryLock(context, async () => {
    try {
      await git(context.location, context.root, [
        "fetch",
        "--all",
        "--prune",
        "--no-tags",
      ]);
    } catch (error) {
      throw new GitWorkspaceError(
        `Could not refresh the remotes. / 无法刷新远端引用。 ${error instanceof Error ? error.message : String(error)}`,
        502,
      );
    }
    return { fetchedAt: new Date().toISOString() };
  });
}







export async function mergeGitBranch(
  repositoryPath: RepositoryInput,
  source: string,
): Promise<GitUpstreamSyncResult> {
  const context = await assertRepository(repositoryPath);
  return withRepositoryLock(context, async () => {
    await assertBranchName(context, source);
    if (!(await branchExists(context, source)))
      throw new GitWorkspaceError("Local branch does not exist.", 404);
    const current = (
      await git(context.location, context.root, ["branch", "--show-current"])
    ).stdout.trim();
    if (!current)
      throw new GitWorkspaceError(
        "Check out a local branch before merging into it.",
        409,
      );
    if (current === source)
      throw new GitWorkspaceError(
        `Already on branch "${source}".`,
        409,
      );
    const dirty = await countGitCheckoutChanges(context.location);
    if (dirty)
      throw new GitWorkspaceError(
        "Commit or stash uncommitted changes before merging branches.",
        409,
      );
    return mergeRef(context, source);
  });
}

export interface MergeSessionChangesInput {
  
  workDir: RepositoryInput;
  
  target: RepositoryInput;
  
  paths: string[];
  
  message: string;
}

export interface MergeSessionChangesResult {
  
  commit?: string;
  
  merged: boolean;
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);












export async function mergeSessionChangesInto(
  input: MergeSessionChangesInput,
): Promise<MergeSessionChangesResult> {
  const paths = [...new Set(input.paths.map(syncPath))];
  if (paths.length > MAX_WORKTREE_CHANGE_ENTRIES)
    throw new GitWorkspaceError("Too many files to merge at once.", 400);
  const message = appendSynaxCoAuthorTrailer(
    input.message.trim() || "Merge session changes",
  );
  const work = await assertRepository(input.workDir);
  const target = await assertRepository(input.target);
  const sameCheckout =
    work.location.kind === target.location.kind &&
    samePath(target.location, work.root, target.root);

  const commit = paths.length ? await withRepositoryLock(work, async () => {
    const run = (args: string[]) => git(work.location, work.root, args);
    if (await historyOperation(work))
      throw new GitWorkspaceError(
        "Finish or abort the Git operation in the session work directory first.",
        409,
      );
    const pending = (
      await run([
        "status",
        "--porcelain",
        "-z",
        "--untracked-files=all",
        "--",
        ...paths,
      ])
    ).stdout
      .split("\0")
      .filter(Boolean);
    
    if (!pending.length) return undefined;
    await run(["add", "--all", "--", ...paths]);
    
    await run(["commit", "--quiet", "-m", message, "--", ...paths]);
    return (await run(["rev-parse", "HEAD"])).stdout.trim();
  }) : undefined;

  if (sameCheckout) {
    
    if (!input.paths.length)
      throw new GitWorkspaceError(
        "Nothing to merge: this session's checkout has no changes left to land.",
        400,
      );
    return { merged: false, ...(commit ? { commit } : {}) };
  }

  const branch = (
    await git(work.location, work.root, ["branch", "--show-current"])
  ).stdout.trim();
  if (!branch)
    throw new GitWorkspaceError(
      "The session work directory is on a detached HEAD; put the work on a branch before merging.",
      409,
    );
  
  const commonDir = async (context: RepositoryContext): Promise<string> =>
    canonical(
      context.location,
      pathApi(context.location).resolve(
        context.root,
        (
          await git(context.location, context.root, [
            "rev-parse",
            "--git-common-dir",
          ])
        ).stdout.trim(),
      ),
    );
  if ((await commonDir(work)) !== (await commonDir(target)))
    throw new GitWorkspaceError(
      "The session work directory and the project workspace are different repositories.",
      409,
    );

  return withRepositoryLock(target, async () => {
    const run = (args: string[]) => git(target.location, target.root, args);
    if (await historyOperation(target))
      throw new GitWorkspaceError(
        "Finish or abort the Git operation in the project workspace first.",
        409,
      );
    const before = (await run(["rev-parse", "HEAD"])).stdout.trim();
    try {
      await run(["merge", "--no-edit", branch]);
    } catch (error) {
      if ((await historyOperation(target)) !== "merge") throw error;
      const conflicts = await unmergedFiles(target);
      try {
        await run(["merge", "--abort"]);
      } catch (abortError) {
        throw new GitWorkspaceError(
          `Merging ${branch} conflicted and the automatic abort failed: ${errorText(abortError)}. The project workspace is still mid-merge.`,
          500,
        );
      }
      throw new GitWorkspaceError(
        conflicts.length
          ? `Merging ${branch} conflicts in ${conflicts.slice(0, 5).join(", ")}${
              conflicts.length > 5 ? ` (+${conflicts.length - 5} more)` : ""
            }. Nothing was merged and the project workspace is unchanged.`
          : `Merging ${branch} failed; nothing was merged and the project workspace is unchanged.`,
        409,
      );
    }
    const after = (await run(["rev-parse", "HEAD"])).stdout.trim();
    return { merged: before !== after, commit: after };
  });
}

export interface GitWorkspaceIdentity {
  
  branch?: string;
  
  head?: string;
  
  dirty: boolean;
  
  worktree: boolean;
}







export async function readGitWorkspaceIdentity(
  input: RepositoryInput,
): Promise<GitWorkspaceIdentity | null> {
  let context: RepositoryContext;
  try {
    context = await assertRepository(input);
  } catch (error) {
    if (error instanceof GitWorkspaceError) return null;
    throw error;
  }
  const run = (args: string[]) => git(context.location, context.root, args);
  const [branch, head, status, ownDir, commonDir] = await Promise.all([
    run(["branch", "--show-current"]),
    run(["rev-parse", "HEAD"]),
    run(["status", "--porcelain"]),
    run(["rev-parse", "--absolute-git-dir"]),
    run(["rev-parse", "--git-common-dir"]),
  ]);
  
  const [ownGitDir, sharedGitDir] = await Promise.all([
    canonical(context.location, ownDir.stdout.trim()),
    canonical(
      context.location,
      pathApi(context.location).resolve(
        context.root,
        commonDir.stdout.trim(),
      ),
    ),
  ]);
  const branchName = branch.stdout.trim();
  const headSha = head.stdout.trim();
  return {
    ...(branchName ? { branch: branchName } : {}),
    ...(headSha ? { head: headSha } : {}),
    dirty: Boolean(status.stdout.trim()),
    worktree: ownGitDir !== sharedGitDir,
  };
}
