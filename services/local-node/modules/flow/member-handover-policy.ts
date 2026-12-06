






import type { FlowMemberRotation } from "./member-turn-policy.js";
import { clipLine } from "./channel-event-line.js";
import { FLOW_MEMBER_INBOX_KIND_LABEL, type FlowMemberInboxItem } from "./member-inbox-service.js";

export const FLOW_HANDOVER_OWN_POSTS = 8;
export const FLOW_HANDOVER_POST_CHARS = 160;
export const FLOW_HANDOVER_INBOX_ENTRIES = 10;
export const FLOW_HANDOVER_INBOX_CHARS = 100;
export const FLOW_HANDOVER_MAX_CHARS = 1_500;

export interface FlowMemberHandover {
  
  epoch: number;
  previousSessionId: string;
  reason: NonNullable<FlowMemberRotation>;
  text: string;
  at: string;
}

const REASON_TEXT: Record<NonNullable<FlowMemberRotation>, string> = {
  context: "上一段会话的上下文到了上限",
  turns: "上一段会话的轮数到了上限",
  workspace: "本轮工作区已切换",
  config: "你的配置或角色模板变了",
  cleared: "聊天记录已清空",
};






export const CLEARED_HANDOVER_TEXT =
  "聊天记录已清空，这是一段新会话。清空前的消息和纪要都不在了，不要引用它们。";





export function renderMemberHandover(input: {
  reason: NonNullable<FlowMemberRotation>;
  previousSessionId: string;
  
  ownPosts: readonly string[];
  
  recentInbox: readonly FlowMemberInboxItem[];
}): string {
  const head = `${REASON_TEXT[input.reason]}，这是新会话。旧会话 ${input.previousSessionId} 在 Work 里可以只读查看；工作台和群纪要照常在背景里。`;
  const posts = input.ownPosts.slice(-FLOW_HANDOVER_OWN_POSTS).map((text) => `- ${clipLine(text, FLOW_HANDOVER_POST_CHARS)}`);
  const inbox = input.recentInbox.slice(-FLOW_HANDOVER_INBOX_ENTRIES).map((entry) => {
    const label = `${FLOW_MEMBER_INBOX_KIND_LABEL[entry.kind]}${entry.threadId ? ` · ${entry.threadId}` : ""}`;
    return `- ${label}：${clipLine(entry.text, FLOW_HANDOVER_INBOX_CHARS)}`;
  });
  const render = () => [
    head,
    ...(posts.length ? [`你最近在群里说过：\n${posts.join("\n")}`] : []),
    ...(inbox.length ? [`最近收到的：\n${inbox.join("\n")}`] : []),
  ].join("\n");
  let text = render();
  while (text.length > FLOW_HANDOVER_MAX_CHARS && (posts.length || inbox.length)) {
    (inbox.length >= posts.length ? inbox : posts).shift();
    text = render();
  }
  return text.length > FLOW_HANDOVER_MAX_CHARS ? `${text.slice(0, FLOW_HANDOVER_MAX_CHARS - 1)}…` : text;
}
