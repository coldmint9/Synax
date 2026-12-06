import fs from "node:fs";
import path from "node:path";
import type { ToolCallRecord } from "./contracts.js";
import { isWorkspaceEntryVisible, resolveWorkspacePath } from "./tools/workspace.js";
import { probeReadPath, type ReadPathMiss } from "./tools/read-path-probe.js";

interface ReadRecord {
  mtimeMs: number;
  size: number;
}

const sessionReads = new Map<string, Map<string, ReadRecord>>();
const sessionDiscoveredFiles = new Map<string, Set<string>>();


const MAX_SNAPSHOT_BYTES = 1024 * 1024;
const MAX_CACHED_BYTES = 8 * 1024 * 1024;
const MAX_CACHED_FILES = 256;
const snapshots = new Map<ReadRecord, Buffer>();
let cachedBytes = 0;

function dropSnapshot(record: ReadRecord | undefined): void {
  if (!record) return;
  const content = snapshots.get(record);
  if (!content) return;
  cachedBytes -= content.length;
  snapshots.delete(record);
}

function touchSnapshot(record: ReadRecord): Buffer | undefined {
  const content = snapshots.get(record);
  if (content) {
    snapshots.delete(record);
    snapshots.set(record, content);
  }
  return content;
}

function cacheSnapshot(record: ReadRecord, content: Buffer | string): void {
  const size =
    typeof content === "string"
      ? Buffer.byteLength(content, "utf8")
      : content.length;
  if (size > MAX_SNAPSHOT_BYTES || size !== record.size) return;
  while (
    cachedBytes + size > MAX_CACHED_BYTES ||
    snapshots.size >= MAX_CACHED_FILES
  ) {
    dropSnapshot(snapshots.keys().next().value);
  }
  snapshots.set(
    record,
    typeof content === "string" ? Buffer.from(content, "utf8") : content,
  );
  cachedBytes += size;
}

const BASH_READ_COMMANDS = new Set([
  "cat",
  "head",
  "tail",
  "sed",
  "grep",
  "egrep",
  "fgrep",
]);

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/");
}











function resolveTrackedPath(
  sessionId: string,
  inputPath: string,
): string | null {
  try {
    return normalizePath(resolveWorkspacePath(inputPath, sessionId));
  } catch {
    return null;
  }
}

function sessionMap(sessionId: string): Map<string, ReadRecord> {
  let reads = sessionReads.get(sessionId);
  if (!reads) {
    reads = new Map();
    sessionReads.set(sessionId, reads);
  }
  return reads;
}

function discoveredFiles(sessionId: string): Set<string> {
  let files = sessionDiscoveredFiles.get(sessionId);
  if (!files) {
    files = new Set();
    sessionDiscoveredFiles.set(sessionId, files);
  }
  return files;
}


export function recordSessionFileDiscovery(
  sessionId: string,
  workspacePath: string,
): void {
  try {
    const filePath = resolveTrackedPath(sessionId, workspacePath);
    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile())
      return;
    discoveredFiles(sessionId).add(filePath);
  } catch {
  }
}


function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const saved = row[j]!;
      row[j] = a[i - 1] === b[j - 1]
        ? diagonal
        : Math.min(row[j]! + 1, row[j - 1]! + 1, diagonal + 1);
      diagonal = saved;
    }
  }
  return row[b.length]!;
}

function suggestFilePaths(
  sessionId: string,
  resolvedPath: string,
): string[] {
  const requestedName = path.basename(resolvedPath).toLowerCase();
  const candidates: Array<{ path: string; score: number }> = [];
  const root = resolveWorkspacePath(".", sessionId);
  const queue = [root];
  let visited = 0;
  const ignored = new Set([".git", "node_modules", "dist", "build", "server-dist", "dist-electron"]);

  while (queue.length > 0 && visited < 5000) {
    const current = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (visited++ >= 5000) break;
      if (entry.isDirectory()) {
        if (!ignored.has(entry.name)) queue.push(path.join(current, entry.name));
        continue;
      }
      if (!entry.isFile() || !isWorkspaceEntryVisible(entry.name, sessionId)) continue;
      const name = entry.name.toLowerCase();
      const distance = editDistance(requestedName, name);
      const sameExtension = path.extname(requestedName) === path.extname(name);
      const containsStem = name.includes(path.basename(requestedName, path.extname(requestedName)));
      if (distance <= Math.max(3, Math.floor(requestedName.length * 0.35)) || containsStem) {
        const absolute = path.join(current, entry.name);
        candidates.push({
          path: toWorkspaceRelativeForSuggestion(absolute, sessionId),
          score: distance + (sameExtension ? 0 : 4) + (containsStem ? -2 : 0),
        });
      }
    }
  }
  return [...new Map(candidates.sort((a, b) => a.score - b.score).map((item) => [item.path, item])).values()]
    .slice(0, 5)
    .map((item) => item.path);
}

