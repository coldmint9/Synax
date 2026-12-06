import { runtimeHistory } from "../../modules/agent-runtime/sidecar/runtime-history.js";
import { runtimeSessionControl } from "../../modules/agent-runtime/sidecar/runtime-session-control.js";
import { conversationGitSliceSchema } from '../../modules/agent-runtime/conversation-git/schemas.js';
import { Hono, type Context } from "hono";
import { randomUUID } from "node:crypto";
import path, { basename } from "node:path";
import {
  canonicalWorkspaceDirectory,
  projectReferenceLocation,
  projectSourceLocation,
  projectWorkspaceRoots,
  validateProjectReferenceLocation,
  workspaceMemberScope,
  workspaceRootHostPath,
  workspaceRootLocation,
  type ProjectReference,
  type ProjectWorkspaceRoot,
} from "../../modules/project-workspace.js";
import {
  canonicalizeWorkspaceLocation,
  physicalLocationKey,
  type WorkspaceLocation,
} from "../../modules/workspace-location.js";
import * as z from "zod/v4";
import {
  existsSync,
  linkSync,
  lstatSync,
  readFileSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import {
  backupPathOf,
  writeJsonFileAtomic,
} from "../../infrastructure/persistence/atomic-json-file.js";
import { join, normalize, resolve } from "node:path";
import { logger } from "../../infrastructure/runtime/logger.js";
import { DATA_ROOT } from "../../infrastructure/runtime/env.js";
import { initializeProjectSettings } from "../../infrastructure/runtime/config/project-settings-store.js";
import { revokeAllProjectToolGrants } from "../../modules/agent-runtime/project-tool-grants.js";
import { agentRuntimeStore } from "../../modules/agent-runtime/session-store.js";
import { invalidateSessionEnvironment } from "../../modules/agent-runtime/session-environment.js";
import { assertRelativePath, resolveSafeFile } from "../../modules/agent-runtime/workspace-paths.js";
import { AgentRuntimeError } from "../../modules/agent-runtime/runtime-errors.js";
import { refreshSessionWorkspaceRoots } from "../../modules/agent-runtime/tools/workspace.js";
import { gitEpicStore, indexBranchSessions } from "../../modules/git-epics.js";
import {
  createGitWorktree,
  GitWorkspaceError,
  listGitWorkspaces,
  gitHistoryPage,
  gitHistoryRefs,
  gitCommitFilePaths,
  gitCommitDetail,
  gitHistoryAction,
  gitHistoryState,
  gitHistoryConflict,
  gitCommitPreview,
  commitGitWorktree,
  reviewGitPush,
  pushGitWorktree,
  pruneGitWorktrees,
  removeGitWorktree,
  removeMissingGitWorktree,
  previewGitWorktreePath,
  previewGitWorktreeCleanup,
  cleanupGitWorktrees,
  previewGitWorktreePrune,
  listWorktreeChanges,
  gitRemoteSyncPreview,
  syncGitCheckout,
  fetchGitWorkspace,
} from "../../modules/git-workspaces.js";
import { listGitSessions } from "../../modules/git-session-index.js";
import { getSessionEditedPaths } from "../../modules/agent-runtime/session-environment-cards.js";
import {
  linkCommitSessions,
  MAX_COMMIT_SESSION_LINKS,
  repositoryPathPrefix,
  type SessionChangedPaths,
} from "../../modules/git-commit-session-links.js";
import {
  invalidateSessionWorkspaceRoots,
  resolveWorkspaceRootsFromSession,
} from "../../modules/agent-runtime/tools/workspace.js";
import { projectSessionState } from "../../modules/agent-runtime/session-projection.js";
import type { AgentSession } from "../../modules/agent-runtime/contracts.js";
import { MAX_WORKTREE_CLEANUP_PATHS, isTerminalWorktreeSession } from "../../modules/git-worktree-management-contracts.js";
import { resolveWorkspaceProjectLocation, type WorkspacePathResolution } from "../../modules/workspace-project-location.js";
import {
  workspaceIndexService,
} from "../../modules/workspace-index-service.js";

















export type ProjectOrigin = "workbench" | "session";

export function projectOrigin(project: { origin?: ProjectOrigin }): ProjectOrigin {
  return project.origin === "session" ? "session" : "workbench";
}

export interface ProjectRecord {
  primaryName?: string;
  
  sourceId?: string;
  references?: ProjectReference[];
  id: string;
  name: string;
  status: "healthy" | "at_risk" | "blocked";
  environment: "production" | "staging" | "development";
  healthScore: number;
  activeAgents: number;
  activeHumans: number;
  openRisks: number;
  updatedAt: string;
  source?: {
    kind: "scratch" | "git" | "localPath" | "wsl";
    repoUrl?: string;
    branch?: string;
    localPath?: string;
    distribution?: string;
    path?: string;
  };
  importState?: "idle" | "syncing" | "ready" | "failed";
  importError?: string;
  
  origin?: ProjectOrigin;
  createdBy: string;
  createdAt: string;
}

const projects = new Map<string, ProjectRecord>();
const projectMutationQueues = new Map<string, Promise<void>>();

const PROJECTS_FILE = resolve(join(DATA_ROOT, "projects.json"));

const WORKSPACE_TREE_MAX_ENTRIES = 1000;


function atomicWriteJson(
  filePath: string,
  data: unknown,
  options?: { preserveBackup?: boolean },
): void {
  try {
    writeJsonFileAtomic(filePath, data, options);
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err), file: filePath },
      "[store] atomicWrite failed",
    );
    throw err;
  }
}

type ProjectsFileRead =
  | { state: "missing" }
  | { state: "invalid"; error: string }
  | { state: "ok"; items: ProjectRecord[] };

