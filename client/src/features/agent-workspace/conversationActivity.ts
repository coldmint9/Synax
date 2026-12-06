import { BookOpen, Pencil, Search } from "@/shared/ui/icons";
import { SquareTerminal, Wrench } from "lucide-react";
import type { Locale } from "../../shared/lib/i18n";
import type { ToolCallView } from "./buildInterleavedTurns";
import { canonicalToolId, toolCallActionTitle, toolCallPresentation } from "./toolCallPresentation";
import { shellCommandDisplay } from "./shellCommandDisplay";

type Action = "edit" | "read" | "run" | "search" | "load" | "tool";

export type ConversationToolAction = Action;

function actionFor(call: ToolCallView): Action {
  const id = canonicalToolId(call.toolId.startsWith("mcp.")
    ? call.toolId.split(".").slice(2).join(".")
    : call.toolId.split("__").pop() ?? call.toolId);
  if (["file.edit", "file.multi_edit", "file.write", "file.delete", "apply_patch", "edit_file", "write_file"].includes(id)) return "edit";
  if (["file.read", "read_file", "read_project_file", "context.read"].includes(id)) return "read";
  if (["bash", "verification.run", "exec_command", "execute_terminal_command", "write_stdin"].includes(id) || ["shell", "exec", "external_execution"].includes(call.category)) return "run";
  if (["rg", "grep.search", "file.search", "web.search", "webSearch"].includes(id) || call.category === "search") return "search";
  if (["agent.discover", "skill.load", "tool_search"].includes(id)) return "load";
  return "tool";
}

export function conversationToolAction(call: ToolCallView): ConversationToolAction {
  return actionFor(call);
}

const icons = { edit: Pencil, read: BookOpen, run: SquareTerminal, search: Search, load: Wrench, tool: Wrench };
const verbs = {
  zh: { edit: ["已编辑", "正在编辑"], read: ["已读取", "正在读取"], run: ["已在终端运行命令", "正在终端运行命令"], search: ["已搜索", "正在搜索"], load: ["已加载", "正在加载"], tool: ["已调用", "正在调用"] },
  en: { edit: ["Edited", "Editing"], read: ["Read", "Reading"], run: ["Ran a command in the terminal", "Started a command in the terminal"], search: ["Searched", "Searching"], load: ["Loaded", "Loading"], tool: ["Used", "Using"] },
} as const;







const SINGLE_PATH = /^[^\s*?"'`|<>()[\]]+$/;

function singleFilePath(value: string): string | null {
  const trimmed = value.trim();
  return trimmed && SINGLE_PATH.test(trimmed) ? trimmed : null;
}


function fragmentLines(text: string): number {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.length;
}





function exactEditCounts(input: unknown) {
  let additions = 0;
  let deletions = 0;
  const count = (edit: unknown) => {
    if (!edit || typeof edit !== "object") return;
    const { old_string, new_string } = edit as { old_string?: unknown; new_string?: unknown };
    if (typeof old_string === "string" && old_string) deletions += fragmentLines(old_string);
    if (typeof new_string === "string" && new_string) additions += fragmentLines(new_string);
  };
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const { edits } = input as { edits?: unknown };
    if (Array.isArray(edits)) edits.forEach(count);
    else count(input);
  }
  return { additions, deletions };
}

