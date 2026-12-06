











import { isAbsolute } from "node:path";
import type {
  RegisteredTool,
  ToolExecutionInput,
  ToolExecutionResult,
} from "../../../local-node/modules/agent-runtime/contracts.js";
import { DATA_ROOT } from "../../../local-node/infrastructure/runtime/env.js";
import {
  isInsideProcessScratch,
  sessionProcessScratchDir,
} from "../../../local-node/modules/agent-runtime/process-scratch.js";
import { AgentPermissionError } from "../../../local-node/modules/agent-runtime/runtime-errors.js";
import {
  SandboxViolationError,
  sandboxPolicy,
} from "../../../local-node/modules/agent-runtime/sandbox/index.js";
import {
  editFailureSummary,
  FileEditError,
} from "../../../local-node/modules/agent-runtime/tools/edit-diagnostics.js";
import { withCommandSignal } from "../../../local-node/modules/agent-runtime/tools/exec-async.js";
import { omitActionTitle } from "../../../local-node/infrastructure/llm-runtime/tool-action-title.js";
import { formatToolInputError } from "../../../local-node/modules/agent-runtime/validation/tool-input-error.js";
import {
  ToolHostError,
  type ToolCall,
  type ToolEvent,
  type ToolProviderContext,
} from "../../protocol.js";

export type ToolFailureOutcome = "failed" | "denied";










const COMMAND_TOOLS: ReadonlySet<string> = new Set([
  "bash",
  "run",
  "python.run",
]);


export function refusesReadOnly(tool: {
  id: string;
  mutability: string;
}): boolean {
  return tool.mutability === "write" || COMMAND_TOOLS.has(tool.id);
}


export function toolFailure(
  outcome: ToolFailureOutcome,
  message: string,
  result: unknown,
): ToolExecutionResult {
  return { outcome, result, displaySummary: message, artifacts: [] };
}


export function toolResultEvent(execution: ToolExecutionResult): ToolEvent {
  const { deliveryEffect, ...result } = execution;
  return {
    type: "result",
    result,
    ...(deliveryEffect && { deliveryEffect }),
    isError: result.outcome === "failed" || result.outcome === "denied",
  };
}

function abortReason(signal: AbortSignal): unknown {
  return (
    signal.reason ??
    new ToolHostError(499, "REQUEST_ABORTED", "tool call was aborted")
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface RunWorkspaceToolOptions {
  




  unsupported?(args: unknown): string | undefined;
}







export async function* runWorkspaceTool(
  tool: RegisteredTool,
  call: ToolCall,
  context: ToolProviderContext,
  options: RunWorkspaceToolOptions = {},
): AsyncIterable<ToolEvent> {
  if (context.signal.aborted) throw abortReason(context.signal);

  if (context.readOnly && refusesReadOnly(tool)) {
    const message = COMMAND_TOOLS.has(tool.id)
      ? `Tool ${tool.id} runs arbitrary commands and is not available in a read-only session.`
      : `Tool ${tool.id} cannot run in a read-only session.`;
    yield toolResultEvent(
      toolFailure("denied", message, {
        error: message,
        code: "READ_ONLY_SESSION",
      }),
    );
    return;
  }

  let args: unknown;
  try {
    const input = omitActionTitle(call.input ?? {});
    args = tool.inputSchema
      ? tool.inputSchema.parse(input)
      : input;
  } catch (error) {
    
    const message =
      formatToolInputError(tool.id, call.input, error) ?? errorMessage(error);
    yield toolResultEvent(toolFailure("failed", message, { error: message }));
    return;
  }

  const unsupported = options.unsupported?.(args);
  if (unsupported !== undefined) {
    yield toolResultEvent(toolFailure("failed", unsupported, { error: unsupported }));
    return;
  }

  
  try {
    sandboxPolicy.validateToolArgs(
      tool.id,
      args,
      context.workspaceRoot,
      context.sessionId,
    );
  } catch (error) {
    if (error instanceof SandboxViolationError) {
      const message = error.message;
      yield toolResultEvent(
        toolFailure("denied", message, {
          error: message,
          violation: error.violation,
        }),
      );
      return;
    }
    throw error;
  }

  const input: ToolExecutionInput = {
    sessionId: context.sessionId,
    runId: context.runId,
    stepId: null,
    toolCallId: context.callId,
    toolId: tool.id,
    category: tool.category,
    mutability: tool.mutability,
    args,
    abortSignal: context.signal,
    onProgress(progress) {
      context.emitProgress({ data: progress });
    },
  };

  let execution: ToolExecutionResult;
  try {
    
    execution = await withCommandSignal(input.abortSignal, () =>
      tool.execute(input),
    );
  } catch (error) {
    if (context.signal.aborted) throw abortReason(context.signal);
    if (error instanceof FileEditError) {
      yield toolResultEvent({
        outcome: "failed",
        result: error.diagnostic,
        displaySummary: editFailureSummary(error.diagnostic),
        artifacts: [],
      });
      return;
    }
    const message = errorMessage(error);
    if (error instanceof SandboxViolationError) {
      yield toolResultEvent(
        toolFailure("denied", message, {
          error: message,
          violation: error.violation,
        }),
      );
      return;
    }
    
    yield toolResultEvent(
      toolFailure(
        error instanceof AgentPermissionError ? "denied" : "failed",
        message,
        { error: message },
      ),
    );
    return;
  }

  if (context.signal.aborted) throw abortReason(context.signal);
  if (tool.mutability === "write" && !execution.outcome && !execution.deliveryEffect) {
    const output = execution.result;
    if (output && typeof output === "object" && "path" in output && typeof output.path === "string" &&
        !("changed" in output && output.changed === false) &&
        !(isAbsolute(output.path) && isInsideProcessScratch(output.path, sessionProcessScratchDir(DATA_ROOT, call.sessionId)))) {
      execution = { ...execution, deliveryEffect: "changed" };
    }
  }
  yield toolResultEvent(execution);
}