function readProjectsFile(filePath: string): ProjectsFileRead {
  if (!existsSync(filePath)) return { state: "missing" };
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf-8")) as {
      items?: unknown;
    } | null;
    if (!parsed || !Array.isArray(parsed.items))
      return { state: "invalid", error: "items is not an array" };
    return { state: "ok", items: parsed.items as ProjectRecord[] };
  } catch (err) {
    return {
      state: "invalid",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}









export function loadProjectsRegistry(filePath: string): ProjectRecord[] | null {
  const primary = readProjectsFile(filePath);
  if (primary.state === "ok") return primary.items;
  if (primary.state === "invalid") {
    const quarantine = `${filePath}.corrupt-${Date.now()}`;
    try {
      renameSync(filePath, quarantine);
    } catch (err) {
      
      logger.error(
        { file: filePath, err: err instanceof Error ? err.message : String(err) },
        "[projects] cannot preserve damaged project registry",
      );
      throw err;
    }
    logger.error(
      { file: filePath, quarantine, err: primary.error },
      "[projects] project registry is damaged; preserved it for recovery",
    );
  }
  const backup = readProjectsFile(backupPathOf(filePath));
  if (backup.state === "ok") {
    logger.error(
      { file: filePath, backup: backupPathOf(filePath), count: backup.items.length },
      "[projects] restored project registry from backup",
    );
    return backup.items;
  }
  if (primary.state === "invalid") {
    logger.error(
      { file: filePath },
      "[projects] no usable project registry backup; starting with an empty list",
    );
    return [];
  }
  return null;
}

function saveProjectsToDisk(): void {
  const items = Array.from(projects.values());
  atomicWriteJson(PROJECTS_FILE, { items });
}







function commitProjects(change: () => void): void {
  const snapshot = new Map(projects);
  try {
    change();
    saveProjectsToDisk();
  } catch (error) {
    projects.clear();
    for (const [id, record] of snapshot) projects.set(id, record);
    throw error;
  }
}



const legacyDemoFingerprints = [
  {
    id: "rumbling-core",
    name: "Rumbling Core",
    status: "at_risk",
    environment: "staging",
    healthScore: 72,
    activeAgents: 4,
    activeHumans: 2,
    openRisks: 2,
    updatedAt: "just now",
    createdBy: "alice",
  },
  {
    id: "growth-ops",
    name: "Growth Ops",
    status: "healthy",
    environment: "production",
    healthScore: 89,
    activeAgents: 3,
    activeHumans: 1,
    openRisks: 0,
    updatedAt: "12m ago",
    createdBy: "alice",
  },
  {
    id: "mobile-revamp",
    name: "Mobile Revamp",
    status: "blocked",
    environment: "development",
    healthScore: 54,
    activeAgents: 2,
    activeHumans: 2,
    openRisks: 3,
    updatedAt: "8m ago",
    createdBy: "alice",
  },
] as const;







function isHeadlessSessionRegistration(project: ProjectRecord): boolean {
  if (project.origin) return false;
  if (!project.id.startsWith("proj-")) return false;
  if (project.importState !== "syncing") return false;
  if (
    project.references?.length ||
    project.primaryName ||
    project.importError
  )
    return false;
  const localPath =
    project.source?.kind === "localPath" ? project.source.localPath : undefined;
  if (!localPath) return false;
  return basename(localPath) === project.name;
}

interface PreparedProjects {
  items: ProjectRecord[];
  removedLegacyDemos: number;
  hiddenHeadlessSessions: number;
}







function prepareProjectsFromDisk(items: ProjectRecord[]): PreparedProjects {
  const kept = items.filter((project) => !isUntouchedLegacyDemo(project));
  let hiddenHeadlessSessions = 0;
  const prepared = kept.map((project) => {
    if (!isHeadlessSessionRegistration(project)) return project;
    hiddenHeadlessSessions += 1;
    return { ...project, origin: "session" as const };
  });
  return {
    
    
    items: prepared,
    removedLegacyDemos: items.length - kept.length,
    hiddenHeadlessSessions,
  };
}

function isUntouchedLegacyDemo(project: ProjectRecord): boolean {
  if (
    project.source ||
    project.references?.length ||
    project.primaryName ||
    project.importState ||
    project.importError
  )
    return false;
  return legacyDemoFingerprints.some((fingerprint) =>
    Object.entries(fingerprint).every(
      ([key, value]) => project[key as keyof ProjectRecord] === value,
    ),
  );
}

const diskProjects = loadProjectsRegistry(PROJECTS_FILE);
if (diskProjects !== null) {
  const prepared = prepareProjectsFromDisk(diskProjects);
  for (const project of prepared.items) projects.set(project.id, project);
  
  if (
    prepared.items.length !== diskProjects.length ||
    prepared.hiddenHeadlessSessions > 0 ||
    !existsSync(PROJECTS_FILE)
  )
    saveProjectsToDisk();
  logger.info(
    {
      count: projects.size,
      removedLegacyDemos: prepared.removedLegacyDemos,
      hiddenHeadlessSessions: prepared.hiddenHeadlessSessions,
      file: PROJECTS_FILE,
    },
    "[projects] loaded from disk",
  );
} else {
  saveProjectsToDisk();
  logger.info(
    { count: projects.size, file: PROJECTS_FILE },
    "[projects] initialized empty store",
  );
}











export function reloadProjectsFromDisk(): number {
  const items = loadProjectsRegistry(PROJECTS_FILE);
  if (items === null) return projects.size;
  const prepared = prepareProjectsFromDisk(items);
  const snapshot = new Map(projects);
  try {
    projects.clear();
    for (const project of prepared.items) projects.set(project.id, project);
  } catch (error) {
    projects.clear();
    for (const [id, record] of snapshot) projects.set(id, record);
    throw error;
  }
  
  invalidateSessionWorkspaceRoots();
  if (prepared.hiddenHeadlessSessions > 0) {
    try {
      saveProjectsToDisk();
    } catch (error) {
      logger.warn(
        {
          count: prepared.hiddenHeadlessSessions,
          err: error instanceof Error ? error.message : String(error),
        },
        "[projects] could not persist hidden headless sessions",
      );
    }
  }
  logger.info(
    { count: projects.size, file: PROJECTS_FILE },
    "[projects] registry reloaded from disk",
  );
  return projects.size;
}



const createProjectSchema = z.object({
  name: z.string().min(1).max(120),
  environment: z
    .enum(["production", "staging", "development"])
    .default("development"),
  source: z.object({
    kind: z.enum(["scratch", "git", "localPath", "wsl"]),
    repoUrl: z.string().optional(),
    branch: z.string().optional(),
    commitSha: z.string().optional(),
    localPath: z.string().optional(),
    distribution: z.string().optional(),
    path: z.string().optional(),
    provider: z.enum(["github", "gitlab"]).optional(),
  }),
  description: z.string().optional(),
  origin: z.enum(["workbench", "session"]).optional(),
  overwriteExisting: z.boolean().optional(),
});

const updateProjectSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  environment: z.enum(["production", "staging", "development"]).optional(),
  status: z.enum(["healthy", "at_risk", "blocked"]).optional(),
  healthScore: z.number().int().min(0).max(100).optional(),
  importState: z.enum(["idle", "syncing", "ready", "failed"]).optional(),
  importError: z.string().optional(),
  activeAgents: z.number().int().min(0).optional(),
  activeHumans: z.number().int().min(0).optional(),
  openRisks: z.number().int().min(0).optional(),
});

const createWorktreeSchema = z.object({
  rootId: z.string().min(1).optional(),
  branch: z.string().min(1).max(1024),
  createBranch: z.boolean().optional().default(false),
  startPoint: z.string().min(1).max(1024).optional(),
});

const removeWorktreeSchema = z.object({
  rootId: z.string().min(1).optional(),
  path: z.string().min(1).max(4096),
  force: z.boolean().optional().default(false),
  missingOnly: z.boolean().optional().default(false),
});

const cleanupWorktreeSchema = z.object({
  rootId: z.string().min(1).optional(),
  paths: z.array(z.string().min(1).max(4096)).min(1).max(MAX_WORKTREE_CLEANUP_PATHS),
});



interface DuplicateCheck {
  exists: boolean;
  existingId?: string;
  existingName?: string;
  existingOrigin?: ProjectOrigin;
  reason?: string;
}

function checkDuplicate(
  source: {
    kind: string;
    repoUrl?: string;
    localPath?: string;
    distribution?: string;
    path?: string;
  },
  options: { includeSession?: boolean } = {},
): DuplicateCheck {
  for (const p of projects.values()) {
    
    
    
    if (!options.includeSession && projectOrigin(p) === "session") continue;
    if (source.kind === "git" && source.repoUrl && p.source?.repoUrl) {
      const existing = p.source.repoUrl.toLowerCase().replace(/\.git$/, "");
      const incoming = source.repoUrl.toLowerCase().replace(/\.git$/, "");
      if (existing === incoming) {
        return {
          exists: true,
          existingId: p.id,
          existingName: p.name,
          existingOrigin: projectOrigin(p),
          reason: `已存在相同 Git 仓库的项目「${p.name}」`,
        };
      }
    }
    const incomingLocation: WorkspaceLocation | undefined =
      source.kind === "localPath" && source.localPath
        ? { kind: "host", path: source.localPath }
        : source.kind === "wsl" && source.distribution && source.path
          ? {
              kind: "wsl",
              distribution: source.distribution,
              path: source.path,
            }
          : undefined;
    const existingLocation = projectSourceLocation(p);
    if (
      incomingLocation &&
      existingLocation &&
      physicalLocationKey(existingLocation) ===
        physicalLocationKey(incomingLocation)
    ) {
      return {
        exists: true,
        existingId: p.id,
        existingName: p.name,
        existingOrigin: projectOrigin(p),
        reason: `已存在相同工作区路径的项目「${p.name}」`,
      };
    }
  }
  return { exists: false };
}







function promoteSessionProject(
  id: string,
  preferredName?: string,
): ProjectRecord | undefined {
  const current = projects.get(id);
  if (!current || projectOrigin(current) !== "session") return undefined;
  const promoted: ProjectRecord = {
    ...current,
    
    
    name: preferredName?.trim() || current.name,
    origin: "workbench",
    updatedAt: new Date().toISOString(),
  };
  commitProjects(() => {
    projects.set(id, promoted);
  });
  logger.info(
    { projectId: id, name: promoted.name },
    "[projects] promoted headless session workspace",
  );
  return promoted;
}



async function cleanupGitWorkDir(projectId: string): Promise<{
  cleaned: boolean;
  error?: string;
}> {
  try {
    const reposDir = resolve(join(DATA_ROOT, "repos", projectId));
    if (existsSync(reposDir)) {
      await rm(reposDir, { recursive: true, force: true });
      logger.info(
        { projectId, path: reposDir },
        "[projects] cleaned git work dir",
      );
      return { cleaned: true };
    }
    return { cleaned: false };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(
      { projectId, err: msg },
      "[projects] failed to clean git work dir",
    );
    return { cleaned: false, error: msg };
  }
}

