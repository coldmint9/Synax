
















import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createHash } from "node:crypto";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { McpServerConfig } from "../../../local-node/infrastructure/runtime/config/config-types.js";
import { APP_VERSION } from "../../../local-node/infrastructure/runtime/app-version.js";
import { createMcpTransport } from "../../../local-node/infrastructure/mcp/mcp-transport.js";
import {
  ToolHostError,
  type ToolCall,
  type ToolEvent,
  type ToolManifestEntry,
  type ToolMutability,
  type ToolProvider,
  type ToolProviderContext,
  type ToolProviderOutput,
  type ToolSessionScope,
} from "../../protocol.js";
import {
  abortError,
  errorMessage,
  failure,
  isRecord,
  withTimeout,
} from "../shared/provider-utils.js";
import { omitActionTitle } from "../../../local-node/infrastructure/llm-runtime/tool-action-title.js";
import { isMcpServerToolName } from "./mcp-names.js";

const CONNECT_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 60_000;
const CLOSE_TIMEOUT_MS = 2_000;
const DEFAULT_MAX_RESULT_CHARS = 200_000;


export interface McpToolDefinition {
  name: string;
  title?: string;
  description?: string;
  
  readOnlyHint?: boolean;
  
  mutability?: "read" | "write";
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}


export interface McpServerBinding {
  config: McpServerConfig;
  



  tools?: readonly McpToolDefinition[];
}


export interface McpClientLike {
  connect(
    transport: Transport,
    options?: { timeout?: number; signal?: AbortSignal },
  ): Promise<void>;
  listTools(
    params?: Record<string, unknown>,
    options?: { timeout?: number; signal?: AbortSignal },
  ): Promise<{ tools?: unknown[] }>;
  callTool(
    params: { name: string; arguments: Record<string, unknown> },
    resultSchema?: unknown,
    options?: {
      timeout?: number;
      signal?: AbortSignal;
      onprogress?: (progress: unknown) => void;
    },
  ): Promise<unknown>;
  close(): Promise<void>;
}

export interface McpProviderOptions {
  
  servers?: readonly McpServerBinding[];
  
  loadServers?: () => readonly McpServerConfig[];
  
  trustedReadOnlyTool?: (config: McpServerConfig, name: string) => boolean;
  



  serversForSession?: (
    scope: ToolSessionScope,
  ) => readonly string[] | Promise<readonly string[]>;
  
  createClient?: (binding: McpServerBinding) => McpClientLike;
  
  createTransport?: (
    binding: McpServerBinding,
    workspaceRoot: string,
    sessionId: string,
  ) => Transport;
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
  
  maxResultChars?: number;
  



  failOnConnectionError?: boolean;
}

export interface McpSessionDiagnostics {
  servers: Record<string, string>;
  tools: Record<string, string>;
}

interface McpToolTarget {
  serverId: string;
  toolName: string;
  entry: ToolManifestEntry;
}

interface McpConnection {
  binding: McpServerBinding;
  client: McpClientLike;
  transport: Transport;
  tools: McpToolDefinition[];
}

interface McpSessionState {
  scope: ToolSessionScope;
  selectedServers: Set<string>;
  connections: Map<string, McpConnection>;
  tools: Map<string, McpToolTarget>;
  serverErrors: Map<string, string>;
  toolErrors: Map<string, string>;
  connecting: Map<string, Promise<McpConnection | undefined>>;
  closed: boolean;
}

type ArgumentsResult =
  | { ok: true; arguments: Record<string, unknown> }
  | { ok: false; output: ToolProviderOutput };






function sanitizeToolName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._:-]/g, "_").slice(0, 96);
}

function toolMutability(
  binding: McpServerBinding,
  name: string,
  trustedReadOnlyTool?: McpProviderOptions["trustedReadOnlyTool"],
): ToolMutability {
  if (trustedReadOnlyTool) return trustedReadOnlyTool(binding.config, name) ? "read" : "write";
  return binding.tools?.find((tool) => tool.name === name)?.mutability ?? "write";
}

function manifestEntryFor(
  binding: McpServerBinding,
  tool: McpToolDefinition,
  trustedReadOnlyTool?: McpProviderOptions["trustedReadOnlyTool"],
): ToolManifestEntry {
  const serverId = binding.config.id;
  return {
    name: `mcp.${serverId}.${sanitizeToolName(tool.name)}`,
    description:
      tool.description ??
      `Call MCP tool ${tool.name} on server ${binding.config.name || serverId}.`,
    inputSchema: isRecord(tool.inputSchema)
      ? { ...tool.inputSchema }
      : { type: "object", additionalProperties: true },
    route: "rpc",
    category: "mcp",
    mutability: toolMutability(binding, tool.name, trustedReadOnlyTool),
  };
}

