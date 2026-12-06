import { timingSafeEqual } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { Hono } from 'hono';
import { APP_VERSION } from '../../infrastructure/runtime/app-version.js';
import {
  SHARED_SERENA_PATH,
  SHARED_SERENA_WORKSPACE_HEADER,
} from '../../infrastructure/mcp/shared-serena-endpoint.js';
import type { SharedSerena } from '../../infrastructure/mcp/shared-serena.js';

export function createSharedSerenaRoutes(
  service: Pick<SharedSerena, 'callTool' | 'listTools'>,
  token: string,
): Hono {
  const routes = new Hono();
  const authorization = Buffer.from(`Bearer ${token}`);
  routes.all(SHARED_SERENA_PATH, async ({ req }) => {
    const supplied = Buffer.from(req.header('authorization') ?? '');
    if (supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization)) {
      return new Response(null, { status: 401 });
    }

    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });

    let workspace: string | undefined;
    try {
      const encoded = req.header(SHARED_SERENA_WORKSPACE_HEADER);
      workspace = encoded ? decodeURIComponent(encoded) : undefined;
    } catch {
      return new Response(null, { status: 400 });
    }

    
    const server = new Server({ name: 'synax-shared-serena', version: APP_VERSION }, { capabilities: { tools: {} } });
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    server.setRequestHandler(ListToolsRequestSchema, (request) =>
      service.listTools(workspace, request.params, req.raw.signal));
    server.setRequestHandler(CallToolRequestSchema, (request) =>
      service.callTool(workspace, request.params, req.raw.signal));
    try {
      await server.connect(transport);
      return await transport.handleRequest(req.raw);
    } finally {
      await server.close();
    }
  });
  return routes;
}
