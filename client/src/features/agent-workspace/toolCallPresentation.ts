import {
  FolderOpen,
  Search,
  Terminal,
  Globe,
  Image,
  BookOpen,
  Trash2,
  type IconComponent,
} from "@/shared/ui/icons";
import {
  FileEdit,
  FileSearch,
  GitBranch,
  Wrench,
  Database,
  Monitor,
  ListChecks,
} from "lucide-react";
import { t, type I18nKey, type Locale } from "../../shared/lib/i18n";
import type { ToolCallView } from "./buildInterleavedTurns";
import { canonicalSubagentToolId, readSubagentSessionId } from "./subagentCallMatch";
import { shellCommandDisplay } from "./shellCommandDisplay";

const TOOLS: Record<string, { label: I18nKey; icon: IconComponent }> = {
  "file.read": { label: "activityToolRead", icon: FileSearch },
  "file.write": { label: "activityToolWrite", icon: FileEdit },
  "file.edit": { label: "activityToolEdit", icon: FileEdit },
  "file.multi_edit": { label: "activityToolMultiEdit", icon: FileEdit },
  "file.list": { label: "activityToolList", icon: FolderOpen },
  "file.glob": { label: "activityToolSearch", icon: Search },
  "rg": { label: "activityToolSearch", icon: Search },
  "grep.search": { label: "activityToolSearch", icon: Search },
  "file.search": { label: "activityToolSearch", icon: Search },
  bash: { label: "activityToolRun", icon: Terminal },
  "verification.run": { label: "activityToolVerify", icon: Terminal },
};

const CATEGORY_ICONS: Record<string, IconComponent> = {
  external_execution: Terminal,
  shell: Terminal,
  write: FileEdit,
  read: FileSearch,
  search: Search,
  context: Search,
  task: GitBranch,
};


const SHELL_TOOLS = new Set([
  "bash",
  "exec_command",
  "execute_terminal_command",
  "shell.exec",
  "verification.run",
]);

function runsShell(call: { toolId: string; category?: string }): boolean {
  if (SHELL_TOOLS.has(call.toolId)) return true;
  return call.category === "shell" || call.category === "external_execution";
}


