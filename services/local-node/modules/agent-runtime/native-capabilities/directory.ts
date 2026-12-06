





import { countTokens } from "../context-tokenizer.js";
import { wireToolDescription } from "../wire-description.js";
import { capabilityGroup, type DirectoryGroup } from "./search.js";
import type { CapabilityTool } from "./disclosure.js";

export const MCP_DIRECTORY_TOKEN_BUDGET = 2000;

export interface DirectorySeed {
  id: string;
  when: string;
}

export interface FrozenDirectoryGroup {
  group: string;
  count: number;
  seeds: DirectorySeed[];
}

export interface FrozenMcpDirectory {
  text: string;
  ids: string[];
  groups: FrozenDirectoryGroup[];
}

function seedOf(tool: CapabilityTool): DirectorySeed {
  const summary = wireToolDescription(tool.description);
  const when = tool.label && tool.label !== tool.id ? tool.label : (summary || tool.label);
  return { id: tool.id, when };
}

function tokensOf(groups: FrozenDirectoryGroup[]): number {
  return countTokens(JSON.stringify(groups));
}







export function renderFrozenMcpDirectory(
  tools: CapabilityTool[],
  budgetTokens = MCP_DIRECTORY_TOKEN_BUDGET,
): FrozenMcpDirectory {
  const sorted = [...tools].sort((a, b) => {
    const group = capabilityGroup(a).localeCompare(capabilityGroup(b));
    return group || a.id.localeCompare(b.id);
  });
  const ids = sorted.map((tool) => tool.id);
  const byGroup = new Map<string, CapabilityTool[]>();
  for (const tool of sorted) {
    const group = capabilityGroup(tool);
    const list = byGroup.get(group) ?? [];
    list.push(tool);
    byGroup.set(group, list);
  }
  const groups: FrozenDirectoryGroup[] = [...byGroup.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([group, members]) => ({
      group,
      count: members.length,
      seeds: members.map(seedOf),
    }));
  if (tokensOf(groups) <= budgetTokens) return { text: JSON.stringify(groups), ids, groups };

  
  
  const packed: FrozenDirectoryGroup[] = groups.map((entry) => ({
    group: entry.group,
    count: entry.count,
    seeds: [],
  }));
  const queues = groups.map((entry) => [...entry.seeds]);
  let added = true;
  while (added) {
    added = false;
    for (let index = 0; index < queues.length; index += 1) {
      const next = queues[index].shift();
      if (!next) continue;
      packed[index].seeds.push(next);
      if (tokensOf(packed) > budgetTokens) {
        packed[index].seeds.pop();
        queues[index] = [];
        continue;
      }
      added = true;
    }
  }
  return { text: JSON.stringify(packed), ids, groups: packed };
}

export function directoryFromTools(tools: CapabilityTool[]): DirectoryGroup[] {
  const groups = new Map<string, DirectoryGroup>();
  for (const tool of [...tools].sort((a, b) => a.id.localeCompare(b.id))) {
    const group = capabilityGroup(tool);
    const entry = groups.get(group) ?? { group, count: 0, tools: [] };
    entry.count += 1;
    entry.tools.push({
      id: tool.id,
      label: tool.label.slice(0, 100),
      summary: wireToolDescription(tool.description) || tool.label,
    });
    groups.set(group, entry);
  }
  return [...groups.values()].sort((a, b) => a.group.localeCompare(b.group));
}
