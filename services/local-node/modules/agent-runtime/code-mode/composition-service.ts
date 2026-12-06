import { getProjectSettings } from "../../../infrastructure/runtime/config/project-settings-store.js";
import { withoutSandboxApproval } from "../sandbox/sandbox-policy.js";
import type { ToolExecutionResult, ToolExecutionInput } from "../contracts.js";
import type { ToolRegistry } from "../tool-registry.js";
import type { AgentRuntimeStore } from "../session-store.js";
import type { ProfileService } from "../profile-service.js";
import { profileCanUseTool } from "../tool-mount-policy.js";
import { canComposeTool, codeModeEnabled } from "./policy.js";
import { nestedModelCallId } from "./history.js";
import { executeCode } from "./executor.js";
import { applyCodePragma } from "./pragma.js";
import type { CodeLimits } from "./contracts.js";
import { admitComposedCalls, type BlockedComposeCall } from "./compose-admission.js";
import { resolveToolName } from "../tool-name-resolution.js";

export function response(
  result: unknown,
  displaySummary: string,
): ToolExecutionResult {
  const status =
    result && typeof result === "object" && "status" in result
      ? result.status
      : undefined;
  const outcome =
    status === "denied"
      ? "denied"
      : typeof status === "string" &&
          status !== "completed" &&
          
          status !== "yielded"
        ? "failed"
        : undefined;
  return {
    result,
    displaySummary,
    artifacts: [],
    ...(outcome ? { outcome } : {}),
  };
}

export function describeBlocked(item: BlockedComposeCall): string {
  return item.reason === "not-composable"
    ? `${item.toolId} keeps its own host approval lifecycle and is only callable directly`
    : `${item.toolId} is not available to this program${
        item.suggestions.length
          ? ` (closest: ${item.suggestions.slice(0, 3).join(", ")})`
          : ""
      }`;
}