const ALIASES: Record<string, [string, string, IconComponent]> = {
  "agent.discover": ["查找可用工具", "Find tools", Search],
  "agent.execute": ["执行工具步骤", "Run tool steps", ListChecks],
  "agent.adapt": ["调整助手配置", "Configure assistant", Wrench],
  "command.manage": ["管理命令任务", "Manage command tasks", Terminal],
  "code.result": ["读取执行结果", "Read execution result", BookOpen],
  "code.tools": ["查找可组合工具", "Find composable tools", Search],
  "code.run": ["执行工具步骤", "Run tool steps", ListChecks],
  "webSearch": ["搜索网页", "Search the web", Globe],
  "web.search": ["搜索网页", "Search the web", Globe],
  "web_search": ["搜索网页", "Search the web", Globe],
  "search_web": ["搜索网页", "Search the web", Globe],
  "context.read": ["读取会话上下文", "Read conversation context", BookOpen],
  "skill.load": ["加载技能", "Load skill", BookOpen],
  "diff.read": ["查看代码变更", "View changes", GitBranch],
  "file.delete": ["删除文件", "Delete file", FileEdit],
  "media.read": ["查看媒体", "View media", Image],
  "media.generate": ["生成媒体", "Generate media", Image],
  "computer.use": ["操作电脑", "Use computer", Monitor],
  "browser.open": ["打开网页", "Open page", Globe],
  "browser.navigate": ["访问网页", "Navigate to page", Globe],
  "browser.click": ["点击网页元素", "Click page element", Globe],
  "browser.snapshot": ["查看网页内容", "Inspect page", Globe],
  "browser.screenshot": ["截取网页", "Capture page", Globe],
  "browser.close": ["关闭网页", "Close page", Globe],
  "task.create": ["添加待办", "Add task", ListChecks],
  "task.update": ["更新待办", "Update task", ListChecks],
  "task.get": ["查看待办", "View task", ListChecks],
  "task.list": ["查看待办列表", "List tasks", ListChecks],
  "plan.propose": ["提交实施计划", "Propose plan", ListChecks],
  "plan.execute": ["执行实施计划", "Execute plan", ListChecks],
  "goal.finish": ["提交目标验收", "Submit goal acceptance", ListChecks],
  "closeout.report": ["记录会话收尾", "Record session closeout", ListChecks],
  "work.checkpoint": ["更新工作检查点", "Update work checkpoint", ListChecks],
  "presentation.select": ["选择呈现方式", "Select presentation", Monitor],
  "human.ask": ["确认任务细节", "Clarify task", ListChecks],
  "mode.switch": ["切换工作模式", "Switch workflow", ListChecks],
  "subagent.delegate": ["委派子任务", "Delegate task", GitBranch],
  "subagent.lifecycle": ["管理子任务", "Manage subagents", GitBranch],
  "super.plan": ["编排多智能体任务", "Orchestrate multi-agent tasks", GitBranch],
  "super.message": ["传递多智能体指令", "Send multi-agent directive", GitBranch],
  "super.close": ["完成多智能体协同验证", "Finalize multi-agent verification", ListChecks],
  "super.clear": ["清空多智能体编排", "Clear multi-agent orchestration", Trash2],
  "git.merge.create": ["创建合并任务", "Create merge task", GitBranch],
  "git.merge.analyze": ["分析合并", "Analyze merge", GitBranch],
  "git.merge.resume": ["继续合并任务", "Resume merge task", GitBranch],
  "git.merge.cancel": ["取消合并任务", "Cancel merge task", GitBranch],
  "git.merge.read": ["查看合并任务", "Inspect merge task", GitBranch],
  "git.merge.propose": ["提交冲突解决方案", "Propose conflict resolution", FileEdit],
  "git.pr.read": ["查看合并请求", "Read pull request", GitBranch],
  "git.merge.worker.inspect": ["查看合并进度", "Inspect merge progress", GitBranch],
  "git.merge.worker.next": ["推进智能合并", "Advance smart merge", GitBranch],
  "git.merge.worker.packet": ["查看冲突摘要", "Read conflict packet", FileSearch],
  "git.merge.worker.resolveBatch": ["批量解决冲突块", "Resolve conflict blocks", FileEdit],
  "git.merge.worker.prepare": ["准备合并", "Prepare merge", GitBranch],
  "git.merge.worker.files": ["查看冲突文件", "List merge files", FileSearch],
  "git.merge.worker.read": ["读取合并文件", "Read merge file", FileSearch],
  "git.merge.worker.resolve": ["解决文件冲突", "Resolve file conflict", FileEdit],
  "git.merge.worker.continue": ["继续合并", "Continue merge", GitBranch],
  "git.merge.worker.recover": ["核对合并状态", "Reconcile merge state", GitBranch],
  "git.merge.worker.finalize": ["应用合并结果", "Apply merge result", GitBranch],
  "git.merge.worker.waiting": ["报告合并阻塞", "Report merge blocker", GitBranch],
  "git.merge.worker.report": ["汇报合并进度", "Report merge progress", GitBranch],
  "design.write": ["保存设计稿", "Save design", Image],
  "design.preview": ["预览设计稿", "Preview design", Image],
  "design.transition": ["更新设计状态", "Update design status", Image],
  "design.implement": ["实现设计稿", "Implement design", Image],
  "list_database_connections": ["查看数据库连接", "List database connections", Database],
  "execute_query": ["执行数据库查询", "Execute query", Database],
  "execute_sql": ["执行 SQL", "Execute SQL", Database],
  "list_tables": ["查看数据表", "List tables", Database],
  "get_table_schema": ["查看表结构", "View table schema", Database],
  "get_accessibility_tree": ["查看界面结构", "Inspect interface", Monitor],
  "get_desktop_state": ["查看桌面状态", "Inspect desktop", Monitor],
  "get_screen_size": ["获取屏幕尺寸", "Get screen size", Monitor],
  "find_references": ["查找代码引用", "Find references", Search],
  "get_code_knowledge": ["查询代码知识", "Explore code knowledge", Search],
  "get_api_by_path": ["查看接口信息", "Inspect API", Search],
};

