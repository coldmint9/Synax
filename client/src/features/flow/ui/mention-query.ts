






import type { FlowMember } from "../../../../../packages/contracts/flow";

export type MentionMember = Pick<FlowMember, "agentId" | "name" | "role" | "hue" | "shape">;

export interface MentionQuery {
  
  query: string;
  
  start: number;
}








export function mentionQueryAt(beforeCaret: string): MentionQuery | null {
  if (!/(?:^|[\s\u00a0])@[^\s@\u00a0]*$/.test(beforeCaret)) return null;
  const start = beforeCaret.lastIndexOf("@");
  return { query: beforeCaret.slice(start + 1), start };
}


export function matchMentionMembers(members: readonly MentionMember[], query: string): MentionMember[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...members];
  return members.filter(
    (member) =>
      member.name.toLowerCase().includes(needle) ||
      member.role.toLowerCase().includes(needle) ||
      member.agentId.toLowerCase().includes(needle),
  );
}

export type MentionOption =
  | { kind: "everyone"; agentIds: string[] }
  | { kind: "member"; agentId: string; name: string; role: string };





export function mentionOptions(input: {
  members: readonly MentionMember[];
  query: string;
  everyoneLabel: string;
}): MentionOption[] {
  const { members, query, everyoneLabel } = input;
  const everyone = members.length > 1 && members.length <= 50 && everyoneLabel.toLowerCase().includes(query.trim().toLowerCase());
  return [
    ...(everyone ? [{ kind: "everyone" as const, agentIds: members.map((member) => member.agentId) }] : []),
    ...matchMentionMembers(members, query).map((member) => ({
      kind: "member" as const,
      agentId: member.agentId,
      name: member.name,
      role: member.role,
    })),
  ];
}

export function mentionOptionKey(option: MentionOption): string {
  return option.kind === "everyone" ? "everyone" : option.agentId;
}


export function mentionOptionLabel(option: MentionOption, everyoneLabel: string): string {
  return option.kind === "everyone" ? everyoneLabel : option.name;
}
