




import type { FlowEvent, FlowMember } from "../../../../packages/contracts/flow.js";


export const FLOW_CONTEXT_MAX_MESSAGE_CHARS = 240;


export function clipLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function eventSpeaker(event: FlowEvent, members: readonly FlowMember[]): string {
  if (event.actor.kind === "user") return "我";
  if (event.actor.kind === "agent") {
    const agentId = event.actor.agentId;
    const member = members.find((m) => m.agentId === agentId);
    const role = member?.role?.trim();
    return member ? (role ? `${member.name}（${role}）` : member.name) : agentId;
  }
  return "系统";
}


export function eventLine(
  event: FlowEvent,
  members: readonly FlowMember[],
  maxMessageChars: number = FLOW_CONTEXT_MAX_MESSAGE_CHARS,
): string | null {
  switch (event.type) {
    case "message.posted": {
      const words = clipLine(event.payload.text, maxMessageChars);
      const files = event.payload.attachments?.map((file) => file.name).join("、");
      const detail = event.payload.detail ? `[卡片] ${clipLine(event.payload.detail.title, 60)}` : "";
      const body = [words, detail, files ? `[附件] ${clipLine(files, 120)}` : ""].filter(Boolean).join(" ");
      return `${eventSpeaker(event, members)}：${body}`;
    }
    case "route.decided":
      return `（分派）${clipLine(event.payload.label, 120)}`;
    case "thread.updated": {
      const thread = event.payload.thread;
      if (thread.status !== "completed") return null;
      return `（${clipLine(thread.brief || thread.title, 120)} —— 已完成）`;
    }
    default:
      return null;
  }
}
