import { countTokens } from "../context-tokenizer.js";
import type { CapabilityTool } from "./disclosure.js";

export function capabilityGroup(tool: CapabilityTool): string {
  return tool.discoveryGroup ?? (tool.category === "mcp"
    ? tool.id.slice(0, tool.id.lastIndexOf(".")) : tool.category);
}


export interface SearchableTool {
  id: string;
  label?: string;
  description?: string;
  category?: string;
  discoveryGroup?: string;
  progressiveDetails?: string;
}


const CJK_CHAR = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/u;












function pushToken(token: string, out: string[]): void {
  let ascii = "";
  let cjk = "";
  const flushAscii = () => {
    if (ascii) out.push(ascii);
    ascii = "";
  };
  const flushCjk = () => {
    if (!cjk) return;
    const chars = [...cjk];
    if (chars.length === 1) out.push(chars[0]);
    else {
      for (let index = 0; index + 1 < chars.length; index += 1) {
        out.push(chars[index] + chars[index + 1]);
      }
    }
    cjk = "";
  };
  for (const char of token) {
    if (CJK_CHAR.test(char)) {
      flushAscii();
      cjk += char;
    } else {
      flushCjk();
      ascii += char;
    }
  }
  flushCjk();
  flushAscii();
}

function words(value: string): string[] {
  const tokens = value.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const out: string[] = [];
  for (const token of tokens) pushToken(token, out);
  return out;
}









const K1 = 1.2;
const B = 0.75;
type FieldName = "id" | "label" | "description" | "details";
const FIELD_WEIGHT: Record<FieldName, number> = {
  id: 3,
  label: 2,
  description: 1,
  details: 0.5,
};

function fieldTexts(tool: SearchableTool): Record<FieldName, string> {
  return {
    id: tool.id,
    label: `${tool.label ?? ""} ${tool.discoveryGroup ?? tool.category ?? ""}`,
    description: tool.description ?? "",
    details: tool.progressiveDetails ?? "",
  };
}

interface IndexedDocument {
  terms: Map<string, number>;
  length: number;
}

interface CorpusIndex {
  documents: IndexedDocument[];
  
  frequency: Map<string, number>;
  averageLength: number;
}



const indexes = new WeakMap<readonly SearchableTool[], CorpusIndex>();

function indexCorpus(tools: readonly SearchableTool[]): CorpusIndex {
  const cached = indexes.get(tools);
  if (cached) return cached;
  const frequency = new Map<string, number>();
  let totalLength = 0;
  const documents = tools.map((tool) => {
    const terms = new Map<string, number>();
    let length = 0;
    for (const field of Object.keys(FIELD_WEIGHT) as FieldName[]) {
      const weight = FIELD_WEIGHT[field];
      for (const term of words(fieldTexts(tool)[field])) {
        terms.set(term, (terms.get(term) ?? 0) + weight);
        length += weight;
      }
    }
    for (const term of terms.keys()) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    totalLength += length;
    return { terms, length };
  });
  const index = {
    documents,
    frequency,
    averageLength: documents.length ? Math.max(1, totalLength / documents.length) : 1,
  };
  indexes.set(tools, index);
  return index;
}






export function rankTools<T extends SearchableTool>(
  tools: readonly T[],
  query: string,
): T[] {
  const terms = [...new Set(words(query))];
  if (!terms.length) return [...tools];
  const index = indexCorpus(tools);
  const total = tools.length || 1;
  const scored: Array<{ tool: T; score: number; position: number }> = [];
  for (let position = 0; position < tools.length; position += 1) {
    const document = index.documents[position];
    let matched = 0;
    let score = 0;
    for (const term of terms) {
      const frequency = document.terms.get(term);
      if (!frequency) continue;
      matched += 1;
      const documentsWithTerm = index.frequency.get(term) ?? 0;
      const idf = Math.log(1 + (total - documentsWithTerm + 0.5) / (documentsWithTerm + 0.5));
      const normalised = 1 - B + B * (document.length / index.averageLength);
      score += idf * ((frequency * (K1 + 1)) / (frequency + K1 * normalised));
    }
    if (!matched) continue;
    scored.push({
      tool: tools[position],
      score: score * (matched / terms.length),
      position,
    });
  }
  return scored
    .sort((a, b) =>
      b.score - a.score || a.tool.id.localeCompare(b.tool.id) || a.position - b.position)
    .map(({ tool }) => tool);
}


