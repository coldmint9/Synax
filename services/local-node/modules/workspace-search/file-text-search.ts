import fs from "node:fs/promises";
import nodePath from "node:path";
import { workspaceFileIndex } from "../agent-runtime/workspace-file-index.js";
import { runCommand } from "../agent-runtime/tools/exec-async.js";
import { resolveRipgrep } from "../agent-runtime/tools/ripgrep.js";

















export interface WorkspaceTextMatch {
  
  path: string;
  
  absolutePath: string;
  line: number;
  preview: string;
}

export interface WorkspaceTextSearchResult {
  items: WorkspaceTextMatch[];
  
  truncated: boolean;
}

export interface WorkspaceTextSearchInput {
  
  root: string;
  query: string;
  limit?: number;
  signal?: AbortSignal;
  
  deadlineMs?: number;
}

export const FILE_TEXT_SEARCH_MAX_FILE_BYTES = 256_000;
export const FILE_TEXT_SEARCH_DEFAULT_LIMIT = 20;
export const FILE_TEXT_SEARCH_DEFAULT_DEADLINE_MS = 1_500;

const MAX_MATCHES_PER_FILE = 2;
const PREVIEW_MAX_CHARS = 240;
const RESULT_CACHE_TTL_MS = 8_000;
const RESULT_CACHE_MAX_ENTRIES = 32;
const READ_CONCURRENCY = 8;
const MAX_FALLBACK_FILES = 4_000;


const BINARY_EXTENSIONS = new Set([
  ".7z", ".avif", ".bmp", ".class", ".dmg", ".doc", ".docx", ".eot", ".exe",
  ".gif", ".gz", ".ico", ".jar", ".jpeg", ".jpg", ".mov", ".mp3", ".mp4",
  ".o", ".otf", ".pdf", ".png", ".ppt", ".pptx", ".so", ".tar", ".ttf",
  ".wav", ".webm", ".webp", ".woff", ".woff2", ".xls", ".xlsx", ".zip",
]);

interface CacheEntry {
  expiresAt: number;
  result: WorkspaceTextSearchResult;
}
const cache = new Map<string, CacheEntry>();

function remember(key: string, result: WorkspaceTextSearchResult): void {
  cache.set(key, { expiresAt: Date.now() + RESULT_CACHE_TTL_MS, result });
  while (cache.size > RESULT_CACHE_MAX_ENTRIES)
    cache.delete(cache.keys().next().value!);
}





export function previewLine(
  text: string,
  matchIndex: number,
  maxChars = PREVIEW_MAX_CHARS,
): string {
  const compact = text.replace(/\r?\n$/, "");
  if (compact.length <= maxChars) return compact.trim();
  const start = Math.max(
    0,
    Math.min(matchIndex - Math.floor(maxChars / 3), compact.length - maxChars),
  );
  const slice = compact.slice(start, start + maxChars).trim();
  return `${start > 0 ? "…" : ""}${slice}${start + maxChars < compact.length ? "…" : ""}`;
}

function relativePath(root: string, absolutePath: string): string {
  return nodePath.relative(root, absolutePath).split(nodePath.sep).join("/");
}

function normalizeQuery(query: string): string {
  return query.replace(/[\r\n]+/g, " ").trim();
}


export function isWorkspaceRootUnavailable(error: unknown): boolean {
  return (
    error instanceof Error && /no registered workspace/i.test(error.message)
  );
}


interface RipgrepEvent {
  type?: string;
  data?: {
    path?: { text?: string };
    lines?: { text?: string };
    line_number?: number;
  };
}


function readMatchEvent(
  root: string,
  raw: string,
  query: string,
): WorkspaceTextMatch | null {
  if (!raw.trim()) return null;
  let event: RipgrepEvent;
  try {
    event = JSON.parse(raw) as RipgrepEvent;
  } catch {
    return null;
  }
  if (event.type !== "match") return null;
  const file = event.data?.path?.text;
  const lineNumber = event.data?.line_number;
  if (!file || typeof lineNumber !== "number") return null;
  const absolutePath = nodePath.resolve(root, file);
  const text = event.data?.lines?.text ?? "";
  const index = text.toLowerCase().indexOf(query.toLowerCase());
  return {
    path: relativePath(root, absolutePath),
    absolutePath,
    line: lineNumber,
    preview: previewLine(text, Math.max(0, index)),
  };
}

interface PreparedSearch {
  root: string;
  query: string;
  limit: number;
  deadlineMs: number;
  signal?: AbortSignal;
}

