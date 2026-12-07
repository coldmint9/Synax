import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolExecutionInput } from '../agent-runtime/contracts.js';
const fixture = fileURLToPath(new URL('../../infrastructure/mcp/__tests__/fixtures/fake-mcp-server.mjs', import.meta.url));
const saved = { root: process.env.DATA_ROOT, mock: process.env.SYNAX_JEV_MOCK, key: process.env.TYPESAFE_API_KEY };
let root: string;
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-jev-tool-'));
  process.env.DATA_ROOT = root; process.env.SYNAX_JEV_MOCK = '1'; delete process.env.TYPESAFE_API_KEY;
  vi.resetModules();
  const { updateGlobalConfig } = await import('../../infrastructure/runtime/config/config-store.js');
  updateGlobalConfig({ computerUse: { enabled: true } }, 'test');
});
afterEach(async () => {
  const { stopTestRuntime } = await import('../../../test-fixtures/rust-runtime.js');
  await stopTestRuntime();
  process.env.DATA_ROOT = saved.root; process.env.SYNAX_JEV_MOCK = saved.mock; process.env.TYPESAFE_API_KEY = saved.key;
  fs.rmSync(root, { recursive: true, force: true }); vi.resetModules();
});

it('reports degraded CUA observations instead of hiding them as abstain', async () => {
  const { describeCuaObservationFailure } = await import('./jev-tool-provider.js');
  expect(describeCuaObservationFailure({ degraded: true, reason: 'ax_window_unresolved' }))
    .toContain('ax_window_unresolved');
  expect(describeCuaObservationFailure({ degraded: false, elements: [] })).toBeNull();
});

it('resolves a goal that names one element and runs that action without API credentials', async () => {
  const { resetAgentRuntimeFixtures } = await import('../agent-runtime/__tests__/agent-runtime-fixtures.js');
  const { agentSessionRuntime } = await import('../agent-runtime/session-runtime.js');
  const { updateProjectSettings } = await import('../../infrastructure/runtime/config/project-settings-store.js');
  const { jevSessionToolProvider } = await import('./jev-tool-provider.js');
  const { mcpClientManager } = await import('../../infrastructure/mcp/mcp-client-manager.js');
  const { setRuntimeCuaConnection } = await import('../../infrastructure/mcp/runtime-cua-config.js');
  await resetAgentRuntimeFixtures();
  const session = agentSessionRuntime.create({ projectId: 'project-alpha', profileId: 'explorer', prompt: 'Press OK.' });
  updateProjectSettings(session.projectId, { computerUse: { strategy: 'jev', jev: { enabled: true, fallback: 'fail_closed' } } }, 'test');
  setRuntimeCuaConnection({ generation: 'test', command: process.execPath, args: [fixture], environment: [] });
  try {
    const tool = jevSessionToolProvider.getTools(session.id)[0];
    expect(tool?.id).toBe('computer.use');
    const result = await tool.execute({ sessionId: session.id, toolId: 'computer.use', args: { goal: 'Press OK', pid: 42, windowId: 123 } } as ToolExecutionInput);
    expect(result.result).toMatchObject({
      acted: true, scope: 'window', route: 'semantic', selected: 'click_1',
      decidedBy: 'goal_match', rounds: 1, verification: 'fresh_observation',
    });
  } finally { mcpClientManager.closeAll(); setRuntimeCuaConnection(null); }
}, 20_000);

it('lets the judge pick the action when the goal does not name an element', async () => {
  const { resetAgentRuntimeFixtures } = await import('../agent-runtime/__tests__/agent-runtime-fixtures.js');
  const { agentSessionRuntime } = await import('../agent-runtime/session-runtime.js');
  const { updateProjectSettings } = await import('../../infrastructure/runtime/config/project-settings-store.js');
  const { jevSessionToolProvider } = await import('./jev-tool-provider.js');
  const { mcpClientManager } = await import('../../infrastructure/mcp/mcp-client-manager.js');
  const { setRuntimeCuaConnection } = await import('../../infrastructure/mcp/runtime-cua-config.js');
  await resetAgentRuntimeFixtures();
  const session = agentSessionRuntime.create({ projectId: 'project-alpha', profileId: 'explorer', prompt: 'Confirm the dialog.' });
  updateProjectSettings(session.projectId, { computerUse: { strategy: 'jev', jev: { enabled: true, fallback: 'fail_closed' } } }, 'test');
  setRuntimeCuaConnection({ generation: 'test', command: process.execPath, args: [fixture], environment: [] });
  try {
    const tool = jevSessionToolProvider.getTools(session.id)[0];
    const result = await tool.execute({ sessionId: session.id, toolId: 'computer.use', args: { goal: 'Confirm the dialog', pid: 42, windowId: 123 } } as ToolExecutionInput);
    expect(result.result).toMatchObject({ acted: true, selected: 'click_1', decidedBy: 'jev', rounds: 1, verification: 'fresh_observation' });
  } finally { mcpClientManager.closeAll(); setRuntimeCuaConnection(null); }
}, 20_000);