export function searchCapabilities(tools: CapabilityTool[], query = "", group = "", ids?: string[]): CapabilityTool[] {
  
  if (ids?.length) return [...new Set(ids)].flatMap((id) => tools.filter((tool) => tool.id === id));
  const inGroup = group
    ? tools.filter((tool) => tool.category === group || capabilityGroup(tool) === group)
    : tools;
  return rankTools(inGroup, query);
}

export interface DirectoryTool {
  id: string;
  label: string;
  summary: string;
}
export interface DirectoryGroup {
  group: string;
  count: number;
  tools: DirectoryTool[];
}

export interface BudgetEntry {
  id: string;
  tokens: number;
  
  usedAt: number;
}









export function withinTokenBudget(entries: BudgetEntry[], budgetTokens: number): string[] {
  const ordered = [...entries].sort(
    (a, b) => b.usedAt - a.usedAt || a.id.localeCompare(b.id),
  );
  const kept: string[] = [];
  let spent = 0;
  for (const entry of ordered) {
    if (spent + entry.tokens > budgetTokens) continue;
    spent += entry.tokens;
    kept.push(entry.id);
  }
  return kept;
}



const SUMMARY_CHARS = 80;

function summaryOf(tool: CapabilityTool): string {
  
  
  
  const head = (tool.description ?? "")
    .slice(0, SUMMARY_CHARS * 4)
    .replace(/\s+/g, " ")
    .trim();
  const end = head.search(/[.!?。！？](\s|$)/u);
  const sentence = end >= 0 ? head.slice(0, end + 1) : head;
  const chosen = sentence || tool.label;
  return chosen.length > SUMMARY_CHARS
    ? `${chosen.slice(0, SUMMARY_CHARS - 1).trimEnd()}…`
    : chosen;
}









export function capabilityDirectory(tools: CapabilityTool[]): DirectoryGroup[] {
  const groups = new Map<string, DirectoryGroup>();
  for (const tool of [...tools].sort((a, b) => a.id.localeCompare(b.id))) {
    const group = capabilityGroup(tool);
    const entry = groups.get(group) ?? { group, count: 0, tools: [] };
    entry.count++;
    entry.tools.push({
      id: tool.id,
      label: tool.label.slice(0, 100),
      summary: summaryOf(tool),
    });
    groups.set(group, entry);
  }
  return [...groups.values()].sort((a, b) => a.group.localeCompare(b.group));
}









export function renderDirectoryIndex(
  groups: DirectoryGroup[],
  budgetTokens: number,
): { text: string; degraded: number; omitted: number } {
  const within = (value: ReadonlyArray<{ group: string; count: number; tools?: DirectoryTool[] }>) =>
    countTokens(JSON.stringify(value)) <= budgetTokens;
  if (within(groups)) return { text: JSON.stringify(groups), degraded: 0, omitted: 0 };
  const rendered: Array<{ group: string; count: number; tools?: DirectoryTool[] }> = groups.map(
    (entry) => ({ ...entry }),
  );
  let degraded = 0;
  for (let index = rendered.length - 1; index >= 0; index -= 1) {
    delete rendered[index].tools;
    degraded++;
    if (within(rendered)) return { text: JSON.stringify(rendered), degraded, omitted: 0 };
  }
  let omitted = 0;
  while (rendered.length > 0 && !within(rendered)) {
    rendered.pop();
    omitted++;
  }
  return { text: JSON.stringify(rendered), degraded, omitted };
}
