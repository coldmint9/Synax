import fs from "node:fs";
import path from "node:path";
import { DATA_ROOT } from "../../../infrastructure/runtime/env.js";
import { agentRuntimeStore } from "../session-store.js";
import type { AgentSession } from "../contracts.js";
import { sandboxConfigForSession, sandboxPolicy } from "../sandbox/index.js";
import {
  projectSourceLocation,
  projectWorkspaceRoots,
  readWorkspaceProject,
  workspaceRootHostPath,
  workspaceRootLocation,
  type ProjectWorkspaceRoot,
} from "../../project-workspace.js";
import {
  canonicalizeWorkspaceLocationSync,
  parseWslUncPath,
  workspaceLocationHostPath,
  type WorkspaceLocation,
} from "../../workspace-location.js";
import { AgentWorkspaceUnavailableError } from "../runtime-errors.js";
import { recoverSessionCheckout } from "../session-checkout-recovery.js";
import {
  boundWorkspaceMembers,
  clearHostWorkspaceMembers,
  setHostWorkspaceMembers,
} from "../workspace-members.js";





export function setSessionWorkspaceMembers(
  sessionId: string,
  directories: readonly string[],
): void {
  setHostWorkspaceMembers(sessionId, directories);
}

export function clearSessionWorkspaceMembers(sessionId: string): void {
  clearHostWorkspaceMembers(sessionId);
}

const sessionWorkspaceRoots = new Map<string, string>();







const membershipCache = new Map<
  string,
  { projectId: string; roots: ProjectWorkspaceRoot[]; signature: string }
>();
const MAX_MEMBERSHIP_CACHE = 2048;






function membershipSignature(sessionId: string, binding: unknown): string {
  const backend = binding as
    | {
        workspaceRoots?: unknown;
        workspaceLocation?: unknown;
        workDir?: unknown;
        rootWorktrees?: unknown;
        workspaceBindingRevision?: unknown;
      }
    | undefined;
  return JSON.stringify([
    backend?.workspaceRoots ?? null,
    backend?.workspaceLocation ?? null,
    backend?.workDir ?? null,
    backend?.rootWorktrees ?? null,
    backend?.workspaceBindingRevision ?? null,
    sessionWorkspaceRoots.get(sessionId) ?? null,
  ]);
}

export function invalidateSessionWorkspaceRoots(sessionId?: string): void {
  if (sessionId === undefined) membershipCache.clear();
  else membershipCache.delete(sessionId);
}

export function workspaceRoot(sessionId?: string): string {
  if (!sessionId) return path.resolve(process.cwd());
  const selected = agentExecutionRoot(sessionId);
  if (selected) return selected;
  const bound = sessionWorkspaceRoots.get(sessionId);
  if (bound) return bound;
  const session = agentRuntimeStore.tryGetSession(sessionId);
  if (!session) throw new Error("The session has no registered workspace.");
  return resolveSessionWorkDir(sessionId, session.projectId);
}





export function sessionWorkspaceDirectories(sessionId?: string): string[] {
  const roots = [workspaceRoot(sessionId)];
  if (sessionId) roots.push(...boundWorkspaceMembers(sessionId));
  const session = sessionId ? agentRuntimeStore.tryGetSession(sessionId) : undefined;
  if (session) {
    
    try {
      for (const root of resolveWorkspaceRootsFromSession(session))
        if (root.status === "available") roots.push(workspaceRootHostPath(root));
    } catch {
    }
  }
  roots.push(...(sandboxConfigForSession(sessionId ?? "__default__").workspaceRoots ?? []));
  const seen = new Set<string>();
  const directories: string[] = [];
  for (const root of roots) {
    let canonical = path.resolve(root);
    try {
      canonical = fs.realpathSync(canonical);
    } catch {
    }
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    directories.push(canonical);
  }
  
  return directories.sort((left, right) => right.length - left.length);
}

export function resolveWorkspaceRoot(inputPath: string): string {
  if (!path.isAbsolute(inputPath) || inputPath.includes("\0"))
    throw new Error("Workspace root must be an absolute path.");
  const resolved = path.resolve(inputPath);
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory())
    throw new Error("Workspace root must point to a directory.");
  return resolved;
}

export function setSessionWorkspaceRoot(
  sessionId: string,
  inputPath: string,
): string {
  const root = resolveWorkspaceRoot(inputPath);
  sessionWorkspaceRoots.set(sessionId, root);
  return root;
}

export function tryGetSessionWorkspaceRoot(
  sessionId: string,
): string | undefined {
  return sessionWorkspaceRoots.get(sessionId);
}

interface ProjectWorkDirEntry {
  id: string;
  name?: string;
  primaryName?: string;
  source?: {
    kind?: string;
    localPath?: string;
    distribution?: string;
    path?: string;
  };
}

