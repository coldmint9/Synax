import fs from "node:fs/promises";
import path from "node:path";


const EXCLUDED_DIRECTORIES = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "bower_components",
  ".next",
  ".nuxt",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  "dist",
  "build",
  "coverage",
  "target",
]);











const INDEX_TTL_MS = 60_000;
const MAX_CACHED_ROOTS = 16;


const MAX_FILES_PER_ROOT = 200_000;

interface IndexEntry {
  files: Promise<string[]>;
  expiresAt: number;
}
const indexes = new Map<string, IndexEntry>();

async function scan(root: string): Promise<string[]> {
  const files: string[] = [];
  let directories = [root];
  
  while (directories.length && files.length < MAX_FILES_PER_ROOT) {
    const next: string[] = [];
    for (let offset = 0; offset < directories.length; offset += 8) {
      await Promise.all(
        directories.slice(offset, offset + 8).map(async (dir) => {
          let entries;
          try {
            entries = await fs.readdir(dir, { withFileTypes: true });
          } catch (error) {
            if (dir === root) throw error;
            
            return;
          }
          for (const entry of entries) {
            if (entry.isSymbolicLink()) continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              if (!EXCLUDED_DIRECTORIES.has(entry.name)) next.push(full);
            } else if (entry.isFile() && entry.name !== ".git") {
              if (files.length >= MAX_FILES_PER_ROOT) return;
              files.push(full);
            }
          }
        }),
      );
    }
    directories = next;
  }
  return files.sort();
}

function remember(root: string, entry: IndexEntry): void {
  indexes.delete(root);
  indexes.set(root, entry);
  while (indexes.size > MAX_CACHED_ROOTS) {
    const oldest = indexes.keys().next().value;
    if (oldest === undefined) break;
    indexes.delete(oldest);
  }
}


export function workspaceFileIndex(root: string): Promise<string[]> {
  root = path.resolve(root);
  const cached = indexes.get(root);
  if (cached && cached.expiresAt > Date.now()) {
    
    indexes.delete(root);
    indexes.set(root, cached);
    return cached.files;
  }
  const entry: IndexEntry = { files: Promise.resolve([]), expiresAt: Infinity };
  entry.files = scan(root)
    .then((files) => {
      entry.expiresAt = Date.now() + INDEX_TTL_MS;
      return files;
    })
    .catch((error) => {
      if (indexes.get(root) === entry) indexes.delete(root);
      throw error;
    });
  remember(root, entry);
  return entry.files;
}





export function warmWorkspaceFileIndex(root: string): Promise<string[]> {
  return workspaceFileIndex(root);
}


export function invalidateWorkspaceFileIndex(root?: string): void {
  if (root === undefined) {
    indexes.clear();
    return;
  }
  indexes.delete(path.resolve(root));
}


export function workspaceFileIndexCacheSize(): number {
  return indexes.size;
}
