








import {
  ToolHostError,
  isToolHostErrorCode,
  type ToolCall,
  type ToolEvent,
  type ToolHostWireError,
  type ToolManifestEntry,
  type ToolMutability,
  type ToolProvider,
  type ToolProviderContext,
} from "../../protocol.js";
import { abortError, errorMessage, isRecord } from "../shared/provider-utils.js";

import { toModelToolName } from "../../../local-node/modules/agent-runtime/loop-ai-tools.js";
import {
  GATEWAY_STREAM_CONTENT_TYPE,
  GATEWAY_TOOL_EXECUTE_PATH,
  type GatewayHeartbeatEvent,
  type GatewayProgressEvent,
  type GatewayResultEvent,
  type GatewayToolExecuteRequest,
} from "./gateway-contracts.js";

export const DEFAULT_GATEWAY_TIMEOUT_MS = 120_000;

const DEFAULT_MAX_LINE_BYTES = 16 * 1024 * 1024;
const DEFAULT_PROGRESS_BUDGET_BYTES = 4 * 1024 * 1024;
const ERROR_BODY_LIMIT_CHARS = 8 * 1024;


export interface GatewayToolDefinition {
  
  name: string;
  
  modelName?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  mutability?: ToolMutability;
  category?: string;
}

export interface GatewayProviderOptions {
  
  baseUrl: string;
  token: string;
  tools: readonly GatewayToolDefinition[];
  
  timeoutMs?: number;
  maxLineBytes?: number;
  progressBudgetBytes?: number;
}


interface GatewayRoute {
  entry: ToolManifestEntry;
  gatewayName: string;
}

function manifestEntry(
  definition: GatewayToolDefinition,
  name: string,
): ToolManifestEntry {
  return {
    name,
    description:
      definition.description ?? `Run ${definition.name} through the local gateway.`,
    inputSchema: definition.inputSchema
      ? { ...definition.inputSchema }
      : { type: "object", additionalProperties: true },
    route: "rpc",
    category: definition.category ?? "session",
    mutability: definition.mutability ?? "write",
  };
}

function toolFailure(message: string): ToolEvent {
  return { type: "result", result: { error: message }, isError: true };
}

type GatewayTerminalEvent =
  | GatewayResultEvent
  | { type: "error"; error: ToolHostWireError };

type ParsedGatewayEvent =
  | GatewayProgressEvent
  | GatewayHeartbeatEvent
  | GatewayTerminalEvent;

function parseGatewayEvent(line: string): ParsedGatewayEvent {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (error) {
    throw new ToolHostError(
      502,
      "TOOL_FAILED",
      `Gateway sent an invalid NDJSON line: ${errorMessage(error)}`,
    );
  }
  if (!isRecord(value) || typeof value.type !== "string") {
    throw new ToolHostError(
      502,
      "TOOL_FAILED",
      "Gateway sent an NDJSON line without a string type.",
    );
  }
  if (value.type === "progress") {
    const progress = isRecord(value.progress) ? value.progress : {};
    return {
      type: "progress",
      progress: {
        ...(typeof progress.message === "string"
          ? { message: progress.message }
          : {}),
        ...(progress.data !== undefined ? { data: progress.data } : {}),
      },
    };
  }
  if (value.type === "heartbeat") {
    return { type: "heartbeat" };
  }
  if (value.type === "result") {
    const effect = value.deliveryEffect;
    return {
      type: "result",
      result: value.result,
      isError: value.isError === true,
      ...(effect === "changed" || effect === "checkPassed" || effect === "checkFailed"
        ? { deliveryEffect: effect } : {}),
    };
  }
  if (value.type === "error") {
    const error = isRecord(value.error) ? value.error : {};
    const code = typeof error.code === "string" ? error.code : "";
    return {
      type: "error",
      error: {
        code: isToolHostErrorCode(code) ? code : "TOOL_FAILED",
        message:
          typeof error.message === "string" && error.message
            ? error.message
            : "Gateway tool failed.",
        ...(error.details !== undefined ? { details: error.details } : {}),
      },
    };
  }
  throw new ToolHostError(
    502,
    "TOOL_FAILED",
    `Gateway sent an unknown stream event type: ${value.type}`,
  );
}

function lineCapError(maxLineBytes: number): ToolHostError {
  return new ToolHostError(
    502,
    "TOOL_FAILED",
    `Gateway stream line exceeded ${maxLineBytes} bytes.`,
  );
}