function readProjectWorkDirEntries(): ProjectWorkDirEntry[] {
  const projectsFile = path.join(DATA_ROOT, "projects.json");
  const raw = JSON.parse(fs.readFileSync(projectsFile, "utf8")) as unknown;
  if (Array.isArray(raw)) return raw as ProjectWorkDirEntry[];
  if (
    raw &&
    typeof raw === "object" &&
    Array.isArray((raw as { items?: unknown }).items)
  ) {
    return (raw as { items: ProjectWorkDirEntry[] }).items;
  }
  return [];
}

function entryLocation(
  entry: ProjectWorkDirEntry | undefined,
): WorkspaceLocation | undefined {
  return entry ? projectSourceLocation(entry) : undefined;
}


export function resolveProjectWorkDir(projectId: string): string {
  const location = resolveProjectWorkspaceLocation(projectId);
  if (!location) throw new Error("The project has no registered workspace.");
  return workspaceLocationHostPath(location);
}

export function resolveProjectWorkspaceLocation(
  projectId: string,
): WorkspaceLocation | undefined {
  return entryLocation(
    readProjectWorkDirEntriesSafely().find((entry) => entry.id === projectId),
  );
}


export function resolveRegisteredProjectWorkDir(projectId: string): string {
  const location = resolveProjectWorkspaceLocation(projectId);
  if (!location) throw new Error("The project has no registered workspace.");
  return workspaceLocationHostPath(canonicalizeWorkspaceLocationSync(location));
}

export function tryResolveSessionWorkspaceLocation(
  sessionId: string,
  projectId: string,
): WorkspaceLocation | undefined {
  const registered = resolveProjectWorkspaceLocation(projectId);
  const bound = boundSessionWorkspaceLocation(sessionId);
  if (!bound) return registered;
  
  
  return recoverSessionCheckout(
    bound,
    registeredCheckoutLocation(sessionId, projectId) ?? registered,
  );
}






function registeredCheckoutLocation(
  sessionId: string,
  projectId: string,
): WorkspaceLocation | undefined {
  const rootId = (
    agentRuntimeStore.tryGetSession(sessionId)?.sessionMetadata?.backend as
      | { executionRootId?: string }
      | undefined
  )?.executionRootId;
  if (!rootId) return undefined;
  const project = readWorkspaceProject(projectId);
  const member =
    project && projectWorkspaceRoots(project).find((item) => item.id === rootId);
  return member ? workspaceRootLocation(member) : undefined;
}


function boundSessionWorkspaceLocation(
  sessionId: string,
): WorkspaceLocation | undefined {
  const binding = agentRuntimeStore.tryGetSession(sessionId)?.sessionMetadata
    ?.backend as
    | {
        workspaceLocation?: WorkspaceLocation;
        workDir?: string | null;
      }
    | undefined;
  if (binding?.workspaceLocation) return binding.workspaceLocation;
  if (binding?.workDir)
    return (
      parseWslUncPath(binding.workDir) ?? {
        kind: "host",
        path: binding.workDir,
      }
    );
  const transient = tryGetSessionWorkspaceRoot(sessionId);
  if (transient)
    return parseWslUncPath(transient) ?? { kind: "host", path: transient };
  return undefined;
}

export function resolveSessionWorkspaceLocation(
  sessionId: string,
  projectId: string,
): WorkspaceLocation {
  const location = tryResolveSessionWorkspaceLocation(sessionId, projectId);
  if (location) return location;
  throw new Error(
    "The session has no registered workspace. Select an existing working directory before executing.",
  );
}


export function resolveSessionWorkDir(
  sessionId: string,
  projectId: string,
): string {
  const selected = agentExecutionRoot(sessionId);
  if (selected) return selected;
  const bound = tryGetSessionWorkspaceRoot(sessionId);
  if (bound) return bound;
  return workspaceLocationHostPath(
    resolveSessionWorkspaceLocation(sessionId, projectId),
  );
}






export function assertWorkspaceDirectory(directory: string): string {
  
  if (parseWslUncPath(directory)) return directory;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(directory);
  } catch {
    throw new AgentWorkspaceUnavailableError(directory);
  }
  if (!stat.isDirectory()) throw new AgentWorkspaceUnavailableError(directory);
  return directory;
}

function agentExecutionRoot(sessionId: string): string | undefined {
  const session = agentRuntimeStore.tryGetSession(sessionId);
  const binding = session?.sessionMetadata?.backend as { executionRootId?: string } | undefined;
  if (!session || !binding?.executionRootId) return undefined;
  const root = resolveWorkspaceRootsFromSession(session).find(item => item.id === binding.executionRootId);
  if (!root) throw new Error('The selected execution project is no longer in this workspace.');
  return workspaceRootHostPath(root);
}

