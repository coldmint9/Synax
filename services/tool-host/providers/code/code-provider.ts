













import * as z from "zod/v4";
import { executeCode } from "../../../local-node/modules/agent-runtime/code-mode/executor.js";
import { CodeWorkerPool } from "../../../local-node/modules/agent-runtime/code-mode/worker-pool.js";
import { CodeCellRegistry } from "../../../local-node/modules/agent-runtime/code-mode/cells.js";
import {
  CODE_LIMITS,
  type CodeLimits,
  type CodeResult,
  type ExecuteCodeInput,
} from "../../../local-node/modules/agent-runtime/code-mode/contracts.js";
import {
  ToolHostError,
  type ToolCall,
  type ToolEvent,
  type ToolManifestEntry,
  type ToolProvider,
  type ToolProviderContext,
  type ToolProviderOutput,
  type ToolSessionScope,
} from "../../protocol.js";
import {
  abortError,
  errorMessage,
  failure,
  jsonSchemaOf,
  parseInput,
  success,
} from "../shared/provider-utils.js";

const MAX_CODE_BYTES = CODE_LIMITS.maxCodeBytes;

export interface CodePoolOptions {
  maxWorkers?: number;
  maxWaiting?: number;
  maxIdle?: number;
  idleTimeoutMs?: number;
  maxUses?: number;
  maxWasmBytes?: number;
}

export type CodeExecutor = (
  input: ExecuteCodeInput,
  pool: CodeWorkerPool,
  registry: CodeCellRegistry,
) => Promise<CodeResult>;

