














export type ToolNameMatchBasis = "exact" | "canonical" | "alias";

export interface ToolNameMatch {
  toolId: string;
  basis: ToolNameMatchBasis;
}

export interface ToolNameResolution {
  match: ToolNameMatch | null;
  
  suggestions: string[];
}


const WIRE_HASH_SUFFIX = /__[0-9a-f]{16}$/;

const TOOL_NAMESPACE_PREFIX = /^(?:functions?|tools?)[._:]/;
const SUGGESTION_LIMIT = 5;

const SUGGESTION_THRESHOLD = 0.4;







const TOOL_ALIASES: Readonly<Record<string, string>> = {
  read: "file.read",
  read_file: "file.read",
  view: "file.read",
  view_file: "file.read",
  write: "file.write",
  write_file: "file.write",
  create_file: "file.write",
  save_file: "file.write",
  edit: "file.edit",
  edit_file: "file.edit",
  str_replace: "file.edit",
  str_replace_editor: "file.edit",
  multiedit: "file.multi_edit",
  multi_edit: "file.multi_edit",
  multi_edit_file: "file.multi_edit",
  ls: "file.list",
  list_dir: "file.list",
  list_files: "file.list",
  glob: "file.glob",
  find_files: "file.glob",
  grep: "rg",
  grep_search: "rg",
  search_files: "rg",
  delete_file: "file.delete",
  remove_file: "file.delete",
  shell: "bash",
  run_command: "bash",
  run_terminal_cmd: "bash",
  terminal: "bash",
  exec: "bash",
  web_search: "webSearch",
  search_web: "webSearch",
  python: "python.run",
  run_python: "python.run",
};






export function canonicalToolName(name: string): string {
  let value = name.trim().replace(WIRE_HASH_SUFFIX, "");
  while (TOOL_NAMESPACE_PREFIX.test(value))
    value = value.replace(TOOL_NAMESPACE_PREFIX, "");
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}








export function resolveToolName(
  name: string,
  availableIds: Iterable<string>,
): ToolNameResolution {
  const available = [...new Set(availableIds)].filter(Boolean);
  if (available.includes(name)) {
    return { match: { toolId: name, basis: "exact" }, suggestions: [] };
  }

  const key = canonicalToolName(name);
  if (!key) return { match: null, suggestions: suggest(key, available) };

  const byCanonical = new Map<string, string[]>();
  for (const id of available) {
    const canonical = canonicalToolName(id);
    if (!canonical) continue;
    const ids = byCanonical.get(canonical);
    if (ids) ids.push(id);
    else byCanonical.set(canonical, [id]);
  }

  const canonicalMatches = byCanonical.get(key) ?? [];
  if (canonicalMatches.length === 1) {
    return {
      match: { toolId: canonicalMatches[0], basis: "canonical" },
      suggestions: [],
    };
  }

  const alias = uniqueAliasTarget(key, available);
  if (alias) return { match: { toolId: alias, basis: "alias" }, suggestions: [] };

  const suggestions = [
    ...canonicalMatches,
    ...suggest(key, available).filter((id) => !canonicalMatches.includes(id)),
  ].slice(0, SUGGESTION_LIMIT);
  return { match: null, suggestions };
}





function uniqueAliasTarget(key: string, available: string[]): string | null {
  const target = TOOL_ALIASES[key];
  if (!target || !available.includes(target)) return null;
  
  const competitor = available.some((id) => {
    if (id === target || !id.startsWith("mcp.")) return false;
    const canonical = canonicalToolName(id);
    return canonical === key || canonical.endsWith(`_${key}`);
  });
  return competitor ? null : target;
}

function suggest(key: string, available: string[]): string[] {
  
  if (!key)
    return [...available].sort().slice(0, SUGGESTION_LIMIT);
  const ranked = available
    .map((id) => {
      const canonical = canonicalToolName(id);
      return { id, overlap: tokenOverlap(key, canonical), closeness: closeness(key, canonical) };
    })
    .filter(
      (entry) =>
        entry.overlap >= SUGGESTION_THRESHOLD ||
        entry.closeness >= SUGGESTION_THRESHOLD,
    )
    .toSorted(
      (a, b) =>
        b.overlap - a.overlap ||
        b.closeness - a.closeness ||
        a.id.localeCompare(b.id),
    )
    .slice(0, SUGGESTION_LIMIT)
    .map((entry) => entry.id);
  const best = ranked[0] ? closeness(key, canonicalToolName(ranked[0])) : 0;
  return best >= 0.75 ? ranked.slice(0, 1) : ranked;
}

function tokenOverlap(left: string, right: string): number {
  if (!left || !right) return 0;
  const leftTokens = new Set(left.split("_").filter(Boolean));
  const rightTokens = new Set(right.split("_").filter(Boolean));
  let shared = 0;
  for (const token of leftTokens) if (rightTokens.has(token)) shared += 1;
  return (2 * shared) / (leftTokens.size + rightTokens.size);
}

function closeness(left: string, right: string): number {
  if (!left || !right) return 0;
  const longest = Math.max(left.length, right.length);
  const distance = editDistance(left, right, 2);
  return distance > 2 ? 0 : 1 - distance / longest;
}


function editDistance(left: string, right: string, limit: number): number {
  if (Math.abs(left.length - right.length) > limit) return limit + 1;
  let previous = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (let row = 1; row <= left.length; row++) {
    const current = [row];
    let best = row;
    for (let column = 1; column <= right.length; column++) {
      const substitution =
        previous[column - 1] + (left[row - 1] === right[column - 1] ? 0 : 1);
      const value = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        substitution,
      );
      current.push(value);
      best = Math.min(best, value);
    }
    if (best > limit) return limit + 1;
    previous = current;
  }
  return previous[right.length];
}