interface CheckoutBinding {
  executionRootId?: string;
  rootWorktrees?: Record<string, WorkspaceLocation>;
  workDir?: string | null;
  workspaceLocation?: WorkspaceLocation;
}

export function sessionCheckoutRootId(
  roots: ProjectWorkspaceRoot[],
  location: WorkspaceLocation,
  binding: CheckoutBinding | undefined,
  gitRootId?: string,
): string | undefined {
  const explicit = binding?.executionRootId ?? gitRootId;
  if (explicit && roots.some((item) => item.id === explicit)) return explicit;
  const target = workspaceLocationHostPath(location);
  const match = roots.find((item) => {
    try {
      return workspaceLocationHostPath(workspaceRootLocation(item)) === target;
    } catch {
      return false;
    }
  });
  return (match ?? roots[0])?.id;
}








function withSessionCheckout(
  roots: ProjectWorkspaceRoot[],
  location: WorkspaceLocation,
  projectId: string,
  binding?: CheckoutBinding,
  gitRootId?: string,
): ProjectWorkspaceRoot[] {
  if (!roots.length) return roots;
  const boundId = sessionCheckoutRootId(roots, location, binding, gitRootId) ?? projectId;
  const existing = roots.find((item) => item.id === boundId);
  let status: ProjectWorkspaceRoot["status"] = "available";
  try {
    canonicalizeWorkspaceLocationSync(location);
  } catch {
    
    status = "missing";
  }
  const normalized: ProjectWorkspaceRoot = {
    ...(existing ?? { id: projectId, name: projectId }),
    path: location.path,
    location,
    status,
  };
  
  delete normalized.hostPath;
  if (location.kind === "host")
    Object.defineProperty(normalized, "location", {
      configurable: true, enumerable: false, value: location,
    });
  return [normalized, ...roots.filter((item) => item.id !== boundId)];
}






function withRootWorktrees(roots: ProjectWorkspaceRoot[], binding: unknown): ProjectWorkspaceRoot[] {
  const overrides = (binding as { rootWorktrees?: Record<string, WorkspaceLocation> } | undefined)?.rootWorktrees;
  if (!overrides) return roots;
  return roots.map((root, index) => {
    const location = index === 0 ? undefined : overrides[root.id];
    if (!location) return root;
    let status: ProjectWorkspaceRoot['status'] = 'available';
    try { canonicalizeWorkspaceLocationSync(location); } catch { status = 'missing'; }
    const next = { ...root, path: location.path, location, status };
    delete next.hostPath;
    return next;
  });
}

function sessionGitRootId(session: AgentSession | undefined): string | undefined {
  return (session?.sessionMetadata as { gitWorkspace?: { rootId?: string } } | undefined)?.gitWorkspace?.rootId;
}


export function resolveWorkspaceRootsFromSession(
  session: AgentSession,
): ProjectWorkspaceRoot[] {
  const binding = session.sessionMetadata?.backend as {
    workspaceRoots?: ProjectWorkspaceRoot[];
    workspaceLocation?: WorkspaceLocation;
    workDir?: string | null;
  } | undefined;
  const workDir = binding?.workDir ?? tryGetSessionWorkspaceRoot(session.id);
  const location = binding?.workspaceLocation
    ?? (workDir ? parseWslUncPath(workDir) ?? { kind: "host" as const, path: workDir } : undefined)
    ?? resolveProjectWorkspaceLocation(session.projectId);
  if (!location) throw new Error("The session has no registered workspace. Select an existing working directory before executing.");
  const project = readWorkspaceProject(session.projectId);
  return withRootWorktrees(withSessionCheckout(
    binding?.workspaceRoots ?? (project ? projectWorkspaceRoots(project) : []),
    location,
    session.projectId,
    binding,
    sessionGitRootId(session),
  ), binding);
}


export function resolveSessionWorkspaceRoots(
  sessionId: string,
  projectId: string,
): ProjectWorkspaceRoot[] {
  const binding = agentRuntimeStore.tryGetSession(sessionId)?.sessionMetadata
    ?.backend as { workspaceRoots?: ProjectWorkspaceRoot[] } | undefined;
  const signature = membershipSignature(sessionId, binding);
  const cached = membershipCache.get(sessionId);
  if (cached && cached.projectId === projectId && cached.signature === signature)
    return cached.roots;
  const project = readWorkspaceProject(projectId);
  const roots = binding?.workspaceRoots ?? (project ? projectWorkspaceRoots(project) : []);
  const session = agentRuntimeStore.tryGetSession(sessionId);
  const resolved = withRootWorktrees(withSessionCheckout(
    roots,
    resolveSessionWorkspaceLocation(sessionId, projectId),
    projectId,
    binding as CheckoutBinding | undefined,
    sessionGitRootId(session),
  ), binding);
  if (membershipCache.size >= MAX_MEMBERSHIP_CACHE && !cached)
    membershipCache.delete(membershipCache.keys().next().value!);
  membershipCache.set(sessionId, { projectId, roots: resolved, signature });
  return resolved;
}


