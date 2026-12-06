import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from '../runtime/env.js';
import { logger } from '../runtime/logger.js';

















export const COMPUTER_USE_TOOLS_SNAPSHOT_VERSION = 1;






export const COMPUTER_USE_TOOL_SURFACE_VERSION = 1;

export type ComputerUseToolDefinition = {
  name: string;
  title?: string;
  description?: string;
  readOnlyHint?: boolean;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
};

export type ComputerUseToolsSnapshotKey = {
  
  generation: string;
  
  surface: number;
};

export type ComputerUseToolsSnapshot = {
  version: typeof COMPUTER_USE_TOOLS_SNAPSHOT_VERSION;
  key: ComputerUseToolsSnapshotKey;
  capturedAt: string;
  tools: ComputerUseToolDefinition[];
};










export const BUILTIN_COMPUTER_USE_TOOLS: readonly ComputerUseToolDefinition[] = [
  { name: 'list_apps', description: 'List running applications and their process ids.', readOnlyHint: true },
  { name: 'list_windows', description: 'List windows with their process and window ids.', readOnlyHint: true },
  { name: 'get_window_state', description: 'Observe one window: semantic elements, snapshot id, optional capture.', readOnlyHint: true },
  { name: 'get_accessibility_tree', description: 'Read the accessibility tree of a window.', readOnlyHint: true },
  { name: 'get_desktop_state', description: 'Observe the primary desktop, including a capture id for pixel work.', readOnlyHint: true },
  { name: 'get_screen_size', description: 'Read display geometry.', readOnlyHint: true },
  { name: 'parse_visual_regions', description: 'Parse text and icon regions from a captured frame.', readOnlyHint: true },
  { name: 'click', description: 'Click a semantic element or capture-bound region. Background delivery only.', readOnlyHint: false },
  { name: 'type_text', description: 'Type text into the focused or addressed element.', readOnlyHint: false },
  { name: 'press_key', description: 'Send a key or key combination.', readOnlyHint: false },
  { name: 'launch_app', description: 'Launch an application.', readOnlyHint: false },
  { name: 'kill_app', description: 'Terminate an application.', readOnlyHint: false },
];

function snapshotPath(): string {
  return path.join(DATA_ROOT, 'computer-use', 'tools-snapshot.json');
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function sameKey(a: ComputerUseToolsSnapshotKey, b: ComputerUseToolsSnapshotKey): boolean {
  return a.generation === b.generation && a.surface === b.surface;
}

function parseSnapshot(value: unknown): ComputerUseToolsSnapshot | null {
  if (!record(value) || value.version !== COMPUTER_USE_TOOLS_SNAPSHOT_VERSION) return null;
  if (!record(value.key) || typeof value.key.generation !== 'string' || typeof value.key.surface !== 'number') return null;
  if (!Array.isArray(value.tools)) return null;
  const tools: ComputerUseToolDefinition[] = [];
  for (const entry of value.tools) {
    if (!record(entry) || typeof entry.name !== 'string' || !entry.name) continue;
    tools.push({
      name: entry.name,
      ...(typeof entry.title === 'string' ? { title: entry.title } : {}),
      ...(typeof entry.description === 'string' ? { description: entry.description } : {}),
      ...(entry.readOnlyHint === true ? { readOnlyHint: true } : {}),
      ...(record(entry.inputSchema) ? { inputSchema: entry.inputSchema } : {}),
      ...(record(entry.outputSchema) ? { outputSchema: entry.outputSchema } : {}),
    });
  }
  if (!tools.length) return null;
  return {
    version: COMPUTER_USE_TOOLS_SNAPSHOT_VERSION,
    key: { generation: value.key.generation, surface: value.key.surface },
    capturedAt: typeof value.capturedAt === 'string' ? value.capturedAt : '',
    tools,
  };
}


let cache: { file: string; mtimeMs: number; snapshot: ComputerUseToolsSnapshot | null } | null = null;

function loadSnapshotFile(): ComputerUseToolsSnapshot | null {
  const file = snapshotPath();
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    cache = null;
    return null;
  }
  
  if (cache && cache.mtimeMs === stat.mtimeMs && cache.file === file) return cache.snapshot;
  let parsed: ComputerUseToolsSnapshot | null = null;
  try {
    parsed = parseSnapshot(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, '[cua] tool snapshot is unreadable; ignoring it');
  }
  cache = { file, mtimeMs: stat.mtimeMs, snapshot: parsed };
  return parsed;
}


export function readComputerUseToolsSnapshot(key: ComputerUseToolsSnapshotKey): ComputerUseToolDefinition[] | null {
  const snapshot = loadSnapshotFile();
  if (!snapshot || !sameKey(snapshot.key, key)) return null;
  return snapshot.tools;
}


export function writeComputerUseToolsSnapshot(key: ComputerUseToolsSnapshotKey, tools: readonly ComputerUseToolDefinition[]): void {
  const named = tools.filter((tool) => typeof tool?.name === 'string' && tool.name);
  if (!named.length) return;
  const value: ComputerUseToolsSnapshot = {
    version: COMPUTER_USE_TOOLS_SNAPSHOT_VERSION,
    key,
    capturedAt: new Date().toISOString(),
    tools: named.map((tool) => ({
      name: tool.name,
      ...(tool.title ? { title: tool.title } : {}),
      ...(tool.description ? { description: tool.description } : {}),
      ...(tool.readOnlyHint === true ? { readOnlyHint: true } : {}),
      ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
      ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    })),
  };
  const file = snapshotPath();
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify(value), 'utf8');
    fs.renameSync(temporary, file);
    cache = null;
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, '[cua] tool snapshot could not be written');
    try { fs.rmSync(temporary, { force: true }); } catch {  }
  }
}


export function clearComputerUseToolsSnapshot(): void {
  cache = null;
  try { fs.rmSync(snapshotPath(), { force: true }); } catch {  }
}


export function isUnknownToolError(message: string | undefined): boolean {
  if (!message) return false;
  return /unknown tool|tool [^.]{0,80}not found|no such tool|UnknownTool/i.test(message);
}
