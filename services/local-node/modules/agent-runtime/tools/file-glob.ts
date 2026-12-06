import { searchFiles, SEARCH_TIMEOUT_MS, type SearchBudget } from "./search-files.js";
import { runCommand } from './exec-async.js';
import path from 'node:path';
import * as z from 'zod/v4';
import type { RegisteredTool, ToolExecutionResult } from '../contracts.js';
import { isWorkspaceRelativePathBlocked, resolveWorkspacePath, toWorkspaceRelative, workspaceRoot } from './workspace.js';
import { resolveRipgrep } from './ripgrep.js';
import { probeReadPath, readPathMissResult } from './read-path-probe.js';
import { statMany } from './stat-batch.js';
import { recordSessionFileDiscovery } from '../read-tracker.js';

export const GLOB_LIMIT_CAP = 300;

export const fileGlobTool: RegisteredTool = {
  id: 'file.glob',
  label: 'Glob Files',
  description:
    'Find files by path pattern, backed by ripgrep. Use this before reading or patching files you cannot name exactly; use file.list for one directory and rg for file contents.',
  category: 'read',
  mutability: 'read',
  resumeBehavior: 'auto',
  internalGate: 'none',
  progressiveDetails:
    'Accepts { pattern: string, path?: string, limit?: number }. pattern is required and is a glob such as "**/*.ts" or "src/**/*.tsx"; matches are returned sorted by modification time. path must be a directory (default: workspace root). limit defaults to 100 with an effective cap of 300, and an oversized request is clamped instead of failing. On systems without ripgrep, a Node.js fallback is used.',
  inputSchema: z.object({
    timeoutMs: z.number().int().min(100).max(120_000).optional(),
    includeIgnored: z.boolean().optional(),
    pattern: z.string().min(1).describe('Glob pattern to match file paths, for example **/*.ts or src/**/*.tsx.'),
    path: z.string().min(1).optional().describe('Workspace-relative base directory (default: workspace root).'),
    limit: z.number().int().positive().optional().describe('Requested maximum paths to return (default 100, effective cap 300).'),
  }),
  getPattern(args) {
    return (args as { pattern?: string } | null)?.pattern;
  },
  execute(input) {
    const args = input.args as { pattern?: string; path?: string; limit?: number; timeoutMs?: number; includeIgnored?: boolean };
    const pattern = args?.pattern ?? '**/*';
    const probe = probeReadPath(args?.path ?? '.', input.sessionId);
    if (probe.kind === 'missing') return readPathMissResult(probe);
    const { absolutePath: base, stat: baseStat } = probe;
    if (!baseStat.isDirectory()) throw new Error('path must point to a directory.');
    const limit = Math.min(Math.max(args?.limit ?? 100, 1), GLOB_LIMIT_CAP);

    
    return runGlobSearch({ sessionId: input.sessionId, pattern, base, limit, includeIgnored: args.includeIgnored, budget: { deadline: Date.now() + (args.timeoutMs ?? SEARCH_TIMEOUT_MS), signal: input.abortSignal, entries: 0, files: 0, bytes: 0, status: "complete" } });
  },
};

interface GlobSearchInput {
  budget: SearchBudget;
  includeIgnored?: boolean;
  sessionId: string;
  pattern: string;
  base: string;
  limit: number;
}

async function runGlobSearch(input: GlobSearchInput): Promise<ToolExecutionResult> {
  const { sessionId, pattern, base, limit, budget } = input;

  const rgPath = await resolveRipgrep();
  if (rgPath) {
    let count = 0;
    const result = await runCommand(rgPath, ['--files', '--glob', pattern, ...(input.includeIgnored ? ['--hidden', '--no-ignore'] : [])], {
      cwd: base, signal: budget.signal, timeoutMs: Math.max(1, budget.deadline - Date.now()), stopOnOutputLimit: true,
      onStdout(chunk) { count += chunk.split('\n').length - 1; return count < limit; },
    });
    if (budget.signal?.aborted) budget.status = 'cancelled';
    else if (result.timedOut) budget.status = 'timeout';
    else if (result.stoppedEarly || result.stdoutTruncated) budget.status = 'limit_reached';
    if (result.error && budget.status === 'complete') throw result.error;
    if (budget.status === 'complete' && result.status !== 0 && result.status !== 1) {
      throw new Error(result.stderr.trim() || `rg failed with exit code ${result.status ?? 'unknown'}.`);
    }
    
    const entries = result.stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((relativePath) => path.resolve(base, relativePath))
      .map((absolutePath) => ({ absolutePath, path: toWorkspaceRelative(absolutePath, sessionId) }))
      .filter((entry) => !isWorkspaceRelativePathBlocked(entry.path, sessionId));
    const { stats } = await statMany(entries.map((entry) => entry.absolutePath));
    const files = entries
      .map((entry) => ({ path: entry.path, mtimeMs: stats.get(entry.absolutePath)?.mtimeMs ?? 0 }))
      .sort((left, right) => right.mtimeMs - left.mtimeMs)
      .slice(0, limit)
      .map((entry) => entry.path);
    for (const file of files) recordSessionFileDiscovery(sessionId, file);
    return {
      result: { pattern, files, effectiveLimit: limit, status: budget.status, partial: budget.status !== "complete" },
      displaySummary: `Matched ${files.length} files for ${pattern}.${budget.status !== "complete" ? ` Partial search: ${budget.status}.` : ""}`,
      artifacts: [],
    };
  }

  
  const absoluteFiles: string[] = [];
  for await (const file of searchFiles(base, workspaceRoot(sessionId), budget, { filePattern: pattern, includeIgnored: input.includeIgnored })) {
    absoluteFiles.push(file);
    if (absoluteFiles.length >= limit) { budget.status = "limit_reached"; break; }
  }
  const files = absoluteFiles
    .map((absolutePath) => toWorkspaceRelative(absolutePath, sessionId))
    .filter((relativePath) => !isWorkspaceRelativePathBlocked(relativePath, sessionId))
    .slice(0, limit);

  for (const file of files) recordSessionFileDiscovery(sessionId, file);
  return {
    result: { pattern, files, effectiveLimit: limit, status: budget.status, partial: budget.status !== "complete" },
    displaySummary: `Matched ${files.length} files for ${pattern} (Node.js fallback).${budget.status !== "complete" ? ` Partial search: ${budget.status}.` : ""}`,
    artifacts: [],
  };
}