export function bindSessionWorkDir(sessionId: string): string {
  const session = agentRuntimeStore.getSession(sessionId);
  const binding = session.sessionMetadata?.backend as
    | {
        workDir?: string | null;
        workspaceLocation?: WorkspaceLocation;
        workspaceRoots?: ProjectWorkspaceRoot[];
        rootWorktrees?: Record<string, WorkspaceLocation>;
      }
    | undefined;
  const location = canonicalizeWorkspaceLocationSync(
    resolveSessionWorkspaceLocation(sessionId, session.projectId),
  );
  const root = workspaceLocationHostPath(location);
  const previous = binding?.workspaceRoots;
  const project = readWorkspaceProject(session.projectId);
  const roots = withRootWorktrees(withSessionCheckout(
    (session.activeRunId || session.parentSessionId) && previous
      ? previous
      : project ? projectWorkspaceRoots(project) : [],
    location,
    session.projectId,
    binding,
    sessionGitRootId(session),
  ), binding);
  const workspaceRoots = roots.map((item): ProjectWorkspaceRoot => {
    const itemLocation = item.location ?? { kind: "host" as const, path: item.path };
    let canonical: WorkspaceLocation;
    try {
      canonical = canonicalizeWorkspaceLocationSync(itemLocation);
    } catch (error) {
      if (roots[0]?.id === item.id || binding?.rootWorktrees?.[item.id]) throw error;
      
      return { ...item, status: "missing" };
    }
    const normalized: ProjectWorkspaceRoot = {
      ...item,
      path: canonical.path,
      location: canonical,
      status: "available",
    };
    delete normalized.hostPath;
    if (canonical.kind === "host")
      Object.defineProperty(normalized, "location", {
        configurable: true,
        enumerable: false,
        value: canonical,
      });
    return normalized;
  });
  setSessionWorkspaceRoot(sessionId, root);
  invalidateSessionWorkspaceRoots(sessionId);
  agentRuntimeStore.updateSessionMetadata(sessionId, {
    backend: {
      ...binding,
      workDir: root,
      workspaceLocation: location,
      workspaceRoots,
    },
  });
  return agentExecutionRoot(sessionId) ?? root;
}

function readProjectWorkDirEntriesSafely(): ProjectWorkDirEntry[] {
  try {
    return readProjectWorkDirEntries();
  } catch {
    return [];
  }
}

export function clearSessionWorkspaceRoot(sessionId: string): void {
  sessionWorkspaceRoots.delete(sessionId);
  membershipCache.delete(sessionId);
}










export function refreshSessionWorkspaceRoots(sessionId: string): boolean {
  const session = agentRuntimeStore.tryGetSession(sessionId);
  if (!session) return false;
  const binding = session.sessionMetadata?.backend as
    | { workspaceRoots?: ProjectWorkspaceRoot[] }
    | undefined;
  if (!binding?.workspaceRoots) return false;
  
  if (session.activeRunId || session.parentSessionId) return false;
  const backend = { ...binding };
  delete backend.workspaceRoots;
  invalidateSessionWorkspaceRoots(sessionId);
  agentRuntimeStore.updateSessionMetadata(sessionId, { backend });
  return true;
}

function workspaceRootForSession(sessionId?: string): string {
  return workspaceRoot(sessionId);
}





export function resolveWorkspacePath(
  inputPath = ".",
  sessionId?: string,
): string {
  const root = workspaceRootForSession(sessionId);
  return sandboxPolicy.resolve(
    inputPath,
    root,
    sessionId ?? "__default__",
    "workspace",
  );
}

export function toWorkspaceRelative(
  absPath: string,
  sessionId?: string,
): string {
  let root = workspaceRootForSession(sessionId);
  try {
    root = fs.realpathSync(root);
  } catch {
  }
  const relative = path.relative(root, absPath).replace(/\\/g, "/");
  if (!relative) return ".";
  if (relative === ".." || relative.startsWith("..")) {
    return path.isAbsolute(absPath) ? absPath.replace(/\\/g, "/") : relative;
  }
  return relative;
}







export function isWorkspaceEntryVisible(
  name: string,
  sessionId?: string | null,
): boolean {
  const config = sandboxConfigForSession(sessionId ?? "__default__");
  if (config.unrestricted) return true;
  const ext = path.extname(name).toLowerCase();
  return !(ext && config.blockedExtensions.has(ext));
}

export function isWorkspaceRelativePathBlocked(
  relativePath: string,
  sessionId?: string | null,
): boolean {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!normalized || normalized === ".") return false;
  return !isWorkspaceEntryVisible(path.posix.basename(normalized), sessionId);
}
