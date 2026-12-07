import { BROWSER_MCP_ID } from "../../../mcp/browser/browser-manifest.js";
import {
  hasInlineMedia,
  importToolContent,
} from "../../modules/agent-runtime/media-tool-content.js";
import type { RuntimeContentPart } from "../../modules/agent-runtime/content-parts.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { createMcpTransport } from "./mcp-transport.js";
import {
  CUA_SERVER_ID,
  getRuntimeCuaConfig,
  getRuntimeCuaConnection,
} from "./runtime-cua-config.js";
import {
  COMPUTER_USE_CALL_TIMEOUT_MS,
  computerUseForwardingEnabled,
  forwardComputerUseCall,
  forwardComputerUseListTools,
} from "./computer-use-forwarder.js";
import { requestCuaConnection } from "./cua-connection-request.js";
import {
  COMPUTER_USE_TOOL_SURFACE_VERSION,
  clearComputerUseToolsSnapshot,
  isUnknownToolError,
  writeComputerUseToolsSnapshot,
  type ComputerUseToolDefinition,
} from "./computer-use-tools-snapshot.js";
import { effectiveMcpServers } from "./effective-mcp-servers.js";
import { captureMcpToolManifest, mcpManifestIdentity } from "./mcp-tool-manifest.js";

import { readWorkspaceProject, projectSourceLocation } from "../../modules/project-workspace.js";
import { workspaceLocationHostPath } from "../../modules/workspace-location.js";
import { resolveSessionWorkDir } from "../../modules/agent-runtime/tools/workspace.js";
import type { McpServerConfig } from "../runtime/config/config-types.js";
import { getGlobalConfigForRuntime } from "../runtime/config/config-store.js";
import { getProjectSettings } from "../runtime/config/project-settings-store.js";
import { activeToolHost } from "../runtime/tool-host-handle.js";
import { APP_VERSION } from "../runtime/app-version.js";
import { logger } from "../runtime/logger.js";

export interface McpRuntimeToolDef {
  name: string;
  title?: string;
  description?: string;
  
  readOnlyHint?: boolean;
  
  destructiveHint?: boolean;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

const START_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 120_000;
const STDERR_TAIL_BYTES = 8 * 1024;
const IDLE_CLOSE_MS = 30 * 60_000;

type ServerState =
  | { status: "idle" }
  | { status: "starting"; transport?: Transport }
  | {
      status: "ready";
      client: Client;
      transport: Transport;
      tools: McpRuntimeToolDef[];
      lastUsed: number;
      stderr: string;
    }
  
  | {
      status: "discovered";
      tools: McpRuntimeToolDef[];
      lastUsed: number;
      stderr: string;
    }
  | { status: "failed"; error: string; stderr: string; attempts: number; failedAt: number };

const FAILURE_BACKOFF_BASE_MS = 30_000;
const FAILURE_BACKOFF_MAX_MS = 5 * 60_000;


function failureRetryDelay(attempts: number): number {
  return Math.min(
    FAILURE_BACKOFF_BASE_MS * 2 ** Math.max(0, Math.max(1, attempts) - 1),
    FAILURE_BACKOFF_MAX_MS,
  );
}


const launchFailures = new Map<
  string,
  { error: string; stderr: string; attempts: number; failedAt: number }
>();

function sanitizeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._:-]/g, "_").slice(0, 96);
}


export function mcpToolId(serverId: string, toolName: string): string {
  return `mcp.${sanitizeName(serverId)}.${sanitizeName(toolName)}`;
}


function workspaceForConfig(
  config: McpServerConfig,
  projectId?: string,
  sessionId?: string,
): string | undefined {
  if (config.id === CUA_SERVER_ID) return undefined;
  if (sessionId && projectId) {
    try {
      return resolveSessionWorkDir(sessionId, projectId);
    } catch {
    }
  }
  const project = projectId ? readWorkspaceProject(projectId) : undefined;
  const location = project ? projectSourceLocation(project) : undefined;
  return location ? workspaceLocationHostPath(location) : undefined;
}