function toWorkspaceRelativeForSuggestion(absPath: string, sessionId: string): string {
  const root = resolveWorkspacePath(".", sessionId);
  const relative = path.relative(root, absPath).replace(/\\/g, "/");
  return relative || ".";
}





export function ensureSessionFileReadable(
  sessionId: string,
  workspacePath: string,
): ReadPathMiss | undefined {
  const probe = probeReadPath(workspacePath, sessionId);
  if (probe.kind === "missing") {
    return {
      ...probe,
      suggestions: suggestFilePaths(sessionId, resolveWorkspacePath(workspacePath, sessionId)),
    };
  }
  if (!probe.stat.isFile()) throw new Error("path must point to a file. Use file.list to inspect directories.");
  recordSessionFileDiscovery(sessionId, probe.absolutePath);
  return undefined;
}

function looksLikeFilePath(token: string): boolean {
  if (!token || token.startsWith("-")) return false;
  return token.includes("/") || token.includes(".") || /^[\w.-]+$/.test(token);
}


export function extractBashReadPaths(command: string): string[] {
  const trimmed = command.trim();
  if (!trimmed || /[|&;<>]/.test(trimmed)) return [];

  const tokens = trimmed.split(/\s+/);
  const commandName = tokens[0]?.replace(/^.*\//, "").toLowerCase() ?? "";
  if (!BASH_READ_COMMANDS.has(commandName)) return [];

  const fileTokens: string[] = [];
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.startsWith("-")) continue;
    if (commandName === "sed" && !looksLikeFilePath(token)) continue;
    if (looksLikeFilePath(token)) fileTokens.push(token);
  }

  if (fileTokens.length === 0) return [];
  return [fileTokens[fileTokens.length - 1]!];
}






export function recordSessionFileRead(
  sessionId: string,
  workspaceRelativePath: string,
  content?: Buffer | string,
  readStat?: fs.Stats,
): void {
  const filePath = resolveTrackedPath(sessionId, workspaceRelativePath);
  if (!filePath) return;
  if (!readStat && !fs.existsSync(filePath)) return;
  const stat = readStat ?? fs.statSync(filePath);
  if (!stat.isFile()) return;
  const reads = sessionMap(sessionId);
  dropSnapshot(reads.get(filePath));
  const record = { mtimeMs: stat.mtimeMs, size: stat.size };
  reads.set(filePath, record);
  if (content !== undefined) cacheSnapshot(record, content);
}


export function compareSessionFileRead(
  sessionId: string,
  workspacePath: string,
  current: Buffer,
): "changed" | "unchanged" | "unknown" {
  const filePath = resolveTrackedPath(sessionId, workspacePath);
  const record = filePath ? sessionReads.get(sessionId)?.get(filePath) : undefined;
  const snapshot = record ? snapshots.get(record) : undefined;
  return snapshot ? (snapshot.equals(current) ? "unchanged" : "changed") : "unknown";
}










export function recordSessionFileMutation(
  sessionId: string,
  workspaceRelativePath: string,
  content?: string,
): void {
  recordSessionFileRead(sessionId, workspaceRelativePath, content);
}


export function clearSessionFileRead(
  sessionId: string,
  workspaceRelativePath: string,
): void {
  const reads = sessionReads.get(sessionId);
  if (!reads) return;
  const filePath =
    resolveTrackedPath(sessionId, workspaceRelativePath) ??
    normalizePath(workspaceRelativePath);
  dropSnapshot(reads.get(filePath));
  reads.delete(filePath);
  sessionDiscoveredFiles.get(sessionId)?.delete(filePath);
}

export function recordBashFileReads(
  sessionId: string,
  command: string,
  exitCode: number | null,
): void {
  if (exitCode !== 0) return;
  for (const path of extractBashReadPaths(command)) {
    try {
      recordSessionFileRead(sessionId, path);
    } catch {
      
    }
  }
}















export function assertSessionFileReadForWrite(
  sessionId: string,
  workspaceRelativePath: string,
): boolean {
  const filePath = resolveTrackedPath(sessionId, workspaceRelativePath);
  if (!filePath) return false;
  if (!fs.existsSync(filePath)) return false;

  const stat = fs.statSync(filePath);
  if (!stat.isFile()) return false;

  const record = sessionMap(sessionId).get(filePath);
  if (!record) {
    
    let content: Buffer | undefined;
    try {
      content = fs.readFileSync(filePath);
    } catch {
    }
    recordSessionFileRead(sessionId, workspaceRelativePath, content, stat);
    return true;
  }
  const snapshot = touchSnapshot(record);
  if (stat.mtimeMs === record.mtimeMs && stat.size === record.size) return false;

  
  if (stat.size === record.size && snapshot) {
    const current = fs.readFileSync(filePath);
    const afterRead = fs.statSync(filePath);
    if (
      afterRead.mtimeMs === stat.mtimeMs &&
      afterRead.size === stat.size &&
      snapshot.equals(current)
    ) {
      record.mtimeMs = stat.mtimeMs;
      return false;
    }
  }
  throw new Error(
    `File "${normalizePath(workspaceRelativePath)}" changed on disk since last read. Call file.read again before editing.`,
  );
}









