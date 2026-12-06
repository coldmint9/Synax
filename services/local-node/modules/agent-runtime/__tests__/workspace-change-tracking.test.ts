import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentSessionRuntime } from '../session-runtime.js';
import { agentRuntimeStore as store } from '../session-store.js';
import { ToolRegistry } from '../tool-registry.js';
import { workStore } from '../work-store.js';
import * as fingerprints from '../work-fingerprint.js';
import { ensureSynaxAgentRegistered } from '../synax/index.js';
import { clearSessionWorkspaceRoot, setSessionWorkspaceRoot } from '../tools/workspace.js';
import { resetAgentRuntimeFixtures } from './agent-runtime-fixtures.js';
import { openWithdrawnToolsForTests } from '../withdrawn-tools.js';

let root: string;
let sessionId: string;
let registry: ToolRegistry;

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
  
  openWithdrawnToolsForTests();
  ensureSynaxAgentRegistered();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-change-tracking-'));
  fs.writeFileSync(path.join(root, 'source.ts'), 'original\n');
  const session = agentSessionRuntime.create({ projectId: 'project-alpha', profileId: 'synax',
    prompt: 'Verify edits', permissionTier: 'unrestricted', sessionMetadata: { mode: 'goal' } });
  sessionId = session.id;
  setSessionWorkspaceRoot(sessionId, root);
  store.updateSession(sessionId, { status: 'running' });
  store.updateSessionMetadata(sessionId, { plan: { status: 'approved', acceptanceCriteria: ['Check passes'] } });
  const work = workStore.create(sessionId, 'Verify edits');
  work.acceptanceCriteria = ['Check passes'];
  workStore.save(work);
  registry = new ToolRegistry();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await store.flush();
  clearSessionWorkspaceRoot(sessionId);
  fs.rmSync(root, { recursive: true, force: true });
});

describe('workspace change tracking without per-command fingerprints', () => {
  it('executes inspections without scanning or changing the work version', async () => {
    const scan = vi.spyOn(fingerprints, 'workspaceFingerprint');
    for (const command of ['pwd', 'ls', 'cat source.ts']) {
      const result = await registry.execute(sessionId, 'bash', { command, timeoutMs: 5_000 });
      expect(result.record.status, result.record.error ?? '').toBe('completed');
    }
    expect(scan).not.toHaveBeenCalled();
    expect(workStore.current(sessionId)).toMatchObject({ hasChanges: false, changeVersion: 0 });
    expect(workStore.current(sessionId)?.workspaceDirty).not.toBe(true);
  });

  it('marks work dirty for opaque commands without scanning or bumping the change version', async () => {
    const scan = vi.spyOn(fingerprints, 'workspaceFingerprint');
    for (const command of ['true', 'printf ok', 'true']) {
      const result = await registry.execute(sessionId, 'bash', { command, timeoutMs: 5_000 });
      expect(result.record.status, result.record.error ?? '').toBe('completed');
    }
    expect(scan).not.toHaveBeenCalled();
    expect(workStore.current(sessionId)).toMatchObject({ workspaceDirty: true, changeVersion: 0, hasChanges: false });
  });

  it('tracks write, edit and delete paths directly without scanning', async () => {
    const scan = vi.spyOn(fingerprints, 'workspaceFingerprint');
    const written = await registry.execute(sessionId, 'file.write', { path: 'new.ts', content: 'created\n' });
    expect(written.record.status, written.record.error ?? '').toBe('completed');
    const edited = await registry.execute(sessionId, 'file.edit', {
      file_path: 'new.ts',
      old_string: 'created\n',
      new_string: 'updated\n',
    });
    expect(edited.record.status, edited.record.error ?? '').toBe('completed');
    const removed = await registry.execute(sessionId, 'file.delete', { path: 'new.ts' });
    expect(removed.record.status, removed.record.error ?? '').toBe('completed');
    expect(workStore.current(sessionId)).toMatchObject({ hasChanges: true, changeVersion: 3, changedPaths: ['new.ts'] });
    expect(scan).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(root, 'new.ts'))).toBe(false);
  });

  it('retains dirty state and detects partial shell writes even when execution throws', async () => {
    const scan = vi.spyOn(fingerprints, 'workspaceFingerprint');
    registry.register({ ...registry.get('bash'), execute: () => {
      fs.writeFileSync(path.join(root, 'source.ts'), 'partial edit\n');
      throw new Error('command interrupted after writing');
    } });
    const result = await registry.execute(sessionId, 'bash', { command: 'opaque-command', timeoutMs: 5_000 });
    expect(result.record.status).toBe('failed');
    expect(workStore.current(sessionId)).toMatchObject({ workspaceDirty: true, changeVersion: 0 });
    expect(scan).not.toHaveBeenCalled();
  });

  it('does not mark work dirty for rejected tool arguments', async () => {
    const scan = vi.spyOn(fingerprints, 'workspaceFingerprint');
    const result = await registry.execute(sessionId, 'file.write', { path: 'new.ts', content: 123 });
    expect(result.record.status).toBe('failed');
    expect(workStore.current(sessionId)?.workspaceDirty).not.toBe(true);
    expect(workStore.current(sessionId)?.changeVersion).toBe(0);
    expect(scan).not.toHaveBeenCalled();
  });

  it.each([true, false])('does not scan MCP calls and honors declared read-only metadata (%s)', async readOnly => {
    const scan = vi.spyOn(fingerprints, 'workspaceFingerprint');
    registry.register({ id: 'mcp.fixture', label: 'Fixture', description: 'Fixture tool',
      category: 'mcp', mutability: 'read', resumeBehavior: 'auto', codeModeReadOnly: readOnly,
      execute: () => ({ result: { ok: true }, displaySummary: 'Done', artifacts: [] }) });
    const result = await registry.execute(sessionId, 'mcp.fixture', {});
    expect(result.record.status, result.record.error ?? '').toBe('completed');
    expect(Boolean(workStore.current(sessionId)?.workspaceDirty)).toBe(!readOnly);
    expect(scan).not.toHaveBeenCalled();
  });



});