function projectGitRoot(
  project: ProjectRecord,
  rootId?: string,
  requireSelection = false,
) {
  const roots = projectWorkspaceRoots(project);
  if (requireSelection && roots.length > 1 && !rootId)
    throw new GitWorkspaceError(
      "Select a workspace project before changing Git state.",
      400,
    );
  const root = rootId ? roots.find((item) => item.id === rootId) : roots[0];
  if (!root) throw new GitWorkspaceError("Workspace project not found.", 404);
  if (root.status !== "available")
    throw new GitWorkspaceError("Workspace directory is unavailable.", 409);
  const location = workspaceRootLocation(root);
  return {
    id: root.id,
    name: root.name,
    status: root.status,
    path: root.path,
    location,
    repository: location.kind === "host" ? location.path : location,
    hostPath: workspaceRootHostPath(root),
    scope: workspaceMemberScope(project.id, root.id),
  };
}

function readWorktreeSessionUsage() {
  const sessionCounts = new Map<string, number>();
  const activeSessionCounts = new Map<string, number>();
  const canonicalPaths = new Map<string, string>();
  for (const session of listGitSessions()) {
    const backend = session.backend;
    const active = !isTerminalWorktreeSession(session.status) || Boolean(session.pendingResumeToken) ||
      Boolean(session.activeRunId && !isTerminalWorktreeSession(session.runStatus));
    const paths = new Set([backend?.workDir, ...(backend?.workspaceRoots ?? []).map(root => root.path)]
      .filter((value): value is string => typeof value === "string" && Boolean(value))
      .map(value => {
        const cached = canonicalPaths.get(value);
        if (cached) return cached;
        let canonical: string;
        try { canonical = canonicalWorkspaceDirectory(value); } catch { canonical = normalize(value); }
        canonicalPaths.set(value, canonical);
        return canonical;
      }));
    for (const key of paths) {
      sessionCounts.set(key, (sessionCounts.get(key) ?? 0) + 1);
      if (active) activeSessionCounts.set(key, (activeSessionCounts.get(key) ?? 0) + 1);
    }
  }
  return { sessionCounts, activeSessionCounts };
}

function gitWorkspaceRouteError(c: Context, error: unknown) {
  if (error instanceof GitWorkspaceError) {
    return c.json(
      { error: error.message, code: "GIT_WORKSPACE_ERROR" },
      error.status as 400 | 404 | 409 | 500 | 503,
    );
  }
  logger.error(
    { err: error instanceof Error ? error.message : String(error) },
    "[projects] git workspace operation failed",
  );
  return c.json(
    {
      error:
        error instanceof Error
          ? error.message
          : "Git workspace operation failed.",
    },
    500,
  );
}



async function readProjectBody<T>(
  c: Context,
  schema: z.ZodType<T>,
  validationMessage = "Validation failed",
  jsonMessage = "Invalid JSON body",
): Promise<T | Response> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: jsonMessage }, 400);
  }
  const result = schema.safeParse(raw);
  if (!result.success)
    return c.json({ error: validationMessage, details: result.error.flatten() }, 400);
  return result.data;
}

function withGitProject(handle: (c: Context, project: ProjectRecord) => Promise<Response>) {
  return async (c: Context) => {
    const id = c.req.param("id");
    const project = id && projects.get(id);
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      return await handle(c, project);
    } catch (error) {
      return gitWorkspaceRouteError(c, error);
    }
  };
}

export const projectRoutes = new Hono();

function invalidateWorkspaceSessionEnvironments(projectId: string): void {
  for (const session of agentRuntimeStore.listSessions({
    projectId,
    limit: Number.MAX_SAFE_INTEGER,
  }) ?? []) {
    
    refreshSessionWorkspaceRoots(session.id);
    invalidateSessionEnvironment(session.id);
  }
}

const workspaceLocationSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("host"),
      path: z.string().trim().min(1).max(4096),
    })
    .strict(),
  z
    .object({
      kind: z.literal("wsl"),
      distribution: z.string().trim().min(1).max(256),
      path: z.string().trim().min(1).max(4096),
    })
    .strict(),
]);

const workspaceRootInputSchema = z.union([
  z
    .object({
      location: workspaceLocationSchema,
      name: z.string().trim().min(1).max(120).optional(),
    })
    .strict(),
  z
    .object({
      localPath: z.string().trim().min(1).max(4096),
      name: z.string().trim().min(1).max(120).optional(),
    })
    .strict(),
  z.object({ projectId: z.string().min(1) }).strict(),
]);

const createWorkspaceSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    roots: z.array(workspaceRootInputSchema).min(1).max(50),
  })
  .strict();

const addReferencesSchema = z
  .object({ roots: z.array(workspaceRootInputSchema).min(1).max(50) })
  .strict();

async function withProjectMutation<T>(
  projectId: string,
  action: () => Promise<T>,
): Promise<T> {
  const previous = projectMutationQueues.get(projectId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = previous.then(() => current);
  projectMutationQueues.set(projectId, queued);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (projectMutationQueues.get(projectId) === queued)
      projectMutationQueues.delete(projectId);
  }
}

function locationName(location: WorkspaceLocation): string {
  return location.kind === "wsl"
    ? path.posix.basename(location.path) || location.path
    : basename(location.path);
}

function sourceFromLocation(
  location: WorkspaceLocation,
): ProjectRecord["source"] {
  return location.kind === "wsl"
    ? { kind: "wsl", distribution: location.distribution, path: location.path }
    : { kind: "localPath", localPath: location.path };
}

function referenceFromLocation(
  id: string,
  name: string,
  location: WorkspaceLocation,
): ProjectReference {
  return location.kind === "wsl"
    ? { id, name, location }
    : { id, name, localPath: location.path };
}

async function resolveRootInput(
  input: z.infer<typeof workspaceRootInputSchema>,
): Promise<WorkspacePathResolution & { existing?: ProjectRecord }> {
  if ("projectId" in input) {
    const existing = projects.get(input.projectId);
    if (!existing)
      throw Object.assign(new Error("Selected project not found"), {
        status: 404,
      });
    const location = projectSourceLocation(existing);
    if (!location) throw new Error("Selected project has no local workspace");
    const resolved = await resolveWorkspaceProjectLocation(location);
    return { ...resolved, name: resolved.redirected ? resolved.name : existing.primaryName ?? existing.name, existing };
  }
  const location =
    "location" in input
      ? input.location
      : { kind: "host" as const, path: input.localPath };
  const resolved = await resolveWorkspaceProjectLocation(location);
  return { ...resolved, name: resolved.redirected ? resolved.name : input.name ?? resolved.name };
}

const WORKSPACE_MEMBER_LIMIT = 50;









async function appendReferences(
  project: ProjectRecord,
  inputs: z.infer<typeof workspaceRootInputSchema>[],
  options: { skipExisting?: boolean } = {},
): Promise<{
  references: ProjectReference[];
  normalizations: WorkspacePathResolution[];
  added: number;
}> {
  const references = [...(project.references ?? [])];
  const normalizations: WorkspacePathResolution[] = [];
  const hasPrimary = Boolean(projectSourceLocation(project));
  let count = (hasPrimary ? 1 : 0) + references.length;
  let added = 0;
  const known = new Set(
    projectWorkspaceRoots(project).map((root) =>
      physicalLocationKey(workspaceRootLocation(root)),
    ),
  );
  for (const input of inputs) {
    const { existing: _existing, ...resolved } = await resolveRootInput(input);
    const key = physicalLocationKey(resolved.location);
    if (known.has(key) && (options.skipExisting || resolved.redirected)) {
      normalizations.push({ ...resolved, duplicate: true });
      continue;
    }
    if (count >= WORKSPACE_MEMBER_LIMIT)
      throw new Error("A workspace supports up to 50 projects.");
    const location = await validateProjectReferenceLocation(
      { ...project, references },
      resolved.location,
    );
    references.push(
      referenceFromLocation(
        `ref_${randomUUID()}`,
        resolved.name ?? locationName(location),
        location,
      ),
    );
    known.add(physicalLocationKey(location));
    count += 1;
    added += 1;
    if (resolved.redirected) normalizations.push(resolved);
  }
  return { references, normalizations, added };
}

projectRoutes.post("/workspace-path", async (c) => {
  const parsed = workspaceRootInputSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid workspace directory." }, 400);
  try {
    const { existing: _existing, ...resolved } = await resolveRootInput(parsed.data);
    return c.json(resolved);
  } catch (error) { return c.json({ error: (error as Error).message }, 400); }
});