export type SessionFileEditRead =
  | { state: "current"; mtimeMs: number; size: number }
  | { state: "unread" }
  | { state: "stale" }
  | { state: "missing" };

export function sessionFileReadForEdit(
  sessionId: string,
  workspaceRelativePath: string,
): SessionFileEditRead {
  const filePath = resolveTrackedPath(sessionId, workspaceRelativePath);
  if (!filePath || !fs.existsSync(filePath)) return { state: "missing" };

  const stat = fs.statSync(filePath);
  if (!stat.isFile()) return { state: "missing" };

  const record = sessionMap(sessionId).get(filePath);
  if (!record) return { state: "unread" };

  const snapshot = touchSnapshot(record);
  if (stat.mtimeMs === record.mtimeMs && stat.size === record.size)
    return { state: "current", mtimeMs: stat.mtimeMs, size: stat.size };

  
  if (stat.size === record.size && snapshot) {
    const current = fs.readFileSync(filePath);
    const afterRead = fs.statSync(filePath);
    if (
      afterRead.mtimeMs === stat.mtimeMs &&
      afterRead.size === stat.size &&
      snapshot.equals(current)
    ) {
      record.mtimeMs = stat.mtimeMs;
      return { state: "current", mtimeMs: afterRead.mtimeMs, size: afterRead.size };
    }
  }
  return { state: "stale" };
}

export function rebuildSessionFileReads(
  sessionId: string,
  toolCalls: ToolCallRecord[],
): void {
  clearSessionFileReads(sessionId);
  sessionReads.set(sessionId, new Map());

  for (const call of toolCalls) {
    if (call.status !== "completed") continue;

    if (call.toolId === "file.list") {
      const items = (call.outputRef as {
        items?: Array<{ path?: string; kind?: string }>;
      } | null)?.items;
      for (const item of items ?? []) {
        if (item.kind === "file" && item.path) {
          recordSessionFileDiscovery(sessionId, item.path);
        }
      }
      continue;
    }

    if (call.toolId === "file.glob") {
      const files = (call.outputRef as { files?: string[] } | null)?.files;
      for (const file of files ?? []) {
        if (file) recordSessionFileDiscovery(sessionId, file);
      }
      continue;
    }

    if (call.toolId === "rg" || call.toolId === "grep.search") {
      const hits = (call.outputRef as {
        hits?: Array<{ path?: string }>;
      } | null)?.hits;
      for (const hit of hits ?? []) {
        if (hit.path) recordSessionFileDiscovery(sessionId, hit.path);
      }
      continue;
    }

    if (call.toolId === "file.read") {
      
      if ((call.outputRef as { code?: string } | null)?.code === "READ_PATH_NOT_FOUND") continue;
      const path = (call.inputRef as { path?: string } | null)?.path;
      if (path) {
        try {
          recordSessionFileRead(sessionId, path);
        } catch {
          
        }
      }
      continue;
    }

    if (call.toolId === "bash") {
      const command = (call.inputRef as { command?: string } | null)?.command;
      const exitCode =
        (call.outputRef as { exitCode?: number | null } | null)?.exitCode ??
        null;
      if (command) recordBashFileReads(sessionId, command, exitCode);
      continue;
    }

    
    if (call.toolId === "edit" || call.toolId === "file.edit" || call.toolId === "file.multi_edit" || call.toolId === "file.write") {
      const input = call.inputRef as { path?: string; file_path?: string } | null;
      const path = input?.file_path ?? input?.path;
      if (path) {
        try {
          recordSessionFileMutation(sessionId, path);
        } catch {
          
        }
      }
      continue;
    }

    if (call.toolId === "file.generate") {
      const files = (call.outputRef as { files?: Array<{ path: string; action: string }> } | null)?.files;
      for (const file of files ?? []) {
        try {
          if (file.action === "delete") clearSessionFileRead(sessionId, file.path);
          else { recordSessionFileMutation(sessionId, file.path); recordSessionFileDiscovery(sessionId, file.path); }
        } catch {  }
      }
      continue;
    }

    if (call.toolId === "file.delete") {
      const path = (call.inputRef as { path?: string } | null)?.path;
      if (path) clearSessionFileRead(sessionId, path);
      continue;
    }
  }
}


export function clearSessionFileReads(sessionId: string): void {
  for (const record of sessionReads.get(sessionId)?.values() ?? [])
    dropSnapshot(record);
  sessionReads.delete(sessionId);
  sessionDiscoveredFiles.delete(sessionId);
}


export function getSessionReadPaths(sessionId: string): string[] {
  return [...(sessionReads.get(sessionId)?.keys() ?? [])];
}
