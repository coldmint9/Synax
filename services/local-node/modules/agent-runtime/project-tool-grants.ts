import { businessStore as store, businessKey as key } from '../../infrastructure/persistence/business-store.js';
import { agentRuntimeStore } from './session-store.js';
import { matchWildcard } from './wildcard.js';

export interface ProjectToolGrant {
  projectId: string;
  toolId: string;
  permissionId: string;
  createdAt: string;
  





  patterns?: string[];
}

const MAX_GRANT_PATTERNS = 16;
const MAX_GRANT_PATTERN_LENGTH = 240;





export function scopeGrantPatterns(patterns: readonly string[]): string[] {
  const scoped: string[] = [];
  for (const candidate of patterns) {
    if (typeof candidate !== 'string') continue;
    const pattern = candidate.trim();
    if (!pattern || pattern === '*' || pattern.length > MAX_GRANT_PATTERN_LENGTH) continue;
    if (!scoped.includes(pattern)) scoped.push(pattern);
    if (scoped.length >= MAX_GRANT_PATTERNS) break;
  }
  return scoped;
}

export function listProjectToolGrants(projectId: string): ProjectToolGrant[] {
  return store.list<ProjectToolGrant>('tool-grants')
    .filter(grant => grant.projectId === projectId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.toolId.localeCompare(b.toolId));
}

export function projectToolGrant(sessionId: string, toolId: string): ProjectToolGrant | null {
  const session = agentRuntimeStore.tryGetSession(sessionId);
  if (!session || !toolId) return null;
  return store.get<ProjectToolGrant>('tool-grants', key(session.projectId, toolId)) ?? null;
}

export function hasProjectToolGrant(sessionId: string, toolId: string): boolean {
  return projectToolGrant(sessionId, toolId) !== null;
}

export function grantedToolId(input: {sessionId: string; metadata?: Record<string, unknown>}): string | null {
  const id = input.metadata?.toolId;
  return !input.metadata?.source && typeof id === 'string' && hasProjectToolGrant(input.sessionId, id) ? id : null;
}





export function grantCoversPatterns(
  sessionId: string,
  toolId: string,
  candidates: readonly string[],
): boolean {
  const patterns = projectToolGrant(sessionId, toolId)?.patterns;
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  const requested = candidates.filter(
    (candidate): candidate is string =>
      typeof candidate === 'string' && candidate !== '' && candidate !== '*',
  );
  if (requested.length === 0) return false;
  return requested.every(candidate =>
    patterns.some(pattern => typeof pattern === 'string' && matchWildcard(candidate, pattern)));
}





export function grantProjectTool(
  sessionId: string,
  toolId: string,
  permissionId: string,
  patterns: readonly string[] = [],
): boolean {
  const scoped = scopeGrantPatterns(patterns);
  if (scoped.length === 0) return false;
  const projectId = agentRuntimeStore.getSession(sessionId).projectId;
  store.put('tool-grants', key(projectId, toolId), {
    projectId,
    toolId,
    permissionId,
    createdAt: new Date().toISOString(),
    patterns: scoped,
  });
  return true;
}

export function revokeProjectToolGrant(projectId: string, toolId: string): boolean {
  return store.delete('tool-grants', key(projectId, toolId));
}

export function revokeAllProjectToolGrants(projectId: string): void {
  for (const grant of listProjectToolGrants(projectId)) store.delete('tool-grants', key(projectId, grant.toolId));
}
