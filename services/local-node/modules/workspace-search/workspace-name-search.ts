import path from "node:path";
import { workspaceFileIndex } from "../agent-runtime/workspace-file-index.js";












export interface WorkspaceNameMatch {
  
  path: string;
  
  absolutePath: string;
  score: number;
}

export interface WorkspaceNameSearchInput {
  root: string;
  query: string;
  limit?: number;
  
  deadlineMs?: number;
  signal?: AbortSignal;
}

export interface WorkspaceNameSearchResult {
  items: WorkspaceNameMatch[];
  
  truncated: boolean;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const DEFAULT_DEADLINE_MS = 30;
const MAX_QUERY_CHARS = 120;

const CHECK_INTERVAL = 64;

function isSubsequence(needle: string, haystack: string): boolean {
  let index = 0;
  for (const character of haystack) {
    if (character === needle[index]) index += 1;
    if (index === needle.length) return true;
  }
  return needle.length === 0;
}


function longestRun(needle: string, haystack: string): number {
  let best = 0;
  for (let start = 0; start < haystack.length; start += 1) {
    let run = 0;
    let cursor = start;
    for (const character of needle) {
      const found = haystack.indexOf(character, cursor);
      if (found < 0) break;
      run = found === cursor ? run + 1 : 1;
      cursor = found + 1;
      best = Math.max(best, run);
    }
  }
  return best;
}






export function scoreWorkspaceName(id: string, query: string): number | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return null;
  const lower = id.toLowerCase();
  const basename = lower.slice(lower.lastIndexOf("/") + 1);
  if (!isSubsequence(needle, lower)) return null;
  const coverage = needle.length / Math.max(1, basename.length);
  if (basename === needle) return 400;
  if (basename.startsWith(needle)) return 300 + coverage * 50;
  if (basename.includes(needle)) return 220 + coverage * 50;
  const segments = lower.split("/");
  if (segments.some((segment) => segment === needle)) return 160 + coverage * 40;
  if (isSubsequence(needle, basename))
    return 100 + longestRun(needle, basename) * 10 + coverage * 60;
  return 40 + coverage * 20;
}


export function rankWorkspaceNames(ids: readonly string[], query: string): string[] {
  const needle = query.trim().toLowerCase().slice(0, MAX_QUERY_CHARS);
  if (!needle) return [...ids];
  return ids
    .map((id, position) => ({ id, position, score: scoreWorkspaceName(id, needle) }))
    .filter((entry): entry is { id: string; position: number; score: number } => entry.score !== null)
    .sort((a, b) => b.score - a.score || a.id.length - b.id.length || a.position - b.position)
    .map((entry) => entry.id);
}

function trim(best: Array<{ id: string; score: number }>, keep: number): void {
  best.sort((a, b) => b.score - a.score || a.id.length - b.id.length || a.id.localeCompare(b.id));
  best.length = Math.min(best.length, keep);
}

export async function searchWorkspaceNames(
  input: WorkspaceNameSearchInput,
): Promise<WorkspaceNameSearchResult> {
  const query = input.query.trim().toLowerCase().slice(0, MAX_QUERY_CHARS);
  if (!query || input.signal?.aborted) return { items: [], truncated: false };
  const root = path.resolve(input.root);
  const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const deadline = Date.now() + (input.deadlineMs ?? DEFAULT_DEADLINE_MS);
  let files: string[];
  try {
    files = await workspaceFileIndex(root);
  } catch {
    return { items: [], truncated: false };
  }
  const best: Array<{ id: string; score: number }> = [];
  let scanned = 0;
  let timedOut = false;
  for (const absolutePath of files) {
    const id = path.relative(root, absolutePath).split(path.sep).join("/");
    const score = scoreWorkspaceName(id, query);
    if (score !== null) best.push({ id, score });
    scanned += 1;
    if (scanned % CHECK_INTERVAL === 0) {
      if (Date.now() > deadline) {
        timedOut = true;
        break;
      }
      if (best.length > limit * 16) trim(best, limit * 4);
    }
  }
  trim(best, limit);
  return {
    items: best.slice(0, limit).map((entry) => ({
      path: entry.id,
      absolutePath: path.resolve(root, entry.id),
      score: entry.score,
    })),
    truncated: timedOut || scanned < files.length,
  };
}
