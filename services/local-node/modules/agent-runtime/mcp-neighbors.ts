import { isMcpServerToolName } from "../../../tool-host/providers/mcp/mcp-names.js";
import { rankTools } from "./native-capabilities/search.js";

function editDistance(left: string, right: string): number {
  if (left === right) return 0;
  if (!left.length) return right.length;
  if (!right.length) return left.length;
  const rows = left.length + 1;
  const cols = right.length + 1;
  const prev = new Array<number>(cols);
  const next = new Array<number>(cols);
  for (let col = 0; col < cols; col += 1) prev[col] = col;
  for (let row = 1; row < rows; row += 1) {
    next[0] = row;
    for (let col = 1; col < cols; col += 1) {
      const cost = left[row - 1] === right[col - 1] ? 0 : 1;
      next[col] = Math.min(next[col - 1] + 1, prev[col] + 1, prev[col - 1] + cost);
    }
    prev.splice(0, cols, ...next);
  }
  return prev[right.length];
}


export function nearestMcpToolIds(
  query: string,
  catalogIds: readonly string[],
  limit = 5,
): string[] {
  const catalog = [...new Set(catalogIds.filter((id) => isMcpServerToolName(id)))];
  if (!catalog.length) return [];
  const ranked = rankTools(
    catalog.map((id) => ({ id, label: id, description: id })),
    query,
  ).map((tool) => tool.id);
  if (ranked.length >= limit) return ranked.slice(0, limit);
  const rest = catalog
    .filter((id) => !ranked.includes(id))
    .sort((a, b) => editDistance(query, a) - editDistance(query, b) || a.localeCompare(b));
  return [...ranked, ...rest].slice(0, limit);
}
