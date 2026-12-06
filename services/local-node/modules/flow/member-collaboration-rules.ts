import type { FlowMember } from "../../../../packages/contracts/flow.js";
import { createHash } from "node:crypto";
import { findMemberDirectId } from "./channel-service.js";
import { FlowVoiceError } from "./member-voice.js";
import type { FlowThreadRepository } from "./thread-repository.js";

interface MemberRule {
  id: string;
  text: string;
  assignment?: { when: string; agentId: string };
}
interface RuleBook {
  rules: MemberRule[];
  receipts: string[];
}
const key = (agentId: string) => `collaboration-rules:${agentId}`;
const empty = (): RuleBook => ({ rules: [], receipts: [] });
const sourceKey = (channelId: string, messageId: string) =>
  createHash("sha256").update(JSON.stringify([channelId, messageId])).digest("hex").slice(0, 24);

export class MemberCollaborationRules {
  constructor(private readonly repo: FlowThreadRepository) {}

  async read(channelId: string, agentId: string): Promise<RuleBook> {
    const channel = await this.repo.ledger.getChannel(channelId);
    const home = channel.kind === "direct" ? channelId : await findMemberDirectId(this.repo.ledger, agentId);
    if (!home) return empty();
    return (await this.repo.read<RuleBook>(home, key(agentId))) ?? empty();
  }

  async change(home: string, agentId: string, source: { channelId: string; messageId: string; text: string },
    change: { action: "save" | "forget"; ruleId?: string; assignment?: MemberRule["assignment"] }): Promise<MemberRule[]> {
    const id = sourceKey(source.channelId, source.messageId);
    const updated = await this.repo.mutate<RuleBook>(home, key(agentId), (existing) => {
      const book = existing ?? empty();
      if (book.receipts.includes(id)) return undefined;
      if (change.ruleId && !book.rules.some((rule) => rule.id === change.ruleId))
        throw new FlowVoiceError("找不到要修改的协作规则。", "REFERENCE");
      const remaining = book.rules.filter((rule) => rule.id !== change.ruleId);
      if (change.action === "save") {
        if (source.text.length > 1500 || remaining.length >= 24)
          throw new FlowVoiceError("每位成员最多保存 24 条协作规则，每条最多 1500 字。", "VALIDATION");
        remaining.push({ id: change.ruleId ?? id, text: source.text, ...(change.assignment ? { assignment: change.assignment } : {}) });
      }
      return { rules: remaining, receipts: [...book.receipts.slice(-127), id] };
    });
    return updated?.rules ?? [];
  }

  taught(book: RuleBook, channelId: string, messageId: string): boolean {
    return book.receipts.includes(sourceKey(channelId, messageId));
  }
}

export function ruleAssignee(book: RuleBook, texts: readonly string[]): string | undefined {
  for (const rule of [...book.rules].reverse()) {
    const assignment = rule.assignment;
    if (assignment && texts.some((text) => text.toLowerCase().includes(assignment.when.toLowerCase())))
      return assignment.agentId;
  }
  return undefined;
}


export function messageAssignees(text: string, mentioned: readonly FlowMember[]): string[] {
  const assigned = new Set<string>();
  const neutral = new Set<string>();
  for (const member of mentioned) {
    for (const name of new Set([member.name, member.agentId])) {
      const tag = `@${name}`;
      for (let at = text.indexOf(tag); at >= 0; at = text.indexOf(tag, at + tag.length)) {
        const before = text.slice(0, at).trimEnd();
        const after = text.slice(at + tag.length).trimStart();
        if (/(?:询问|问问|问一下|问|咨询|告知|通知|抄送|同步给|听听|征求|\bask|\bnotify|\bconsult)$/iu.test(before)
            || /^(?:提供意见|给点建议|知悉|了解一下)/u.test(after)) continue;
        if (/(?:交给|指派给?|派给|指定|由|让|委托|\bassign to)$/iu.test(before) || /^(?:负责|执行|接手)/u.test(after))
          assigned.add(member.agentId);
        else neutral.add(member.agentId);
      }
    }
  }
  return [...(assigned.size ? assigned : neutral)];
}