function targetFor(
  binding: McpServerBinding,
  tool: McpToolDefinition,
  trustedReadOnlyTool?: McpProviderOptions["trustedReadOnlyTool"],
): McpToolTarget {
  return {
    serverId: binding.config.id,
    toolName: tool.name,
    entry: manifestEntryFor(binding, tool, trustedReadOnlyTool),
  };
}


function sameScope(a: ToolSessionScope, b: ToolSessionScope): boolean {
  return (
    a.workspaceRoot === b.workspaceRoot &&
    a.readOnly === b.readOnly &&
    JSON.stringify(a.limits) === JSON.stringify(b.limits)
  );
}

function normalizeTools(items: unknown): McpToolDefinition[] {  if (!Array.isArray(items)) return [];
  const tools: McpToolDefinition[] = [];
  for (const item of items) {
    if (!isRecord(item) || typeof item.name !== "string" || !item.name) {
      continue;
    }
    const annotations = isRecord(item.annotations) ? item.annotations : undefined;
    tools.push({
      name: item.name,
      ...(typeof item.title === "string" ? { title: item.title } : {}),
      ...(typeof item.description === "string"
        ? { description: item.description }
        : {}),
      ...(annotations?.readOnlyHint === true ? { readOnlyHint: true } : {}),
      ...(isRecord(item.inputSchema)
        ? { inputSchema: item.inputSchema }
        : {}),
      ...(isRecord(item.outputSchema)
        ? { outputSchema: item.outputSchema }
        : {}),
    });
  }
  return tools;
}

function normalizeArguments(input: unknown): ArgumentsResult {
  if (input === undefined || input === null) {
    return { ok: true, arguments: {} };
  }
  if (!isRecord(input)) {
    return {
      ok: false,
      output: failure("MCP tool arguments must be a JSON object."),
    };
  }
  return { ok: true, arguments: omitActionTitle(input) as Record<string, unknown> };
}


function mcpContentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (content === undefined || content === null) return "";
  if (!Array.isArray(content)) {
    try {
      return JSON.stringify(content);
    } catch {
      return String(content);
    }
  }
  const parts: string[] = [];
  for (const item of content) {
    if (!isRecord(item)) continue;
    if (item.type === "text" && typeof item.text === "string") {
      parts.push(item.text);
      continue;
    }
    if (item.type === "resource" && isRecord(item.resource)) {
      const resource = item.resource;
      if (typeof resource.text === "string") parts.push(resource.text);
      else {
        try {
          parts.push(JSON.stringify(resource));
        } catch {
        }
      }
      continue;
    }
    if (
      (item.type === "image" || item.type === "audio") &&
      typeof item.data === "string"
    ) {
      const bytes = Buffer.byteLength(item.data, "base64");
      parts.push(
        `[${item.type}${typeof item.mimeType === "string" ? ` ${item.mimeType}` : ""} ${bytes} bytes]`,
      );
      continue;
    }
    try {
      parts.push(JSON.stringify(item));
    } catch {
    }
  }
  return parts.join("\n");
}

async function closeConnectionParts(
  client: McpClientLike | undefined,
  transport: Transport | undefined,
): Promise<void> {
  const close = async (): Promise<void> => {
    await client?.close().catch(() => undefined);
    await transport?.close().catch(() => undefined);
  };
  await withTimeout(close(), CLOSE_TIMEOUT_MS, "Closing MCP connection").catch(
    () => undefined,
  );
}

function defaultCreateClient(): McpClientLike {
  return new Client(
    { name: "synax-tool-host", title: "Synax tool host", version: APP_VERSION },
    { capabilities: {} },
  ) as unknown as McpClientLike;
}

