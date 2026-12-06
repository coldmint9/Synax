









import type { RegisteredTool, ToolExecutionResult } from "../contracts.js";
import {
  SESSION_WAIT_MAX_TIMEOUT_MS,
  sessionControlArgsSchema,
  sessionSendArgsSchema,
  sessionTailQuerySchema,
  sessionWaitQuerySchema,
  type SessionControlResult,
} from "../session-control/contracts.js";
import { SessionControlError } from "../session-control/errors.js";
import type { SessionControlService } from "../session-control/service.js";


export type SessionControlPorts = Pick<
  SessionControlService,
  "tail" | "wait" | "send" | "control"
>;


export type SessionControlResolver = () => Promise<SessionControlPorts>;

function failure(error: SessionControlError): ToolExecutionResult {
  return {
    outcome: error.outcome,
    result: { code: error.code, error: error.message },
    displaySummary: `${error.code}: ${error.message}`,
    artifacts: [],
  };
}

async function run<T>(
  call: () => Promise<T>,
  summarize: (result: T) => string,
): Promise<ToolExecutionResult> {
  try {
    const result = await call();
    return { result, displaySummary: summarize(result), artifacts: [] };
  } catch (error) {
    if (error instanceof SessionControlError) return failure(error);
    throw error;
  }
}

function summarizeControl(result: SessionControlResult): string {
  switch (result.action) {
    case "stop":
      return `已停止 ${result.sessionId} · ${result.status}`;
    case "archive":
      return `已归档 ${result.archivedSessionIds.length} 个会话`;
    case "unarchive":
      return `已恢复 ${result.restoredSessionIds.length} 个会话`;
    case "rename":
      return `已重命名为 ${result.title}`;
    case "pin":
      return `已置顶 ${result.sessionId}`;
    case "unpin":
      return `已取消置顶 ${result.sessionId}`;
    case "create":
      return `已创建会话 ${result.sessionId}`;
  }
}

export function createSessionTailTool(
  resolve: () => Promise<Pick<SessionControlService, "tail">>,
): RegisteredTool {
  return {
    id: "session.tail",
    label: "Tail conversation activity",
    category: "read",
    internalGate: "none",
    mutability: "read",
    resumeBehavior: "auto",
    description:
      "Read the recent activity of one conversation's active or latest run: the run status and its most recent tool calls with inputs, outputs and errors, oldest first. Pass after to read only what happened since the previous page. Read-only; it never reads a transcript.",
    progressiveDetails:
      "Defaults to the newest 20 tool calls of the active run, else the latest run. nextAfter is the cursor for the next poll; truncated means older calls in the window were dropped to fit the page. Use session.read for message text and session.status for the summary row.",
    inputSchema: sessionTailQuerySchema,
    async execute(input) {
      const args = sessionTailQuerySchema.parse(input.args ?? {});
      return run(
        async () => (await resolve()).tail(args),
        (result) =>
          `活动 ${result.run?.status ?? "无 run"} · 工具调用 ${result.toolCalls.length}/${result.totalCount}${result.truncated ? " · 已截断" : ""}`,
      );
    },
  };
}

export function createSessionWaitTool(
  resolve: () => Promise<Pick<SessionControlService, "wait">>,
): RegisteredTool {
  return {
    id: "session.wait",
    label: "Wait for conversations",
    category: "read",
    internalGate: "none",
    mutability: "read",
    resumeBehavior: "auto",
    executionTimeoutMs: SESSION_WAIT_MAX_TIMEOUT_MS + 10_000,
    description:
      "Block until the named conversations settle (leave queued, running, stopping, waiting_permission and waiting_input) or the timeout passes, then report each status. Defaults to a 30 s budget; 0 checks once. Prefer this over polling session.status.",
    progressiveDetails:
      "settled lists the states that count as done when the default is wrong. missing names ids that no longer exist. timedOut means at least one conversation was still live when the budget ran out; the items still carry their last status.",
    inputSchema: sessionWaitQuerySchema,
    async execute(input) {
      const args = sessionWaitQuerySchema.parse(input.args ?? {});
      return run(
        async () => (await resolve()).wait(args, input.abortSignal),
        (result) =>
          `等待 ${result.items.filter((item) => item.settled).length}/${result.items.length}${result.timedOut ? " · 超时" : ""}${result.missing.length ? ` · 缺失 ${result.missing.length}` : ""}`,
      );
    },
  };
}

export function createSessionSendTool(
  resolve: () => Promise<Pick<SessionControlService, "send">>,
): RegisteredTool {
  return {
    id: "session.send",
    label: "Send to conversation",
    category: "task",
    internalGate: "task",
    mutability: "task",
    resumeBehavior: "auto",
    description:
      "Deliver a message to another root conversation. auto (default) injects into its live run at the next model step, like super.message, and otherwise queues a durable new turn that starts once the target is idle; inject requires a live run and is never written to the transcript; queue always waits for the current turn to end. The message carries this conversation's id and title as provenance and the target run is admitted as agent-originated, so it never gains user authority. Only other root conversations: supervised children answer to subagent.lifecycle message, super.message or the flow tools, and a conversation the user stopped stays stopped.",
    progressiveDetails:
      "The same text already waiting in the target queue is reported as duplicate instead of queued twice. dispatched means the turn started now; queued means it starts when the current turn settles. Use session.wait to block for the answer and session.read or session.tail to collect it.",
    inputSchema: sessionSendArgsSchema,
    async execute(input) {
      const args = sessionSendArgsSchema.parse(input.args ?? {});
      return run(
        async () => (await resolve()).send(args, input.sessionId),
        (result) =>
          `已${result.delivery === "injected" ? "注入" : result.delivery === "dispatched" ? "派发" : "入队"}${result.duplicate ? "（重复）" : ""} → ${result.title ?? result.sessionId}`,
      );
    },
  };
}

export function createSessionControlTool(
  resolve: () => Promise<Pick<SessionControlService, "control">>,
): RegisteredTool {
  return {
    id: "session.control",
    label: "Manage conversation",
    category: "task",
    internalGate: "task",
    mutability: "task",
    resumeBehavior: "auto",
    description:
      "Manage another root conversation: stop its live turn (it rests on paused and continues with a new message), archive it with its side chats, unarchive it with its batch, rename it, pin or unpin it, or create a new root conversation from a prompt that runs immediately. Only other root conversations, never this one and never supervised children. Stop or archive a conversation the user is watching only when the request covers it.",
    progressiveDetails:
      "sessionId is required for every action except create; reason applies to stop and archive; title to rename and optionally create; projectId, prompt and model to create only, where prompt is required and becomes the first turn. The tool never answers another conversation's permission requests or forms on the user's behalf.",
    inputSchema: sessionControlArgsSchema,
    async execute(input) {
      const args = sessionControlArgsSchema.parse(input.args ?? {});
      return run(
        async () => (await resolve()).control(args, input.sessionId),
        summarizeControl,
      );
    },
  };
}

export function createSessionControlTools(
  resolve: SessionControlResolver,
): RegisteredTool[] {
  return [
    createSessionTailTool(resolve),
    createSessionWaitTool(resolve),
    createSessionSendTool(resolve),
    createSessionControlTool(resolve),
  ];
}