export function mcpLaunchIdentityConfig(
  config: McpServerConfig,
  projectId?: string,
  sessionId?: string,
): McpServerConfig {
  if (config.id === CUA_SERVER_ID || config.transport === "http")
    return config;
  const workspace = workspaceForConfig(config, projectId, sessionId);
  if (!workspace) return config;
  const expand = (value: string): string =>
    value.replace(/\$\{(?:workspaceFolder|workspaceRoot)\}/g, workspace);
  return {
    ...config,
    cwd: config.cwd ? expand(config.cwd) : workspace,
    ...(config.command ? { command: expand(config.command) } : {}),
    ...(config.args ? { args: config.args.map(expand) } : {}),
    ...(config.env
      ? {
          env: Object.fromEntries(
            Object.entries(config.env).map(([key, value]) => [key, expand(value)]),
          ),
        }
      : {}),
  };
}

function toToolDefs(
  tools: Array<Record<string, unknown>>,
): McpRuntimeToolDef[] {
  return (tools ?? [])
    .map((tool) => ({
      name: typeof tool.name === "string" ? tool.name : "",
      title: typeof tool.title === "string" ? tool.title : undefined,
      description:
        typeof tool.description === "string" ? tool.description : undefined,
      readOnlyHint: (tool.annotations as Record<string, unknown> | undefined)?.readOnlyHint === true,
      destructiveHint: (tool.annotations as Record<string, unknown> | undefined)?.destructiveHint === true,
      inputSchema: tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema as Record<string, unknown> : undefined,
      outputSchema: tool.outputSchema && typeof tool.outputSchema === "object" ? tool.outputSchema as Record<string, unknown> : undefined,
    }))
    .filter((tool) => tool.name);
}

function toText(content: unknown): string {
  if (!Array.isArray(content))
    return typeof content === "string"
      ? content
      : JSON.stringify(content ?? {});
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.type === "text" && typeof rec.text === "string")
      parts.push(rec.text);
    else if (
      rec.type === "resource" &&
      rec.resource &&
      typeof rec.resource === "object"
    ) {
      const res = rec.resource as Record<string, unknown>;
      if (typeof res.text === "string") parts.push(res.text);
      else parts.push(JSON.stringify(res));
    } else if (rec.type === "image" && typeof rec.data === "string") {
      throw new Error("Image results require structured media handling.");
    } else {
      try {
        parts.push(JSON.stringify(rec));
      } catch {
      }
    }
  }
  return parts.join("\n");
}

function tail(previous: string, chunk: unknown): string {
  const next = `${previous}${String(chunk)}`;
  return next.length <= STDERR_TAIL_BYTES ? next : next.slice(-STDERR_TAIL_BYTES);
}

function withStderr(message: string, stderr: string): string {
  const detail = stderr.trim();
  return detail ? `${message}\nMCP stderr:\n${detail}` : message;
}

function isReadOnlyTool(tools: readonly McpRuntimeToolDef[], name: string): boolean {
  return tools.find((tool) => tool.name === name)?.readOnlyHint === true;
}







function discoveryOnly(): boolean {
  return process.env.SYNAX_AGENT_SESSION_CHILD !== "1" && Boolean(activeToolHost());
}





const childPids = new Set<number>();
let exitHookInstalled = false;
function rememberChild(transport: Transport): void {
  const pid = (transport as { pid?: unknown }).pid;
  if (typeof pid !== "number" || pid <= 0) return;
  childPids.add(pid);
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", () => {
    for (const child of childPids) {
      try { process.kill(child, "SIGTERM"); } catch { }
    }
  });
}

export class McpClientManager {
  private readonly servers = new Map<string, ServerState>();
  