projectRoutes.post("/workspaces", async (c) => {
  const data = await readProjectBody(c, createWorkspaceSchema);
  if (data instanceof Response) return data;
  const now = new Date().toISOString();
  const project: ProjectRecord = {
    id: `ws_${randomUUID()}`,
    name: data.name,
    references: [],
    status: "healthy",
    environment: "development",
    healthScore: 0,
    activeAgents: 0,
    activeHumans: 1,
    openRisks: 0,
    updatedAt: now,
    createdAt: now,
    createdBy: "current-user",
    importState: "ready",
  };
  const normalizations: WorkspacePathResolution[] = [];
  try {
    for (const input of data.roots) {
      const resolved = await resolveRootInput(input);
      const key = physicalLocationKey(resolved.location);
      const duplicate = projectWorkspaceRoots(project).some(root => physicalLocationKey(workspaceRootLocation(root)) === key);
      if (duplicate && (resolved.redirected || normalizations.some(item => item.redirected && physicalLocationKey(item.location) === key))) {
        normalizations.push({ ...resolved, duplicate: true });
        continue;
      }
      if (resolved.redirected) normalizations.push(resolved);
      const location = project.source
        ? await validateProjectReferenceLocation(project, resolved.location)
        : await canonicalizeWorkspaceLocation(resolved.location);
      const name = resolved.name ?? locationName(location);
      if (!project.source) {
        project.source = sourceFromLocation(location);
        project.primaryName = name;
      } else {
        project.references!.push(
          referenceFromLocation(`ref_${randomUUID()}`, name, location),
        );
      }
    }
  } catch (error) {
    const status = (error as { status?: number }).status === 404 ? 404 : 400;
    return c.json({ error: (error as Error).message }, status);
  }
  commitProjects(() => {
    projects.set(project.id, project);
    initializeProjectSettings(project.id);
  });
  workspaceIndexService.indexProject(project.id, projectWorkspaceRoots(project));
  return c.json({ project, roots: projectWorkspaceRoots(project), normalizations }, 201);
});

const PROJECT_FILE_MUTATION_BLOCKED_STATUSES = new Set([
  "queued",
  "running",
  "stopping",
  "waiting_permission",
  "waiting_input",
]);


function hasActiveProjectSession(projectId: string): boolean {
  for (const status of PROJECT_FILE_MUTATION_BLOCKED_STATUSES) {
    const sessions = agentRuntimeStore.listSessions({ projectId, status, limit: 1 }) ?? [];
    if (sessions.some(session => PROJECT_FILE_MUTATION_BLOCKED_STATUSES.has(session.status)))
      return true;
  }
  return false;
}


function assertProjectFileMutationAllowed(projectId: string): void {
  if (hasActiveProjectSession(projectId))
    throw new AgentRuntimeError(
      "File rename/delete is unavailable while an agent is running in this workspace.",
      "WORKSPACE_BUSY",
      409,
    );
}

function assertWorkspaceFileName(name: string): string {
  const clean = name.trim();
  if (!clean || clean === "." || clean === ".." || /[\\/]/.test(clean) || /[\u0000-\u001f\u007f]/.test(clean))
    throw new AgentRuntimeError("A file name must be a single safe path segment.", "VALIDATION_ERROR", 400);
  return clean;
}

function resolveProjectWorkspaceFile(root: ProjectWorkspaceRoot, relativePath: string) {
  const clean = assertRelativePath(relativePath);
  if (clean.split("/").includes(".git"))
    throw new AgentRuntimeError("Git metadata cannot be modified.", "VALIDATION_ERROR", 400);
  const workspacePath = canonicalWorkspaceDirectory(workspaceRootHostPath(root));
  const absolute = resolveSafeFile(workspacePath, clean);
  if (!existsSync(absolute))
    throw new AgentRuntimeError(`File not found: ${clean}`, "NOT_FOUND", 404);
  const stat = lstatSync(absolute);
  if (stat.isSymbolicLink())
    throw new AgentRuntimeError("Symbolic-link files cannot be modified from the workspace menu.", "VALIDATION_ERROR", 400);
  if (!stat.isFile())
    throw new AgentRuntimeError(`Not a file: ${clean}`, "VALIDATION_ERROR", 400);
  return { clean, absolute, workspacePath };
}

function projectFileRouteError(c: Context, error: unknown) {
  if (error instanceof AgentRuntimeError)
    return c.json({ error: error.message, code: error.code }, error.status as 400 | 404 | 409 | 500);
  if (error instanceof GitWorkspaceError) return gitWorkspaceRouteError(c, error);
  logger.error(
    { err: error instanceof Error ? error.message : String(error) },
    "[projects] workspace file mutation failed",
  );
  return c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
}


async function treeRoots(project: ProjectRecord, sessionId?: string) {
  if (!sessionId) return projectWorkspaceRoots(project);
  const snapshot = await runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
  const session = projectSessionState(snapshot.session as never) as AgentSession;
  if (session.projectId !== project.id) throw new GitWorkspaceError("Session is outside this workspace.", 404);
  return resolveWorkspaceRootsFromSession(session);
}
async function treeRoot(project: ProjectRecord, rootId?: string, sessionId?: string) {
  const roots = await treeRoots(project, sessionId);
  const root = rootId ? roots.find(item => item.id === rootId) : roots[0];
  if (!root) throw new GitWorkspaceError("Workspace project not found.", 404);
  if (root.status !== "available") throw new GitWorkspaceError("Workspace directory is unavailable.", 409);
  return root;
}
projectRoutes.get("/:id/workspace", async (c) => {
  const project = projects.get(c.req.param("id"));
  if (!project) return c.json({ error: "Project not found" }, 404);
  try { return c.json({ roots: await treeRoots(project, c.req.query("sessionId")) }); }
  catch (error) { return gitWorkspaceRouteError(c, error); }
});

projectRoutes.get("/:id/tree/status", async (c) => {
  const project = projects.get(c.req.param("id"));
  if (!project) return c.json({ error: "Project not found" }, 404);
  try {
    const root = await treeRoot(project, c.req.query("rootId"), c.req.query("sessionId"));
    return c.json(await workspaceIndexService.status(root));
  } catch (error) {
    if (error instanceof GitWorkspaceError) return gitWorkspaceRouteError(c, error);
    return c.json({ error: "Rust workspace indexer is unavailable.", code: "INDEX_UNAVAILABLE" }, 503);
  }
});

async function addProjectReferences(
  c: Context,
  projectId: string,
  inputs: z.infer<typeof workspaceRootInputSchema>[],
  mode: "single" | "batch",
) {
  try {
    const { roots, normalizations } = await withProjectMutation(projectId, async () => {
      let project = projects.get(projectId);
      if (!project) throw Object.assign(new Error("Project not found"), { status: 404 });
      const addition = await appendReferences(project, inputs, { skipExisting: mode === "batch" });
      if (addition.added) {
        const updated = { ...project, references: addition.references, updatedAt: new Date().toISOString() };
        commitProjects(() => projects.set(projectId, updated));
        project = updated;
      }
      return { roots: projectWorkspaceRoots(project), normalizations: addition.normalizations };
    });
    workspaceIndexService.indexProject(projectId, roots);
    invalidateWorkspaceSessionEnvironments(projectId);
    const result = mode === "batch" ? { roots, normalizations } : { roots, normalization: normalizations[0] };
    return c.json(result, 201);
  } catch (error) {
    const status = (error as { status?: number }).status === 404 ? 404 : 400;
    return c.json({ error: (error as Error).message }, status);
  }
}

projectRoutes.post("/:id/references", async (c) => {
  const data = await readProjectBody(c, workspaceRootInputSchema);
  if (data instanceof Response) return data;
  return addProjectReferences(c, c.req.param("id"), [data], "single");
});

projectRoutes.post("/:id/references/batch", async (c) => {
  const data = await readProjectBody(c, addReferencesSchema);
  if (data instanceof Response) return data;
  return addProjectReferences(c, c.req.param("id"), data.roots, "batch");
});

