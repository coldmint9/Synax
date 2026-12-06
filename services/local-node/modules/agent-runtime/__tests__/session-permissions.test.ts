import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentSessionRuntime } from '../session-runtime.js';
import {
  applySessionPermissionUpdate,
  applySessionPermissionUpdateAuthoritative,
  readSessionPermissionConfig,
  rebuildSessionPermissionRules,
  SESSION_PERMISSION_TIER_KEY,
} from '../session-permissions.js';
import { permissionTierFromRules } from '../permission-tiers.js';
import { resolvePermissionDecision } from '../permission-policy.js';
import { runtimeFacade } from '../sidecar/runtime-facade.js';
import { profileService } from '../profile-service.js';
import { agentRuntimeStore } from '../session-store.js';
import { synaxAgentProfile } from '../synax/synax-agent-profile.js';
import type { AgentSession } from '../contracts.js';
import { resetAgentRuntimeFixtures } from './agent-runtime-fixtures.js';


function parentSession(permissionTier: 'auto' | 'unrestricted', projectId: string): AgentSession {
  profileService.register(synaxAgentProfile);
  return agentSessionRuntime.create({
    projectId,
    profileId: synaxAgentProfile.id,
    prompt: 'Parent request',
    permissionTier,
  });
}
function mergeWorkerChild(parent: AgentSession): AgentSession {
  return agentSessionRuntime.create({
    projectId: parent.projectId,
    parentSessionId: parent.id,
    profileId: 'git-merge-worker',
    prompt: 'Merge one branch.',
  });
}


function workerToolRequest(
  session: AgentSession,
  toolId: string,
  category: 'task' | 'read' = 'task',
) {
  return {
    sessionId: session.id,
    category,
    internalGate: 'none' as const,
    pattern: toolId,
    rules: session.permissionRules,
    isSubSession: true,
    metadata: { toolId, args: {}, mutability: category === 'read' ? 'read' : 'task' },
  };
}


