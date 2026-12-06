import { createHash, createHmac, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { McpServerConfig } from "../runtime/config/config-types.js";
import { builtinMcpManifest } from "../runtime/config/builtin-mcp-servers.js";
import { resolveDataRoot } from "../runtime/data-root.js";
import { logger } from "../runtime/logger.js";
import { writeJsonFilesAtomic } from "../persistence/atomic-json-file.js";
import type { McpManifestTool } from "./mcp-manifest-types.js";

export interface McpToolManifestEntry {
  version: 1;
  identity: string;
  serverId: string;
  name: string;
  capturedAt: string;
  source: "live" | "probe";
  toolCount: number;
  truncated: boolean;
  tools: McpManifestTool[];
}

interface McpManifestFile {
  version: 1;
  entries: Record<string, McpToolManifestEntry>;
}

interface ManifestableTool {
  name: string;
  description?: string;
  readOnlyHint?: boolean;
}

const MANIFEST_VERSION = 1 as const;
const MANIFEST_FILE = "tool-manifests.json";
const MANIFEST_SALT_FILE = "manifest-salt";
const MANIFEST_DIR = "mcp";
const MAX_TOOLS_PER_ENTRY = 64;
const MAX_TOOL_NAME_CHARS = 96;
const MAX_TOOL_SUMMARY_CHARS = 100;
const MAX_ENTRY_BYTES = 16 * 1024;
const MAX_ENTRIES = 128;
const MAX_FILE_BYTES = 256 * 1024;

const CREDENTIAL_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]"],
  [/\bBasic\s+[A-Za-z0-9+/=]{8,}/gi, "Basic [redacted]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted]"],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]"],
  [
    /\b(api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|passwd|authorization)\s*[:=]\s*[^\s,;]+/gi,
    "$1=[redacted]",
  ],
];


export function redactManifestText(value: string): string {
  let redacted = value;
  for (const [pattern, replacement] of CREDENTIAL_PATTERNS)
    redacted = redacted.replace(pattern, replacement);
  return redacted;
}


export function sanitizeManifestSummary(value: unknown): string {
  if (typeof value !== "string") return "";
  const collapsed = redactManifestText(value)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!collapsed) return "";
  const end = collapsed.search(/[.!?。！？](\s|$)/u);
  const sentence = end >= 0 ? collapsed.slice(0, end + 1) : collapsed;
  return sentence.length > MAX_TOOL_SUMMARY_CHARS
    ? `${sentence.slice(0, MAX_TOOL_SUMMARY_CHARS - 1).trimEnd()}…`
    : sentence;
}

export function sanitizeManifestToolName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/[^a-zA-Z0-9._:-]/g, "_").slice(0, MAX_TOOL_NAME_CHARS);
}