  private readonly forwardedTools = new Map<string, McpRuntimeToolDef[]>();
  private readonly inflight = new Map<string, Promise<ServerState>>();
  private cuaQueue: Promise<void> = Promise.resolve();
  private cuaSweep: ReturnType<typeof setInterval> | null = null;

  
  private async withCuaTurn<T>(action: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const previous = this.cuaQueue;
    let release!: () => void;
    const current = new Promise<void>(resolve => { release = resolve; });
    this.cuaQueue = previous.then(() => current);
    try {
      if (signal) {
        signal.throwIfAborted();
        let onAbort: (() => void) | undefined;
        try {
          const aborted = new Promise<never>((_, reject) => {
            onAbort = () => reject(signal.reason ?? new Error('Cua operation cancelled'));
            signal.addEventListener('abort', onAbort, { once: true });
          });
          await Promise.race([previous, aborted]);
        } finally { if (onAbort) signal.removeEventListener('abort', onAbort); }
        signal.throwIfAborted();
      } else await previous;
      return await action();
    } finally { release(); }
  }

  private startSweep(): void {
    if (this.cuaSweep) return;
    this.cuaSweep = setInterval(() => {
      const now = Date.now();
      for (const [key, failure] of launchFailures)
        if (now - failure.failedAt > FAILURE_BACKOFF_MAX_MS)
          launchFailures.delete(key);
      for (const [key, state] of this.servers) {
        const [projectId, serverId, sessionId] = JSON.parse(key) as [string | null, string, string | null];
        if (state.status !== 'ready' && state.status !== 'discovered') continue;
        const idleLimit = serverId === CUA_SERVER_ID ? 10 * 60_000 : IDLE_CLOSE_MS;
        if (now - state.lastUsed > idleLimit)
          this.closeServer(serverId, projectId ?? undefined, sessionId ?? undefined);
      }
    }, 60_000);
    this.cuaSweep.unref?.();
  }

  




  private computerUseSnapshotKey(): { generation: string; surface: number } {
    return {
      generation: getRuntimeCuaConnection()?.generation ?? "none",
      surface: COMPUTER_USE_TOOL_SURFACE_VERSION,
    };
  }

  