export class McpProvider implements ToolProvider {
  readonly name = "mcp";
  private readonly options: Required<
    Pick<
      McpProviderOptions,
      | "connectTimeoutMs"
      | "callTimeoutMs"
      | "maxResultChars"
      | "failOnConnectionError"
    >
  > & {
    serversForSession?: McpProviderOptions["serversForSession"];
    loadServers?: McpProviderOptions["loadServers"];
    trustedReadOnlyTool?: McpProviderOptions["trustedReadOnlyTool"];
    createClient: (binding: McpServerBinding) => McpClientLike;
    createTransport: (
      binding: McpServerBinding,
      workspaceRoot: string,
      sessionId: string,
    ) => Transport;
  };
  private readonly bindings = new Map<string, McpServerBinding>();
  private readonly staticTargets = new Map<string, McpToolTarget>();
  private readonly entries: ToolManifestEntry[] = [];
  private readonly sessions = new Map<string, McpSessionState>();
  private readonly released = new Set<string>();
  private readonly stderr = new Map<string, string>();

  constructor(options: McpProviderOptions = {}) {
    this.options = {
      connectTimeoutMs: options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS,
      callTimeoutMs: options.callTimeoutMs ?? CALL_TIMEOUT_MS,
      maxResultChars: options.maxResultChars ?? DEFAULT_MAX_RESULT_CHARS,
      failOnConnectionError: options.failOnConnectionError === true,
      ...(options.serversForSession
        ? { serversForSession: options.serversForSession }
        : {}),
      ...(options.loadServers ? { loadServers: options.loadServers } : {}),
      trustedReadOnlyTool: options.trustedReadOnlyTool,
      createClient: options.createClient ?? (() => defaultCreateClient()),
      createTransport:
        options.createTransport ??
        ((binding, workspaceRoot, sessionId) =>
          createMcpTransport(binding.config, workspaceRoot, sessionId)),
    };
    for (const binding of options.servers ?? []) {
      const serverId = binding.config.id;
      if (this.bindings.has(serverId)) {
        throw new Error(`duplicate MCP server id: ${serverId}`);
      }
      this.bindings.set(serverId, binding);
      for (const tool of binding.tools ?? []) {
        const target = targetFor(binding, tool, this.options.trustedReadOnlyTool);
        if (this.staticTargets.has(target.entry.name)) {
          throw new Error(`duplicate MCP tool name: ${target.entry.name}`);
        }
        this.staticTargets.set(target.entry.name, target);
        this.entries.push(target.entry);
      }
    }
  }

  




  tools(): readonly ToolManifestEntry[] {
    return this.entries;
  }

  
  canServe(name: string): boolean {
    return isMcpServerToolName(name);
  }

  





  sessionTools(sessionId: string): readonly ToolManifestEntry[] {
    const state = this.sessions.get(sessionId);
    if (!state) return [];
    return [...state.tools.values()].map((target) => ({ ...target.entry }));
  }

  
  manifestForSession(sessionId: string): readonly ToolManifestEntry[] {
    const state = this.sessions.get(sessionId);
    if (!state) {
      throw new ToolHostError(
        404,
        "SESSION_NOT_FOUND",
        `MCP session is not open: ${sessionId}`,
      );
    }
    return [...state.tools.values()].map((target) => ({ ...target.entry }));
  }

  sessionDiagnostics(sessionId: string): McpSessionDiagnostics {
    const state = this.sessions.get(sessionId);
    if (!state) {
      return { servers: {}, tools: {} };
    }
    return {
      servers: Object.fromEntries(state.serverErrors),
      tools: Object.fromEntries(state.toolErrors),
    };
  }

  async openSession(
    scope: ToolSessionScope,
    admittedTools?: readonly string[],
  ): Promise<void> {
    this.released.delete(scope.sessionId);
    const previous = this.sessions.get(scope.sessionId);
    if (previous && sameScope(previous.scope, scope)) {
      await this.reconcile(previous, admittedTools);
      return;
    }
    if (previous) await this.closeState(previous);

    const selected = await this.resolveServerIds(scope, admittedTools);
    const state: McpSessionState = {
      scope,
      selectedServers: new Set(selected),
      connections: new Map(),
      tools: new Map(),
      serverErrors: new Map(),
      toolErrors: new Map(),
      connecting: new Map(),
      closed: false,
    };
    this.sessions.set(scope.sessionId, state);

    
    for (const serverId of selected) {
      const binding = this.bindingFor(serverId);
      if (!binding) {
        state.serverErrors.set(
          serverId,
          `MCP server ${serverId} is not configured`,
        );
        continue;
      }
      if (binding.config.enabled === false) {
        state.serverErrors.set(serverId, `MCP server ${serverId} is disabled`);
        continue;
      }
      for (const tool of binding.tools ?? []) {
        this.addTarget(state, binding, tool);
      }
    }

    await Promise.all(selected.map((id) => this.ensureConnection(state, id)));

    if (this.options.failOnConnectionError && state.serverErrors.size > 0) {
      const details = [...state.serverErrors.entries()]
        .map(([serverId, error]) => `${serverId}: ${error}`)
        .join("; ");
      this.sessions.delete(scope.sessionId);
      await this.closeState(state);
      throw new Error(`MCP server setup failed: ${details}`);
    }
  }