projectRoutes.delete("/:id/references/:referenceId", async (c) => {
  const projectId = c.req.param("id");
  const memberId = c.req.param("referenceId");
  try {
    const roots = await withProjectMutation(projectId, async () => {
      const project = projects.get(projectId);
      if (!project) throw Object.assign(new Error("Project not found"), { status: 404 });
      const current = projectWorkspaceRoots(project);
      if (!current.some(root => root.id === memberId))
        throw Object.assign(new Error("Workspace member not found"), { status: 404 });
      if (current.length <= 1)
        throw Object.assign(new Error("A workspace needs at least one directory."), { status: 400 });
      const sourceId = project.sourceId ?? project.id;
      let updated: ProjectRecord;
      if (memberId === sourceId) {
        const next = project.references?.[0];
        const location = next ? projectReferenceLocation(next) : undefined;
        if (!next || !location)
          throw Object.assign(new Error("Workspace member not found"), { status: 404 });
        updated = {
          ...project,
          source: sourceFromLocation(location),
          sourceId: next.id,
          primaryName: next.name,
          references: (project.references ?? []).slice(1),
          updatedAt: new Date().toISOString(),
        };
      } else {
        updated = {
          ...project,
          references: (project.references ?? []).filter(reference => reference.id !== memberId),
          updatedAt: new Date().toISOString(),
        };
      }
      commitProjects(() => projects.set(projectId, updated));
      return projectWorkspaceRoots(updated);
    });
    invalidateWorkspaceSessionEnvironments(projectId);
    return c.json({ roots });
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 404 || status === 400)
      return c.json({ error: (error as Error).message }, status);
    throw error;
  }
});




projectRoutes.get("/", (c) => {
  let items = Array.from(projects.values());

  
  
  
  const includeSession = c.req.query("includeSession");
  if (includeSession !== "1" && includeSession !== "true")
    items = items.filter((p) => projectOrigin(p) !== "session");

  
  const search = c.req.query("search")?.toLowerCase();
  if (search) {
    items = items.filter(
      (p) =>
        p.name.toLowerCase().includes(search) ||
        p.id.toLowerCase().includes(search) ||
        (p.source?.repoUrl &&
          p.source.repoUrl.toLowerCase().includes(search)) ||
        (p.source?.localPath &&
          p.source.localPath.toLowerCase().includes(search)) ||
        (p.source?.kind === "wsl" &&
          `${p.source.distribution ?? ""} ${p.source.path ?? ""}`
            .toLowerCase()
            .includes(search)),
    );
  }

  
  const statusFilter = c.req.query("status");
  if (statusFilter) {
    const statuses = statusFilter.split(",");
    items = items.filter((p) => statuses.includes(p.status));
  }

  
  const envFilter = c.req.query("environment");
  if (envFilter) {
    const envs = envFilter.split(",");
    items = items.filter((p) => envs.includes(p.environment));
  }

  
  const importFilter = c.req.query("importState");
  if (importFilter) {
    const states = importFilter.split(",");
    items = items.filter(
      (p) => p.importState && states.includes(p.importState),
    );
  }

  
  const sortBy = c.req.query("sort") || "createdAt";
  const sortDir = c.req.query("order") || "desc";

  items.sort((a, b) => {
    let aVal: number | string, bVal: number | string;
    switch (sortBy) {
      case "name":
        aVal = a.name.toLowerCase();
        bVal = b.name.toLowerCase();
        break;
      case "healthScore":
        aVal = a.healthScore;
        bVal = b.healthScore;
        break;
      case "updatedAt":
        aVal = new Date(
          a.updatedAt === "just now" ? Date.now() : a.updatedAt,
        ).getTime();
        bVal = new Date(
          b.updatedAt === "just now" ? Date.now() : b.updatedAt,
        ).getTime();
        break;
      case "status":
        aVal = a.status;
        bVal = b.status;
        break;
      case "environment":
        aVal = a.environment;
        bVal = b.environment;
        break;
      case "createdAt":
      default:
        aVal = new Date(a.createdAt).getTime();
        bVal = new Date(b.createdAt).getTime();
        break;
    }
    const cmp =
      typeof aVal === "string"
        ? aVal.localeCompare(bVal as string)
        : aVal - (bVal as number);
    return sortDir === "asc" ? cmp : -cmp;
  });

  return c.json({ items, total: items.length });
});









projectRoutes.get("/:id/tree", async (c) => {
  const project = projects.get(c.req.param("id"));
  if (!project) return c.json({ error: "Project not found" }, 404);

  const query = z
    .object({
      rootId: z.string().min(1).optional(),
      sessionId: z.string().min(1).max(256).optional(),
      path: z.string().max(4096).optional(),
      showHidden: z.enum(["1", "true"]).optional(),
      showIgnored: z.enum(["1", "true"]).optional(),
      limit: z.coerce.number().int().min(1).max(WORKSPACE_TREE_MAX_ENTRIES).optional(),
      cursor: z.string().max(16384).optional(),
    })
    .safeParse(c.req.query());
  if (!query.success)
    return c.json({ error: "Invalid workspace tree query" }, 400);

  try {
    const root = await treeRoot(project, query.data.rootId, query.data.sessionId);
    const relativePath = query.data.path === "." ? "" : (query.data.path ?? "");
    const showHidden = query.data.showHidden === "1" || query.data.showHidden === "true";
    const showIgnored = query.data.showIgnored === "1" || query.data.showIgnored === "true";
    const limit = query.data.limit ?? WORKSPACE_TREE_MAX_ENTRIES;
    const listing = await workspaceIndexService.listChildren({
      projectId: project.id,
      root,
      relativePath,
      showHidden,
      showIgnored,
      cursor: query.data.cursor,
      limit,
    });
    return c.json(listing);
  } catch (error) {
    const indexCode = (error as { code?: string }).code;
    if (indexCode === "INVALID_PATH") return c.json({ error: String(error), code: indexCode }, 400);
    if (indexCode === "INDEX_NOT_FOUND") return c.json({ error: String(error), code: indexCode }, 404);
    if (indexCode === "INDEX_FORBIDDEN") return c.json({ error: String(error), code: indexCode }, 403);
    if (indexCode === "INDEX_CURSOR_STALE") return c.json({ error: String(error), code: indexCode }, 409);
    if (error instanceof GitWorkspaceError)
      return c.json({ error: error.message }, error.status as 400 | 404 | 409 | 500);
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return c.json({ error: "Workspace directory not found." }, 404);
    if (code === "EACCES" || code === "EPERM")
      return c.json({ error: "Workspace directory is not readable." }, 403);
    logger.error(
      { err: error instanceof Error ? error.message : String(error) },
      "[projects] workspace tree listing failed",
    );
    return c.json({ error: "Rust workspace indexer is unavailable.", code: "INDEX_UNAVAILABLE" }, 503);
  }
});

const workspaceFileMutationSchema = z.object({
  rootId: z.string().min(1).max(256).optional(),
  path: z.string().min(1).max(4096),
});






projectRoutes.post("/:id/file/rename", async (c) => {
  const project = projects.get(c.req.param("id"));
  if (!project) return c.json({ error: "Project not found" }, 404);
  const body = await c.req.json().catch(() => null);
  const parsed = workspaceFileMutationSchema
    .extend({ newName: z.string().min(1).max(255) })
    .safeParse(body);
  if (!parsed.success) return c.json({ error: "Invalid rename payload" }, 400);
  try {
    const root = await treeRoot(project, parsed.data.rootId);
    const source = resolveProjectWorkspaceFile(root, parsed.data.path);
    const newName = assertWorkspaceFileName(parsed.data.newName);
    const nextPath = path.posix.join(path.posix.dirname(source.clean), newName);
    if (nextPath === source.clean)
      return c.json({ projectId: project.id, path: source.clean, previousPath: source.clean });
    const target = resolveSafeFile(source.workspacePath, nextPath);
    assertProjectFileMutationAllowed(project.id);
    await withProjectMutation(project.id, async () => {
      assertProjectFileMutationAllowed(project.id);
      const current = resolveProjectWorkspaceFile(root, source.clean);
      if (existsSync(target))
        throw new AgentRuntimeError(`A file already exists at: ${nextPath}`, "VALIDATION_ERROR", 400);
      
      linkSync(current.absolute, target);
      try { unlinkSync(current.absolute); }
      catch (error) { unlinkSync(target); throw error; }
    });
    invalidateWorkspaceSessionEnvironments(project.id);
    return c.json({ projectId: project.id, path: nextPath, previousPath: source.clean });
  } catch (error) {
    return projectFileRouteError(c, error);
  }
});