function authoritativeRuntime(): string[] {
  const patched: string[] = [];
  vi.spyOn(runtimeFacade, 'streamMode').mockReturnValue('authoritative');
  vi.spyOn(runtimeFacade, 'sessionPatch').mockImplementation(async (sessionId, _requestId, patch) => {
    patched.push(sessionId);
    const metadataPatch = patch.sessionMetadata as Record<string, unknown> | undefined;
    agentRuntimeStore.updateSession(sessionId, {
      ...(patch as Partial<AgentSession>),
      ...(metadataPatch
        ? { sessionMetadata: { ...agentRuntimeStore.getSession(sessionId).sessionMetadata, ...metadataPatch } }
        : {}),
    });
    return agentRuntimeStore.getSession(sessionId);
  });
  return patched;
}

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('session-permissions', () => {
  it('rebuilds permission rules when tier changes mid-session', () => {
    profileService.register(synaxAgentProfile);
    const session = agentSessionRuntime.create({
      projectId: 'proj-perm',
      profileId: synaxAgentProfile.id,
      prompt: 'Test permissions',
      permissionTier: 'boundary',
    });

    expect(session.permissionRules.some((rule) => rule.gate === 'shell' && rule.pattern === 'write' && rule.action === 'ask')).toBe(true);

    const updated = applySessionPermissionUpdate(session.id, { permissionTier: 'auto' });
    expect(updated.permissionRules.some((rule) => rule.gate === 'write' && rule.action === 'allow')).toBe(true);
    expect(readSessionPermissionConfig(updated.sessionMetadata).permissionTier).toBe('auto');
  });

  it('preserves always-granted rules after tier change', () => {
    profileService.register(synaxAgentProfile);
    const session = agentSessionRuntime.create({
      projectId: 'proj-perm-always',
      profileId: synaxAgentProfile.id,
      prompt: 'Always allow test',
      permissionTier: 'boundary',
    });

    agentRuntimeStore.updateSessionMetadata(session.id, {
      alwaysPermissionRules: [{ gate: 'write', pattern: 'src/*', action: 'allow', reason: 'User always allowed.' }],
    });
    const withAlways = agentRuntimeStore.updateSession(session.id, {
      permissionRules: rebuildSessionPermissionRules(
        agentRuntimeStore.getSession(session.id),
        synaxAgentProfile.permissionDefaults,
      ),
    });

    const updated = applySessionPermissionUpdate(withAlways.id, { permissionTier: 'boundary' });
    expect(updated.permissionRules.some((rule) => rule.pattern === 'src/*' && rule.action === 'allow')).toBe(true);
    expect(updated.sessionMetadata?.[SESSION_PERMISSION_TIER_KEY]).toBe('auto');
  });

  it('starts a child session at the tier its parent runs at', () => {
    const openParent = parentSession('unrestricted', 'proj-child-tier-open');
    expect(readSessionPermissionConfig(mergeWorkerChild(openParent).sessionMetadata).permissionTier)
      .toBe('unrestricted');
    const narrowParent = parentSession('auto', 'proj-child-tier-auto');
    expect(readSessionPermissionConfig(mergeWorkerChild(narrowParent).sessionMetadata).permissionTier).toBe('auto');
  });

  it('infers the inherited tier from a parent that only records its rules', () => {
    const parent = parentSession('unrestricted', 'proj-child-tier-rules');
    
    agentRuntimeStore.updateSession(parent.id, {
      sessionMetadata: { ...parent.sessionMetadata, [SESSION_PERMISSION_TIER_KEY]: undefined },
    });
    expect(readSessionPermissionConfig(agentRuntimeStore.getSession(parent.id).sessionMetadata).permissionTier)
      .toBeUndefined();
    expect(readSessionPermissionConfig(mergeWorkerChild(parent).sessionMetadata).permissionTier).toBe('unrestricted');
  });

  it("moves existing children with the parent's tier in both directions", () => {
    const parent = parentSession('auto', 'proj-child-cascade');
    const child = mergeWorkerChild(parent);
    expect(permissionTierFromRules(child.permissionRules)).toBe('auto');

    applySessionPermissionUpdate(parent.id, { permissionTier: 'unrestricted' });
    const widened = agentRuntimeStore.getSession(child.id);
    expect(readSessionPermissionConfig(widened.sessionMetadata).permissionTier).toBe('unrestricted');
    expect(permissionTierFromRules(widened.permissionRules)).toBe('unrestricted');

    applySessionPermissionUpdate(parent.id, { permissionTier: 'auto' });
    const narrowed = agentRuntimeStore.getSession(child.id);
    expect(readSessionPermissionConfig(narrowed.sessionMetadata).permissionTier).toBe('auto');
    expect(permissionTierFromRules(narrowed.permissionRules)).toBe('auto');
    expect(narrowed.permissionRules.some((rule) => rule.gate === 'delete' && rule.action === 'ask')).toBe(true);
  });

  it('carries the tier one more level down to a grandchild session', () => {
    const parent = parentSession('unrestricted', 'proj-grandchild-tier');
    const child = mergeWorkerChild(parent);
    const grandchild = mergeWorkerChild(child);
    expect(readSessionPermissionConfig(grandchild.sessionMetadata).permissionTier).toBe('unrestricted');
    expect(permissionTierFromRules(grandchild.permissionRules)).toBe('unrestricted');
  });

  it("keeps a merge worker's own tools allowed without an approval under either parent tier", () => {
    for (const tier of ['unrestricted', 'auto'] as const) {
      const child = mergeWorkerChild(parentSession(tier, `proj-worker-tools-${tier}`));
      
      
      for (const toolId of ['git.merge.worker.next', 'git.merge.worker.resolveBatch'])
        expect(resolvePermissionDecision(workerToolRequest(child, toolId, 'task'), null).action).toBe('allow');
      expect(resolvePermissionDecision(workerToolRequest(child, 'git.merge.worker.read', 'read'), null).action)
        .toBe('allow');
    }
  });

  it("moves existing children with the parent's tier on the authoritative path", async () => {
    const parent = parentSession('auto', 'proj-child-cascade-auth');
    const child = mergeWorkerChild(parent);
    const patched = authoritativeRuntime();

    await applySessionPermissionUpdateAuthoritative(parent.id, { permissionTier: 'unrestricted' });
    expect(patched).toContain(child.id);
    const widened = agentRuntimeStore.getSession(child.id);
    expect(readSessionPermissionConfig(widened.sessionMetadata).permissionTier).toBe('unrestricted');
    expect(permissionTierFromRules(widened.permissionRules)).toBe('unrestricted');
  });
});
