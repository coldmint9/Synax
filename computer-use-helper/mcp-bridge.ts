import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { applyKeychainPolicy } from './keychain-policy.js';
import { readComputerUseEnv } from './contracts.js';
import {
  applyDeliveryPolicy,
  describeDeliveryRefusal,
} from './delivery-policy.js';

export interface DriverMcpConfiguration {
  command: string;
  args: string[];
  environment: Array<{ name: string; value: string }>;
}

export interface CuaHelperBridgeOptions {
  
  mcp: DriverMcpConfiguration;
  generation: string;
  
  environment?: Record<string, string>;
  onDriverStderr?: (line: string) => void;
}

export interface CuaHelperBridge {
  close(): Promise<void>;
}


function refusalResult(message: string): { content: [{ type: 'text'; text: string }]; isError: true } {
  return { content: [{ type: 'text', text: message }], isError: true };
}

function mergeEnvironment(
  inherited: NodeJS.ProcessEnv,
  extra?: Record<string, string>,
): Record<string, string> {
  const base = Object.fromEntries(
    Object.entries(inherited).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
  return { ...base, ...(extra ?? {}) };
}









export async function startCuaHelperBridge(
  options: CuaHelperBridgeOptions,
): Promise<CuaHelperBridge> {
  const client = new Client(
    { name: 'synax-cua', version: '0.30.2' },
    { capabilities: {} },
  );
  const transport = new StdioClientTransport({
    command: options.mcp.command,
    args: options.mcp.args,
    env: mergeEnvironment(process.env, options.environment),
    stderr: 'pipe',
  });
  const server = new Server(
    { name: 'synax-cua', version: '0.30.2' },
    { capabilities: { tools: {} } },
  );
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await server.close().catch(() => undefined);
    await client.close().catch(() => undefined);
    
    await transport.close().catch(() => undefined);
  };

  try {
    await client.connect(transport);

    const driverStderr = transport.stderr;
    if (driverStderr && options.onDriverStderr) {
      let buffer = '';
      driverStderr.on('data', (chunk: Buffer) => {
        buffer += chunk.toString();
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        
        buffer = buffer.slice(-16_384);
        for (const line of lines) if (line.trim()) options.onDriverStderr?.(line);
      });
    } else {
      driverStderr?.on('data', () => undefined);
    }

    const allowDriverBrowserLaunch = readComputerUseEnv('allowBrowserLaunch') === '1';
    const allowForeground = readComputerUseEnv('allowForeground') === '1';

    server.setRequestHandler(ListToolsRequestSchema, async () => client.listTools());
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const keychain = applyKeychainPolicy(
        request.params.name,
        (request.params.arguments ?? {}) as Record<string, unknown>,
        { allowDriverBrowserLaunch },
      );
      if (!keychain.allow) return refusalResult(keychain.message);
      const delivery = applyDeliveryPolicy(request.params.name, keychain.args, { allowForeground });
      if (!delivery.allow) return refusalResult(delivery.message);
      const result = await client.callTool({
        name: request.params.name,
        arguments: delivery.args,
      });
      const refusal = describeDeliveryRefusal(result);
      if (!refusal) return result;
      const content = Array.isArray(result.content) ? result.content : [];
      return { ...result, content: [...content, { type: 'text' as const, text: refusal }] };
    });

    const serverTransport = new StdioServerTransport();
    await server.connect(serverTransport);
    return { close };
  } catch (error) {
    await close();
    throw error;
  }
}


export function generationEnvironment(generation: string): Record<string, string> {
  return { SYNAX_CUA_GENERATION: generation };
}
