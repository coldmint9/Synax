import { afterEach, describe, expect, it, vi } from 'vitest';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { HOST_ORIGIN_ENV } from '../../runtime/host-origin.js';
import { createMcpTransport } from '../mcp-transport.js';
import { SHARED_SERENA_TOKEN_ENV } from '../shared-serena-endpoint.js';
import { SERENA_MCP_ID } from '../../runtime/config/builtin-mcp-servers.js';

const serena = { id: SERENA_MCP_ID, name: 'serena', command: '/usr/bin/serena', builtin: true };

describe('shared Serena transport', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('uses the shared endpoint for built-in Serena from every workspace', () => {
    vi.stubEnv(HOST_ORIGIN_ENV, 'http://127.0.0.1:41000');
    vi.stubEnv(SHARED_SERENA_TOKEN_ENV, 'test-token');
    for (const base of ['worktree-a', 'worktree-b']) {
      expect(createMcpTransport(serena, `/projects/${base}`)).toBeInstanceOf(StreamableHTTPClientTransport);
    }
  });

  it('reports an unavailable broker without starting local Serena copies', () => {
    vi.stubEnv(SHARED_SERENA_TOKEN_ENV, '');
    expect(() => createMcpTransport(serena, process.cwd())).toThrow('shared Serena endpoint is unavailable');
  });

  it('keeps other MCP servers on their configured transport', () => {
    const base = { id: 'custom', name: 'Custom', command: process.execPath };
    expect(createMcpTransport(base)).toBeInstanceOf(StdioClientTransport);
    expect(createMcpTransport({ ...base, transport: 'http', url: 'https://mcp.example.com/mcp' }))
      .toBeInstanceOf(StreamableHTTPClientTransport);
  });
});
