














import type { RegisteredTool } from "../../../local-node/modules/agent-runtime/contracts.js";
import { executeBash } from "../../../local-node/modules/agent-runtime/tools/bash.js";
import { hasBackgroundBashOperator } from "../../../local-node/modules/agent-runtime/tools/bash-command-policy.js";
import {
  ToolHostError,
  type ToolEvent,
  type ToolManifestEntry,
  type ToolProvider,
  type ToolSessionScope,
} from "../../protocol.js";
import {
  refusesReadOnly,
  runWorkspaceTool,
  toolFailure,
  toolResultEvent,
} from "./adapter.js";
import {
  AsyncCommands,
  asyncExecutionContext,
  commandLabelOf,
  commandManageTool,
  drainToolResult,
  type GatewayTarget,
} from "./async-commands.js";
import {
  gatewayBackgroundBackend,
  type BackgroundTaskBackend,
} from "./background-terminal.js";
import {
  workspaceManifestEntry,
  workspaceTools,
  type WorkspaceToolCatalogOptions,
} from "./catalog.js";
import { bindWorkspaceSession, releaseWorkspaceSession } from "./session-binding.js";

export interface WorkspaceProviderOptions extends WorkspaceToolCatalogOptions {
  
  tools?: readonly RegisteredTool[];
  
  gateway?: GatewayTarget;
  



  background?: BackgroundTaskBackend;
}





function defaultBackgroundBackend(
  gateway: GatewayTarget | undefined,
): BackgroundTaskBackend | undefined {
  const origin = process.env.SYNAX_TERMINAL_HOST_ORIGIN ?? gateway?.url;
  if (!origin) return undefined;
  try {
    return gatewayBackgroundBackend({ origin, token: gateway?.token });
  } catch {
    
    return undefined;
  }
}








const UNSUPPORTED_INPUTS: Readonly<
  Record<string, (args: unknown) => string | undefined>
> = {};






export function createWorkspaceProvider(
  options: WorkspaceProviderOptions = {},
): ToolProvider {
  const commands = new AsyncCommands(options.gateway);
  const background = options.background ?? defaultBackgroundBackend(options.gateway);
  const tools = [
    ...(options.tools ?? workspaceTools(options)),
    commandManageTool(commands),
  ];
  const byName = new Map<string, RegisteredTool>();
  for (const tool of tools) {
    if (byName.has(tool.id)) {
      throw new Error(`workspace provider declares ${tool.id} twice`);
    }
    byName.set(tool.id, tool);
  }
  const manifest: ToolManifestEntry[] = tools.map(workspaceManifestEntry);

  return {
    name: "workspace",

    tools() {
      return manifest;
    },

    async *execute(call, context): AsyncIterable<ToolEvent> {
      const tool = byName.get(call.tool);
      if (!tool) {
        yield {
          type: "error",
          error: {
            code: "TOOL_NOT_FOUND",
            message: `workspace provider does not own ${call.tool}`,
          },
        };
        return;
      }
      try {
        bindWorkspaceSession(
          call.sessionId,
          context.workspaceRoot,
          context.unrestricted,
        );
      } catch (error) {
        if (error instanceof ToolHostError) throw error;
        yield {
          type: "error",
          error: {
            code: "WORKSPACE_MISMATCH",
            message: error instanceof Error ? error.message : String(error),
          },
        };
        return;
      }
      const args = call.input as {
        command?: unknown;
        background?: unknown;
        async?: unknown;
      } | null | undefined;
      
      if (
        tool.id === "bash" &&
        (args?.background === true ||
          (typeof args?.command === "string" && hasBackgroundBashOperator(args.command)))
      ) {
        yield* runWorkspaceTool({
          ...tool,
          execute: (input) => executeBash(input, undefined, async (request) => {
            const { sessionId, command } = request;
            if (!command.trim()) {
              return toolFailure("failed", "A background command needs a command.", {
                error: "INVALID_REQUEST",
              });
            }
            if (!background) {
              return toolFailure(
                "failed",
                "Background commands need the terminal host, which this tool host was not given.",
                { error: "BACKGROUND_UNAVAILABLE" },
              );
            }
            const { runId } = call;
            const handle = await background.start({ ...request, runId });
            const commandTaskId = commands.startBackground({
              sessionId,
              runId,
              command,
              terminalId: handle.terminalId,
              pid: handle.pid,
              stop: () => background.stop({ handle, sessionId }),
            });
            return {
              result: {
                commandTaskId,
                processId: handle.terminalId,
                terminalId: handle.terminalId,
                pid: handle.pid,
                state: "running",
                background: true,
                watching: handle.watching === true,
                message: handle.watching
                  ? "Watching this background task. The conversation will continue automatically with its exit result."
                  : "Background process started. Use command.manage status to inspect it or command.manage cancel to stop it.",
              },
              displaySummary: handle.watching ? "Watching background task" : "Background process started",
              artifacts: [],
            };
          }),
        }, call, context);
        return;
      }
      
      
      
      if (
        (tool.id === "bash" || tool.id === "run" || tool.id === "python.run") &&
        args?.async === true
      ) {
        
        
        if (context.readOnly && refusesReadOnly(tool)) {
          yield toolResultEvent(
            toolFailure("denied", `${tool.id} cannot run in a read-only session.`, {
              error: "READ_ONLY_SESSION",
              code: "READ_ONLY_SESSION",
            }),
          );
          return;
        }
        const input = { ...(call.input as Record<string, unknown>), async: false };
        
        
        const command = commandLabelOf(call.input);
        const taskId = commands.start({
          sessionId: call.sessionId,
          runId: call.runId,
          command,
          execute: (signal) =>
            drainToolResult(
              runWorkspaceTool(tool, { ...call, input }, asyncExecutionContext(context, signal), {
                unsupported: UNSUPPORTED_INPUTS[tool.id],
              }),
            ),
        });
        yield toolResultEvent({
          result: {
            commandTaskId: taskId,
            state: "running",
            async: true,
            completionHook: "next_step",
            message:
              "Command accepted asynchronously; it may still be starting. Continue independent work and call command.manage wait before dependent work or finishing. A completion notice can arrive at a model step in this run. Do not rerun the command.",
          },
          displaySummary: "Command accepted asynchronously",
          artifacts: [],
        });
        return;
      }
      yield* runWorkspaceTool(tool, call, context, {
        unsupported: UNSUPPORTED_INPUTS[tool.id],
      });
    },

    openSession(scope: ToolSessionScope): void {
      bindWorkspaceSession(scope.sessionId, scope.workspaceRoot);
    },

    closeSession(sessionId: string): void {
      
      commands.releaseSession(sessionId);
      releaseWorkspaceSession(sessionId);
    },
  };
}

export {
  WORKSPACE_TOOL_IDS,
  workspaceManifest,
  workspaceManifestEntry,
  workspaceTools,
  type WorkspaceToolCatalogOptions,
  type WorkspaceToolId,
} from "./catalog.js";
export {
  bindWorkspaceSession,
  releaseWorkspaceSession,
  terminateWorkspaceProcesses,
} from "./session-binding.js";
export {
  runWorkspaceTool,
  toolFailure,
  toolResultEvent,
  type RunWorkspaceToolOptions,
  type ToolFailureOutcome,
} from "./adapter.js";
