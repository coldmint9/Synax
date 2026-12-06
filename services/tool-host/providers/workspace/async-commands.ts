
















import { randomUUID } from "node:crypto";
import * as z from "zod/v4";

import type {
  RegisteredTool,
  ToolExecutionInput,
  ToolExecutionResult,
} from "../../../local-node/modules/agent-runtime/contracts.js";
import type { ToolProviderContext, ToolEvent } from "../../protocol.js";






export const COMMAND_MANAGE_TOOL_ID = "command.manage";


export interface GatewayTarget {
  url: string;
  token: string;
}

interface CommandTask {
  id: string;
  sessionId: string;
  runId: string;
  command: string;
  
  mode: "async" | "background";
  startedAt: number;
  state: "running" | "settled";
  cancel: AbortController;
  
  terminalId?: string;
  pid?: number | null;
  stop?: () => Promise<void>;
  
  awaited: boolean;
  result?: ToolExecutionResult;
  error?: string;
  promise?: Promise<ToolExecutionResult>;
  
  announcement?: Promise<void>;
}


const SETTLED_TASKS_PER_SESSION = 32;

const COMPLETION_TAIL_CHARS = 8_000;
const COMPLETION_COMMAND_CHARS = 2_000;
const COMPLETION_TIMEOUT_MS = 3_000;


const START_PATH = "/gateway/async-command/start";
const SETTLE_PATH = "/gateway/async-command/settle";

const COMPLETED_PATH = "/gateway/command-completed";


export interface BackgroundCommandStart {
  sessionId: string;
  runId: string;
  command: string;
  terminalId: string;
  pid: number | null;
  stop: () => Promise<void>;
}


export interface CommandTaskView {
  id: string;
  sessionId: string;
  runId: string;
  command: string;
  mode: "async" | "background";
  state: "running" | "settled";
  startedAt: string;
  elapsedMs: number;
  exitCode: number | null;
  error: string | null;
  terminalId: string | null;
  pid: number | null;
}

export interface AsyncCommandStart {
  sessionId: string;
  runId: string;
  command: string;
  execute: (signal: AbortSignal) => Promise<ToolExecutionResult>;
}

export class AsyncCommands {
  private readonly tasks = new Map<string, CommandTask>();
  private readonly gateway: GatewayTarget | undefined;

  constructor(gateway?: GatewayTarget) {
    this.gateway = gateway;
  }

  
  start(init: AsyncCommandStart): string {
    const id = `cmd_${randomUUID()}`;
    const task: CommandTask = {
      id,
      sessionId: init.sessionId,
      runId: init.runId,
      command: init.command,
      mode: "async",
      startedAt: Date.now(),
      state: "running",
      cancel: new AbortController(),
      awaited: false,
    };
    
    
    task.announcement = this.announce(START_PATH, {
      sessionId: task.sessionId,
      commandTaskId: task.id,
      command: task.command,
      runId: task.runId,
      startedAt: new Date(task.startedAt).toISOString(),
    });
    task.promise = (async () => {
      try {
        const result = await init.execute(task.cancel.signal);
        task.result = result;
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        task.error = message;
        const failure: ToolExecutionResult = {
          outcome: "failed",
          result: { error: message },
          displaySummary: message,
          artifacts: [],
        };
        task.result = failure;
        return failure;
      } finally {
        task.state = "settled";
        void this.announceSettled(task);
        void this.report(task);
      }
    })();
    this.tasks.set(this.key(task.sessionId, id), task);
    this.prune(task.sessionId);
    return id;
  }

  




