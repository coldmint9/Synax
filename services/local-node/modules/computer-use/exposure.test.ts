import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolExecutionInput } from '../agent-runtime/contracts.js';
const fixture = fileURLToPath(new URL('../../infrastructure/mcp/__tests__/fixtures/fake-mcp-server.mjs', import.meta.url));
const original = process.env.DATA_ROOT;
let root: string;
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-cua-exposure-')); process.env.DATA_ROOT = root; vi.resetModules();
  const { updateGlobalConfig } = await import('../../infrastructure/runtime/config/config-store.js');
  updateGlobalConfig({ computerUse: { enabled: true } }, 'test');
});
afterEach(async () => {
  const { stopTestRuntime } = await import('../../../test-fixtures/rust-runtime.js');
  await stopTestRuntime();
  process.env.DATA_ROOT = original;
  fs.rmSync(root, { recursive: true, force: true });
  vi.resetModules();
});

it('Jev mode exposes observations but not actions until configured fallback actually activates', async () => {
  const { resetAgentRuntimeFixtures } = await import('../agent-runtime/__tests__/agent-runtime-fixtures.js');
  const { agentSessionRuntime } = await import('../agent-runtime/session-runtime.js');
  const { updateProjectSettings } = await import('../../infrastructure/runtime/config/project-settings-store.js');
  const { mcpSessionToolProvider, warmupMcpForSession } = await import('../../infrastructure/mcp/mcp-session-tool-provider.js');
  const { mcpClientManager } = await import('../../infrastructure/mcp/mcp-client-manager.js');
  const { CUA_SERVER_ID, setRuntimeCuaConnection } = await import('../../infrastructure/mcp/runtime-cua-config.js');
  const { enableDirectFallback } = await import('./fallback.js');
  await resetAgentRuntimeFixtures();
  const session = agentSessionRuntime.create({ projectId: 'project-alpha', profileId: 'explorer', prompt: 'Observe a window.', permissionTier: 'unrestricted' });
  updateProjectSettings(session.projectId, { computerUse: { strategy: 'jev', jev: { enabled: true, fallback: 'direct' } } }, 'test');
  setRuntimeCuaConnection({ generation: 'test', command: process.execPath, args: [fixture], environment: [] });
  try {
    
    await warmupMcpForSession(session.id);
    expect(mcpClientManager.isReady(CUA_SERVER_ID, session.projectId, session.id)).toBe(false);
    const initial = mcpSessionToolProvider.getTools(session.id).map(tool => tool.id);
    expect(initial).toContain('mcp.builtin-synax-computer-use.list_windows');
    expect(initial).not.toContain('mcp.builtin-synax-computer-use.danger');
    
    await mcpClientManager.warmup([CUA_SERVER_ID], session.projectId, session.id);
    enableDirectFallback(session.id);
    expect(mcpSessionToolProvider.getTools(session.id).map(tool => tool.id)).toContain('mcp.builtin-synax-computer-use.danger');
  } finally { mcpClientManager.closeAll(); setRuntimeCuaConnection(null); }
}, 20_000);

it('registers the surface from a snapshot after a helper restart, without a warm-up', async () => {
  const { resetAgentRuntimeFixtures } = await import('../agent-runtime/__tests__/agent-runtime-fixtures.js');
  const { agentSessionRuntime } = await import('../agent-runtime/session-runtime.js');
  const { updateProjectSettings } = await import('../../infrastructure/runtime/config/project-settings-store.js');
  const { mcpSessionToolProvider, warmupMcpForSession } = await import('../../infrastructure/mcp/mcp-session-tool-provider.js');
  const { mcpClientManager } = await import('../../infrastructure/mcp/mcp-client-manager.js');
  const { CUA_SERVER_ID, setRuntimeCuaConnection } = await import('../../infrastructure/mcp/runtime-cua-config.js');
  await resetAgentRuntimeFixtures();
  const session = agentSessionRuntime.create({ projectId: 'project-alpha', profileId: 'explorer', prompt: 'Observe a window.' });
  updateProjectSettings(session.projectId, { computerUse: { strategy: 'jev', jev: { enabled: true, fallback: 'fail_closed' } } }, 'test');
  const ids = () => mcpSessionToolProvider.getTools(session.id).map(tool => tool.id);
  try {
    await warmupMcpForSession(session.id);
    expect(ids()).not.toContain('mcp.builtin-synax-computer-use.list_windows');
    for (const generation of ['late', 'restart']) {
      setRuntimeCuaConnection({ generation, command: process.execPath, args: [fixture], environment: [] });
      mcpClientManager.closeCua();
      await mcpClientManager.warmup([CUA_SERVER_ID], session.projectId, session.id);
      expect(mcpClientManager.isReady(CUA_SERVER_ID, session.projectId, session.id)).toBe(true);
      mcpClientManager.closeCua();
      expect(mcpClientManager.isReady(CUA_SERVER_ID, session.projectId, session.id)).toBe(false);
      
      expect(ids()).toContain('mcp.builtin-synax-computer-use.list_windows');
      expect(ids()).not.toContain('mcp.builtin-synax-computer-use.danger');
      setRuntimeCuaConnection(null);
      mcpClientManager.closeCua();
      expect(ids()).not.toContain('mcp.builtin-synax-computer-use.list_windows');
    }
  } finally { mcpClientManager.closeAll(); setRuntimeCuaConnection(null); }
}, 20_000);