  async reconcileSession(
    scope: ToolSessionScope,
    admittedTools?: readonly string[],
  ): Promise<void> {
    const state = this.sessions.get(scope.sessionId);
    if (!state || state.closed) {
      await this.openSession(scope, admittedTools);
      return;
    }
    if (!sameScope(state.scope, scope)) {
      await this.openSession(scope, admittedTools);
      return;
    }
    await this.reconcile(state, admittedTools);
  }

  




  private async reconcile(
    state: McpSessionState,
    admittedTools?: readonly string[],
  ): Promise<void> {
    const selected = await this.resolveServerIds(state.scope, admittedTools);
    const next = new Set(selected);
    for (const [serverId, connection] of state.connections) {
      const binding = this.bindingFor(serverId);
      const changed =
        !binding ||
        JSON.stringify(binding.config) !== JSON.stringify(connection.binding.config);
      if (next.has(serverId) && !changed) continue;
      state.connections.delete(serverId);
      state.serverErrors.delete(serverId);
      await closeConnectionParts(connection.client, connection.transport);
    }
    state.selectedServers = next;
    for (const [name, target] of [...state.tools]) {
      if (!next.has(target.serverId)) state.tools.delete(name);
    }
    for (const serverId of next) {
      const binding = this.bindingFor(serverId);
      if (!binding) {
        state.serverErrors.set(serverId, `MCP server ${serverId} is not configured`);
        continue;
      }
      for (const tool of binding.tools ?? []) this.addTarget(state, binding, tool);
    }
    await Promise.all(
      [...next].map((id) =>
        state.connections.has(id) ? Promise.resolve(undefined) : this.ensureConnection(state, id),
      ),
    );
  }

  async closeSession(sessionId: string): Promise<void> {
    this.released.add(sessionId);
    while (this.released.size > 256) {
      const oldest = this.released.values().next().value;
      if (oldest === undefined) break;
      this.released.delete(oldest);
    }
    const state = this.sessions.get(sessionId);
    if (!state) return;
    this.sessions.delete(sessionId);
    await this.closeState(state);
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
    const state = this.sessions.get(call.sessionId);
    if (!state || state.closed) {
      if (this.released.has(call.sessionId)) {
        throw new ToolHostError(
          410,
          "SESSION_RELEASED",
          `MCP session was released: ${call.sessionId}`,
        );
      }
      throw new ToolHostError(
        500,
        "INTERNAL_ERROR",
        `MCP session is not open: ${call.sessionId}`,
      );
    }

    const target = state.tools.get(call.tool);
    if (!target) {
      return failure(
        `MCP tool is not available in this session: ${call.tool}`,
      );
    }
    const binding = this.bindingFor(target.serverId);
    if (!binding || binding.config.enabled === false) {
      return failure(`MCP server ${target.serverId} is unavailable or disabled.`);
    }
    
    const readOnly = context.readOnly || state.scope.readOnly;
    const mutability = toolMutability(binding, target.toolName, this.options.trustedReadOnlyTool);
    if (readOnly && mutability !== "read") {
      return failure(
        `Read-only session cannot run ${call.tool} (mutability ${mutability}).`,
        { tool: call.tool, mutability },
      );
    }
    const args = normalizeArguments(call.input);
    if (!args.ok) return args.output;

    const connection = await this.ensureConnection(state, target.serverId);
    if (context.signal.aborted) throw abortError(context);
    if (!connection) {
      return failure(
        `MCP server ${target.serverId} is unavailable: ${state.serverErrors.get(target.serverId) ?? "unknown error"}`,
        { server: target.serverId },
      );
    }
    const activeMutability = toolMutability(connection.binding, target.toolName, this.options.trustedReadOnlyTool);
    if (readOnly && activeMutability !== "read") {
      return failure(`Read-only session cannot run ${call.tool} after its MCP configuration changed.`);
    }

    context.emitProgress({
      message: `calling ${target.serverId}/${target.toolName}`,
    });
    const callTimeoutMs =
      connection.binding.config.callTimeoutMs ?? this.options.callTimeoutMs;
    let raw: unknown;
    try {
      const pending = connection.client.callTool(
        { name: target.toolName, arguments: args.arguments },
        undefined,
        {
          timeout: callTimeoutMs,
          signal: context.signal,
          onprogress: (progress) =>
            context.emitProgress({
              message: "MCP progress",
              data: progress,
            }),
        },
      );
      raw = await withTimeout(
        pending,
        callTimeoutMs,
        `MCP tool ${target.toolName}`,
      );
    } catch (error) {
      if (context.signal.aborted) throw abortError(context);
      
      state.connections.delete(target.serverId);
      await closeConnectionParts(connection.client, connection.transport);
      const detail = this.stderr.get(target.serverId)?.trim();
      const outcome =
        activeMutability === "read"
          ? ""
          : " The tool may have executed; re-read the target before retrying.";
      return failure(
        `MCP tool ${target.toolName} on ${target.serverId} failed: ${errorMessage(error)}${outcome}${detail ? `\nMCP stderr:\n${detail}` : ""}`,
        { server: target.serverId, tool: target.toolName },
      );
    }
    if (context.signal.aborted) throw abortError(context);
    return this.mapResult(raw, target, context);
  }