  startBackground(init: BackgroundCommandStart): string {
    const id = `cmd_${randomUUID()}`;
    const task: CommandTask = {
      id,
      sessionId: init.sessionId,
      runId: init.runId,
      command: init.command,
      mode: "background",
      startedAt: Date.now(),
      state: "running",
      cancel: new AbortController(),
      awaited: false,
      terminalId: init.terminalId,
      pid: init.pid,
      stop: init.stop,
    };
    this.tasks.set(this.key(task.sessionId, id), task);
    this.prune(task.sessionId);
    return id;
  }

  
  list(sessionId: string): CommandTaskView[] {
    return [...this.tasks.values()]
      .filter((task) => task.sessionId === sessionId)
      .sort((left, right) => right.startedAt - left.startedAt)
      .map((task) => {
        const result = task.result?.result as { exitCode?: unknown } | undefined;
        return {
          id: task.id,
          sessionId: task.sessionId,
          runId: task.runId,
          command: task.command,
          mode: task.mode,
          state: task.state,
          startedAt: new Date(task.startedAt).toISOString(),
          elapsedMs: Date.now() - task.startedAt,
          exitCode: typeof result?.exitCode === "number" ? result.exitCode : null,
          error: task.error ?? null,
          terminalId: task.terminalId ?? null,
          pid: task.pid ?? null,
        };
      });
  }

  
  async manage(input: ToolExecutionInput): Promise<ToolExecutionResult> {
    const args = input.args as {
      commandTaskId?: string;
      action?: "status" | "wait" | "background" | "cancel";
      reason?: string;
    };
    const task = this.tasks.get(this.key(input.sessionId, String(args.commandTaskId ?? "")));
    if (!task) throw new Error("Monitored command does not belong to this session.");
    if (args.action === "cancel" && task.mode === "background") {
      
      
      task.awaited = true;
      try {
        await task.stop?.();
      } catch (error) {
        task.error = error instanceof Error ? error.message : String(error);
      }
      task.state = "settled";
      task.result ??= {
        result: { commandTaskId: task.id, state: "settled", stopped: true },
        displaySummary: `Background task stopped: ${preview(task.command)}`,
        artifacts: [],
      };
    }
    if (args.action === "cancel" && task.mode !== "background") {
      task.awaited = true;
      task.cancel.abort(new Error("Monitored command cancelled by the agent."));
    }
    if (args.action === "wait") task.awaited = true;
    if (
      task.state !== "settled" &&
      task.promise &&
      (args.action === "wait" || args.action === "cancel")
    ) {
      await task.promise.catch(() => undefined);
    }
    const settled = task.state === "settled";
    const result = task.result;
    const exitCode =
      (result?.result as { exitCode?: number | null } | undefined)?.exitCode ??
      null;
    return {
      result: {
        commandTaskId: task.id,
        state: task.state,
        mode: task.mode,
        action: args.action ?? "status",
        elapsedMs: Date.now() - task.startedAt,
        ...(task.terminalId
          ? { terminalId: task.terminalId, pid: task.pid ?? null }
          : {}),
        ...(settled ? { exitCode, result: result?.result, error: task.error } : {}),
      },
      displaySummary: settled
        ? `Command ${task.error ? "failed" : "completed"}: ${preview(task.command)}`
        : `Command ${task.state === "running" ? "is running" : "settled"}: ${preview(task.command)}`,
      artifacts: [],
    };
  }

  
  releaseSession(sessionId: string): void {
    for (const [key, task] of [...this.tasks]) {
      if (task.sessionId !== sessionId) continue;
      task.awaited = true;
      task.cancel.abort(new Error("Tool host session released."));
      
      if (task.mode === "background" && task.stop) void task.stop().catch(() => {});
      this.tasks.delete(key);
    }
  }

  
  dispose(): void {
    for (const task of this.tasks.values()) {
      task.awaited = true;
      task.cancel.abort(new Error("Tool host closed."));
      if (task.mode === "background" && task.stop) void task.stop().catch(() => {});
    }
    this.tasks.clear();
  }

  
  size(): number {
    return this.tasks.size;
  }

  private key(sessionId: string, taskId: string): string {
    return `${sessionId}\u0000${taskId}`;
  }

