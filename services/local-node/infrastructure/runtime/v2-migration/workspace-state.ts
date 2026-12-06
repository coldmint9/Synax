



















import fs from "node:fs/promises";
import path from "node:path";
import { writeJsonFileAtomic } from "../../persistence/atomic-json-file.js";
import { logger } from "../logger.js";
import { copyUnit } from "./copier.js";
import { PROJECT_SETTINGS_DIR, settingsId, WORKSPACE_REGISTRY } from "./workspace-state-paths.js";


interface WorkspaceEntry {
  id: string;
  [key: string]: unknown;
}

export interface WorkspaceCarry {
  
  added: string[];
  
  kept: string[];
  
  settings: string[];
  
  warnings: string[];
}

type RegistryRead =
  | { state: "missing" }
  | { state: "invalid"; error: string }
  | { state: "ok"; items: WorkspaceEntry[] };


function entriesOf(value: unknown): WorkspaceEntry[] | null {
  const items = Array.isArray(value)
    ? value
    : (value as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return null;
  return items.filter(
    (item): item is WorkspaceEntry =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as { id?: unknown }).id === "string" &&
      (item as { id: string }).id.length > 0,
  );
}

async function readRegistry(file: string): Promise<RegistryRead> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "missing" };
    throw error;
  }
  try {
    const items = entriesOf(JSON.parse(raw));
    return items
      ? { state: "ok", items }
      : { state: "invalid", error: "items is not an array" };
  } catch (error) {
    return {
      state: "invalid",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}






export async function carryWorkspaceState(roots: {
  from: string;
  to: string;
}): Promise<WorkspaceCarry> {
  const carry: WorkspaceCarry = { added: [], kept: [], settings: [], warnings: [] };
  const source = await readRegistry(path.join(roots.from, WORKSPACE_REGISTRY));
  if (source.state === "missing") return carry;
  if (source.state === "invalid") {
    carry.warnings.push(`v2 workspace registry is unreadable: ${source.error}`);
    return carry;
  }
  const targetPath = path.join(roots.to, WORKSPACE_REGISTRY);
  const target = await readRegistry(targetPath);
  if (target.state === "invalid") {
    
    carry.warnings.push(`v3 workspace registry is unreadable: ${target.error}`);
    return carry;
  }

  const existing = target.state === "ok" ? target.items : [];
  const known = new Set(existing.map((item) => item.id));
  const merged = [...existing];
  for (const item of source.items) {
    if (known.has(item.id)) continue;
    known.add(item.id);
    merged.push(item);
    carry.added.push(item.id);
  }
  carry.kept = existing.map((item) => item.id);
  if (carry.added.length > 0) {
    
    writeJsonFileAtomic(targetPath, { items: merged });
    logger.info(
      {
        event: "storage.v2_migration_workspaces",
        added: carry.added.length,
        kept: carry.kept.length,
      },
      "Workspaces carried from v2 into v3",
    );
  }

  carry.settings = await carrySettings(roots, known, carry.warnings);
  return carry;
}







async function carrySettings(
  roots: { from: string; to: string },
  workspaces: Set<string>,
  warnings: string[],
): Promise<string[]> {
  const directory = path.join(roots.from, PROJECT_SETTINGS_DIR);
  let names: string[];
  try {
    names = await fs.readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const copied: string[] = [];
  for (const name of names.sort()) {
    const id = settingsId(name);
    if (!id || !workspaces.has(id)) continue;
    const relative = `${PROJECT_SETTINGS_DIR}/${name}`;
    if (await exists(path.join(roots.to, relative))) continue;
    const stats = await fs.stat(path.join(roots.from, relative)).catch(() => null);
    if (!stats?.isFile()) continue;
    try {
      
      await copyUnit({ kind: "file", relative, bytes: stats.size }, roots);
      copied.push(relative);
    } catch (error) {
      warnings.push(`${relative}: ${reason(error)}`);
    }
  }
  return copied;
}