async function* ndjsonLines(
  body: ReadableStream<Uint8Array>,
  maxLineBytes: number,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered: Buffer = Buffer.alloc(0);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffered = Buffer.concat([buffered, value]);
      let newline = buffered.indexOf(0x0a);
      while (newline >= 0) {
        if (newline > maxLineBytes) throw lineCapError(maxLineBytes);
        const line = decoder.decode(buffered.subarray(0, newline)).trim();
        buffered = buffered.subarray(newline + 1);
        if (line) yield line;
        newline = buffered.indexOf(0x0a);
      }
      if (buffered.length > maxLineBytes) throw lineCapError(maxLineBytes);
    }
    if (buffered.length > maxLineBytes) throw lineCapError(maxLineBytes);
    const tail = decoder.decode(buffered).trim();
    if (tail) yield tail;
  } finally {
    try {
      await reader.cancel();
    } catch {
      
    }
    reader.releaseLock();
  }
}

async function readErrorDetail(response: Response): Promise<string | undefined> {
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (text.length < ERROR_BODY_LIMIT_CHARS) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    
  } finally {
    try {
      await reader.cancel();
    } catch {
      
    }
    reader.releaseLock();
  }
  const trimmed = text.trim().slice(0, ERROR_BODY_LIMIT_CHARS);
  if (!trimmed) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed)) {
      const error = isRecord(parsed.error) ? parsed.error : undefined;
      if (typeof error?.message === "string" && error.message.trim()) {
        return error.message.trim();
      }
      if (typeof parsed.error === "string" && parsed.error.trim()) {
        return parsed.error.trim();
      }
      if (typeof parsed.message === "string" && parsed.message.trim()) {
        return parsed.message.trim();
      }
      if (typeof parsed.code === "string" && parsed.code.trim()) {
        return parsed.code.trim();
      }
    }
  } catch {
    
  }
  return trimmed;
}

async function gatewayHttpError(response: Response): Promise<ToolHostError> {
  const detail = await readErrorDetail(response);
  const status = response.status;
  const message = `Gateway ${GATEWAY_TOOL_EXECUTE_PATH} returned HTTP ${status}${detail ? `: ${detail}` : ""}`;
  if (status === 401 || status === 403) {
    return new ToolHostError(401, "UNAUTHORIZED", message);
  }
  if (status === 404) {
    return new ToolHostError(404, "TOOL_NOT_FOUND", message);
  }
  if (status === 400 || status === 415 || status === 422) {
    return new ToolHostError(400, "INVALID_REQUEST", message);
  }
  return new ToolHostError(502, "TOOL_FAILED", message);
}

export class GatewayProvider implements ToolProvider {
  readonly name = "gateway";
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly entries = new Map<string, GatewayRoute>();
  private readonly timeoutMs: number;
  private readonly maxLineBytes: number;
  private readonly progressBudgetBytes: number;

