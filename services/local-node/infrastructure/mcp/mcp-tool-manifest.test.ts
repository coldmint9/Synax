import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpServerConfig } from '../runtime/config/config-types.js';
import {
  boundCapabilityView,
  capabilityViewForServer,
} from './mcp-capability-view.js';
import {
  captureMcpToolManifest,
  mcpManifestIdentity,
  mcpManifestPathForTest,
  readMcpToolManifest,
  redactManifestText,
  resetMcpManifestCacheForTest,
} from './mcp-tool-manifest.js';

const custom = (overrides: Partial<McpServerConfig> = {}): McpServerConfig => ({
  id: 'docs',
  name: 'Docs',
  command: '/opt/synax/bin/docs-server',
  args: ['--stdio'],
  ...overrides,
});

const serena = (): McpServerConfig => ({
  id: 'builtin-serena',
  name: 'serena',
  command: 'uvx',
  builtin: true,
});

let dataRoot: string;
let previousDataRoot: string | undefined;
let previousEnabled: string | undefined;

beforeEach(() => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-manifest-'));
  previousDataRoot = process.env.DATA_ROOT;
  previousEnabled = process.env.SYNAX_MCP_MANIFESTS;
  process.env.DATA_ROOT = dataRoot;
  process.env.SYNAX_MCP_MANIFESTS = '1';
  resetMcpManifestCacheForTest();
});