projectRoutes.post("/:id/file/trash", async (c) => {
  const project = projects.get(c.req.param("id"));
  if (!project) return c.json({ error: "Project not found" }, 404);
  const body = await c.req.json().catch(() => null);
  const parsed = workspaceFileMutationSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Invalid trash payload" }, 400);
  try {
    const root = await treeRoot(project, parsed.data.rootId);
    const file = resolveProjectWorkspaceFile(root, parsed.data.path);
    assertProjectFileMutationAllowed(project.id);
    await withProjectMutation(project.id, async () => {
      assertProjectFileMutationAllowed(project.id);
      const current = resolveProjectWorkspaceFile(root, file.clean);
      const { default: trash } = await import("trash");
      await trash(current.absolute, { glob: false });
    });
    invalidateWorkspaceSessionEnvironments(project.id);
    return c.json({ projectId: project.id, path: file.clean, trashed: true });
  } catch (error) {
    return projectFileRouteError(c, error);
  }
});


projectRoutes.get("/:id/git/workspaces", withGitProject(async (c, project) => {
  const root = projectGitRoot(project, c.req.query("rootId"));
  const inventoryOnly = c.req.query("mode") === "inventory";
  const usage = inventoryOnly ? undefined : readWorktreeSessionUsage();
  return c.json(
    await listGitWorkspaces(
      root.repository,
      root.scope,
      usage?.sessionCounts,
      usage?.activeSessionCounts,
      {
        includeHistory: false,
        inspectStatus: !inventoryOnly,
        includeRemoteBranches: !inventoryOnly,

        signal: c.req.raw.signal,
      },
    ),
  );
}));


projectRoutes.get("/:id/git/sync/preview", withGitProject(async (c, project) => {
  const root = projectGitRoot(project, c.req.query("rootId"));
  return c.json(await gitRemoteSyncPreview(root.repository));
}));


projectRoutes.post("/:id/git/sync", withGitProject(async (c, project) => {
  const schema = z.object({
    rootId: z.string().optional(),
    expectedHead: z.string().regex(/^[a-f0-9]{40,64}$/i).optional(),
    strategy: z.enum(["ff-only", "merge"]).optional(),
  });
  const data = await readProjectBody(c, schema, "Invalid Git sync request");
  if (data instanceof Response) return data;
  const root = projectGitRoot(project, data.rootId, true);
  return c.json(await syncGitCheckout(root.repository, data));
}));


projectRoutes.post("/:id/git/fetch", withGitProject(async (c, project) => {
  const schema = z.object({ rootId: z.string().optional() });
  let body: unknown;
  try { body = await c.req.json(); } catch { body = {}; }
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) return c.json({ error: "Invalid Git fetch request" }, 400);
  const root = projectGitRoot(project, parsed.data.rootId, true);
  return c.json(await fetchGitWorkspace(root.repository));
}));


projectRoutes.get("/:id/git/history", withGitProject(async (c, project) => {
  const root = projectGitRoot(project, c.req.query("rootId"));
  return c.json(await gitHistoryPage(root.repository, {
    offset: Number(c.req.query("offset") ?? 0),
    limit: Number(c.req.query("limit") ?? 100),
    snapshot: c.req.query("snapshot"),
    ref: c.req.query("ref") || undefined,
  }));
}));

projectRoutes.get("/:id/git/associations", withGitProject(async (c, project) => {
  const root = projectGitRoot(project, c.req.query("rootId"));
  const [workspace, refs, epics] = await Promise.all([
    listGitWorkspaces(root.repository, root.scope, undefined, undefined, { includeHistory: false, inspectStatus: false }), gitHistoryRefs(root.repository), gitEpicStore.list(project.id, root.scope),
  ]);
  const sessions = listGitSessions(project.id).map(session => {
    const backend = session.backend;
    const workPaths = [backend?.workDir, ...(backend?.workspaceRoots ?? []).map(item => item.path)].filter((value): value is string => Boolean(value)).map(value => {
      try { return canonicalWorkspaceDirectory(value); } catch { return normalize(value); }
    });
    return { id: session.id, title: session.title, status: session.status, workPaths };
  });
  return c.json({ epics, refs, sessions: sessions.map(({ id, title, status }) => ({ id, title, status })), branches: indexBranchSessions(refs.map(ref => ref.fullName), workspace.worktrees, sessions, epics) });
}));


projectRoutes.get("/:id/git/commit-sessions", withGitProject(async (c, project) => {
  const root = projectGitRoot(project, c.req.query("rootId"));
  const shas = [...new Set((c.req.query("shas") ?? "").split(",").map((sha) => sha.trim()).filter(Boolean))];
  if (!shas.length) return c.json({ links: [] });
  if (shas.length > MAX_COMMIT_SESSION_LINKS || shas.some((sha) => !/^[a-f0-9]{7,64}$/i.test(sha)))
    return c.json({ error: "Invalid commit list." }, 400);
  const [commitPaths, workspace] = await Promise.all([
    gitCommitFilePaths(root.repository, shas),
    listGitWorkspaces(root.repository, root.scope, undefined, undefined, { includeHistory: false, inspectStatus: false }),
  ]);
  const worktrees = workspace.worktrees.map((tree) => tree.path);
  const canonicalPaths = new Map<string, string>();
  const canonicalWorkspacePath = (value: string) => {
    const cached = canonicalPaths.get(value);
    if (cached) return cached;
    let canonicalValue: string;
    try { canonicalValue = canonicalWorkspaceDirectory(value); } catch { canonicalValue = normalize(value); }
    canonicalPaths.set(value, canonicalValue);
    return canonicalValue;
  };

  const candidates = listGitSessions(project.id).filter((session) => {
    const paths = [session.backend?.workDir, ...(session.backend?.workspaceRoots ?? []).map((item) => item.path)]
      .filter((value): value is string => Boolean(value));
    return paths.some((value) => repositoryPathPrefix(workspace.repositoryRoot, worktrees, canonicalWorkspacePath(value)) !== null);
  });
  const sessions: SessionChangedPaths[] = [];
  for (let index = 0; index < candidates.length; index += 8) {
    const loaded = await Promise.all(candidates.slice(index, index + 8).map(async (session) => {
      try {
        const edited = await getSessionEditedPaths(session.id);
        const paths: string[] = [];
        for (const item of edited.roots) {
          const prefix = repositoryPathPrefix(workspace.repositoryRoot, worktrees, item.workspacePath);
          if (prefix === null) continue;
          for (const filePath of item.paths) {

            const gitPath = filePath.split(path.sep).join("/");
            paths.push(prefix ? `${prefix}/${gitPath}` : gitPath);
          }
        }
        return paths.length ? { id: session.id, title: session.title, status: session.status, paths } : null;
      } catch {

        return null;
      }
    }));
    for (const item of loaded) if (item) sessions.push(item);
  }
  const links = linkCommitSessions(
    shas.map((sha) => ({ sha, paths: commitPaths.get(sha) ?? [] })),
    sessions,
  );
  return c.json({ links: shas.map((sha) => ({ sha, sessions: links.get(sha) ?? [] })) });
}));

projectRoutes.get("/:id/git/state", withGitProject(async (c, project) => {
  return c.json(await gitHistoryState(projectGitRoot(project, c.req.query("rootId")).repository));
}));
projectRoutes.get("/:id/git/conflict", withGitProject(async (c, project) => {
  return c.json(await gitHistoryConflict(projectGitRoot(project, c.req.query("rootId")).repository, c.req.query("path") ?? "", undefined, undefined, c.req.raw.signal));
}));
projectRoutes.get('/:id/git/conflict/content', withGitProject(async (c, project) => {
  const { path: filePath, rootId, ...query } = c.req.query();
  if (!filePath) return c.json({ error: 'Conflict path is required.' }, 400);
  const parsed = conversationGitSliceSchema.safeParse(query);
  if (!parsed.success) return c.json({ error: 'Invalid conflict content range.' }, 400);
  return c.json(await gitHistoryConflict(projectGitRoot(project, rootId).repository, filePath, undefined, parsed.data, c.req.raw.signal));
}));
projectRoutes.put("/:id/git/conflict", async (c) => {
  const project = projects.get(c.req.param("id"));
  if (!project) return c.json({ error: "Project not found" }, 404);
  const schema = z.object({ rootId: z.string().optional(), path: z.string().min(1).max(4096), expectedRevision: z.string().min(1), content: z.string().max(2 * 1024 * 1024).optional(), choice: z.enum(["target", "source", "delete"]).optional(), resolve: z.boolean(), resolutionState: z.unknown().optional() });
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
  const parsed = schema.safeParse(body);
  if (!parsed.success || JSON.stringify(parsed.data.resolutionState ?? null).length > 100 * 1024) return c.json({ error: "Invalid conflict save" }, 400);
  try { return c.json(await gitHistoryConflict(projectGitRoot(project, parsed.data.rootId, true).repository, parsed.data.path, parsed.data)); }
  catch (error) { return gitWorkspaceRouteError(c, error); }
});