export function createCompositionExecutor(
  registry: ToolRegistry,
  store: AgentRuntimeStore,
  profiles: ProfileService,
  validateContract?: (sessionId: string, toolId: string) => void,
): (input: ToolExecutionInput) => Promise<ToolExecutionResult> {
  
  const visible = (sessionId: string) => {
    const session = store.getSession(sessionId);
    const profile = profiles.getForSession(session);
    return registry
      .listForSession(sessionId)
      .filter((tool) => profileCanUseTool(profile, tool));
  };
  const eligible = (sessionId: string) => {
    const session = store.getSession(sessionId);
    const config = getProjectSettings(session.projectId).codeMode;
    return visible(sessionId).filter((tool) =>
      canComposeTool(session, tool, config),
    );
  };
  return async (input) => {
    const native = input.toolId === "agent.execute";
    if (!codeModeEnabled(store.getSession(input.sessionId)))
      return response(
        { status: "denied" },
        "Code Mode is disabled. Use direct tools.",
      );
    
    let program: string;
    let limits: Partial<CodeLimits> | undefined;
    try {
      const parsed = applyCodePragma((input.args as { code: string }).code);
      program = parsed.code;
      limits = Object.keys(parsed.limits).length ? parsed.limits : undefined;
    } catch (error) {
      return response(
        {
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
        },
        "Code Mode rejected its pragma; 0 nested calls; 0ms.",
      );
    }
    
    const composable = new Set(eligible(input.sessionId).map((tool) => tool.id));
    const blocked = admitComposedCalls(
      program,
      visible(input.sessionId).map((tool) => tool.id),
      (toolId) => composable.has(toolId),
    );
    if (blocked.length) {
      const names = blocked.map((item) => item.toolId);
      return response(
        {
          status: "denied",
          error: `${blocked.map(describeBlocked).join("; ")}. Nothing ran.`,
          blocked: names,
          nextAction:
            "Call each listed tool directly, outside agent.execute; a program composes only the sandbox-composable tools.",
        },
        `${native ? "Native composition" : "Code Mode"} denied before execution; 0 nested calls; 0ms: ${names.join(", ")}`,
      );
    }
    const nestedCalls: Array<{
      toolId: string;
      toolCallId?: string;
      status: string;
      durationMs: number;
      error?: string;
    }> = [];
    const result = await executeCode({
      code: program,
      ...(limits ? { limits } : {}),
      signal: input.abortSignal,
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      
      allowYield: true,
      
      canParallelTool: (toolId) => eligible(input.sessionId)
        .some(tool => tool.id === toolId && tool.mutability === "read"),
      callTool: async (toolId, args, signal) => {
        const trace: (typeof nestedCalls)[number] = {
          toolId,
          status: "running",
          durationMs: 0,
        };
        const started = Date.now();
        nestedCalls.push(trace);
        const sequence = nestedCalls.length;
        try {
          signal.throwIfAborted();
          const tools = eligible(input.sessionId);
          
          const resolution = tools.some((tool) => tool.id === toolId)
            ? null
            : resolveToolName(toolId, tools.map((tool) => tool.id));
          const resolvedId = resolution
            ? (resolution.match?.toolId ?? null)
            : toolId;
          if (!resolvedId) {
            trace.status = "denied";
            throw new Error(
              `Tool ${toolId} is not currently approved for composition: a` +
                ` program composes only the sandbox-composable tools. Shell,` +
                ` process, browser and workflow tools keep their own host` +
                ` approval lifecycle and are called directly, never inside a` +
                ` program.` +
                (resolution?.suggestions.length
                  ? ` Closest eligible tools: ${resolution.suggestions.join(", ")}.`
                  : "") +
                ` Use ${native ? "agent.discover" : "code.tools"} or direct tools.`,
            );
          }
          validateContract?.(input.sessionId, resolvedId);
          const executed = await withoutSandboxApproval(() =>
            registry.execute(input.sessionId, resolvedId, args, {
              runId: input.runId,
              stepId: input.stepId,
              modelToolCallId: nestedModelCallId(
                input.toolCallId,
                sequence,
              ),
              codeModeParentId: input.toolCallId,
              abortSignal: signal,
            }),
          );
          trace.toolCallId = executed.record.id;
          trace.status = executed.record.status;
          if (
            !["completed", "compacted"].includes(executed.record.status) ||
            !executed.toolResult
          )
            throw new Error(
              executed.record.error ??
                "Tool requires direct invocation/approval.",
            );
          const value = executed.toolResult.result;
          if (
            value &&
            typeof value === "object" &&
            "ok" in value &&
            value.ok === false
          )
            throw new Error(
              "MCP tool reported an error. Narrow the request or use the direct tool.",
            );
          return value;
        } catch (error) {
          if (trace.status === "running" || trace.status === "completed")
            trace.status = signal.aborted ? "cancelled" : "failed";
          trace.error = (
            error instanceof Error ? error.message : String(error)
          ).slice(0, 500);
          throw error;
        } finally {
          trace.durationMs = Date.now() - started;
        }
      },
    });
    
    const trace = nestedCalls.map((call) =>
      call.status === "running"
        ? { ...call, status: "cancelled" }
        : { ...call },
    );
    const status =
      result.status === "failed" &&
      trace.some((call) => call.status === "denied")
        ? "denied"
        : result.status;
    return response(
      {
        ...result,
        status,
        executionId: input.toolCallId,
        nestedCalls: trace,
        ...(status === "completed"
          ? {}
          : status === "yielded"
            ? {
                nextAction: `The program is still running as cell ${result.cellId}. Call code.wait({cellId:"${result.cellId}"}) to continue it; nothing is replayed.`,
              }
            : {
                nextAction:
                  "Use direct tools for approval or narrow/fix the code. Nothing is automatically replayed.",
              }),
      },
      `${native ? "Native composition" : "Code Mode"} ${status}; ${trace.length} nested calls; ${result.durationMs}ms${result.cellId ? `; cell ${result.cellId}` : ""}${result.error ? `: ${result.error}` : ""}`,
    );
  };
}