function manifestToolRows(tools: readonly ManifestableTool[]): {
  tools: McpManifestTool[];
  toolCount: number;
  truncated: boolean;
} {
  const seen = new Set<string>();
  const rows: McpManifestTool[] = [];
  for (const tool of tools) {
    const name = sanitizeManifestToolName(tool.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    rows.push({
      name,
      summary: sanitizeManifestSummary(tool.description),
      ...(tool.readOnlyHint === true ? { readOnly: true as const } : {}),
    });
  }
  return {
    tools: rows.slice(0, MAX_TOOLS_PER_ENTRY),
    toolCount: rows.length,
    truncated: rows.length > MAX_TOOLS_PER_ENTRY,
  };
}

function sortedRecord(value: Record<string, string> | undefined): Array<[string, string]> {
  return Object.entries(value ?? {}).sort(([a], [b]) => a.localeCompare(b));
}

function canonicalLaunch(config: McpServerConfig): string {
  return JSON.stringify({
    transport: config.transport ?? "stdio",
    url: config.url ?? "",
    command: config.command ?? "",
    args: config.args ?? [],
    cwd: config.cwd ?? "",
    env: sortedRecord(config.env),
    headers: sortedRecord(config.headers),
  });
}

function manifestDirectory(): string {
  return path.join(resolveDataRoot(), MANIFEST_DIR);
}

function manifestFilePath(): string {
  return path.join(manifestDirectory(), MANIFEST_FILE);
}

let manifestSalt: string | undefined;





function saltForManifests(): string {
  if (manifestSalt) return manifestSalt;
  const file = path.join(manifestDirectory(), MANIFEST_SALT_FILE);
  try {
    manifestSalt = fs.readFileSync(file, "utf8").trim();
  } catch {
  }
  if (!manifestSalt) {
    manifestSalt = randomUUID().replace(/-/g, "");
    try {
      fs.mkdirSync(manifestDirectory(), { recursive: true });
      fs.writeFileSync(file, manifestSalt, { encoding: "utf8", mode: 0o600 });
      try {
        fs.chmodSync(file, 0o600);
      } catch {
      }
    } catch {
    }
  }
  return manifestSalt;
}

export function mcpManifestsEnabled(): boolean {
  return process.env.SYNAX_MCP_MANIFESTS !== "0";
}


export function mcpManifestIdentity(config: McpServerConfig): string {
  const shipped = config.builtin ? builtinMcpManifest(config.id) : undefined;
  if (shipped) {
    
    
    const cwd = config.transport === "http" ? "" : config.cwd ?? "";
    return createHash("sha256")
      .update(`builtin\0${config.id}\0${shipped.revision}\0${cwd}`)
      .digest("hex")
      .slice(0, 32);
  }
  return createHmac("sha256", saltForManifests())
    .update(`${config.id}\0${canonicalLaunch(config)}`)
    .digest("hex")
    .slice(0, 32);
}

function emptyManifestFile(): McpManifestFile {
  return { version: MANIFEST_VERSION, entries: {} };
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function validTool(value: unknown): value is McpManifestTool {
  if (!record(value)) return false;
  const name = value.name;
  const summary = value.summary;
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name.length <= MAX_TOOL_NAME_CHARS &&
    typeof summary === "string" &&
    summary.length <= MAX_TOOL_SUMMARY_CHARS &&
    (value.readOnly === undefined || value.readOnly === true)
  );
}

function validEntry(value: unknown, identity: string): value is McpToolManifestEntry {
  if (!record(value)) return false;
  return (
    value.version === MANIFEST_VERSION &&
    value.identity === identity &&
    typeof value.serverId === "string" &&
    value.serverId.length > 0 &&
    typeof value.name === "string" &&
    typeof value.capturedAt === "string" &&
    Number.isFinite(Date.parse(value.capturedAt)) &&
    (value.source === "live" || value.source === "probe") &&
    typeof value.toolCount === "number" &&
    Number.isInteger(value.toolCount) &&
    value.toolCount >= 0 &&
    typeof value.truncated === "boolean" &&
    Array.isArray(value.tools) &&
    value.tools.length <= MAX_TOOLS_PER_ENTRY &&
    value.tools.every(validTool)
  );
}

function parseManifestFile(value: unknown): McpManifestFile {
  if (!record(value) || value.version !== MANIFEST_VERSION || !record(value.entries))
    return emptyManifestFile();
  const entries: Record<string, McpToolManifestEntry> = {};
  for (const [identity, entry] of Object.entries(value.entries))
    if (validEntry(entry, identity)) entries[identity] = entry;
  return { version: MANIFEST_VERSION, entries };
}

let manifestCache: { mtimeMs: number; value: McpManifestFile } | undefined;

function loadManifestFile(): McpManifestFile {
  if (!mcpManifestsEnabled()) return emptyManifestFile();
  const file = manifestFilePath();
  try {
    const stat = fs.statSync(file);
    if (manifestCache?.mtimeMs === stat.mtimeMs) return manifestCache.value;
    const value = parseManifestFile(JSON.parse(fs.readFileSync(file, "utf8")));
    manifestCache = { mtimeMs: stat.mtimeMs, value };
    return value;
  } catch {
    manifestCache = undefined;
    return emptyManifestFile();
  }
}

function pruneEntries(
  entries: Record<string, McpToolManifestEntry>,
  keepIdentity: string,
): Record<string, McpToolManifestEntry> {
  const ordered = Object.entries(entries).sort(
    ([a, left], [b, right]) =>
      Date.parse(right.capturedAt) - Date.parse(left.capturedAt) || a.localeCompare(b),
  );
  const kept: Record<string, McpToolManifestEntry> = {};
  for (const [identity, entry] of ordered) {
    if (Object.keys(kept).length >= MAX_ENTRIES && identity !== keepIdentity) continue;
    kept[identity] = entry;
  }
  while (Object.keys(kept).length > MAX_ENTRIES) {
    const oldest = Object.entries(kept)
      .filter(([identity]) => identity !== keepIdentity)
      .sort(([a, left], [b, right]) => Date.parse(left.capturedAt) - Date.parse(right.capturedAt) || a.localeCompare(b))[0];
    if (!oldest) break;
    delete kept[oldest[0]];
  }
  const file: McpManifestFile = { version: MANIFEST_VERSION, entries: kept };
  while (Buffer.byteLength(JSON.stringify(file)) > MAX_FILE_BYTES) {
    const oldest = Object.entries(kept)
      .filter(([identity]) => identity !== keepIdentity)
      .sort(([a, left], [b, right]) => Date.parse(left.capturedAt) - Date.parse(right.capturedAt) || a.localeCompare(b))[0];
    if (!oldest) break;
    delete kept[oldest[0]];
  }
  return kept;
}

function saveManifestFile(value: McpManifestFile, keepIdentity: string): void {
  if (!mcpManifestsEnabled()) return;
  const entries = pruneEntries(value.entries, keepIdentity);
  const file = manifestFilePath();
  try {
    writeJsonFilesAtomic(
      [{ filePath: file, data: { version: MANIFEST_VERSION, entries } }],
      { preserveBackup: false },
    );
    try {
      fs.chmodSync(file, 0o600);
    } catch {
    }
    manifestCache = undefined;
  } catch (error) {
    logger.warn(
      { err: error instanceof Error ? error.message : String(error) },
      "[mcp] tool manifest could not be written",
    );
  }
}


export function readMcpToolManifest(
  config: McpServerConfig,
): McpToolManifestEntry | undefined {
  if (!mcpManifestsEnabled()) return undefined;
  const identity = mcpManifestIdentity(config);
  const entry = loadManifestFile().entries[identity];
  if (!entry || entry.serverId !== config.id) return undefined;
  return entry;
}


export function captureMcpToolManifest(
  config: McpServerConfig,
  tools: readonly ManifestableTool[],
  source: McpToolManifestEntry["source"],
): McpToolManifestEntry | undefined {
  if (!mcpManifestsEnabled()) return undefined;
  try {
    const identity = mcpManifestIdentity(config);
    const bounded = manifestToolRows(tools);
    const name =
      typeof config.name === "string" && config.name.trim()
        ? config.name.trim()
        : config.id;
    const entry: McpToolManifestEntry = {
      version: MANIFEST_VERSION,
      identity,
      serverId: config.id,
      name,
      capturedAt: new Date().toISOString(),
      source,
      toolCount: bounded.toolCount,
      truncated: bounded.truncated,
      tools: bounded.tools,
    };
    while (Buffer.byteLength(JSON.stringify(entry)) > MAX_ENTRY_BYTES && entry.tools.length > 0) {
      entry.tools.pop();
      entry.truncated = true;
    }
    const file = loadManifestFile();
    file.entries[identity] = entry;
    saveManifestFile(file, identity);
    return entry;
  } catch (error) {
    logger.warn(
      { serverId: config.id, err: error instanceof Error ? error.message : String(error) },
      "[mcp] tool manifest capture failed",
    );
    return undefined;
  }
}


export function resetMcpManifestCacheForTest(): void {
  manifestCache = undefined;
  manifestSalt = undefined;
}


export function mcpManifestPathForTest(): string {
  return manifestFilePath();
}