projectRoutes.post("/:id/git/epics", withGitProject(async (c, project) => {
  const schema = z.object({ rootId: z.string().optional(), id: z.string().uuid().optional(), expectedVersion: z.number().int().positive().optional(), name: z.string().trim().min(1).max(160), description: z.string().max(10000), refs: z.array(z.string().regex(/^refs\/(heads|remotes|tags)\/.+/)).max(100), sessionIds: z.array(z.string().max(160)).max(500), archived: z.boolean() });
  const data = await readProjectBody(c, schema, "Invalid Epic");
  if (data instanceof Response) return data;
  const root = projectGitRoot(project, data.rootId, true);
  await agentRuntimeStore.hydrateSessions();
  const sessions = new Set(agentRuntimeStore.listSessions({ projectId: project.id, limit: Number.MAX_SAFE_INTEGER }).map(session => session.id));
  if (data.sessionIds.some(id => !sessions.has(id))) throw new GitWorkspaceError("Select unarchived sessions in this project.");
  return c.json(await gitEpicStore.save(project.id, root.scope, data));
}));

projectRoutes.get("/:id/git/commits/:sha", withGitProject(async (c, project) => {
  const root = projectGitRoot(project, c.req.query("rootId"));
  return c.json(await gitCommitDetail(root.repository, c.req.param().sha));
}));

projectRoutes.post("/:id/git/actions", withGitProject(async (c, project) => {
  const schema = z.object({
    rootId: z.string().optional(),
    action: z.enum(["merge", "rebase", "cherry-pick", "reset", "fetch", "track", "continue", "abort"]),
    expectedHead: z.string().regex(/^[a-f0-9]{40,64}$/i),
    target: z.string().max(1024).optional(),
    branch: z.string().max(255).optional(),
    resetMode: z.enum(["soft", "mixed", "hard"]).optional(),
    confirmed: z.boolean().optional(),
  });
  const data = await readProjectBody(c, schema, "Invalid Git action");
  if (data instanceof Response) return data;
  const root = projectGitRoot(project, data.rootId, true);
  return c.json(await gitHistoryAction(root.repository, data));
}));



projectRoutes.get("/:id/git/commit/preview", withGitProject(async (c, project) => {
  const root = projectGitRoot(project, c.req.query("rootId"), true);
  return c.json(await gitCommitPreview(root.repository));
}));

projectRoutes.post("/:id/git/commit", withGitProject(async (c, project) => {
  const schema = z.object({
    rootId: z.string().optional(),
    
    message: z
      .string()
      .trim()
      .min(1)
      .max(20000)
      .refine((value) => value.trim().length > 0, {
        message: "提交说明不能为空。",
      }),
    paths: z.array(z.string().min(1).max(4096)).min(1).max(100).optional(),
    push: z.boolean().optional(),
    expectedHead: z.string().regex(/^[a-f0-9]{40,64}$/i),
  });
  const data = await readProjectBody(c, schema, "Invalid commit");
  if (data instanceof Response) return data;
  const root = projectGitRoot(project, data.rootId, true);
  return c.json(await commitGitWorktree(root.repository, data));
}));

projectRoutes.get("/:id/git/push", withGitProject(async (c, project) => {
  const root = projectGitRoot(project, c.req.query("rootId"), true);
  return c.json(await reviewGitPush(root.repository));
}));

projectRoutes.post("/:id/git/push", withGitProject(async (c, project) => {
  const schema = z.object({
    rootId: z.string().optional(),
    expectedHead: z.string().regex(/^[a-f0-9]{40,64}$/i),
    expectedBranch: z.string().min(1).max(255),
    expectedUpstream: z.string().min(1).max(1024),
  });
  const data = await readProjectBody(c, schema, "Invalid push");
  if (data instanceof Response) return data;
  const root = projectGitRoot(project, data.rootId, true);
  return c.json(await pushGitWorktree(root.repository, data));
}));

projectRoutes.get("/:id/git/worktrees/preview", withGitProject(async (c, project) => {
  const branch = z.string().min(1).max(1024).safeParse(c.req.query("branch"));
  if (!branch.success) return c.json({ error: "Invalid branch" }, 400);
  const root = projectGitRoot(project, c.req.query("rootId"), true);
  return c.json(await previewGitWorktreePath(root.repository, root.scope, branch.data));
}));


projectRoutes.get("/:id/git/worktrees/changes", withGitProject(async (c, project) => {
  const worktreePath = z.string().min(1).max(4096).safeParse(c.req.query("path"));
  if (!worktreePath.success) return c.json({ error: "Invalid worktree path" }, 400);
  const root = projectGitRoot(project, c.req.query("rootId"), true);
  return c.json(await listWorktreeChanges(root.repository, worktreePath.data));
}));

projectRoutes.get("/:id/git/worktrees/cleanup", withGitProject(async (c, project) => {
  const root = projectGitRoot(project, c.req.query("rootId"), true);
  return c.json(await previewGitWorktreeCleanup(root.repository, root.scope, readWorktreeSessionUsage));
}));

projectRoutes.post("/:id/git/worktrees/cleanup", withGitProject(async (c, project) => {
  const data = await readProjectBody(c, cleanupWorktreeSchema, "Validation failed", "Invalid JSON");
  if (data instanceof Response) return data;
  const root = projectGitRoot(project, data.rootId, true);
  return c.json(await cleanupGitWorktrees(root.repository, root.scope, [...new Set(data.paths)], readWorktreeSessionUsage));
}));

projectRoutes.post("/:id/git/worktrees", withGitProject(async (c, project) => {
  const data = await readProjectBody(c, createWorktreeSchema);
  if (data instanceof Response) return data;
  const root = projectGitRoot(project, data.rootId, true);
  const worktree = await createGitWorktree(
    root.repository,
    root.scope,
    data,
  );
  return c.json({ worktree }, 201);
}));


projectRoutes.delete("/:id/git/worktrees", withGitProject(async (c, project) => {
  const data = await readProjectBody(c, removeWorktreeSchema);
  if (data instanceof Response) return data;
  const root = projectGitRoot(project, data.rootId, true);
  if (data.missingOnly) await removeMissingGitWorktree(root.repository, data.path);
  else await removeGitWorktree(root.repository, root.scope, data.path, {
    force: data.force,
    readUsage: readWorktreeSessionUsage,
  });
  return c.json({ removed: true });
}));


projectRoutes.get("/:id/git/worktrees/prune", withGitProject(async (c, project) => {
  const root = projectGitRoot(project, c.req.query("rootId"), true);
  return c.json(await previewGitWorktreePrune(root.repository));
}));

projectRoutes.post("/:id/git/worktrees/prune", withGitProject(async (c, project) => {
  const body = await c.req.json().catch(() => null);
  const parsed = cleanupWorktreeSchema.extend({ paths: z.array(z.string().min(1).max(4096)).max(MAX_WORKTREE_CLEANUP_PATHS) }).safeParse(body);
  if (!parsed.success) return c.json({ error: "Preview and confirm the complete prune path list first." }, 400);
  const queryRoot = c.req.query("rootId");
  if (queryRoot && parsed.data.rootId && queryRoot !== parsed.data.rootId) return c.json({ error: "Conflicting rootId" }, 400);
  const root = projectGitRoot(project, parsed.data.rootId ?? queryRoot, true);
  await pruneGitWorktrees(root.repository, [...new Set(parsed.data.paths)], readWorktreeSessionUsage);
  const usage = readWorktreeSessionUsage();
  return c.json(
    await listGitWorkspaces(
      root.repository,
      root.scope,
      usage.sessionCounts,
      usage.activeSessionCounts,
      { includeHistory: false },
    ),
  );
}));


projectRoutes.get('/:id/stats',async c=>{
  const id=c.req.param('id');if(!projects.has(id)) return c.json({error:'Not found'},404);
  const sessions=(await runtimeSessionControl.listSessionProjection()) as import('../../modules/agent-runtime/contracts.js').AgentSession[];
  const visible=sessions.filter(s=>s.projectId===id && !s.sessionMetadata?.deletedAt && !s.sessionMetadata?.archivedAt);
  const recent=new Date(Date.now()-7*86400000).toISOString();
  const runs=await Promise.all(visible.map(s=>runtimeHistory.listRunHistory(s.id)));
  return c.json({sessionCount:visible.length,nodeCount:0,recentRunCount:runs.flat().filter(r=>(r as {startedAt:string}).startedAt>recent).length,lastActivity:visible.map(s=>s.updatedAt).sort().at(-1) ?? null});
});


