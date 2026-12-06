









import type { FlowDirectoryEntry, FlowMemberConfig } from "../../../../../packages/contracts/flow";

export type FlowMemberTemplateSource = "subagent" | "member";

export interface FlowMemberTemplate {
  id: string;
  label: string;
  source: FlowMemberTemplateSource;
  hue: number;
  
  description?: string;
  config: Partial<FlowMemberConfig>;
}


export const FLOW_DEFAULT_MEMBER_ROLE = "默认能力";


export function isDefaultMemberRole(role: string | null | undefined): boolean {
  const value = (role ?? "").trim();
  return value === "" || value === FLOW_DEFAULT_MEMBER_ROLE || value === "Default capability";
}

export const FLOW_DEFAULT_HUE = 210;
export const FLOW_CREAM_HUE = 55;


export const FLOW_MEMBER_HUES = [FLOW_DEFAULT_HUE, 262, 168, 42, 12, 292, 200, 320, 96, FLOW_CREAM_HUE] as const;


const THINKING_EFFORT: Record<string, string> = { fast: "low", standard: "medium", deep: "high" };


export function subagentTemplate(item: {
  id: string;
  name: string;
  instructions: string;
  model?: string | null;
  thinkingMode?: string | null;
  skillIds?: string[];
  mcpServerIds?: string[];
}, hue: number): FlowMemberTemplate {
  const effort = item.thinkingMode ? THINKING_EFFORT[item.thinkingMode] : undefined;
  return {
    id: `subagent:${item.id}`,
    label: item.name,
    source: "subagent",
    hue,
    config: {
      name: item.name,
      role: item.name,
      hue,
      instructions: item.instructions,
      ...(item.model ? { model: item.model } : {}),
      ...(effort ? { reasoningEffort: effort } : {}),
      ...(item.skillIds?.length ? { skillIds: item.skillIds } : {}),
      ...(item.mcpServerIds?.length ? { mcpServerIds: item.mcpServerIds } : {}),
    },
  };
}


export function memberTemplate(entry: FlowDirectoryEntry): FlowMemberTemplate {
  const { agentId, name, permissionTier: _tier, ...config } = entry.member;
  return {
    id: `member:${agentId}`,
    label: name,
    source: "member",
    hue: entry.member.hue,
    description: entry.member.role,
    config,
  };
}






function templateSetup(config: Partial<FlowMemberConfig>): string {
  return JSON.stringify([
    config.role ?? "",
    config.profileId ?? "",
    config.model ?? "",
    config.reasoningEffort ?? "",
    (config.instructions ?? "").trim(),
    [...(config.skillIds ?? [])].sort(),
    [...(config.mcpServerIds ?? [])].sort(),
  ]);
}






export function distinctTemplates(templates: readonly FlowMemberTemplate[]): FlowMemberTemplate[] {
  const seen = new Set<string>();
  const rows: FlowMemberTemplate[] = [];
  for (const template of templates) {
    const setup = templateSetup(template.config);
    if (seen.has(setup)) continue;
    seen.add(setup);
    rows.push(template);
  }
  return rows;
}


export function nextHue(taken: readonly number[]): number {
  return FLOW_MEMBER_HUES.find((h) => !taken.includes(h)) ?? FLOW_MEMBER_HUES[taken.length % FLOW_MEMBER_HUES.length]!;
}
