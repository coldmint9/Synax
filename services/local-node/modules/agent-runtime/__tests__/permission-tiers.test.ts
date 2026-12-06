import { setSessionWorkspaceRoot, clearSessionWorkspaceRoot } from '../tools/workspace.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { permissionPolicy } from '../permission-policy.js';
import { permissionRulesForTier, resolveSessionPermissionRules, sessionPolicyUpdate } from '../permission-tiers.js';
import { resetAgentRuntimeFixtures } from './agent-runtime-fixtures.js';

describe('permissionRulesForTier', () => {
  it('boundary mode allows workspace reads/edits and reviews commands', () => {
    const rules = permissionRulesForTier('boundary');

    expect(permissionPolicy.evaluate({
      sessionId: 's1',
      category: 'read',
      rules,
    }).action).toBe('allow');

    expect(permissionPolicy.evaluate({
      sessionId: 's1',
      category: 'write',
      internalGate: 'write',
      rules,
    }).action).toBe('allow');

    expect(permissionPolicy.evaluateShellCommand({
      sessionId: 's1',
      category: 'shell',
      internalGate: 'shell',
      command: 'rg foo',
      rules,
    }).action).toBe('allow');

    expect(permissionPolicy.evaluateShellCommand({
      sessionId: 's1',
      category: 'shell',
      internalGate: 'shell',
      command: 'npm test',
      rules,
    }).action).toBe('ask');

    expect(permissionPolicy.evaluate({
      sessionId: 's1',
      category: 'task',
      internalGate: 'none',
      rules,
    }).action).toBe('allow');
  });

  it('auto mode approves known local reads and asks for uncertain commands', () => {
    const rules = permissionRulesForTier('auto');

    expect(permissionPolicy.evaluateShellCommand({
      sessionId: 's1',
      category: 'shell',
      internalGate: 'shell',
      command: 'ls src',
      rules,
    }).action).toBe('allow');

    expect(permissionPolicy.evaluateShellCommand({
      sessionId: 's1',
      category: 'shell',
      internalGate: 'shell',
      command: 'npm test',
      rules,
    }).action).toBe('ask');
  });

  it('unrestricted allows all gates', () => {
    const rules = permissionRulesForTier('unrestricted');

    expect(permissionPolicy.evaluateShellCommand({
      sessionId: 's1',
      category: 'shell',
      internalGate: 'shell',
      command: 'npm test',
      rules,
    }).action).toBe('allow');
  });
});

describe('sessionPolicyUpdate', () => {
  it('tells the engine to ask nothing once the session is unrestricted', () => {
    expect(sessionPolicyUpdate(permissionRulesForTier('unrestricted'))).toEqual({
      access: 'workspaceWrite',
      unrestricted: true,
      approval: 'never',
      rules: [{ pattern: '*', action: 'allow' }],
    });
  });

  it('leaves a narrowed session to the engine failsafe instead of widening it', () => {
    
    
    expect(sessionPolicyUpdate(permissionRulesForTier('auto'))).toEqual({
      access: 'workspaceWrite',
      unrestricted: false,
      approval: 'onRisk',
      rules: [],
    });
  });

  it('carries a denied write as read-only access', () => {
    const rules = resolveSessionPermissionRules([], {
      permissionTier: 'unrestricted',
      permissionOverrides: { write: 'deny' },
    });

    expect(sessionPolicyUpdate(rules)).toMatchObject({
      access: 'readOnly',
      unrestricted: true,
    });
  });
});

describe('resolveSessionPermissionRules', () => {
  beforeEach(async () => { await resetAgentRuntimeFixtures(); });

  it('keeps a session deny over an unrestricted tier', () => {
    
    const rules = resolveSessionPermissionRules([], {
      permissionTier: 'unrestricted',
      permissionOverrides: { write: 'deny', delete: 'deny', shell: 'deny' },
    });

    expect(permissionPolicy.evaluate({
      sessionId: 's1',
      category: 'write',
      internalGate: 'write',
      rules,
    }).action).toBe('deny');

    
    expect(permissionPolicy.evaluate({
      sessionId: 's1',
      category: 'write',
      internalGate: 'delete',
      rules,
    }).action).toBe('deny');

    expect(permissionPolicy.evaluateShellCommand({
      sessionId: 's1',
      category: 'shell',
      internalGate: 'shell',
      command: 'ls src',
      rules,
    }).action).toBe('deny');

    
    expect(permissionPolicy.evaluate({
      sessionId: 's1',
      category: 'read',
      rules,
    }).action).toBe('allow');
  });

  it('prefers permissionTier over profile defaults', () => {
    const rules = resolveSessionPermissionRules(
      [{ gate: 'write', pattern: '*', action: 'ask', reason: 'profile default' }],
      { permissionTier: 'auto' },
    );

    expect(permissionPolicy.evaluate({
      sessionId: 's1',
      category: 'write',
      internalGate: 'write',
      rules,
    }).action).toBe('allow');
  });
});

beforeEach(() => setSessionWorkspaceRoot('s1', process.cwd()));
afterEach(() => clearSessionWorkspaceRoot('s1'));
