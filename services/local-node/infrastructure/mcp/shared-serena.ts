import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema, type ListToolsRequest, type CallToolRequest } from '@modelcontextprotocol/sdk/types.js';
import { APP_VERSION } from '../runtime/app-version.js';
import {
  SERENA_REQUEST_TIMEOUT_MS,
  recycleBuiltinWarmup,
  startBuiltinWarmup,
  type BuiltinWarmEndpoint,
  type BuiltinWarmOptions,
} from './builtin-mcp-warm.js';

const ACTIVATION_TOOL = 'activate_project';
const INTERNAL_TOOLS = new Set([ACTIVATION_TOOL, 'remove_project', 'query_project', 'list_projects']);

interface Connection {
  endpoint: BuiltinWarmEndpoint;
  client: Client;
  workspace?: string;
}


export class SharedSerena {
  private readonly activationSession = randomUUID();
  private queue = Promise.resolve();
  private connection?: Connection;

  constructor(private readonly options: BuiltinWarmOptions) {}

  async warm(): Promise<boolean> {
    return Boolean((await startBuiltinWarmup(this.options)).endpoint);
  }

  listTools(workspace: string | undefined, params: ListToolsRequest['params'], signal: AbortSignal) {
    return this.run(workspace, signal, async (client) => {
      const listed = await client.listTools(params, { timeout: SERENA_REQUEST_TIMEOUT_MS });
      return { ...listed, tools: listed.tools.filter(({ name }) => !INTERNAL_TOOLS.has(name)) };
    });
  }

  callTool(workspace: string | undefined, params: CallToolRequest['params'], signal: AbortSignal) {
    if (!workspace) throw new Error('Serena tools require a session workspace.');
    if (INTERNAL_TOOLS.has(params.name)) throw new Error('The runtime manages Serena project selection.');
    return this.run(workspace, signal, (client) =>
      client.callTool(params, CallToolResultSchema, { timeout: SERENA_REQUEST_TIMEOUT_MS }));
  }

  private run<T>(
    workspace: string | undefined,
    signal: AbortSignal,
    action: (client: Client) => Promise<T>,
  ): Promise<T> {
    const pending = this.queue.then(async () => {
      signal.throwIfAborted();
      const root = workspace ? await workspacePath(workspace) : undefined;
      signal.throwIfAborted();
      const connection = await this.connect();
      signal.throwIfAborted();
      if (root && connection.workspace !== root) await this.activate(connection, root);
      signal.throwIfAborted();
      
      return await this.request(connection, () => action(connection.client));
    });
    this.queue = pending.then(() => undefined, () => undefined);
    return pending;
  }

  private async connect(): Promise<Connection> {
    const warm = await startBuiltinWarmup(this.options);
    if (!warm.endpoint) throw new Error(warm.error ?? 'The shared Serena server is unavailable.');
    if (this.connection?.endpoint === warm.endpoint) return this.connection;
    void this.connection?.client.close().catch(() => undefined);

    const client = new Client({ name: 'synax-serena', version: APP_VERSION });
    const connection = { endpoint: warm.endpoint, client };
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(warm.endpoint.url), {
        requestInit: { redirect: 'error' },
      }), { timeout: 10_000 });
    } catch (error) {
      await this.discard(connection);
      throw error;
    }
    this.connection = connection;
    return connection;
  }

  private async request<T>(connection: Connection, action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      
      await this.discard(connection);
      throw error;
    }
  }

  private async activate(connection: Connection, root: string): Promise<void> {
    connection.workspace = undefined;
    const result = await this.request(connection, () => connection.client.callTool({
      name: ACTIVATION_TOOL,
      arguments: { project: root, session: this.activationSession },
    }, CallToolResultSchema, { timeout: SERENA_REQUEST_TIMEOUT_MS }));
    const text = CallToolResultSchema.parse(result).content.find((part) => part.type === 'text')?.text;
    if (result.isError) throw new Error(text ?? 'Serena failed to activate the workspace.');
    const firstLine = text?.split('\n', 1)[0];
    const activated = firstLine?.match(/^(?:The project with name '.*' at (.*) is activated|Created and activated a new project with name '.*' at (.*))\.$/);
    const reportedRoot = activated?.[1] ?? activated?.[2];
    if (!reportedRoot || await fs.realpath(reportedRoot) !== root) {
      throw new Error('Serena did not confirm the requested workspace.');
    }
    connection.workspace = root;
  }

  private async discard(connection: Connection): Promise<void> {
    this.connection = undefined;
    try {
      await recycleBuiltinWarmup(connection.endpoint);
    } finally {
      await connection.client.close().catch(() => undefined);
    }
  }
}

async function workspacePath(workspace: string): Promise<string> {
  if (!path.isAbsolute(workspace)) throw new Error('Serena requires an absolute workspace path.');
  const root = await fs.realpath(workspace);
  if (!(await fs.stat(root)).isDirectory()) throw new Error('The Serena workspace is unavailable.');
  return root;
}