  private mapResult(
    raw: unknown,
    target: McpToolTarget,
    context: ToolProviderContext,
  ): ToolProviderOutput {
    const record = isRecord(raw) ? raw : { content: raw };
    const text = mcpContentToText(record.content);
    const limit = this.options.maxResultChars;
    const truncated = text.length > limit;
    const bounded = truncated
      ? `${text.slice(0, limit)}… [truncated at ${limit} chars]`
      : text;
    if (truncated) {
      context.emitProgress({
        message: "MCP result truncated",
        data: { limit, chars: text.length },
      });
    }
    const isError = record.isError === true;
    const result: Record<string, unknown> = {
      ok: !isError,
      text: bounded,
      ...(record.structuredContent !== undefined
        ? { structuredContent: record.structuredContent }
        : {}),
    };
    if (isError) {
      result.error = bounded || `MCP tool ${target.toolName} failed`;
    }
    return { result, isError };
  }

  private async resolveServerIds(
    scope: ToolSessionScope,
    admittedTools?: readonly string[],
  ): Promise<string[]> {
    if (this.options.serversForSession) {
      const requested = [...(await this.options.serversForSession(scope))];
      return [...new Set(requested.filter((id) => id.length > 0))];
    }
    const live = this.liveBindings().filter(
      (binding) => binding.config.enabled !== false,
    );
    if (!admittedTools?.length) return live.map((binding) => binding.config.id);
    const ids = live
      .filter((binding) => {
        const native = `mcp.${binding.config.id}.`;
        const model = `mcp_${binding.config.id.replace(/[^A-Za-z0-9_-]/g, "_")}_`;
        return admittedTools.some(
          (name) => name.startsWith(native) || name.startsWith(model),
        );
      })
      .map((binding) => binding.config.id);
    return [...new Set(ids)];
  }

  


  private liveBindings(): McpServerBinding[] {
    if (this.options.loadServers) {
      return this.options.loadServers().map((config) => {
        const initial = this.bindings.get(config.id);
        return initial && JSON.stringify(initial.config) === JSON.stringify(config) ? initial : { config };
      });
    }
    return [...this.bindings.values()];
  }

  private bindingFor(serverId: string): McpServerBinding | undefined {
    return this.liveBindings().find((binding) => binding.config.id === serverId);
  }

  private addTarget(
    state: McpSessionState,
    binding: McpServerBinding,
    tool: McpToolDefinition,
  ): void {
    let target = targetFor(binding, tool, this.options.trustedReadOnlyTool);
    if (!state.selectedServers.has(binding.config.id)) return;
    const existing = state.tools.get(target.entry.name);
    if (
      existing &&
      (existing.serverId !== target.serverId ||
        existing.toolName !== target.toolName)
    ) {
      
      
      const suffix = createHash("sha256")
        .update(`${target.serverId}\0${target.toolName}`)
        .digest("hex")
        .slice(0, 8);
      const name = `${target.entry.name.slice(0, 87)}_${suffix}`;
      target = { ...target, entry: { ...target.entry, name } };
      if (state.tools.has(name)) {
        state.toolErrors.set(
          name,
          `duplicate MCP tool name from ${target.serverId}/${target.toolName}`,
        );
        return;
      }
    }
    state.tools.set(target.entry.name, target);
  }