export type CodeToolCaller = (
  toolId: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<unknown>;

export interface CodeProviderOptions {
  poolOptions?: CodePoolOptions;
  
  limits?: Partial<CodeLimits>;
  
  executeCode?: CodeExecutor;
  
  createPool?: (sessionId: string) => CodeWorkerPool;
  
  createCells?: (sessionId: string) => CodeCellRegistry;
  
  callTool?: CodeToolCaller;
}

interface CodeSession {
  scope: ToolSessionScope;
  pool: CodeWorkerPool;
  cells: CodeCellRegistry;
}

const runSchema = z
  .object({
    code: z
      .string()
      .min(1)
      .max(MAX_CODE_BYTES)
      .describe(
        "Async function body. Use `return` for the result. No Node, filesystem, network, imports or shell.",
      ),
  })
  .strict();

const ENTRY: ToolManifestEntry = {
  name: "code.run",
  description: `Run an isolated JavaScript async function body in this session's V8 worker. A fresh QuickJS runtime is created per run; no Node, filesystem, network, imports or shell. Up to ${Math.round(CODE_LIMITS.timeoutMs / 1000)} seconds. Cancelling the call stops the program and reports a cancellation error. Nested tool composition is not available in this phase; call tools directly.`,
  inputSchema: jsonSchemaOf(runSchema),
  route: "rpc",
  category: "read",
  mutability: "read",
};

const ENTRIES: readonly ToolManifestEntry[] = [ENTRY];


export const CODE_PROVIDER_TOOL_NAMES: readonly string[] = ENTRIES.map(
  (entry) => entry.name,
);

function codeUnavailable(): Promise<never> {
  return Promise.reject(
    new Error(
      "Code Mode tool composition is not available in this phase; call tools directly.",
    ),
  );
}

function resultPayload(result: CodeResult): Record<string, unknown> {
  return {
    status: result.status,
    ...(result.value !== undefined ? { value: result.value } : {}),
    ...(result.error !== undefined ? { error: result.error } : {}),
    stdout: result.stdout,
    truncated: result.truncated,
    queueWaitMs: result.queueWaitMs,
    durationMs: result.durationMs,
    ...(result.cellId !== undefined ? { cellId: result.cellId } : {}),
    ...(result.elapsedMs !== undefined ? { elapsedMs: result.elapsedMs } : {}),
  };
}

export class CodeProvider implements ToolProvider {
  readonly name = "code";
  private readonly poolOptions: CodePoolOptions;
  private readonly limits: Partial<CodeLimits>;
  private readonly runCode: CodeExecutor;
  private readonly createPool: (sessionId: string) => CodeWorkerPool;
  private readonly createCells: (sessionId: string) => CodeCellRegistry;
  private readonly callTool: CodeToolCaller;
  private readonly sessions = new Map<string, CodeSession>();
  private readonly released = new Set<string>();

  constructor(options: CodeProviderOptions = {}) {
    this.poolOptions = { ...options.poolOptions };
    this.limits = { ...options.limits };
    this.runCode = options.executeCode ?? executeCode;
    this.createPool =
      options.createPool ??
      (() => new CodeWorkerPool(this.poolOptions));
    this.createCells =
      options.createCells ?? (() => new CodeCellRegistry());
    this.callTool =
      options.callTool ??
      (() => codeUnavailable());
  }

  tools(): readonly ToolManifestEntry[] {
    return ENTRIES;
  }

  async openSession(scope: ToolSessionScope): Promise<void> {
    this.released.delete(scope.sessionId);
    const previous = this.sessions.get(scope.sessionId);
    if (previous) {
      previous.cells.disposeSession(scope.sessionId);
      await previous.pool.close();
    }
    this.sessions.set(scope.sessionId, {
      scope,
      pool: this.createPool(scope.sessionId),
      cells: this.createCells(scope.sessionId),
    });
  }

  async closeSession(sessionId: string): Promise<void> {
    this.released.add(sessionId);
    const record = this.sessions.get(sessionId);
    if (!record) return;
    this.sessions.delete(sessionId);
    
    record.cells.disposeSession(sessionId);
    await record.pool.close();
  }

  async *execute(
    call: ToolCall,
    context: ToolProviderContext,
  ): AsyncGenerator<ToolEvent> {
    const output = await this.run(call, context);
    yield {
      type: "result",
      result: output.result,
      isError: output.isError === true,
    };
  }

  private async run(
    call: ToolCall,
    context: ToolProviderContext,
  ): Promise<ToolProviderOutput> {
    if (context.signal.aborted) throw abortError(context);
    const record = this.sessions.get(call.sessionId);
    if (!record) {
      if (this.released.has(call.sessionId)) {
        throw new ToolHostError(
          410,
          "SESSION_RELEASED",
          `Code Mode session was released: ${call.sessionId}`,
        );
      }
      throw new ToolHostError(
        500,
        "INTERNAL_ERROR",
        `Code Mode session is not open: ${call.sessionId}`,
      );
    }

    const parsed = parseInput(runSchema, call.input);
    if (!parsed.ok) return parsed.output;

    context.emitProgress({ message: "starting Code Mode" });
    let result: CodeResult;
    try {
      result = await this.runCode(
        {
          code: parsed.value.code,
          signal: context.signal,
          sessionId: call.sessionId,
          toolCallId: call.callId,
          
          allowYield: false,
          limits: this.limits,
          callTool: this.callTool,
        },
        record.pool,
        record.cells,
      );
    } catch (error) {
      if (context.signal.aborted) throw abortError(context);
      return failure(`Code Mode failed: ${errorMessage(error)}`, {
        status: "failed",
      });
    }
    if (context.signal.aborted) throw abortError(context);

    switch (result.status) {
      case "completed":
        return success(resultPayload(result));
      case "cancelled":
        throw new ToolHostError(
          499,
          "REQUEST_ABORTED",
          result.error ?? "Code Mode execution was cancelled.",
        );
      case "failed":
      case "timed_out":
      case "denied":
      case "unavailable":
        return failure(
          result.error ?? `Code Mode finished with status ${result.status}.`,
          resultPayload(result),
        );
      case "yielded":
        return failure(
          "Code Mode yield is not enabled in this provider; the program was not retained.",
          resultPayload(result),
        );
    }
  }
}

export function createCodeProvider(
  options: CodeProviderOptions = {},
): CodeProvider {
  return new CodeProvider(options);
}