  private prune(sessionId: string): void {
    const settled = [...this.tasks.values()].filter(
      (task) => task.sessionId === sessionId && task.state === "settled",
    );
    const excess = settled.length - SETTLED_TASKS_PER_SESSION;
    if (excess <= 0) return;
    settled
      .sort((left, right) => left.startedAt - right.startedAt)
      .slice(0, excess)
      .forEach((task) => this.tasks.delete(this.key(task.sessionId, task.id)));
  }

  
  private async announce(
    path: string,
    body: Record<string, unknown>,
  ): Promise<void> {
    const gateway = this.gateway;
    if (!gateway) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), COMPLETION_TIMEOUT_MS);
    timer.unref?.();
    try {
      await fetch(`${gateway.url}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${gateway.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch {
      
    } finally {
      clearTimeout(timer);
    }
  }

  
  private async announceSettled(task: CommandTask): Promise<void> {
    
    
    await task.announcement?.catch(() => undefined);
    const result = task.result?.result as { exitCode?: unknown } | undefined;
    return this.announce(SETTLE_PATH, {
      sessionId: task.sessionId,
      commandTaskId: task.id,
      exitCode: typeof result?.exitCode === "number" ? result.exitCode : null,
      error: task.error ?? null,
    });
  }

  
  private async report(task: CommandTask): Promise<void> {
    this.prune(task.sessionId);
    if (!this.gateway || task.awaited) return;
    const result = task.result?.result as
      | { stdout?: unknown; stderr?: unknown; exitCode?: unknown }
      | undefined;
    const stdout = typeof result?.stdout === "string" ? result.stdout : "";
    const stderr = typeof result?.stderr === "string" ? result.stderr : "";
    const tail = (stderr.trim() ? stderr : stdout).slice(-COMPLETION_TAIL_CHARS);
    await this.announce(COMPLETED_PATH, {
      sessionId: task.sessionId,
      runId: task.runId,
      commandTaskId: task.id,
      command: task.command.slice(0, COMPLETION_COMMAND_CHARS),
      status: task.error ? "failed" : "completed",
      exitCode:
        typeof result?.exitCode === "number" ? result.exitCode : null,
      elapsedMs: Date.now() - task.startedAt,
      outputTail: tail,
    });
  }
}








export function commandLabelOf(input: unknown): string {
  const args = (input ?? {}) as Record<string, unknown>;
  if (typeof args.command === "string" && args.command.trim()) return args.command;
  const argv = Array.isArray(args.argv)
    ? args.argv.filter(
        (part): part is string => typeof part === "string" && part !== "",
      )
    : [];
  if (argv.length) return argv.join(" ");
  const source =
    typeof args.source === "string"
      ? args.source
      : Array.isArray(args.source)
        ? args.source
            .filter((part): part is string => typeof part === "string")
            .join("\n")
        : typeof args.code === "string"
          ? args.code
          : "";
  const line = source.split("\n").find((item) => item.trim())?.trim();
  if (line) return line;
  return typeof args.scriptId === "string" && args.scriptId
    ? `script ${args.scriptId}`
    : "";
}

function preview(command: string): string {
  return command.length > 80 ? `${command.slice(0, 77)}...` : command;
}


export function commandManageTool(commands: AsyncCommands): RegisteredTool {
  return {
    id: COMMAND_MANAGE_TOOL_ID,
    label: "Manage command task",
    category: "context",
    internalGate: "none",
    mutability: "read",
    resumeBehavior: "auto",
    description:
      "Control a task returned by bash/run async:true. Use status to inspect its state without waiting, wait to collect its result (do this before dependent work and before finishing), cancel to stop it, or background after a dependency assessment with an independent nextStep. A completion the model did not wait for is delivered to the originating run at its next model step. Never relaunch the same command. Call this tool separately from other tools.",
    inputSchema: z.object({
      commandTaskId: z.string().min(1),
      action: z.enum(["status", "wait", "background", "cancel"]),
      reason: z.string().trim().min(1).max(2000),
      nextStep: z.string().trim().min(1).max(2000).optional(),
    }),
    execute: (input) => commands.manage(input),
  };
}


export async function drainToolResult(
  events: AsyncIterable<ToolEvent>,
): Promise<ToolExecutionResult> {
  let terminal: ToolExecutionResult | undefined;
  for await (const event of events) {
    if (event.type === "result") {
      terminal = event.result as ToolExecutionResult;
    } else if (event.type === "error") {
      throw new Error(event.error.message);
    }
  }
  if (!terminal) throw new Error("The tool ended without a result.");
  return terminal;
}


export function asyncExecutionContext(
  context: ToolProviderContext,
  signal: AbortSignal,
): ToolProviderContext {
  
  
  const noop = (): void => undefined;
  return { ...context, signal, progress: noop, emitProgress: noop };
}
