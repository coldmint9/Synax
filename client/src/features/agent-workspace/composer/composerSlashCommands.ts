import type {
  AgentSessionMode,
  TurnReference,
} from "../../../adapters/transport/agentRuntime";
import type { Locale, QuickAction } from "../../quick-actions/quickActions";


export type SlashCommandIcon =
  | "compact"
  | "file"
  | "skill"
  | "mcp"
  | "subagent"
  | "goal"
  | "review"
  | "diagnose"
  | "plan"
  | "release"
  | "handoff"
  | "attach"
  | "side";

export type SlashCommandKind =
  | "compact"
  | "reference"
  | "mode"
  | "quick"
  | "session";

interface LocalizedCopy {
  zh: string;
  en: string;
}

export interface SlashCommand {
  id: string;
  token: string;
  kind: SlashCommandKind;
  title: LocalizedCopy;
  description: LocalizedCopy;
  keywords: readonly string[];
  icon: SlashCommandIcon;
  referenceKind?: TurnReference["kind"];
  mode?: AgentSessionMode;
  quickActionId?: string;
}





const BASE_COMMANDS: readonly SlashCommand[] = [
  {
    id: "compact",
    token: "/compact",
    kind: "compact",
    icon: "compact",
    title: { zh: "压缩上下文", en: "Compact context" },
    description: { zh: "压缩当前会话的上下文", en: "Compact this chat's context" },
    keywords: ["压缩", "上下文", "compact", "context", "token"],
  },
  {
    id: "file",
    token: "/file",
    kind: "reference",
    icon: "file",
    referenceKind: "file",
    title: { zh: "项目文件", en: "Project file" },
    description: { zh: "引用项目文件", en: "Reference a project file" },
    keywords: ["文件", "file", "路径", "引用"],
  },
  {
    id: "skill",
    token: "/skill",
    kind: "reference",
    icon: "skill",
    referenceKind: "skill",
    title: { zh: "技能", en: "Skill" },
    description: { zh: "挂载技能", en: "Mount a skill" },
    keywords: ["技能", "skill", "能力"],
  },
  {
    id: "mcp",
    token: "/mcp",
    kind: "reference",
    icon: "mcp",
    referenceKind: "mcp",
    title: { zh: "MCP 服务", en: "MCP server" },
    description: { zh: "使用 MCP 服务", en: "Use an MCP server" },
    keywords: ["mcp", "服务", "工具"],
  },
  {
    id: "subagent",
    token: "/subagent",
    kind: "reference",
    icon: "subagent",
    referenceKind: "subagent",
    title: { zh: "子代理", en: "Subagent" },
    description: { zh: "委派给子代理", en: "Delegate to a subagent" },
    keywords: ["子代理", "agent", "委派"],
  },
  {
    id: "goal",
    token: "/goal",
    kind: "mode",
    icon: "goal",
    mode: "goal",
    title: { zh: "目标模式", en: "Goal mode" },
    description: { zh: "以目标模式继续", en: "Continue in goal mode" },
    keywords: ["目标", "goal"],
  },
];

const TRAILING_COMMANDS: readonly SlashCommand[] = [
  {
    id: "attach",
    token: "/attach",
    kind: "session",
    icon: "attach",
    title: { zh: "添加附件", en: "Attach files" },
    description: { zh: "图片、音视频、PDF 或文件", en: "Images, audio, video, PDFs or files" },
    keywords: ["附件", "图片", "attach", "文件"],
  },
  {
    id: "side",
    token: "/side",
    kind: "session",
    icon: "side",
    title: { zh: "侧边对话", en: "Side chat" },
    description: { zh: "不打断当前主线", en: "Keep the main thread running" },
    keywords: ["侧边", "side", "侧聊"],
  },
];





const SLASH_QUICK_ACTIONS: Record<
  string,
  Pick<SlashCommand, "token" | "title" | "description" | "icon" | "keywords">
> = {
  "code-review": {
    token: "/review",
    icon: "review",
    title: { zh: "审查改动", en: "Review changes" },
    description: { zh: "审查未提交的改动", en: "Review uncommitted changes" },
    keywords: ["评审", "审查", "review", "diff"],
  },
  diagnose: {
    token: "/diagnose",
    icon: "diagnose",
    title: { zh: "排查问题", en: "Investigate" },
    description: { zh: "复现并定位问题", en: "Reproduce and localize a bug" },
    keywords: ["排查", "调试", "bug", "debug"],
  },
  "requirement-breakdown": {
    token: "/plan",
    icon: "plan",
    title: { zh: "拆解需求", en: "Plan a feature" },
    description: { zh: "先拆实施步骤", en: "Break it into ordered steps" },
    keywords: ["需求", "方案", "拆解", "plan"],
  },
  "release-gate": {
    token: "/release",
    icon: "release",
    title: { zh: "上线前检查", en: "Release gate" },
    description: { zh: "按证据给出放行结论", en: "Gate the change on evidence" },
    keywords: ["上线", "发布", "release", "门禁"],
  },
  "session-handoff": {
    token: "/handoff",
    icon: "handoff",
    title: { zh: "交接上下文", en: "Hand off" },
    description: { zh: "记录决定、证据和下一步", en: "Record decisions, evidence and next steps" },
    keywords: ["交接", "handoff", "继续"],
  },
};


export const SLASH_COMMANDS: readonly SlashCommand[] = [
  ...BASE_COMMANDS,
  ...TRAILING_COMMANDS,
];





const SLASH_QUICK_ORDER = [
  "code-review",
  "diagnose",
  "requirement-breakdown",
  "release-gate",
  "session-handoff",
] as const;

export function slashCommandsFor(
  quickActions: readonly QuickAction[] = [],
): SlashCommand[] {
  const available = new Map(
    quickActions
      .filter((action) => action.kind === "launch")
      .map((action) => [action.id, action]),
  );
  const quick: SlashCommand[] = [];
  for (const id of SLASH_QUICK_ORDER) {
    if (!available.has(id)) continue;
    const meta = SLASH_QUICK_ACTIONS[id];
    quick.push({
      id: `quick:${id}`,
      kind: "quick",
      quickActionId: id,
      ...meta,
    });
  }
  return [...BASE_COMMANDS, ...quick, ...TRAILING_COMMANDS];
}


export function searchSlashCommands(
  commands: readonly SlashCommand[],
  query: string,
): SlashCommand[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [...commands];
  return commands.filter((command) => {
    const haystack = [
      command.token,
      command.title.zh,
      command.title.en,
      command.description.zh,
      command.description.en,
      ...command.keywords,
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

export function slashTitle(command: SlashCommand, locale: Locale): string {
  return command.title[locale];
}

export function slashDescription(
  command: SlashCommand,
  locale: Locale,
): string {
  return command.description[locale];
}