  private rememberComputerUseTools(tools: readonly McpRuntimeToolDef[]): void {
    try {
      writeComputerUseToolsSnapshot(
        this.computerUseSnapshotKey(),
        tools as readonly ComputerUseToolDefinition[],
      );
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "[cua] tool snapshot could not be captured",
      );
    }
  }

  




  private async rediscoverComputerUseSurface(
    sessionId: string,
    projectId?: string,
  ): Promise<McpRuntimeToolDef[]> {
    clearComputerUseToolsSnapshot();
    try {
      if (computerUseForwardingEnabled()) {
        const tools = (await forwardComputerUseListTools(
          sessionId,
          START_TIMEOUT_MS,
        )) as McpRuntimeToolDef[];
        if (tools.length) {
          this.forwardedTools.set(this.key(CUA_SERVER_ID, projectId, sessionId), tools);
          this.rememberComputerUseTools(tools);
        }
        return tools;
      }
      const config = this.configById(projectId).get(CUA_SERVER_ID);
      if (!config) return [];
      this.closeServer(CUA_SERVER_ID, projectId, sessionId);
      const state = await this.startServer(config, projectId, sessionId);
      return state.status === "ready" ? state.tools : [];
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "[cua] tool surface rediscovery failed",
      );
      return [];
    }
  }

  






  private key(serverId: string, projectId?: string, sessionId?: string): string {
    return JSON.stringify([projectId ?? null, serverId, sessionId ?? null]);
  }

  
  private workspaceFor(config: McpServerConfig, projectId?: string, sessionId?: string): string | undefined {
    return workspaceForConfig(config, projectId, sessionId);
  }

  private configById(projectId?: string): Map<string, McpServerConfig> {
    
    if (projectId) {
      const computerUseEnabled =
        getGlobalConfigForRuntime().computerUse?.enabled === true;
      const cua = computerUseEnabled ? getRuntimeCuaConfig() : null;
      if (computerUseEnabled && !cua) requestCuaConnection();
      const project = getProjectSettings(projectId, true);
      return new Map([
        ...effectiveMcpServers().map((server) => [server.id, server] as const),
        ...(cua && project.computerUse?.enabled !== false ? [[CUA_SERVER_ID, cua] as const] : []),
      ]);
    }
    return new Map(
      effectiveMcpServers().map((server) => [server.id, server] as const),
    );
  }

  private async startServer(
    config: McpServerConfig,
    projectId?: string,
    sessionId?: string,
    options: { force?: boolean } = {},
  ): Promise<ServerState> {
    const key = this.key(config.id, projectId, sessionId);
    const existing = this.servers.get(key);
    if (existing?.status === "ready" || existing?.status === "discovered") { existing.lastUsed = Date.now(); return existing; }
    if (existing?.status === "failed" && !options.force) {
      if (Date.now() < existing.failedAt + failureRetryDelay(existing.attempts))
        return existing;
    }
    const launch =
      config.id === CUA_SERVER_ID
        ? config
        : mcpLaunchIdentityConfig(config, projectId, sessionId);
    const failureKey =
      config.id === CUA_SERVER_ID
        ? undefined
        : `${config.id}\0${mcpManifestIdentity(launch)}`;
    const priorLaunchFailure = failureKey ? launchFailures.get(failureKey) : undefined;
    if (
      priorLaunchFailure &&
      !options.force &&
      Date.now() < priorLaunchFailure.failedAt + failureRetryDelay(priorLaunchFailure.attempts)
    ) {
      const state: ServerState = {
        status: "failed",
        error: priorLaunchFailure.error,
        stderr: priorLaunchFailure.stderr,
        attempts: priorLaunchFailure.attempts,
        failedAt: priorLaunchFailure.failedAt,
      };
      this.servers.set(key, state);
      this.startSweep();
      return state;
    }
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const attempts = Math.max(
      existing?.status === "failed" ? existing.attempts + 1 : 1,
      priorLaunchFailure ? priorLaunchFailure.attempts + 1 : 1,
    );

    
    const starting: ServerState & { status: "starting" } = { status: "starting" };
    this.servers.set(key, starting);

    
    const promise = (async (): Promise<ServerState> => {
      let transport: Transport | undefined;
      let client: Client | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stderr = "";
      try {
        const workspace = this.workspaceFor(config, projectId, sessionId);
        if (config.id !== CUA_SERVER_ID && config.transport !== "http" && projectId && !workspace && !config.cwd)
          throw new Error("The MCP session has no registered workspace. Set an explicit cwd.");
        transport = createMcpTransport(config, workspace, sessionId);
        starting.transport = transport;
        rememberChild(transport);
        const stream = (transport as { stderr?: NodeJS.ReadableStream | null }).stderr;
        if (stream) {
          if (typeof (stream as { on?: unknown }).on === "function") {
            stream.on("data", (chunk) => { stderr = tail(stderr, chunk); });
          }
          (stream as { resume?: () => void }).resume?.();
        }
        client = new Client(
          { name: "synax-host", title: "Synax", version: APP_VERSION },
          { capabilities: {} },
        );
        const startupTimeoutMs = config.startupTimeoutMs ?? START_TIMEOUT_MS;
        timer = setTimeout(() => {
          void transport?.close().catch(() => undefined);
        }, startupTimeoutMs);
        await client.connect(transport, { timeout: startupTimeoutMs });
        const listed = await client.listTools(undefined, { timeout: startupTimeoutMs });
        const tools = toToolDefs(
          (listed as { tools?: Array<Record<string, unknown>> }).tools ?? [],
        );
        if (this.servers.get(key) !== starting) {
          await client.close().catch(() => undefined);
          await transport.close().catch(() => undefined);
          return {
            status: "failed",
            error: "MCP server closed during startup",
            stderr,
            attempts,
            failedAt: Date.now(),
          };
        }
        
        if (config.id !== CUA_SERVER_ID)
          captureMcpToolManifest(launch, tools, "live");
        if (failureKey) launchFailures.delete(failureKey);
        if (discoveryOnly() && config.id !== CUA_SERVER_ID && config.id !== BROWSER_MCP_ID) {
          await client.close().catch(() => undefined);
          await transport.close().catch(() => undefined);
          const state: ServerState = {
            status: "discovered",
            tools,
            lastUsed: Date.now(),
            stderr,
          };
          this.servers.set(key, state);
          this.startSweep();
          logger.info(
            { serverId: key, toolCount: tools.length },
            "[mcp] server discovered; process released to the tool host",
          );
          return state;
        }
        const state: ServerState = {
          status: "ready",
          client,
          transport,
          tools,
          lastUsed: Date.now(),
          stderr,
        };
        this.servers.set(key, state);
        this.startSweep();
        if (config.id === CUA_SERVER_ID) {
          
          this.rememberComputerUseTools(tools);
        }
        logger.info(
          { serverId: key, toolCount: tools.length },
          "[mcp] server ready",
        );
        return state;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await client?.close().catch(() => undefined);
        await transport?.close().catch(() => undefined);
        const failedAt = Date.now();
        const error = withStderr(message, stderr);
        if (failureKey)
          launchFailures.set(failureKey, {
            error,
            stderr,
            attempts,
            failedAt,
          });
        const state: ServerState = {
          status: "failed",
          error,
          stderr,
          attempts,
          failedAt,
        };
        if (this.servers.get(key) === starting) this.servers.set(key, state);
        this.startSweep();
        logger.warn(
          { serverId: key, err: message, stderr: stderr.slice(-2_000) },
          "[mcp] server start failed",
        );
        return state;
      } finally {
        clearTimeout(timer);
      }
    })().finally(() => {
      if (this.inflight.get(key) === promise) this.inflight.delete(key);
    });

    this.inflight.set(key, promise);
    return promise;
  }

  
  async warmup(
    serverIds: string[],
    projectId?: string,
    sessionId?: string,
    options: { force?: boolean } = {},
  ): Promise<void> {
    const byId = this.configById(projectId);
    await Promise.all(serverIds.map(async (id) => {
      const config = byId.get(id);
      if (!config || config.enabled === false) return;
      if (id === CUA_SERVER_ID && computerUseForwardingEnabled() && sessionId) {
        try {
          const tools = await forwardComputerUseListTools(sessionId, config.startupTimeoutMs ?? START_TIMEOUT_MS);
          this.forwardedTools.set(this.key(id, projectId, sessionId), tools as McpRuntimeToolDef[]);
          this.rememberComputerUseTools(tools as McpRuntimeToolDef[]);
        } catch {
        }
        return;
      }
      try {
        await this.startServer(config, projectId, sessionId, options);
      } catch {
      }
    }));
  }

  getCachedTools(serverId: string, projectId?: string, sessionId?: string): McpRuntimeToolDef[] {
    const key = this.key(serverId, projectId, sessionId);
    const state = this.servers.get(key);
    if (state?.status === "ready" || state?.status === "discovered") return state.tools;
    return this.forwardedTools.get(key) ?? [];
  }

  
  isReady(serverId: string, projectId?: string, sessionId?: string): boolean {
    const key = this.key(serverId, projectId, sessionId);
    const state = this.servers.get(key);
    return state?.status === "ready" || state?.status === "discovered" || this.forwardedTools.has(key);
  }

  
  lastError(serverId: string, projectId?: string, sessionId?: string): string | undefined {
    const state = this.servers.get(this.key(serverId, projectId, sessionId));
    return state?.status === "failed" ? state.error : undefined;
  }

  
  retryAfterMs(serverId: string, projectId?: string, sessionId?: string): number | undefined {
    const state = this.servers.get(this.key(serverId, projectId, sessionId));
    if (state?.status !== "failed") return undefined;
    const remaining = state.failedAt + failureRetryDelay(state.attempts) - Date.now();
    return remaining > 0 ? remaining : undefined;
  }

  async callTool(
    serverId: string,
    toolName: string,
    args: unknown,
    projectId?: string,
    sessionId?: string,
    abortSignal?: AbortSignal,
    onStarting?: () => void,
  ): Promise<{
    ok: boolean;
    text: string;
    error?: string;
    contentParts?: RuntimeContentPart[];
    structuredContent?: unknown;
  }> {
    const byId = this.configById(projectId);
    const config = byId.get(serverId);
    if (!config)
      return { ok: false, text: "", error: `MCP server ${serverId} 未配置` };

    if (config.enabled === false)
      return { ok: false, text: "", error: `MCP server ${serverId} 已关闭` };

    
    if (serverId === CUA_SERVER_ID && computerUseForwardingEnabled() && sessionId) {
      abortSignal?.throwIfAborted();
      onStarting?.();
      try {
        const forwarded = await forwardComputerUseCall(sessionId, toolName, args, COMPUTER_USE_CALL_TIMEOUT_MS);
        if (forwarded.isError && isUnknownToolError(forwarded.text)) {
          const surface = await this.rediscoverComputerUseSurface(sessionId, projectId);
          if (surface.some((tool) => tool.name === toolName)) {
            const retried = await forwardComputerUseCall(sessionId, toolName, args, COMPUTER_USE_CALL_TIMEOUT_MS);
            return retried.isError
              ? { ok: false, text: retried.text, error: retried.text }
              : { ok: true, text: retried.text };
          }
        }
        return forwarded.isError
          ? { ok: false, text: forwarded.text, error: forwarded.text }
          : { ok: true, text: forwarded.text };
      } catch (error) {
        return { ok: false, text: "", error: error instanceof Error ? error.message : String(error) };
      }
    }

    
    if (serverId === CUA_SERVER_ID) onStarting?.();
    const state = await this.startServer(config, projectId, sessionId);
    if (state.status === "discovered") {
      return await this.callTransient(config, toolName, args, projectId, sessionId, abortSignal);
    }
    if (state.status !== "ready") {
      const reason = state.status === "failed" ? state.error : undefined;
      return {
        ok: false,
        text: "",
        error: reason ?? `MCP server ${serverId} 启动失败`,
      };
    }

    const callOnce = (client: Client) =>
      this.callOnClient(client, serverId, toolName, args, projectId, abortSignal);
    try {
      const outcome = await (serverId === CUA_SERVER_ID ? this.withCuaTurn(() => callOnce(state.client), abortSignal) : callOnce(state.client));
      if (serverId === CUA_SERVER_ID && !outcome.ok && isUnknownToolError(outcome.error ?? outcome.text)) {
        const surface = sessionId
          ? await this.rediscoverComputerUseSurface(sessionId, projectId)
          : [];
        if (surface.some((tool) => tool.name === toolName)) {
          const fresh = this.servers.get(this.key(serverId, projectId, sessionId));
          if (fresh?.status === "ready") {
            return await this.withCuaTurn(() => callOnce(fresh.client), abortSignal);
          }
        }
      }
      return outcome;
    } catch (err) {
      const message = withStderr(err instanceof Error ? err.message : String(err), state.stderr);
      const current = this.configById(projectId).get(serverId);
      if (!current || current.enabled === false) return { ok: false, text: '', error: message };
      logger.warn(
        { serverId, toolName, err: message },
        serverId === CUA_SERVER_ID ? '[cua] operation outcome unknown' : '[mcp] tool call failed',
      );
      
      if (serverId === CUA_SERVER_ID || abortSignal?.aborted) {
        this.closeServer(serverId, projectId, sessionId);
        return { ok: false, text: "", error: `Cua operation outcome unknown: ${message}. Reobserve before any further action; do not repeat it automatically.` };
      }
      
      
      if (!isReadOnlyTool(state.tools, toolName)) {
        this.closeServer(serverId, projectId, sessionId);
        return {
          ok: false,
          text: "",
          error: `MCP tool ${toolName} may have executed before the connection dropped. Outcome unknown; re-read the target before retrying. ${message}`,
        };
      }
      this.closeServer(serverId, projectId, sessionId);
      const restarted = await this.startServer(config, projectId, sessionId);
      if (restarted.status === "discovered") {
        return await this.callTransient(config, toolName, args, projectId, sessionId, abortSignal);
      }
      if (restarted.status === "ready") {
        try {
          return await callOnce(restarted.client);
        } catch (retryErr) {
          const retryMessage = withStderr(
            retryErr instanceof Error ? retryErr.message : String(retryErr),
            restarted.stderr,
          );
          logger.warn(
            { serverId, toolName, err: retryMessage },
            "[mcp] tool call retry failed",
          );
          return { ok: false, text: "", error: retryMessage };
        }
      }
      return { ok: false, text: "", error: message };
    }
  }

  



  private async callOnClient(
    client: Client,
    serverId: string,
    toolName: string,
    args: unknown,
    projectId?: string,
    abortSignal?: AbortSignal,
  ): Promise<{
    ok: boolean;
    text: string;
    error?: string;
    contentParts?: RuntimeContentPart[];
    structuredContent?: unknown;
  }> {
    const current = this.configById(projectId).get(serverId);
    if (!current || current.enabled === false) {
      return { ok: false, text: '', error: `MCP server ${serverId} is disabled or removed` };
    }
    abortSignal?.throwIfAborted();
    const result = (await client.callTool(
      { name: toolName, arguments: (args ?? {}) as Record<string, unknown> },
      undefined,
      { timeout: current.callTimeoutMs ?? CALL_TIMEOUT_MS, signal: abortSignal },
    )) as { content?: unknown; isError?: boolean; structuredContent?: unknown };
    abortSignal?.throwIfAborted();
    let contentParts: RuntimeContentPart[] = [];
    try {
      if (!projectId && hasInlineMedia(result.content))
        throw new Error("Media results require a project context.");
      contentParts = projectId
        ? await importToolContent(projectId, result.content)
        : [];
    } catch (error) {
      
      return {
        ok: false,
        text: "",
        error: `Tool completed but media could not be retained: ${error instanceof Error ? error.message : String(error)} Do not automatically repeat the tool call.`,
      };
    }
    const text = contentParts.length
      ? contentParts
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n")
      : toText(result.content);
    if (result.isError) {
      return {
        ok: false,
        text,
        contentParts,
        structuredContent: result.structuredContent,
        error: text || `MCP tool ${toolName} 执行失败`,
      };
    }
    return {
      ok: true,
      text,
      structuredContent: result.structuredContent,
      ...(contentParts.some((part) => part.type !== "text")
        ? { contentParts }
        : {}),
    };
  }

  




  private async callTransient(
    config: McpServerConfig,
    toolName: string,
    args: unknown,
    projectId?: string,
    sessionId?: string,
    abortSignal?: AbortSignal,
  ): Promise<{
    ok: boolean;
    text: string;
    error?: string;
    contentParts?: RuntimeContentPart[];
    structuredContent?: unknown;
  }> {
    let transport: Transport | undefined;
    let client: Client | undefined;
    let stderr = "";
    const startupTimeoutMs = config.startupTimeoutMs ?? START_TIMEOUT_MS;
    const timer = setTimeout(() => {
      void transport?.close().catch(() => undefined);
    }, startupTimeoutMs);
    try {
      const workspace = this.workspaceFor(config, projectId, sessionId);
      transport = createMcpTransport(config, workspace, sessionId);
      rememberChild(transport);
      const stream = (transport as { stderr?: NodeJS.ReadableStream | null }).stderr;
      if (stream) {
        if (typeof (stream as { on?: unknown }).on === "function") {
          stream.on("data", (chunk) => { stderr = tail(stderr, chunk); });
        }
        (stream as { resume?: () => void }).resume?.();
      }
      client = new Client(
        { name: "synax-host", title: "Synax", version: APP_VERSION },
        { capabilities: {} },
      );
      await client.connect(transport);
      return await this.callOnClient(client, config.id, toolName, args, projectId, abortSignal);
    } catch (error) {
      return { ok: false, text: "", error: withStderr(error instanceof Error ? error.message : String(error), stderr) };
    } finally {
      clearTimeout(timer);
      await client?.close().catch(() => undefined);
      await transport?.close().catch(() => undefined);
    }
  }

  
  async probe(
    config: McpServerConfig,
    options: { captureManifest?: boolean; source?: "live" | "probe" } = {},
  ): Promise<{ ok: boolean; tools: McpRuntimeToolDef[]; error?: string }> {
    let transport: Transport | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stderr = "";
    const client = new Client(
      { name: "synax-host-probe", version: APP_VERSION },
      { capabilities: {} },
    );
    const timeoutMs = config.startupTimeoutMs ?? START_TIMEOUT_MS;
    try {
      transport = createMcpTransport(config);
      rememberChild(transport);
      const stream = (transport as { stderr?: NodeJS.ReadableStream | null }).stderr;
      if (stream) {
        if (typeof (stream as { on?: unknown }).on === "function") {
          stream.on("data", (chunk) => { stderr = tail(stderr, chunk); });
        }
        (stream as { resume?: () => void }).resume?.();
      }
      timer = setTimeout(() => {
        void transport?.close().catch(() => undefined);
      }, timeoutMs);
      await client.connect(transport, { timeout: timeoutMs });
      const listed = await client.listTools({}, { timeout: timeoutMs });
      const tools = toToolDefs(
        (listed as { tools?: Array<Record<string, unknown>> }).tools ?? [],
      );
      if (options.captureManifest && config.id !== CUA_SERVER_ID)
        captureMcpToolManifest(config, tools, options.source ?? "probe");
      return { ok: true, tools };
    } catch (err) {
      const message = withStderr(err instanceof Error ? err.message : String(err), stderr);
      return { ok: false, tools: [], error: message };
    } finally {
      clearTimeout(timer);
      await client.close().catch(() => undefined);
      await transport?.close().catch(() => undefined);
    }
  }

  closeServer(serverId: string, projectId?: string, sessionId?: string): void {
    this.forwardedTools.delete(this.key(serverId, projectId, sessionId));
    const key = this.key(serverId, projectId, sessionId);
    const state = this.servers.get(key);
    this.servers.delete(key);
    this.inflight.delete(key);
    if (state?.status === 'starting') {
      void state.transport?.close().catch(() => undefined);
    }
    if (state?.status === 'ready') {
      void state.client.close().catch(() => undefined);
      void state.transport.close().catch(() => undefined);
    }
  }

  
  closeForSession(sessionId: string): void {
    for (const key of [...this.servers.keys()]) {
      const [projectId, serverId, session] = JSON.parse(key) as [string | null, string, string | null];
      if (session === sessionId) this.closeServer(serverId, projectId ?? undefined, sessionId);
    }
    for (const key of [...this.forwardedTools.keys()]) {
      const session = (JSON.parse(key) as [string | null, string, string | null])[2];
      if (session === sessionId) this.forwardedTools.delete(key);
    }
  }

  
  ownsConnections(): boolean {
    return !discoveryOnly();
  }

  
  closeServerEverywhere(serverId: string): void {
    const prefix = `${serverId}\0`;
    for (const key of [...launchFailures.keys()])
      if (key.startsWith(prefix)) launchFailures.delete(key);
    for (const key of [...this.servers.keys()]) {
      const [projectId, id, sessionId] = JSON.parse(key) as [string | null, string, string | null];
      if (id === serverId) this.closeServer(serverId, projectId ?? undefined, sessionId ?? undefined);
    }
  }

  closeCua(): void {
    for (const key of [...this.servers.keys()]) {
      const [projectId, serverId, sessionId] = JSON.parse(key) as [string | null, string, string | null];
      if (serverId === CUA_SERVER_ID) this.closeServer(CUA_SERVER_ID, projectId ?? undefined, sessionId ?? undefined);
    }
  }

  closeAll(): void {
    if (this.cuaSweep) { clearInterval(this.cuaSweep); this.cuaSweep = null; }
    launchFailures.clear();
    for (const key of [...this.servers.keys()]) {
      const [projectId, serverId, sessionId] = JSON.parse(key) as [string | null, string, string | null];
      this.closeServer(serverId, projectId ?? undefined, sessionId ?? undefined);
    }
  }
}

export const mcpClientManager = new McpClientManager();
export { sanitizeName };