const ACTION_ALIASES: Record<string, Record<string, [string, string, IconComponent]>> = {
  "subagent.lifecycle": {
    start: ["启动子代理", "Start subagent", GitBranch],
    list: ["列出子代理", "List subagents", ListChecks],
    inspect: ["查看子代理", "Inspect subagent", Search],
    wait: ["等待子代理", "Wait for subagent", GitBranch],
    message: ["向子代理发送消息", "Message subagent", GitBranch],
    pause: ["暂停子代理", "Pause subagent", GitBranch],
    resume: ["恢复子代理", "Resume subagent", GitBranch],
    cancel: ["取消子代理", "Cancel subagent", GitBranch],
    terminate: ["终止子代理", "Terminate subagent", GitBranch],
    close: ["关闭子代理", "Close subagent", GitBranch],
  },
};


export function toolCallActionTitle(inputSummary: string): string {
  const input = parseInputObject(inputSummary);
  if (typeof input?.actionTitle === "string") {
    const title = input.actionTitle.replace(/\s+/g, " ").trim();
    if (title) return title;
  }
  
  const match = /(?:^|[,{])\s*"actionTitle"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(inputSummary);
  if (!match) return "";
  try {
    return String(JSON.parse(match[1])).replace(/\s+/g, " ").trim();
  } catch {
    return "";
  }
}







export function toolCallInputDisplay(inputSummary: string): string {
  const input = parseInputObject(inputSummary);
  if (input) {
    if (!("actionTitle" in input)) return inputSummary;
    const { actionTitle: _title, ...rest } = input;
    try {
      return JSON.stringify(rest);
    } catch {
      return inputSummary;
    }
  }
  
  const member = /"actionTitle"\s*:\s*"(?:[^"\\]|\\.)*"/;
  if (!member.test(inputSummary)) return inputSummary;
  const withoutLeadingComma = inputSummary.replace(
    new RegExp(`,\\s*${member.source}`),
    "",
  );
  const stripped = withoutLeadingComma !== inputSummary
    ? withoutLeadingComma
    : inputSummary.replace(new RegExp(`${member.source}\\s*,?`), "");
  return stripped.replace(/,(\s*[}\]])/g, "$1");
}