projectRoutes.get("/:id", (c) => {
  const id = c.req.param("id");
  const project = projects.get(id);
  if (!project) return c.json({ error: "Project not found" }, 404);
  return c.json(project);
});


projectRoutes.post("/check-duplicate", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  const {
    kind,
    repoUrl,
    localPath,
    distribution,
    path: wslPath,
  } = body as Record<string, unknown>;
  const result = checkDuplicate({
    kind: (kind as string) ?? "",
    repoUrl: repoUrl as string | undefined,
    localPath: localPath as string | undefined,
    distribution: distribution as string | undefined,
    path: wslPath as string | undefined,
  });
  return c.json(result);
});


projectRoutes.post("/", async (c) => {
  const data = await readProjectBody(c, createProjectSchema);
  if (data instanceof Response) return data;

  const {
    name,
    environment,
    source,
    overwriteExisting,
    origin,
  } = data;
  const requestedOrigin: ProjectOrigin = origin ?? "workbench";
  if (source.kind === "wsl") {
    if (!source.distribution || !source.path)
      return c.json(
        { error: "WSL source requires distribution and path" },
        400,
      );
    try {
      const canonical = await canonicalizeWorkspaceLocation({
        kind: "wsl",
        distribution: source.distribution,
        path: source.path,
      });
      if (canonical.kind !== "wsl")
        throw new Error(
          "WSL workspace normalization returned the wrong runtime.",
        );
      source.distribution = canonical.distribution;
      source.path = canonical.path;
    } catch (error) {
      return c.json(
        {
          error:
            error instanceof Error
              ? error.message
              : "WSL workspace is unavailable",
        },
        400,
      );
    }
  }

  
  let normalization: WorkspacePathResolution | undefined;
  if ((source.kind === "localPath" && source.localPath) || (source.kind === "wsl" && source.distribution && source.path)) {
    try {
      normalization = await resolveWorkspaceProjectLocation(source.kind === "wsl"
        ? { kind: "wsl", distribution: source.distribution!, path: source.path! }
        : { kind: "host", path: source.localPath! });
      if (normalization.location.kind === "host") source.localPath = normalization.location.path;
      else { source.path = normalization.location.path; source.distribution = normalization.location.distribution; }
    } catch (error) { return c.json({ error: (error as Error).message }, 400); }
  }
  
  if (source.kind !== "scratch" && !overwriteExisting) {
    const dup = checkDuplicate(
      {
        kind: source.kind,
        repoUrl: source.repoUrl,
        localPath: source.localPath,
        distribution: source.distribution,
        path: source.path,
      },
      
      
      { includeSession: true },
    );
    if (dup.exists && dup.existingId) {
      
      
      
      if (requestedOrigin === "workbench" && dup.existingOrigin === "session") {
        const promoted = promoteSessionProject(dup.existingId, name);
        if (promoted)
          return c.json(
            { project: promoted, normalization: normalization?.redirected ? normalization : undefined },
            200,
          );
      }
      
      
      if (requestedOrigin === "session") {
        const existing = projects.get(dup.existingId);
        if (existing)
          return c.json(
            { project: existing, normalization: normalization?.redirected ? normalization : undefined },
            200,
          );
      }
    }
    if (dup.exists) {
      return c.json(
        {
          error: "Duplicate project source detected",
          duplicate: {
            existingId: dup.existingId,
            existingName: dup.existingName,
            reason: dup.reason,
          },
          code: "DUPLICATE_SOURCE",
        },
        409,
      );
    }
  }

  
  let replacedId: string | undefined;
  if (overwriteExisting && source.kind !== "scratch") {
    const dup = checkDuplicate({
      kind: source.kind,
      repoUrl: source.repoUrl,
      localPath: source.localPath,
      distribution: source.distribution,
      path: source.path,
    });
    if (dup.exists && dup.existingId) {
      if (hasActiveProjectSession(dup.existingId))
        return c.json(
          {
            error: `项目「${dup.existingName ?? dup.existingId}」仍有运行中或排队中的会话，结束后再覆盖导入。`,
            code: "WORKSPACE_BUSY",
            duplicate: { existingId: dup.existingId, existingName: dup.existingName },
          },
          409,
        );
      replacedId = dup.existingId;
    }
  }

  const id = `proj-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  const project: ProjectRecord = {
    id,
    name,
    status: "healthy",
    environment,
    healthScore: source.kind === "scratch" ? 80 : 0,
    activeAgents: 0,
    activeHumans: 1,
    openRisks: 0,
    updatedAt: "just now",
    source: {
      kind: source.kind,
      repoUrl: source.repoUrl,
      branch: source.branch || (source.kind === "git" ? "main" : undefined),
      localPath: source.localPath,
      distribution: source.distribution,
      path: source.path,
    },
    importState: source.kind === "scratch" ? "ready" : "syncing",
    
    
    origin: origin === "session" ? "session" : undefined,
    createdBy: "current-user",
    createdAt: new Date().toISOString(),
  };

  
  commitProjects(() => {
    if (replacedId) projects.delete(replacedId);
    projects.set(id, project);
    initializeProjectSettings(id);
  });
  if (replacedId) await cleanupGitWorkDir(replacedId);
  workspaceIndexService.indexProject(id, projectWorkspaceRoots(project));
  logger.info({ projectId: id, name, kind: source.kind }, "[projects] created");

  return c.json({ project, normalization: normalization?.redirected ? normalization : undefined }, 201);
});


projectRoutes.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const project = projects.get(id);
  if (!project) return c.json({ error: "Project not found" }, 404);

  const data = await readProjectBody(c, updateProjectSchema);
  if (data instanceof Response) return data;

  const oldStatus = project.status;
  const next: ProjectRecord = { ...project };

  if (data.name !== undefined) next.name = data.name;
  if (data.environment !== undefined) next.environment = data.environment;
  if (data.status !== undefined) next.status = data.status;
  if (data.healthScore !== undefined) next.healthScore = data.healthScore;
  if (data.importState !== undefined) next.importState = data.importState;
  if (data.importError !== undefined) next.importError = data.importError;
  if (data.activeAgents !== undefined) next.activeAgents = data.activeAgents;
  if (data.activeHumans !== undefined) next.activeHumans = data.activeHumans;
  if (data.openRisks !== undefined) next.openRisks = data.openRisks;

  next.updatedAt = "just now";
  commitProjects(() => projects.set(id, next));

  
  if (data.status && data.status !== oldStatus) {
    logger.info(
      { projectId: id, from: oldStatus, to: data.status },
      "[projects] status changed",
    );
  }

  return c.json(next);
});


projectRoutes.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const project = projects.get(id);
  if (!project) return c.json({ error: "Project not found" }, 404);

  
  const backupFile = resolve(join(DATA_ROOT, `projects_backup_${id}.json`));
  try {
    atomicWriteJson(
      backupFile,
      { project, backedUpAt: new Date().toISOString() },
      { preserveBackup: false },
    );
    logger.info(
      { projectId: id, backup: backupFile },
      "[projects] backup created before delete",
    );
  } catch {
    
    logger.warn(
      { projectId: id },
      "[projects] backup failed, proceeding with delete",
    );
  }

  
  commitProjects(() => projects.delete(id));
  const cleanupResult = await cleanupGitWorkDir(id);
  revokeAllProjectToolGrants(id);
  logger.info(
    { projectId: id, gitCleaned: cleanupResult.cleaned },
    "[projects] deleted",
  );

  return c.json({
    ok: true,
    gitCleaned: cleanupResult.cleaned,
    gitCleanError: cleanupResult.error,
    backupFile: existsSync(backupFile) ? backupFile : undefined,
  });
});



export function syncProjectBasics(
  projectId: string,
  basics: {
    name?: string;
    environment?: "production" | "staging" | "development";
  },
): boolean {
  const current = projects.get(projectId);
  if (!current) return false;
  const project: ProjectRecord = { ...current };
  let changed = false;
  if (basics.name !== undefined && basics.name !== project.name) {
    project.name = basics.name;
    changed = true;
  }
  if (
    basics.environment !== undefined &&
    basics.environment !== project.environment
  ) {
    project.environment = basics.environment;
    changed = true;
  }
  if (changed) {
    project.updatedAt = new Date().toISOString();
    commitProjects(() => projects.set(projectId, project));
  }
  return changed;
}
