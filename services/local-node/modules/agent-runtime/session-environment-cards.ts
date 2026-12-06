import type { SessionEnvironmentOutputs } from "../../../../packages/contracts/session-environment.js";
export type { SessionEnvironmentOutputs } from "../../../../packages/contracts/session-environment.js";

import fs from "node:fs";
import path from "node:path";
import {
  canonicalWorkspaceDirectory,
  isWithinWorkspace,
  workspaceRootHostPath,
  type ProjectWorkspaceRoot,
} from "../project-workspace.js";
import { agentRuntimeStore } from "./session-store.js";
import {
  resolveSessionWorkspaceRoots,
  resolveWorkspaceRootsFromSession,
} from "./tools/workspace.js";
import { AgentNotFoundError, AgentValidationError } from "./runtime-errors.js";
import type {
  AgentSession,
  AgentSessionStatus,
  ToolCallRecord,
} from "./contracts.js";
import { resolveSafeFile } from "./workspace-paths.js";










export interface SessionEnvironmentSubagent {
  id: string;
  parentSessionId: string | null;
  workflowExecutor?: true;
  subagentName?: string;
  roleName?: string;
  roleDescription?: string;
  profileId: string;
  status: AgentSessionStatus;
  title: string | null;
  prompt: string;
  
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  resultSummary: string | null;
}

export interface SessionRootSummary {
  rootId: string;
  name: string;
  status: "ready" | "missing";
  workspacePath: string;
}


export interface SessionEnvironmentRoots {
  sessionId: string;
  projectId: string;
  workspacePath: string;
  repositories: SessionRootSummary[];
  refreshedAt: string;
}

export interface SessionEnvironmentSubagents {
  sessionId: string;
  subagents: SessionEnvironmentSubagent[];
  refreshedAt: string;
}


export interface SessionCardRecords {
  session?: AgentSession;
  toolCalls?: ToolCallRecord[];
  children?: AgentSession[];
}

const ROOTS_TTL_MS = 120_000;
const SUBAGENTS_TTL_MS = 15_000;
const TOOL_TTL_MS = 30_000;
const CARD_CACHE_LIMIT = 64;

interface CardEntry<T> {
  value: T;
  expiresAt: number;
}

const rootsCache = new Map<string, CardEntry<SessionEnvironmentRoots>>();
const subagentsCache = new Map<string, CardEntry<SessionEnvironmentSubagents>>();
const outputsCache = new Map<string, CardEntry<SessionEnvironmentOutputs>>();
const rootsInFlight = new Map<string, Promise<SessionEnvironmentRoots>>();
const subagentsInFlight = new Map<string, Promise<SessionEnvironmentSubagents>>();
const outputsInFlight = new Map<string, Promise<SessionEnvironmentOutputs>>();
const editedPathsCache = new Map<string, CardEntry<SessionEditedPaths>>();
const editedPathsInFlight = new Map<string, Promise<SessionEditedPaths>>();