function parseInputObject(inputSummary: string): Record<string, unknown> | null {
  try {
    const input: unknown = JSON.parse(inputSummary);
    return input && typeof input === "object" && !Array.isArray(input)
      ? input as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

export interface SubagentTarget {
  id: string | null;
  subject: string;
}

function readSubagentName(value: unknown, seen = new Set<unknown>()): string | null {
  if (!value || typeof value !== "object" || seen.has(value)) return null;
  seen.add(value);
  const record = value as Record<string, unknown>;
  if (typeof record.name === "string" && record.name.trim()) return record.name.trim();
  const session = record.session;
  if (session && typeof session === "object") {
    const metadata = (session as Record<string, unknown>).sessionMetadata;
    if (metadata && typeof metadata === "object") {
      const name = (metadata as Record<string, unknown>).subagentName;
      if (typeof name === "string" && name.trim()) return name.trim();
    }
  }
  for (const key of ["result", "output", "data", "payload", "session"]) {
    const name = readSubagentName(record[key], seen);
    if (name) return name;
  }
  return null;
}

export function subagentTargetOf(call: { inputSummary: string; outputRef?: unknown }): SubagentTarget | null {
  const input = parseInputObject(call.inputSummary);
  if (!input || typeof input.action !== "string") return null;
  const name =
    (typeof input.name === "string" && input.name.trim() ? input.name.trim() : null) ??
    readSubagentName(call.outputRef);
  const id = readSubagentSessionId(input) ?? readSubagentSessionId(call.outputRef);
  const base = name ?? (id ? `子代理 ${id.slice(0, 8)}` : null);
  if (!base) return null;
  return { id, subject: base.includes("子代理") ? base : `${base}子代理` };
}

function actionAliasWithSubject(
  action: string,
  subject: string | null,
  alias: [string, string, IconComponent] | undefined,
): [string, string, IconComponent] | undefined {
  if (!alias || !subject) return alias;
  const zh: Record<string, string> = {
    start: `启动${subject}`,
    list: `列出${subject}`,
    inspect: `查看${subject}`,
    wait: `等待${subject}`,
    message: `向${subject}发送消息`,
    pause: `暂停${subject}`,
    resume: `恢复${subject}`,
    cancel: `取消${subject}`,
    terminate: `终止${subject}`,
    close: `关闭${subject}`,
  };
  const en: Record<string, string> = {
    start: `Start ${subject}`,
    list: `List all subagents`,
    inspect: `Inspect ${subject}`,
    wait: `Wait for ${subject}`,
    message: `Message ${subject}`,
    pause: `Pause ${subject}`,
    resume: `Resume ${subject}`,
    cancel: `Cancel ${subject}`,
    terminate: `Terminate ${subject}`,
    close: `Close ${subject}`,
  };
  return zh[action] && en[action] ? [zh[action], en[action], alias[2]] : alias;
}








function writtenFile(outputSummary: string | undefined): string {
  const summary = (outputSummary ?? "").trim();
  const match =
    /^Wrote \d+ bytes to (.+?)(?: \(overwrote content this session had not read\))?\.$/.exec(summary);
  return match ? match[1].trim() : "";
}






const TOOL_ID_SPELLINGS: Record<string, string> = {
  file_read: "file.read",
  file_write: "file.write",
  file_edit: "file.edit",
  file_multi_edit: "file.multi_edit",
  file_list: "file.list",
  file_glob: "file.glob",
  file_delete: "file.delete",
  agent_execute: "agent.execute",
  agent_discover: "agent.discover",
  grep_search: "grep.search",
  web_search: "web.search",
  python_run: "python.run",
};


export function canonicalToolId(toolId: string): string {
  return canonicalSubagentToolId(TOOL_ID_SPELLINGS[toolId] ?? toolId);
}

export function toolCallPresentation(
  call: Pick<ToolCallView, "toolId" | "inputSummary" | "outputRef"> & Partial<Pick<ToolCallView, "outputSummary" | "status">> & { category?: string },
  locale: Locale = "zh",
) {
  const toolId = canonicalToolId(call.toolId);
  const tool = TOOLS[toolId];
  const isMcp = /^(?:mcp\.|mcp__)/.test(toolId);
  const operation = isMcp
    ? (toolId.startsWith("mcp__")
        ? toolId.split("__").slice(2).join("__")
        : toolId.split(".").slice(2).join("."))
    : toolId;
  const input = parseInputObject(call.inputSummary);
  const action = typeof input?.action === "string" ? input.action : null;
  const actionAlias = action ? ACTION_ALIASES[toolId]?.[action] : undefined;
  const subagent = toolId === "subagent.lifecycle" ? subagentTargetOf(call) : null;
  const alias = actionAliasWithSubject(action ?? "", subagent?.subject ?? (action === "list" ? "全部子代理" : null), actionAlias)
    ?? ALIASES[toolId]
    ?? (isMcp ? ALIASES[operation] : undefined);
  const readable = operation
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_.-]+/g, " ")
    .trim();
  const actionTitle = toolCallActionTitle(call.inputSummary);
  const name = actionTitle || (tool ? t(locale, tool.label)
    : alias ? alias[locale === "zh" ? 0 : 1]
    : readable ? readable.charAt(0).toUpperCase() + readable.slice(1)
    : locale === "zh" ? "调用工具" : "Run tool");
  let target = "";
  try {
    const input: unknown = JSON.parse(call.inputSummary);
    if (input && typeof input === "object" && !Array.isArray(input)) {
      const values = input as Record<string, unknown>;
      if (toolId === "git.merge.worker.read") {
        
        const summary = call.status === "completed" ? call.outputSummary?.trim() : "";
        const path = summary && !["conflict content read", "bounded conflict page read"].includes(summary)
          ? summary : typeof values.fileId === "string" ? values.fileId.slice(0, 8) : "";
        const sides: Record<string, [string, string]> = {
          base: ["基线", "base"], target: ["目标分支", "target"],
          source: ["来源分支", "source"], result: ["合并结果", "result"],
        };
        const side = sides[typeof values.side === "string" ? values.side : "result"]?.[locale === "zh" ? 0 : 1];
        const offset = typeof values.byteOffset === "number" ? values.byteOffset : values.offset;
        const page = typeof offset === "number" && offset > 0
          ? `${typeof values.byteOffset === "number" ? (locale === "zh" ? "字节" : "byte") : (locale === "zh" ? "起点" : "offset")} ${offset}` : "";
        target = [path, side, page].filter(Boolean).join(" · ");
      }
      for (const key of toolId === "subagent.lifecycle" ? [] : [
        "command",
        "query",
        "pattern",
        "url",
        "path",
        "file_path",
        "name",
        "skillId",
        "subject",
      ]) {
        if (!target && typeof values[key] === "string" && values[key].trim()) {
          target = values[key];
          break;
        }
      }
    }
  } catch {
    
    const match =
      /(?:^|[,{])\s*"(?:command|query|pattern|url|path|file_path|name|skillId|subject)"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(
        call.inputSummary,
      );
    if (!target && match) {
      try {
        target = JSON.parse(match[1]) as string;
      } catch {
      }
    }
  }
  
  if (!target && toolId === "file.write") target = writtenFile(call.outputSummary);
  if (!target && !/^[\s]*[\[{]/.test(call.inputSummary)) {
    const plain = call.inputSummary.replace(/\s+/g, " ").trim();
    target = plain.length > 100 ? `${plain.slice(0, 99)}…` : plain;
  }
  
  let fullTarget: string | undefined;
  if (target && runsShell({ ...call, toolId })) {
    const visible = shellCommandDisplay(target);
    if (visible !== target) {
      fullTarget = target;
      target = visible;
    }
  }
  return {
    label: tool?.label,
    name,
    ...(actionTitle ? { actionTitle } : {}),
    source: isMcp ? "MCP" : undefined,
    icon: tool?.icon ?? alias?.[2] ?? CATEGORY_ICONS[call.category ?? ""] ?? Wrench,
    target,
    ...(fullTarget ? { fullTarget } : {}),
    ...(subagent ? { subagent } : {}),
  };
}



export function isSubagentMessageNotSent(call: ToolCallView): boolean {
  if (canonicalSubagentToolId(call.toolId) !== "subagent.lifecycle") return false;
  if (call.status === "blocked" && call.outputRef && typeof call.outputRef === "object")
    return (call.outputRef as { code?: unknown }).code === "SUBAGENT_BUSY";
  return call.status === "failed" && call.outputSummary ===
    "The subagent is already running; wait or pause it before messaging it.";
}

export function toolCallDisplayStatus(call: ToolCallView): string {
  return isSubagentMessageNotSent(call) ? "blocked" : call.status;
}

export function aggregateToolStatus(calls: ToolCallView[]): string {
  const statuses = calls.map(toolCallDisplayStatus);
  for (const status of [
    "failed",
    "running",
    "denied",
    "cancelled",
    "pending",
    "blocked",
  ]) {
    if (statuses.includes(status)) return status;
  }
  if (statuses.every((status) => status === "completed")) return "completed";
  return statuses.find((status) => status !== "completed") ?? "pending";
}