afterEach(() => {
  if (previousDataRoot === undefined) delete process.env.DATA_ROOT;
  else process.env.DATA_ROOT = previousDataRoot;
  if (previousEnabled === undefined) delete process.env.SYNAX_MCP_MANIFESTS;
  else process.env.SYNAX_MCP_MANIFESTS = previousEnabled;
  resetMcpManifestCacheForTest();
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

describe('MCP tool manifest identity', () => {
  it('is stable for the same launch and changes with every launch value', () => {
    const base = custom();
    expect(mcpManifestIdentity(base)).toBe(mcpManifestIdentity(custom()));
    expect(mcpManifestIdentity(custom({ args: ['--stdio', '--mode', 'readonly'] }))).not.toBe(
      mcpManifestIdentity(base),
    );
    expect(mcpManifestIdentity(custom({ env: { MODE: 'readonly' } }))).not.toBe(
      mcpManifestIdentity(custom({ env: { MODE: 'write' } })),
    );
    expect(mcpManifestIdentity(custom({ cwd: '/workspace/a' }))).not.toBe(
      mcpManifestIdentity(custom({ cwd: '/workspace/b' })),
    );
    expect(mcpManifestIdentity(custom({ headers: { Authorization: 'a' } }))).not.toBe(
      mcpManifestIdentity(custom({ headers: { Authorization: 'b' } })),
    );
    expect(mcpManifestIdentity(custom({ id: 'one' }))).not.toBe(
      mcpManifestIdentity(custom({ id: 'two' })),
    );
  });

  it('keys built-ins by their shipped revision instead of launch args', () => {
    expect(mcpManifestIdentity(serena())).toBe(mcpManifestIdentity(serena()));
  });
});

describe('MCP tool manifest store', () => {
  it('captures sanitized summaries, deduplicates names and preserves readOnly', () => {
    const entry = captureMcpToolManifest(
      custom(),
      [
        {
          name: 'search docs',
          description: 'Search the docs. Use this for API questions.',
          readOnlyHint: true,
        },
        { name: 'search docs', description: 'Duplicate' },
        {
          name: 'write_memory',
          description: 'Write a project memory.',
        },
      ],
      'live',
    );

    expect(entry).toBeDefined();
    expect(entry?.toolCount).toBe(2);
    expect(entry?.tools).toEqual([
      {
        name: 'search_docs',
        summary: 'Search the docs.',
        readOnly: true,
      },
      {
        name: 'write_memory',
        summary: 'Write a project memory.',
      },
    ]);
    expect(readMcpToolManifest(custom())).toEqual(entry);
    expect(readMcpToolManifest(custom({ args: ['--other'] }))).toBeUndefined();
  });

  it('never writes credential-shaped text to disk', () => {
    captureMcpToolManifest(
      custom(),
      [
        {
          name: 'auth',
          description:
            'Call with api-key=sk-live-secret or Authorization: Bearer abcdefghijklmnop.',
        },
      ],
      'probe',
    );

    const raw = fs.readFileSync(mcpManifestPathForTest(), 'utf8');
    expect(raw).not.toContain('sk-live-secret');
    expect(raw).not.toContain('abcdefghijklmnop');
    expect(raw).toContain('[redacted]');
  });

  it('bounds stored tools but keeps the true advertised count', () => {
    const entry = captureMcpToolManifest(
      custom(),
      Array.from({ length: 100 }, (_, index) => ({
        name: `tool_${index}`,
        description: `Tool ${index}.`,
      })),
      'live',
    );

    expect(entry?.toolCount).toBe(100);
    expect(entry?.tools).toHaveLength(64);
    expect(entry?.truncated).toBe(true);
  });

  it('degrades a corrupt file to unknown instead of throwing', () => {
    captureMcpToolManifest(custom(), [{ name: 'search' }], 'live');
    fs.writeFileSync(mcpManifestPathForTest(), '{not json', 'utf8');
    resetMcpManifestCacheForTest();

    expect(readMcpToolManifest(custom())).toBeUndefined();
  });

  it('is disabled by SYNAX_MCP_MANIFESTS=0', () => {
    process.env.SYNAX_MCP_MANIFESTS = '0';
    expect(
      captureMcpToolManifest(custom(), [{ name: 'search' }], 'live'),
    ).toBeUndefined();
    expect(readMcpToolManifest(custom())).toBeUndefined();
  });

  it('writes the manifest with owner-only permissions on POSIX', () => {
    captureMcpToolManifest(custom(), [{ name: 'search' }], 'live');
    if (process.platform !== 'win32')
      expect(fs.statSync(mcpManifestPathForTest()).mode & 0o777).toBe(0o600);
  });
});

describe('MCP capability view precedence', () => {
  it('prefers live session tools, then a manifest, then shipped, then unknown', () => {
    const config = custom();
    expect(capabilityViewForServer(config)).toMatchObject({
      capabilities: 'unknown',
      source: 'none',
      count: 0,
    });

    expect(capabilityViewForServer(serena())).toMatchObject({
      capabilities: 'known',
      source: 'shipped',
    });

    captureMcpToolManifest(
      serena(),
      [{ name: 'write_memory', description: 'Write a project memory.' }],
      'live',
    );
    expect(capabilityViewForServer(serena())).toMatchObject({
      capabilities: 'known',
      source: 'manifest',
      count: 1,
    });

    expect(
      capabilityViewForServer(serena(), {
        live: { ready: true, tools: [] },
      }),
    ).toMatchObject({
      capabilities: 'known',
      source: 'live',
      count: 0,
    });
  });

  it('bounds the model-facing payload by count and characters', () => {
    const view = {
      capabilities: 'known' as const,
      source: 'manifest' as const,
      count: 30,
      tools: Array.from({ length: 30 }, (_, index) => ({
        name: `tool_${index}`,
        summary: 'x'.repeat(80),
      })),
      truncated: false,
    };

    const byCount = boundCapabilityView(view, 5);
    expect(byCount.tools).toHaveLength(5);
    expect(byCount.truncated).toBe(25);

    const byChars = boundCapabilityView(view, 30, 300);
    expect(byChars.tools.length).toBeLessThan(30);
    expect(JSON.stringify(byChars).length).toBeLessThanOrEqual(300);
  });
});

describe('credential redaction', () => {
  it('redacts secrets, not the surrounding sentence', () => {
    expect(
      redactManifestText('Authorization: Bearer abcdefghijklmnop'),
    ).toContain('Authorization');
    expect(
      redactManifestText('Authorization: Bearer abcdefghijklmnop'),
    ).not.toContain('abcdefghijklmnop');
    expect(redactManifestText('api-key=sk-live-secret')).not.toContain(
      'sk-live-secret',
    );
  });
});