function setCard<T>(
  cache: Map<string, CardEntry<T>>,
  sessionId: string,
  value: T,
  ttlMs: number,
): T {
  cache.delete(sessionId);
  cache.set(sessionId, { value, expiresAt: Date.now() + ttlMs });
  while (cache.size > CARD_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return value;
}


async function readCard<T>(
  sessionId: string,
  cache: Map<string, CardEntry<T>>,
  inFlight: Map<string, Promise<T>>,
  ttlMs: number,
  compute: () => Promise<T>,
): Promise<T> {
  const cached = cache.get(sessionId);
  if (cached && Date.now() < cached.expiresAt) return cached.value;
  const pending = inFlight.get(sessionId);
  if (pending) return pending;
  const task: Promise<T> = compute()
    .then((value) => inFlight.get(sessionId) === task ? setCard(cache, sessionId, value, ttlMs) : value)
    .finally(() => {
      if (inFlight.get(sessionId) === task) inFlight.delete(sessionId);
    });
  inFlight.set(sessionId, task);
  return task;
}

function getSession(sessionId: string): AgentSession {
  try {
    return agentRuntimeStore.getSession(sessionId);
  } catch {
    throw new AgentNotFoundError(sessionId);
  }
}

function sessionRoots(
  sessionId: string,
  records: SessionCardRecords,
  session: AgentSession,
): ProjectWorkspaceRoot[] {
  return records.session
    ? resolveWorkspaceRootsFromSession(session)
    : resolveSessionWorkspaceRoots(sessionId, session.projectId);
}

function canonicalPath(root: ProjectWorkspaceRoot): string | null {
  try {
    return canonicalWorkspaceDirectory(workspaceRootHostPath(root));
  } catch {
    return null;
  }
}

export async function getSessionEnvironmentRoots(
  sessionId: string,
  load?: () => Promise<SessionCardRecords>,
): Promise<SessionEnvironmentRoots> {
  return readCard(sessionId, rootsCache, rootsInFlight, ROOTS_TTL_MS, async () => {
    const records = (await load?.()) ?? {};
    const session = records.session ?? getSession(sessionId);
    const resolved = sessionRoots(sessionId, records, session);
    const repositories: SessionRootSummary[] = [];
    for (const root of resolved) {
      const workspacePath = canonicalPath(root);
      repositories.push({
        rootId: root.id,
        name: root.name,
        status: workspacePath ? "ready" : "missing",
        workspacePath: workspacePath ?? workspaceRootHostPath(root),
      });
    }
    const primary = repositories[0];
    if (!primary)
      throw new AgentValidationError("The session has no workspace projects.");
    return {
      sessionId,
      projectId: session.projectId,
      workspacePath: primary.workspacePath,
      repositories,
      refreshedAt: new Date().toISOString(),
    };
  });
}

function readSubagents(
  sessionId: string,
  session: AgentSession,
  children?: AgentSession[],
): SessionEnvironmentSubagent[] {
  const ids = session.childSessionIds ?? [];
  const byId = new Map((children ?? []).map((child) => [child.id, child]));
  const subagents: SessionEnvironmentSubagent[] = [];
  for (const childId of ids) {
    try {
      const child = byId.get(childId) ?? agentRuntimeStore.getSession(childId);
      if (!child) continue;
      if (child.sessionMetadata?.archivedAt || child.sessionMetadata?.deletedAt)
        continue;
      if (child.sessionMetadata?.subagentKind === "side-chat") continue;
      subagents.push({
        id: child.id,
        parentSessionId: child.parentSessionId,
        ...(child.sessionMetadata?.subagentKind === "workflow-executor"
          ? { workflowExecutor: true as const }
          : {}),
        subagentName:
          typeof child.sessionMetadata?.subagentName === "string"
            ? child.sessionMetadata.subagentName
            : undefined,
        roleName:
          typeof child.sessionMetadata?.roleName === "string"
            ? child.sessionMetadata.roleName
            : undefined,
        roleDescription:
          typeof child.sessionMetadata?.roleDescription === "string"
            ? child.sessionMetadata.roleDescription
            : undefined,
        profileId: child.profileId,
        status: child.status,
        title: child.title,
        prompt: child.prompt,
        createdAt: child.createdAt,
        updatedAt: child.updatedAt,
        completedAt: child.completedAt,
        resultSummary: child.resultSummary,
      });
    } catch {
      
    }
  }
  return subagents;
}

export async function getSessionEnvironmentSubagents(
  sessionId: string,
  load?: () => Promise<SessionCardRecords>,
): Promise<SessionEnvironmentSubagents> {
  return readCard(
    sessionId,
    subagentsCache,
    subagentsInFlight,
    SUBAGENTS_TTL_MS,
    async () => {
      const records = (await load?.()) ?? {};
      const session = records.session ?? getSession(sessionId);
      return {
        sessionId,
        subagents: readSubagents(sessionId, session, records.children),
        refreshedAt: new Date().toISOString(),
      };
    },
  );
}

function memberRelativePath(
  candidate: string,
  workspacePath: string,
  primaryPath: string,
): string {
  const resolved = path.resolve(primaryPath, candidate);
  const absolute = fs.existsSync(resolved)
    ? fs.realpathSync(resolved)
    : resolved;
  if (!isWithinWorkspace(workspacePath, absolute))
    throw new Error("Another project");
  return path
    .relative(workspacePath, absolute)
    .replace(/\\/g, "/")
    .trim();
}


const AGENT_WRITE_TOOL_IDS = new Set([
  "edit",
  "file.edit",
  "file.multi_edit",
  "file.write",
  "file.delete",
]);






function generatedFilePaths(output: unknown): string[] {
  if (!output || typeof output !== "object") return [];
  const result = output as { files?: unknown; error?: unknown };
  if (result.error || !Array.isArray(result.files)) return [];
  return result.files.flatMap((file) => {
    if (!file || typeof file !== "object") return [];
    const entry = file as { path?: unknown; movePath?: unknown };
    return [entry.path, entry.movePath].filter(
      (value): value is string => typeof value === "string",
    );
  });
}

function readAgentEditedPaths(
  workspacePath: string,
  primaryPath: string,
  toolCalls: ToolCallRecord[],
): Set<string> {
  const paths = new Set<string>();
  const add = (candidate: unknown) => {
    if (typeof candidate !== "string" || !candidate.trim()) return;
    try {
      paths.add(memberRelativePath(candidate, workspacePath, primaryPath));
    } catch {
    }
  };
  for (const call of toolCalls) {
    if (call.status !== "completed") continue;
    const raw = call.inputRef;
    if (!raw || typeof raw !== "object") continue;
    const envelope = raw as Record<string, unknown>;
    const input =
      envelope.nativeTool && typeof envelope.nativeTool === "object"
        ? (envelope.nativeTool as Record<string, unknown>)
        : envelope;
    if (call.toolId === "codex.fileChange") {
      
      const changes = Array.isArray(call.outputRef)
        ? call.outputRef
        : input.changes;
      if (Array.isArray(changes))
        for (const change of changes) {
          if (change && typeof change === "object")
            add((change as { path?: unknown }).path);
        }
    } else if (call.toolId === "file.generate") {
      for (const candidate of generatedFilePaths(call.outputRef)) add(candidate);
    } else if (AGENT_WRITE_TOOL_IDS.has(call.toolId)) {
      if ((call.toolId === "file.edit" || call.toolId === "file.multi_edit") &&
          (call.outputRef as { changed?: boolean } | null)?.changed === false) continue;
      add(input.file_path ?? input.path);
    }
  }
  return paths;
}

export async function getSessionEnvironmentOutputs(
  sessionId: string,
  load?: () => Promise<SessionCardRecords>,
): Promise<SessionEnvironmentOutputs> {
  return readCard(sessionId, outputsCache, outputsInFlight, TOOL_TTL_MS, async () => {
    const records = (await load?.()) ?? {};
    const session = records.session ?? getSession(sessionId);
    const resolved = sessionRoots(sessionId, records, session);
    const primary = resolved[0];
    if (!primary)
      throw new AgentValidationError("The session has no workspace projects.");
    const toolCalls = records.toolCalls ?? agentRuntimeStore.listToolCalls(sessionId);
    const primaryPath = workspaceRootHostPath(primary);
    const byRoot: Record<string, string[]> = {};
    const editedPathsByRoot: Record<string, string[]> = {};
    for (const root of resolved) {
      const workspacePath = canonicalPath(root);
      if (!workspacePath) continue;
      const edited = [
        ...readAgentEditedPaths(workspacePath, primaryPath, toolCalls),
      ];
      editedPathsByRoot[root.id] = edited;
      byRoot[root.id] = edited.filter((relativePath) => {
        try {
          return fs.statSync(resolveSafeFile(workspacePath, relativePath)).isFile();
        } catch {
          return false;
        }
      });
    }
    return {
      sessionId,
      projectId: session.projectId,
      checkoutRootId: primary.id,
      byRoot,
      editedPathsByRoot,
      refreshedAt: new Date().toISOString(),
    };
  });
}



export interface SessionEditedPaths {
  sessionId: string;
  roots: { rootId: string; workspacePath: string; paths: string[] }[];
  refreshedAt: string;
}

export async function getSessionEditedPaths(
  sessionId: string,
  load?: () => Promise<SessionCardRecords>,
): Promise<SessionEditedPaths> {
  return readCard(sessionId, editedPathsCache, editedPathsInFlight, TOOL_TTL_MS, async () => {
    const records = (await load?.()) ?? {};
    const session = records.session ?? getSession(sessionId);
    const resolved = sessionRoots(sessionId, records, session);
    const primary = resolved[0];
    if (!primary)
      throw new AgentValidationError("The session has no workspace projects.");
    const toolCalls = records.toolCalls ?? agentRuntimeStore.listToolCalls(sessionId);
    const primaryPath = workspaceRootHostPath(primary);
    const roots: SessionEditedPaths["roots"] = [];
    for (const root of resolved) {
      const workspacePath = canonicalPath(root);
      if (!workspacePath) continue;
      roots.push({
        rootId: root.id,
        workspacePath,
        paths: [...readAgentEditedPaths(workspacePath, primaryPath, toolCalls)],
      });
    }
    return { sessionId, roots, refreshedAt: new Date().toISOString() };
  });
}


export function invalidateSessionEnvironmentCards(sessionId: string): void {
  rootsCache.delete(sessionId);
  subagentsCache.delete(sessionId);
  outputsCache.delete(sessionId);
  editedPathsCache.delete(sessionId);
  rootsInFlight.delete(sessionId);
  subagentsInFlight.delete(sessionId);
  outputsInFlight.delete(sessionId);
  editedPathsInFlight.delete(sessionId);
}

export function invalidateAllSessionEnvironmentCards(): void {
  rootsCache.clear();
  subagentsCache.clear();
  outputsCache.clear();
  editedPathsCache.clear();
  rootsInFlight.clear();
  subagentsInFlight.clear();
  outputsInFlight.clear();
  editedPathsInFlight.clear();
}