async function searchWithRipgrep(
  prepared: PreparedSearch,
): Promise<WorkspaceTextSearchResult | null> {
  const binary = await resolveRipgrep();
  if (!binary) return null;
  const { root, query, limit, deadlineMs, signal } = prepared;
  const items: WorkspaceTextMatch[] = [];
  
  let pending = "";
  const drain = (text: string, complete: boolean) => {
    const lines = text.split("\n");
    const tail = complete ? "" : (lines.pop() ?? "");
    for (const line of lines) {
      if (items.length >= limit) break;
      const match = readMatchEvent(root, line, query);
      if (match) items.push(match);
    }
    return tail;
  };
  const result = await runCommand(
    binary,
    [
      "--json",
      "--max-filesize",
      String(FILE_TEXT_SEARCH_MAX_FILE_BYTES),
      "--line-number",
      "--with-filename",
      "--color",
      "never",
      "--ignore-case",
      "--fixed-strings",
      "--max-count",
      String(MAX_MATCHES_PER_FILE),
      "--",
      query,
      ".",
    ],
    {
      cwd: root,
      signal,
      timeoutMs: Math.max(1, deadlineMs),
      maxBufferBytes: 1024 * 1024,
      stopOnOutputLimit: true,
      onStdout(chunk) {
        
        pending = drain(pending + chunk, false);
        return items.length < limit;
      },
    },
  );
  if (result.error) return null;
  drain(pending, true);
  const truncated =
    result.timedOut || result.stoppedEarly || result.stdoutTruncated;
  return { items: dedupe(items).slice(0, limit), truncated };
}





async function searchWithFileScan(
  prepared: PreparedSearch,
): Promise<WorkspaceTextSearchResult> {
  const { root, query, limit, deadlineMs, signal } = prepared;
  const fold = /[a-z]/i.test(query);
  const needle = fold ? query.toLowerCase() : query;
  const deadline = Date.now() + deadlineMs;
  const items: WorkspaceTextMatch[] = [];
  let files: string[];
  try {
    files = await workspaceFileIndex(root);
  } catch {
    return { items: [], truncated: false };
  }
  const candidates = files
    .slice(0, MAX_FALLBACK_FILES)
    .filter(
      (file) =>
        !BINARY_EXTENSIONS.has(nodePath.extname(file).toLowerCase()) &&
        nodePath
          .relative(root, file)
          .split(nodePath.sep)
          .every((segment) => !segment.startsWith(".")),
    );
  let truncated = files.length > candidates.length;
  for (let offset = 0; offset < candidates.length; offset += READ_CONCURRENCY) {
    if (items.length >= limit || Date.now() > deadline || signal?.aborted) {
      truncated = truncated || offset < candidates.length;
      break;
    }
    const batch = candidates.slice(offset, offset + READ_CONCURRENCY);
    const reads = await Promise.all(
      batch.map(async (absolutePath) => {
        try {
          const stat = await fs.stat(absolutePath);
          if (!stat.isFile() || stat.size > FILE_TEXT_SEARCH_MAX_FILE_BYTES)
            return null;
          const text = await fs.readFile(absolutePath, "utf8");
          
          if (text.includes("\0")) return null;
          return { absolutePath, text };
        } catch {
          return null;
        }
      }),
    );
    for (const file of reads) {
      if (!file || items.length >= limit) continue;
      if (!(fold ? file.text.toLowerCase() : file.text).includes(needle))
        continue;
      const lines = file.text.split(/\r?\n/);
      let found = 0;
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        const column = (fold ? line.toLowerCase() : line).indexOf(needle);
        if (column < 0) continue;
        items.push({
          path: relativePath(root, file.absolutePath),
          absolutePath: file.absolutePath,
          line: index + 1,
          preview: previewLine(lines[index], column),
        });
        found += 1;
        if (found >= MAX_MATCHES_PER_FILE || items.length >= limit) break;
      }
    }
    if (signal?.aborted) break;
  }
  return { items: dedupe(items).slice(0, limit), truncated };
}

function dedupe(items: WorkspaceTextMatch[]): WorkspaceTextMatch[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.path}:${item.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function searchWorkspaceText(
  input: WorkspaceTextSearchInput,
): Promise<WorkspaceTextSearchResult> {
  
  if (input.signal?.aborted) return { items: [], truncated: false };
  const query = normalizeQuery(input.query);
  if (!query) return { items: [], truncated: false };
  const limit = Math.min(
    Math.max(input.limit ?? FILE_TEXT_SEARCH_DEFAULT_LIMIT, 1),
    50,
  );
  const root = nodePath.resolve(input.root);
  const key = `${root}\0${query.toLowerCase()}\0${limit}`;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.result;
  const prepared: PreparedSearch = {
    root,
    query,
    limit,
    deadlineMs: Math.min(
      Math.max(input.deadlineMs ?? FILE_TEXT_SEARCH_DEFAULT_DEADLINE_MS, 100),
      10_000,
    ),
    signal: input.signal,
  };
  
  const result =
    (await searchWithRipgrep(prepared)) ?? (await searchWithFileScan(prepared));
  if (!input.signal?.aborted) remember(key, result);
  return result;
}
