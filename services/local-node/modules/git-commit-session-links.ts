import path from "node:path";
import type { GitLinkedSession } from "./git-epic-contracts.js";










export const MAX_COMMIT_SESSION_LINKS = 200;

export interface CommitChangedPaths {
  sha: string;
  paths: string[];
}

export interface SessionChangedPaths extends GitLinkedSession {
  
  paths: string[];
}

export function linkCommitSessions(
  commits: CommitChangedPaths[],
  sessions: SessionChangedPaths[],
): Map<string, GitLinkedSession[]> {
  
  const owners = new Map<string, Set<string>>();
  for (const session of sessions) {
    for (const filePath of new Set(session.paths)) {
      const ids = owners.get(filePath) ?? new Set<string>();
      ids.add(session.id);
      owners.set(filePath, ids);
    }
  }
  const links = new Map<string, GitLinkedSession[]>();
  for (const commit of commits) {
    const commitPaths = [...new Set(commit.paths)];
    const matched = new Set<string>();
    for (const filePath of commitPaths) {
      for (const id of owners.get(filePath) ?? []) matched.add(id);
    }
    if (!matched.size) continue;
    links.set(
      commit.sha,
      sessions
        .filter((session) => matched.has(session.id))
        .map(({ id, title, status }) => ({ id, title, status })),
    );
    
    for (const filePath of commitPaths) {
      const ids = owners.get(filePath);
      if (!ids) continue;
      for (const id of [...ids]) {
        if (matched.has(id)) ids.delete(id);
      }
      if (!ids.size) owners.delete(filePath);
    }
  }
  return links;
}







export function repositoryPathPrefix(
  repositoryRoot: string,
  worktrees: readonly string[],
  workspacePath: string,
): string | null {
  const root = path.resolve(repositoryRoot);
  const workspace = path.resolve(workspacePath);
  if (workspace === root) return "";
  if (worktrees.some((worktree) => path.resolve(worktree) === workspace)) return "";
  const relative = path.relative(root, workspace);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return relative.split(path.sep).join("/");
}