export function conversationToolPresentation(call: ToolCallView, locale: Locale) {
  const presentation = toolCallPresentation(call, locale);
  const action = actionFor(call);
  const running = call.status === "running" || call.status === "pending";
  const actionTitle = presentation.actionTitle || toolCallActionTitle(call.inputSummary);
  let label: string = actionTitle || verbs[locale][action][running ? 1 : 0];
  if (!actionTitle) {
    if (action === "run" && call.status === "completed" && call.duration) {
      label = locale === "zh" ? `已在 ${call.duration} 内运行` : `Ran in ${call.duration}`;
    }
    if (action === "tool") label = locale === "zh"
      ? `${running ? "正在" : "已"}${presentation.name}`
      : `${running ? "Using" : "Used"} ${presentation.name}`;
    if (call.toolId === "file.delete") label = locale === "zh" ? (running ? "正在删除" : "已删除") : (running ? "Deleting" : "Deleted");
  }
  const file = action === "edit" || action === "read";
  const summarized = /^[\s]*[\[{]/.test(call.inputSummary) ? "" : call.inputSummary.trim();
  
  const plainTarget = (action === "run" ? shellCommandDisplay(summarized) : summarized)
    .replace(/\s+/g, " ")
    .slice(0, 800);
  const target = plainTarget || presentation.target || (action === "tool" ? "" : presentation.name);
  let additions = 0;
  let deletions = 0;
  if (action === "edit") {
    try {
      ({ additions, deletions } = exactEditCounts(JSON.parse(call.inputSummary)));
    } catch {  }
  }
  return {
    ...presentation,
    icon: icons[action],
    action,
    label,
    target,
    displayTarget: file && !target.includes(", ") ? target.split(/[\\/]/).pop() || target : target,
    file,
    
    filePath: file ? singleFilePath(target) : null,
    additions,
    deletions,
  };
}

type LiveLabelKind = "edit" | "read" | "run" | "search" | "load" | "tool";

const liveLabels = {
  zh: {
    analyze: "正在分析任务",
    waitingModel: "正在等待模型继续",
    generating: "正在整理结果",
    cancelling: "正在停止当前操作",
    queued: {
      search: "正在准备搜索",
      command: "正在准备命令执行",
      io: "正在准备文件访问",
      worker: "正在分配执行环境",
      provider: "正在等待模型资源",
      fallback: "正在准备执行资源",
    },
    action: {
      edit: "正在修改文件",
      read: "正在读取文件",
      run: "正在执行命令",
      search: "正在搜索代码",
      load: "正在加载工具",
      tool: "正在处理工具调用",
    },
    parallel: (count: number) => `正在并行处理 ${count} 个任务`,
    scanned: (files: number) => `正在搜索代码 · 已扫描 ${files} 个文件`,
  },
  en: {
    analyze: "Analyzing the task",
    waitingModel: "Waiting for the model to continue",
    generating: "Preparing the result",
    cancelling: "Stopping the current operation",
    queued: {
      search: "Preparing search",
      command: "Preparing command execution",
      io: "Preparing file access",
      worker: "Allocating an execution environment",
      provider: "Waiting for model capacity",
      fallback: "Preparing execution resources",
    },
    action: {
      edit: "Editing files",
      read: "Reading files",
      run: "Running a command",
      search: "Searching the code",
      load: "Loading a tool",
      tool: "Processing a tool call",
    },
    parallel: (count: number) => `Processing ${count} tasks in parallel`,
    scanned: (files: number) => `Searching the code · ${files} files scanned`,
  },
} as const;

function liveLabelKind(call: ToolCallView): LiveLabelKind {
  return actionFor(call);
}

function liveLabelForCall(call: ToolCallView, locale: Locale): string {
  const labels = liveLabels[locale];
  const progress = call.execution;
  if (progress?.phase === "cancelling") return labels.cancelling;
  if (progress?.phase === "waiting_model") return labels.waitingModel;
  if (progress?.phase === "generating") return labels.generating;
  if (progress?.phase === "queued_resources") {
    const resource = progress.resource;
    return labels.queued[resource as keyof typeof labels.queued] ?? labels.queued.fallback;
  }
  if (progress?.phase === "executing_tool" && liveLabelKind(call) === "search" && progress.files !== undefined) {
    return labels.scanned(progress.files);
  }
  const actionTitle = toolCallActionTitle(call.inputSummary);
  if (actionTitle) return actionTitle;
  if (call.toolId.startsWith("git.merge.worker.")) {
    const name = toolCallPresentation(call, locale).name;
    return locale === "zh" ? `正在${name}` : name;
  }
  return labels.action[liveLabelKind(call)];
}








export function conversationActivityLiveLabel(calls: ToolCallView[], locale: Locale): string {
  const active = calls.filter((call) => call.status === "running" || call.status === "pending");
  if (active.length === 0) {
    const latest = calls[calls.length - 1];
    return latest ? liveLabelForCall(latest, locale) : liveLabels[locale].analyze;
  }
  if (active.length > 1) {
    const labels = new Set(active.map((call) => liveLabelForCall(call, locale)));
    if (labels.size > 1) {
      
      const running = active.filter((call) => call.status === "running");
      const current = (running.length ? running : active)[
        (running.length ? running : active).length - 1
      ];
      return toolCallActionTitle(current.inputSummary) || liveLabels[locale].parallel(active.length);
    }
  }
  return liveLabelForCall(active[active.length - 1], locale);
}


export function conversationActivitySummary(calls: ToolCallView[], locale: Locale) {
  const counts = new Map<Action, number>();
  for (const call of calls) {
    const action = actionFor(call);
    counts.set(action, (counts.get(action) ?? 0) + 1);
  }
  const labels = [...counts].map(([action, count]) => {
    if (locale === "en") {
      return { edit: "Edited files", read: "Read files", run: "Ran commands", search: "Searched", load: "Loaded tools", tool: "Used tools" }[action];
    }
    return {
      edit: count > 1 ? "编辑了多个文件" : "编辑了文件",
      read: "读取文件",
      run: "运行了命令",
      search: "进行了搜索",
      load: "加载了工具",
      tool: "调用了工具",
    }[action];
  });
  if (locale === "zh" && counts.keys().next().value === "read") labels[0] = "已读取文件";
  return {
    text: labels.join(locale === "zh" ? "" : ", "),
    icon: icons[counts.keys().next().value ?? "tool"],
  };
}
