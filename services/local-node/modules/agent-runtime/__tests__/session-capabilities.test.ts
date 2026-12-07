import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { updateGlobalConfig } from '../../../infrastructure/runtime/config/config-store.js';
import { captureMcpToolManifest } from '../../../infrastructure/mcp/mcp-tool-manifest.js';
import { agentSessionRuntime } from '../session-runtime.js';
import { resolveSessionCapabilities } from '../session-capabilities.js';
import { ensureSynaxAgentRegistered } from '../synax/index.js';
import { clearSessionFileReads, recordSessionFileRead } from '../read-tracker.js';
import { fileWriteTool } from '../tools/file-write.js';
import { setSessionWorkspaceRoot } from '../tools/workspace.js';
import { explorerSessionInput, executorInput, resetAgentRuntimeFixtures } from './agent-runtime-fixtures.js';

describe('resolveSessionCapabilities', () => {
  beforeEach(async () => {
    await resetAgentRuntimeFixtures();
  });

  it('returns profile-scoped tools and active skills for explorer sessions', () => {
    const session = agentSessionRuntime.create(explorerSessionInput);
    const caps = resolveSessionCapabilities(session.id);

    expect(caps.profile.id).toBe('explorer');
    expect(caps.tools.available.map((tool) => tool.id)).toEqual(
      expect.arrayContaining([
        'bash',
        'rg',
        'rg',
        'skill.load',
      ]),
    );
    expect(caps.tools.available.some((tool) => tool.id === 'file.write')).toBe(false);
    expect(caps.tools.visible).toEqual(caps.tools.available);
    expect(caps.skills.active).toEqual([]);
    expect(caps.skills.candidates.map((skill) => skill.id)).toEqual(expect.arrayContaining(['synax-builtin/synax-explore']));
    expect(caps.skills.candidates.some((skill) => skill.id.endsWith('/visualize'))).toBe(true);
    expect(caps.skills.candidates.some((skill) => skill.id.includes('interactive-artifacts'))).toBe(false);
  });

  it('exposes write tools for executor from the start', () => {
    const session = agentSessionRuntime.create(executorInput);
    const caps = resolveSessionCapabilities(session.id);

    expect(caps.tools.visible.some((tool) => tool.id === 'file.write')).toBe(true);
    expect(caps.tools.visible.some((tool) => tool.id === 'task.create')).toBe(true);
    expect(caps.tools.visible.some((tool) => tool.id === 'file.edit')).toBe(true);
    expect(caps.tools.visible.some((tool) => tool.id === 'file.multi_edit')).toBe(true);
  });
});

describe('read-before-write', () => {
  beforeEach(async () => {
    await resetAgentRuntimeFixtures();
  });

  it('auto-reads an unread existing file instead of blocking file.write', async () => {
    const session = agentSessionRuntime.create(executorInput);
    clearSessionFileReads(session.id);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-write-guard-'));
    const relPath = 'write-guard-test.txt';
    const filePath = path.join(tmpDir, relPath);
    fs.writeFileSync(filePath, 'original', 'utf8');
    setSessionWorkspaceRoot(session.id, tmpDir);

    try {
      const executeWrite = () => fileWriteTool.execute({
        sessionId: session.id, runId: null, stepId: null, toolCallId: 'write-guard',
        toolId: 'file.write', category: 'write', mutability: 'write',
        args: { path: relPath, content: 'updated' },
      });
      const first = await executeWrite();
      expect(first.displaySummary).toContain('Wrote');
      expect(first.result).toMatchObject({ implicitRead: true });
      expect(fs.readFileSync(filePath, 'utf8')).toBe('updated');

      
      recordSessionFileRead(session.id, relPath);
      const second = await executeWrite();
      expect(second.result).not.toMatchObject({ implicitRead: true });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('session MCP capabilities', () => {
  let dir: string;

  beforeEach(async () => {
    await resetAgentRuntimeFixtures();
    ensureSynaxAgentRegistered();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-mcp-'));
  });

  afterEach(() => {
    updateGlobalConfig({ mcpServers: [] }, 'test');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lists an unmounted server with its cached capability evidence', () => {
    const docs = {
      id: 'docs',
      name: 'Docs',
      command: 'noop',
      cwd: dir,
      enabled: true,
    };
    updateGlobalConfig({ mcpServers: [docs] }, 'test');
    captureMcpToolManifest(
      docs,
      [
        {
          name: 'search_manuals',
          description: 'Search product manuals and internal documents.',
        },
      ],
      'live',
    );

    const session = agentSessionRuntime.create({
      projectId: 'project-alpha',
      profileId: 'synax',
      prompt: 'Capability projection',
      permissionTier: 'unrestricted',
      mcpServerIds: [],
    });
    const capabilities = resolveSessionCapabilities(session.id);
    const summary = capabilities.mcp.servers.find(
      (server) => server.id === 'docs',
    );

    expect(summary).toMatchObject({
      id: 'docs',
      mounted: false,
      mountable: true,
      capabilities: 'known',
      capabilityCount: 1,
      capabilitySource: 'manifest',
    });
    expect(summary?.tools).toEqual([
      {
        name: 'search_manuals',
        summary: 'Search product manuals and internal documents.',
      },
    ]);
    expect(summary?.toolCount).toBe(0);
  });

  it('marks an unavailable configured server as not mountable', () => {
    updateGlobalConfig(
      {
        mcpServers: [
          {
            id: 'docs',
            name: 'Docs',
            command: 'noop',
            enabled: false,
            unavailableReason: 'Install uv.',
          },
        ],
      },
      'test',
    );

    const session = agentSessionRuntime.create({
      projectId: 'project-alpha',
      profileId: 'synax',
      prompt: 'Capability projection',
      permissionTier: 'unrestricted',
    });
    const summary = resolveSessionCapabilities(session.id).mcp.servers.find(
      (server) => server.id === 'docs',
    );

    expect(summary).toMatchObject({
      id: 'docs',
      enabled: false,
      mounted: false,
      mountable: false,
      capabilities: 'unknown',
      capabilitySource: 'none',
    });
  });
});