it('re-grounds Jev on the primary desktop when the window observation is degraded', async () => {
  const { resetAgentRuntimeFixtures } = await import('../agent-runtime/__tests__/agent-runtime-fixtures.js');
  const { agentSessionRuntime } = await import('../agent-runtime/session-runtime.js');
  const { updateProjectSettings } = await import('../../infrastructure/runtime/config/project-settings-store.js');
  const { jevSessionToolProvider } = await import('./jev-tool-provider.js');
  const { mcpClientManager } = await import('../../infrastructure/mcp/mcp-client-manager.js');
  const { setRuntimeCuaConnection } = await import('../../infrastructure/mcp/runtime-cua-config.js');
  await resetAgentRuntimeFixtures();
  const session = agentSessionRuntime.create({ projectId: 'project-alpha', profileId: 'explorer', prompt: 'Continue.' });
  updateProjectSettings(session.projectId, { computerUse: { strategy: 'jev', jev: { enabled: true, fallback: 'fail_closed' }, perception: 'auto' } }, 'test');
  setRuntimeCuaConnection({ generation: 'test', command: process.execPath, args: [fixture], environment: [{ name: 'MCP_FIXTURE_WINDOW_DEGRADED', value: '1' }] });
  try {
    const tool = jevSessionToolProvider.getTools(session.id)[0];
    const result = await tool.execute({ sessionId: session.id, toolId: 'computer.use', args: { goal: 'Continue', pid: 42, windowId: 123 } } as ToolExecutionInput);
    expect(result.result).toMatchObject({ acted: true, scope: 'desktop', route: 'desktop-pixel', selected: 'desktop_visual_0', verification: 'fresh_observation' });
    expect(result.result).toMatchObject({
      action: {
        clicked: {
          target: { kind: 'desktop', display_id: 'primary' },
          scope: 'desktop',
          x: 50,
          y: 60,
          capture_id: 'fixture-desktop-capture',
          delivery_mode: 'background',
        },
      },
    });
  } finally { mcpClientManager.closeAll(); setRuntimeCuaConnection(null); }
}, 20_000);

it('refuses the downgraded desktop pixel route when perception is off', async () => {
  const { resetAgentRuntimeFixtures } = await import('../agent-runtime/__tests__/agent-runtime-fixtures.js');
  const { agentSessionRuntime } = await import('../agent-runtime/session-runtime.js');
  const { updateProjectSettings } = await import('../../infrastructure/runtime/config/project-settings-store.js');
  const { jevSessionToolProvider } = await import('./jev-tool-provider.js');
  const { mcpClientManager } = await import('../../infrastructure/mcp/mcp-client-manager.js');
  const { setRuntimeCuaConnection } = await import('../../infrastructure/mcp/runtime-cua-config.js');
  await resetAgentRuntimeFixtures();
  const session = agentSessionRuntime.create({ projectId: 'project-alpha', profileId: 'explorer', prompt: 'Continue.' });
  updateProjectSettings(session.projectId, { computerUse: { strategy: 'jev', jev: { enabled: true, fallback: 'fail_closed' } } }, 'test');
  setRuntimeCuaConnection({ generation: 'test', command: process.execPath, args: [fixture], environment: [{ name: 'MCP_FIXTURE_WINDOW_DEGRADED', value: '1' }] });
  try {
    const tool = jevSessionToolProvider.getTools(session.id)[0];
    await expect(tool.execute({ sessionId: session.id, toolId: 'computer.use', args: { goal: 'Continue', pid: 42, windowId: 123 } } as ToolExecutionInput))
      .rejects.toThrow(/ax_window_unresolved[\s\S]*needs visual perception/);
  } finally { mcpClientManager.closeAll(); setRuntimeCuaConnection(null); }
}, 20_000);

it('keeps the actionable window observation error when the desktop fallback is unavailable', async () => {
  const { resetAgentRuntimeFixtures } = await import('../agent-runtime/__tests__/agent-runtime-fixtures.js');
  const { agentSessionRuntime } = await import('../agent-runtime/session-runtime.js');
  const { updateProjectSettings } = await import('../../infrastructure/runtime/config/project-settings-store.js');
  const { jevSessionToolProvider } = await import('./jev-tool-provider.js');
  const { mcpClientManager } = await import('../../infrastructure/mcp/mcp-client-manager.js');
  const { setRuntimeCuaConnection } = await import('../../infrastructure/mcp/runtime-cua-config.js');
  await resetAgentRuntimeFixtures();
  const session = agentSessionRuntime.create({ projectId: 'project-alpha', profileId: 'explorer', prompt: 'Continue.' });
  updateProjectSettings(session.projectId, { computerUse: { strategy: 'jev', jev: { enabled: true, fallback: 'fail_closed' }, perception: 'auto' } }, 'test');
  setRuntimeCuaConnection({ generation: 'test', command: process.execPath, args: [fixture], environment: [
    { name: 'MCP_FIXTURE_WINDOW_DEGRADED', value: '1' },
    { name: 'MCP_FIXTURE_DESKTOP_UNAVAILABLE', value: '1' },
  ] });
  try {
    const tool = jevSessionToolProvider.getTools(session.id)[0];
    await expect(tool.execute({ sessionId: session.id, toolId: 'computer.use', args: { goal: 'Continue', pid: 42, windowId: 123 } } as ToolExecutionInput))
      .rejects.toThrow(/degraded mode[\s\S]*ax_window_unresolved/);
  } finally { mcpClientManager.closeAll(); setRuntimeCuaConnection(null); }
}, 20_000);