  constructor(options: GatewayProviderOptions) {
    const baseUrl = options.baseUrl?.trim();
    if (!baseUrl) {
      throw new Error("gateway provider requires a base URL");
    }
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new Error(`gateway base URL is not a valid URL: ${baseUrl}`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`gateway base URL must use http or https: ${baseUrl}`);
    }
    const token = options.token?.trim();
    if (!token) {
      throw new Error("gateway provider requires a bearer token");
    }
    if (!Array.isArray(options.tools) || options.tools.length === 0) {
      throw new Error("gateway provider requires at least one configured tool");
    }
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.token = token;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_GATEWAY_TIMEOUT_MS;
    this.maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
    this.progressBudgetBytes =
      options.progressBudgetBytes ?? DEFAULT_PROGRESS_BUDGET_BYTES;
    for (const definition of options.tools) {
      const name = definition.name?.trim();
      if (!name) {
        throw new Error("gateway tool names must be non-empty strings");
      }
      
      const modelName = definition.modelName?.trim() || toModelToolName(name, true);
      this.admit(name, { ...definition, name }, name);
      if (modelName !== name) {
        this.admit(modelName, { ...definition, name }, name);
      }
    }
  }

  private admit(
    admittedName: string,
    definition: GatewayToolDefinition,
    gatewayName: string,
  ): void {
    if (this.entries.has(admittedName)) {
      throw new Error(`duplicate gateway tool name: ${admittedName}`);
    }
    this.entries.set(admittedName, {
      entry: manifestEntry(definition, admittedName),
      gatewayName,
    });
  }

  tools(): readonly ToolManifestEntry[] {
    return [...this.entries.values()].map(({ entry }) => ({ ...entry }));
  }

  async *execute(
    call: ToolCall,
    context: ToolProviderContext,
  ): AsyncGenerator<ToolEvent> {
    const resolved = this.entries.get(call.tool);
    if (!resolved) {
      yield toolFailure(`Gateway tool is not configured: ${call.tool}`);
      return;
    }
    if (context.readOnly && resolved.entry.mutability !== "read") {
      yield toolFailure(
        `Read-only session cannot run ${call.tool} (mutability ${resolved.entry.mutability}).`,
      );
      return;
    }
    if (context.signal.aborted) throw abortError(context);

    
    
    const idleTimeoutMs = context.idleTimeoutMs;
    const timeoutMs = Math.max(
      1,
      idleTimeoutMs ??
        Math.min(this.timeoutMs, context.deadlineMs || this.timeoutMs),
    );
    const controller = new AbortController();
    let timedOut = false;
    const timeoutError = new ToolHostError(
      504,
      "DEADLINE_EXCEEDED",
      idleTimeoutMs !== undefined
        ? `Gateway tool ${call.tool} made no progress for ${timeoutMs}ms.`
        : `Gateway tool ${call.tool} timed out after ${timeoutMs}ms.`,
    );
    const onAbort = (): void => controller.abort(context.signal.reason);
    context.signal.addEventListener("abort", onAbort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armTimeout = (): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort(timeoutError);
      }, timeoutMs);
    };
    armTimeout();

    try {
      const request: GatewayToolExecuteRequest = {
        sessionId: call.sessionId,
        toolName: resolved.gatewayName,
        input: call.input ?? null,
        runId: call.runId,
        callId: call.callId,
      };
      const response = await fetch(
        `${this.baseUrl}${GATEWAY_TOOL_EXECUTE_PATH}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.token}`,
            "content-type": "application/json",
            accept: GATEWAY_STREAM_CONTENT_TYPE,
          },
          body: JSON.stringify(request),
          
          redirect: "error",
          signal: controller.signal,
        },
      );
      if (!response.ok) throw await gatewayHttpError(response);
      if (!response.body) {
        throw new ToolHostError(
          502,
          "TOOL_FAILED",
          `Gateway returned no body for ${call.tool}.`,
        );
      }

      let progressBytes = 0;
      let terminal: GatewayTerminalEvent | undefined;
      for await (const line of ndjsonLines(response.body, this.maxLineBytes)) {
        const event = parseGatewayEvent(line);
        if (event.type === "progress") {
          if (idleTimeoutMs !== undefined) armTimeout();
          const size = Buffer.byteLength(JSON.stringify(event.progress), "utf8");
          if (progressBytes + size > this.progressBudgetBytes) continue;
          progressBytes += size;
          yield { type: "progress", progress: event.progress };
          continue;
        }
        if (event.type === "heartbeat") {
          
          if (idleTimeoutMs !== undefined) armTimeout();
          yield { type: "heartbeat" };
          continue;
        }
        terminal = event;
        break;
      }

      if (!terminal) {
        if (context.signal.aborted) throw abortError(context);
        if (timedOut) throw timeoutError;
        throw new ToolHostError(
          502,
          "TOOL_FAILED",
          `Gateway stream for ${call.tool} ended without a result or error event.`,
        );
      }
      if (terminal.type === "result") {
        yield {
          type: "result",
          result: terminal.result,
          isError: terminal.isError === true,
          ...(terminal.deliveryEffect && { deliveryEffect: terminal.deliveryEffect }),
        };
        return;
      }
      yield {
        type: "error",
        error: {
          code: terminal.error.code,
          message: terminal.error.message,
          ...(terminal.error.details !== undefined
            ? { details: terminal.error.details }
            : {}),
        },
      };
    } catch (error) {
      if (context.signal.aborted) throw abortError(context);
      if (timedOut) throw timeoutError;
      if (error instanceof ToolHostError) throw error;
      throw new ToolHostError(
        502,
        "TOOL_FAILED",
        `Gateway call for ${call.tool} failed: ${errorMessage(error)}`,
      );
    } finally {
      clearTimeout(timer);
      context.signal.removeEventListener("abort", onAbort);
      controller.abort();
    }
  }
}

export function createGatewayProvider(
  options: GatewayProviderOptions,
): GatewayProvider {
  return new GatewayProvider(options);
}