  private async ensureConnection(
    state: McpSessionState,
    serverId: string,
  ): Promise<McpConnection | undefined> {
    if (state.closed) return undefined;
    if (!state.selectedServers.has(serverId)) {
      return undefined;
    }
    const existing = state.connections.get(serverId);
    if (existing) {
      const fresh = this.bindingFor(serverId);
      if (!fresh || fresh.config.enabled === false) {
        state.connections.delete(serverId);
        await closeConnectionParts(existing.client, existing.transport);
        state.serverErrors.set(
          serverId,
          `MCP server ${serverId} is ${fresh ? "disabled" : "no longer configured"}`,
        );
        return undefined;
      }
      if (JSON.stringify(fresh.config) === JSON.stringify(existing.binding.config)) {
        return existing;
      }
      
      state.connections.delete(serverId);
      await closeConnectionParts(existing.client, existing.transport);
    }
    const pending = state.connecting.get(serverId);
    if (pending) return pending;
    const promise: Promise<McpConnection | undefined> = this.connectServer(
      state,
      serverId,
    ).finally(() => {
      if (state.connecting.get(serverId) === promise) {
        state.connecting.delete(serverId);
      }
    });
    state.connecting.set(serverId, promise);
    return promise;
  }

  private async connectServer(
    state: McpSessionState,
    serverId: string,
  ): Promise<McpConnection | undefined> {
    const binding = this.bindingFor(serverId);
    if (!binding) {
      state.serverErrors.set(
        serverId,
        `MCP server ${serverId} is not configured`,
      );
      return undefined;
    }
    if (binding.config.enabled === false) {
      state.serverErrors.set(serverId, `MCP server ${serverId} is disabled`);
      return undefined;
    }
    let transport: Transport | undefined;
    let client: McpClientLike | undefined;
    let stderr = this.stderr.get(serverId) ?? "";
    try {
      const startupTimeoutMs =
        binding.config.startupTimeoutMs ?? this.options.connectTimeoutMs;
      transport = this.options.createTransport(
        binding,
        state.scope.workspaceRoot,
        state.scope.sessionId,
      );
      const stream = (transport as { stderr?: NodeJS.ReadableStream | null }).stderr;
      if (stream) {
        if (typeof (stream as { on?: unknown }).on === "function") {
          stream.on("data", (chunk) => {
            stderr = `${stderr}${String(chunk)}`.slice(-8 * 1024);
            this.stderr.set(serverId, stderr);
          });
        }
        (stream as { resume?: () => void }).resume?.();
      }
      client = this.options.createClient(binding);
      await withTimeout(
        client.connect(transport, { timeout: startupTimeoutMs }),
        startupTimeoutMs,
        `MCP server ${serverId} connect`,
      );
      if (state.closed) {
        await closeConnectionParts(client, transport);
        return undefined;
      }
      const listed = await withTimeout(
        client.listTools({}, { timeout: startupTimeoutMs }),
        startupTimeoutMs,
        `MCP server ${serverId} tools/list`,
      );
      if (state.closed) {
        await closeConnectionParts(client, transport);
        return undefined;
      }
      const tools = normalizeTools(listed.tools);
      const connection: McpConnection = {
        binding,
        client,
        transport,
        tools,
      };
      state.connections.set(serverId, connection);
      state.serverErrors.delete(serverId);
      for (const tool of tools) this.addTarget(state, binding, tool);
      return connection;
    } catch (error) {
      const message = errorMessage(error);
      const detail = stderr.trim();
      state.serverErrors.set(
        serverId,
        detail ? `${message}\nMCP stderr:\n${detail}` : message,
      );
      await closeConnectionParts(client, transport);
      return undefined;
    }
  }

  private async closeState(state: McpSessionState): Promise<void> {
    state.closed = true;
    await Promise.allSettled([...state.connecting.values()]);
    const connections = [...state.connections.values()];
    state.connections.clear();
    state.tools.clear();
    await Promise.all(
      connections.map((connection) =>
        closeConnectionParts(connection.client, connection.transport),
      ),
    );
  }
}

export function createMcpProvider(options: McpProviderOptions = {}): McpProvider {
  return new McpProvider(options);
}


export const mcpProviderToolName = (serverId: string, toolName: string): string =>
  `mcp.${serverId}.${sanitizeToolName(toolName)}`;