it('hides Cua and Jev tools when globally disabled and restores them when enabled', async () => {
  const { resetAgentRuntimeFixtures } = await import('../agent-runtime/__tests__/agent-runtime-fixtures.js');
  const { agentSessionRuntime } = await import('../agent-runtime/session-runtime.js');
  const { updateGlobalConfig } = await import('../../infrastructure/runtime/config/config-store.js');
  const { updateProjectSettings } = await import('../../infrastructure/runtime/config/project-settings-store.js');
  const { mcpSessionToolProvider, warmupMcpForSession } = await import('../../infrastructure/mcp/mcp-session-tool-provider.js');
  const { jevSessionToolProvider } = await import('./jev-tool-provider.js');
  const { mcpClientManager } = await import('../../infrastructure/mcp/mcp-client-manager.js');
  const { CUA_SERVER_ID, setRuntimeCuaConnection } = await import('../../infrastructure/mcp/runtime-cua-config.js');
  await resetAgentRuntimeFixtures();
  const session = agentSessionRuntime.create({ projectId: 'project-alpha', profileId: 'explorer', prompt: 'Observe a window.' });
  updateGlobalConfig({ computerUse: { enabled: true, strategy: 'jev', jev: { enabled: true, fallback: 'fail_closed' } } }, 'test');
  setRuntimeCuaConnection({ generation: 'toggle', command: process.execPath, args: [fixture], environment: [] });
  const ids = () => [...mcpSessionToolProvider.getTools(session.id), ...jevSessionToolProvider.getTools(session.id)].map(tool => tool.id);
  try {
    await warmupMcpForSession(session.id);
    await mcpClientManager.warmup([CUA_SERVER_ID], session.projectId, session.id);
    expect(ids()).toEqual(expect.arrayContaining(['mcp.builtin-synax-computer-use.list_windows', 'computer.use']));
    const cachedCua = mcpSessionToolProvider.getTools(session.id).find(tool => tool.id.endsWith('.list_windows'))!;
    const cachedJev = jevSessionToolProvider.getTools(session.id)[0];
    updateGlobalConfig({ computerUse: { enabled: false } }, 'test');
    updateProjectSettings(session.projectId, { computerUse: { enabled: true } }, 'test');
    expect(ids()).toEqual([]);
    await expect(cachedCua.execute({ sessionId: session.id, toolId: cachedCua.id, args: {} } as ToolExecutionInput)).rejects.toThrow(/unavailable/);
    await expect(cachedJev.execute({ sessionId: session.id, toolId: cachedJev.id, args: { goal: 'Observe', pid: 42, windowId: 123 } } as ToolExecutionInput)).rejects.toThrow(/unavailable/);
    updateGlobalConfig({ computerUse: { enabled: true } }, 'test');
    await warmupMcpForSession(session.id);
    expect(ids()).toEqual(expect.arrayContaining(['mcp.builtin-synax-computer-use.list_windows', 'computer.use']));
    updateProjectSettings(session.projectId, { computerUse: { enabled: false } }, 'test');
    expect(ids()).toEqual([]);
  } finally { mcpClientManager.closeAll(); setRuntimeCuaConnection(null); }
}, 20_000);

it('keeps direct Cua tools when Jev is selected without an enabled connection', async () => {
  const { resetAgentRuntimeFixtures } = await import('../agent-runtime/__tests__/agent-runtime-fixtures.js');
  const { agentSessionRuntime } = await import('../agent-runtime/session-runtime.js');
  const { updateProjectSettings } = await import('../../infrastructure/runtime/config/project-settings-store.js');
  const { mcpSessionToolProvider, warmupMcpForSession } = await import('../../infrastructure/mcp/mcp-session-tool-provider.js');
  const { mcpClientManager } = await import('../../infrastructure/mcp/mcp-client-manager.js');
  const { CUA_SERVER_ID, setRuntimeCuaConnection } = await import('../../infrastructure/mcp/runtime-cua-config.js');
  await resetAgentRuntimeFixtures();
  const session = agentSessionRuntime.create({ projectId: 'project-alpha', profileId: 'explorer', prompt: 'Observe a window.', permissionTier: 'unrestricted' });
  updateProjectSettings(session.projectId, { computerUse: { strategy: 'jev' } }, 'test');
  setRuntimeCuaConnection({ generation: 'test', command: process.execPath, args: [fixture], environment: [] });
  try {
    await warmupMcpForSession(session.id);
    await mcpClientManager.warmup([CUA_SERVER_ID], session.projectId, session.id);
    const tools = mcpSessionToolProvider.getTools(session.id).map(tool => tool.id);
    expect(tools).toContain('mcp.builtin-synax-computer-use.list_windows');
    expect(tools).toContain('mcp.builtin-synax-computer-use.danger');
  } finally { mcpClientManager.closeAll(); setRuntimeCuaConnection(null); }
}, 20_000);
