import type { Locale } from "../../shared/lib/i18n";
import type { SettingsSection } from "./extensions/SettingsFrame";










export type SettingsScope = "global" | "project";

export interface SettingsSearchEntry {
  id: string;
  scope: SettingsScope;
  section: SettingsSection;
  title: Record<Locale, string>;
  
  keywords: string[];
}

export interface SettingsSearchHit {
  entry: SettingsSearchEntry;
  title: string;
  subtitle: string;
  



  matchedKeyword?: string;
}

export const settingsSearchEntries: SettingsSearchEntry[] = [
  {
    id: "general",
    scope: "global",
    section: "general",
    title: { zh: "通用与外观", en: "General & appearance" },
    keywords: [
      "主题", "深色", "浅色", "强调色", "语言", "字体", "布局", "侧边栏", "界面", "运行中发送消息", "排队", "引导下一步",
      "theme", "dark", "light", "accent", "language", "font", "layout", "sidebar", "ui", "send", "queue", "steer",
    ],
  },
  {
    id: "llmProviders",
    scope: "global",
    section: "llmProviders",
    title: { zh: "LLM 供应商", en: "LLM providers" },
    keywords: [
      "模型", "密钥", "接口地址", "代理", "温度", "上下文长度", "思考强度",
      "model", "api key", "base url", "proxy", "temperature", "context", "provider",
    ],
  },
  {
    id: "archive",
    scope: "global",
    section: "archive",
    title: { zh: "会话归档", en: "Session archive" },
    keywords: ["归档", "清理", "自动归档", "保留", "archive", "cleanup", "retention"],
  },
  {
    id: "subagents",
    scope: "global",
    section: "subagents",
    title: { zh: "子代理", en: "Subagents" },
    keywords: ["子代理", "模型池", "角色", "subagent", "model pool", "agent role"],
  },
  {
    id: "flowRouter",
    scope: "global",
    section: "experimental",
    title: { zh: "Flow", en: "Flow" },
    keywords: [
      "Flow",
      "实验性",
      "菜单入口",
      "群聊",
      "路由模型",
      "分派",
      "思考强度",
      "deepseek-flash",
      "router",
      "routing model",
      "dispatch",
      "thinking",
      "experimental",
      "menu entry",
      "entry",
    ],
  },
  {
    id: "analytics",
    scope: "global",
    section: "analytics",
    title: { zh: "数据统计", en: "Analytics" },
    keywords: ["统计", "用量", "成本", "token", "费用", "analytics", "usage", "cost"],
  },
  {
    id: "experimental",
    scope: "global",
    section: "experimental",
    title: { zh: "实验性功能", en: "Experimental" },
    keywords: [
      "实验", "功能开关", "本地记忆", "记忆", "experimental", "lab",
      "local memory", "memory",
    ],
  },
  {
    id: "mcpServers",
    scope: "global",
    section: "mcpServers",
    title: { zh: "MCP 服务器", en: "MCP servers" },
    keywords: ["mcp", "服务", "server", "连接", "connection", "工具", "tool"],
  },
  {
    id: "computerUse",
    scope: "global",
    section: "computerUse",
    title: { zh: "电脑操作", en: "Computer use" },
    keywords: [
      "电脑操作", "截图", "鼠标", "键盘", "桌面", "权限",
      "computer use", "screenshot", "mouse", "keyboard", "desktop", "permission",
    ],
  },
  {
    id: "gitLab",
    scope: "global",
    section: "gitLab",
    title: { zh: "GitLab 登录", en: "GitLab" },
    keywords: ["gitlab", "token", "登录", "代码审查", "merge request", "mr", "sign in"],
  },
  {
    id: "tool",
    scope: "global",
    section: "tool",
    title: { zh: "工具", en: "Tools" },
    keywords: ["工具", "授权", "权限", "tool", "grant", "permission"],
  },
  {
    id: "skill",
    scope: "global",
    section: "skill",
    title: { zh: "技能", en: "Skills" },
    keywords: ["技能", "提示词", "知识", "skill", "prompt", "knowledge"],
  },
  {
    id: "market",
    scope: "global",
    section: "market",
    title: { zh: "扩展市场", en: "Extensions" },
    keywords: ["扩展", "插件", "市场", "自定义", "extension", "plugin", "market", "custom"],
  },
  {
    id: "project-general",
    scope: "project",
    section: "general",
    title: { zh: "项目设置", en: "Project settings" },
    keywords: [
      "项目", "工作区", "代码模式", "项目电脑操作", "工具授权", "git worktree",
      "project", "workspace", "code mode", "tool grants",
    ],
  },
  {
    id: "project-tool",
    scope: "project",
    section: "tool",
    title: { zh: "项目工具", en: "Project tools" },
    keywords: ["项目", "工具", "授权", "project", "tool", "grant"],
  },
  {
    id: "project-skill",
    scope: "project",
    section: "skill",
    title: { zh: "项目技能", en: "Project skills" },
    keywords: ["项目", "技能", "project", "skill"],
  },
  {
    id: "project-market",
    scope: "project",
    section: "market",
    title: { zh: "项目扩展", en: "Project extensions" },
    keywords: ["项目", "扩展", "插件", "project", "extension", "plugin"],
  },
];


function scoreEntry(entry: SettingsSearchEntry, terms: string[], title: string): number {
  const haystacks = [
    { text: title.toLowerCase(), weight: 3 },
    ...entry.keywords.map((keyword) => ({ text: keyword.toLowerCase(), weight: 2 })),
    { text: entry.section.toLowerCase(), weight: 1 },
  ];
  let total = 0;
  for (const term of terms) {
    let best = 0;
    for (const field of haystacks) {
      if (field.text === term) best = Math.max(best, field.weight * 3);
      else if (field.text.startsWith(term)) best = Math.max(best, field.weight * 2);
      else if (field.text.includes(term)) best = Math.max(best, field.weight);
    }
    if (!best) return 0;
    total += best;
  }
  return total;
}

export function settingsSectionPath(
  section: Pick<SettingsSearchEntry, "scope" | "section">,
  projectId: string | null,
): string {
  if (section.scope === "project")
    return `/projects/${encodeURIComponent(projectId ?? "")}/settings?section=${section.section}`;
  return `/settings?section=${section.section}`;
}

export function searchSettings(
  query: string,
  options: { locale: Locale; projectId?: string | null; limit?: number },
): SettingsSearchHit[] {
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (!terms.length) return [];
  const limit = options.limit ?? 8;
  const projectId = options.projectId ?? null;
  return settingsSearchEntries
    .filter((entry) => entry.scope === "global" || projectId !== null)
    .map((entry) => ({
      entry,
      title: entry.title[options.locale],
      subtitle: options.locale === "zh"
        ? entry.scope === "project" ? "项目设置" : "设置"
        : entry.scope === "project" ? "Project settings" : "Settings",
      score: scoreEntry(entry, terms, entry.title[options.locale]),
    }))
    .filter((hit) => hit.score > 0)
    .sort((left, right) => right.score - left.score || left.title.localeCompare(right.title))
    .slice(0, limit)
    .map(({ entry, title, subtitle }) => {
      const titleMatches = terms.some((term) =>
        title.toLowerCase().includes(term),
      );
      const matchedKeyword = titleMatches
        ? undefined
        : entry.keywords.find((keyword) => {
            const normalized = keyword.toLowerCase();
            return terms.some((term) => normalized.includes(term));
          });
      return {
        entry,
        title,
        subtitle,
        ...(matchedKeyword ? { matchedKeyword } : {}),
      };
    });
}
