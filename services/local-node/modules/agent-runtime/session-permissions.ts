import { runtimeTransaction } from './runtime-transaction.js';
import { z } from 'zod';
import type {
  AgentSession,
  PermissionOverrides,
  PermissionRule,
  PermissionTier,
  PermissionTierInput,
} from './contracts.js';
import { permissionTierSchema, permissionOverridesSchema } from './contracts.js';
import { profileService } from './profile-service.js';
import {
  canonicalPermissionTier,
  permissionTierFromRules,
  resolveSessionPermissionRules,
  sessionPolicyUpdate,
} from './permission-tiers.js';
import { agentRuntimeStore } from './session-store.js';
import { nowIso } from './runtime-ids.js';
import { answerEnginePermissionIfOwned } from './session-engine-answers.js';
import { runtimeSessionControl } from './sidecar/runtime-session-control.js';
import { logger } from '../../infrastructure/runtime/logger.js';
import { subagentRestrictions } from './subagent-profile.js';
import type { SubagentProfileConfig } from './subagent-config.js';

export const SESSION_PERMISSION_TIER_KEY = 'permissionTier';
export const SESSION_PERMISSION_OVERRIDES_KEY = 'permissionOverrides';
export const SESSION_ALWAYS_PERMISSION_RULES_KEY = 'alwaysPermissionRules';

const permissionRuleSchema = z.object({
  gate: z.string(),
  pattern: z.string(),
  action: z.enum(['allow', 'ask', 'deny']),
  reason: z.string().optional(),
});

export interface SessionPermissionConfig {
  permissionTier?: PermissionTier;
  permissionOverrides?: PermissionOverrides;
  alwaysPermissionRules: PermissionRule[];
}

export const updateSessionPermissionRequestSchema = z.object({
  permissionTier: permissionTierSchema.optional(),
  permissionOverrides: permissionOverridesSchema.optional(),
});





export type UpdateSessionPermissionRequest = z.input<
  typeof updateSessionPermissionRequestSchema
>;

export function readSessionPermissionConfig(
  metadata: Record<string, unknown> | null | undefined,
): SessionPermissionConfig {
  const tier = metadata?.[SESSION_PERMISSION_TIER_KEY];
  const overrides = metadata?.[SESSION_PERMISSION_OVERRIDES_KEY];
  const alwaysRaw = metadata?.[SESSION_ALWAYS_PERMISSION_RULES_KEY];
  const parsedTier = permissionTierSchema.safeParse(tier);
  const parsedOverrides = permissionOverridesSchema.safeParse(overrides);
  const parsedAlways = z.array(permissionRuleSchema).safeParse(alwaysRaw);
  return {
    permissionTier: parsedTier.success ? parsedTier.data : undefined,
    permissionOverrides: parsedOverrides.success ? parsedOverrides.data : undefined,
    alwaysPermissionRules: parsedAlways.success ? parsedAlways.data as PermissionRule[] : [],
  };
}









export function resolveInheritedPermissionTier(
  parent: AgentSession | null | undefined,
): PermissionTier | undefined {
  if (!parent) return undefined;
  return (
    readSessionPermissionConfig(parent.sessionMetadata).permissionTier ??
    permissionTierFromRules(parent.permissionRules ?? [])
  );
}








function permissionChangeForChild(
  child: AgentSession,
  permissionTier: PermissionTier | undefined,
): {
  metadataPatch: Record<string, unknown>;
  sessionMetadata: Record<string, unknown>;
  permissionRules: PermissionRule[];
} {
  const metadataPatch: Record<string, unknown> =
    permissionTier === undefined
      ? {}
      : { [SESSION_PERMISSION_TIER_KEY]: permissionTier };
  const sessionMetadata = { ...(child.sessionMetadata ?? {}), ...metadataPatch };
  return {
    metadataPatch,
    sessionMetadata,
    permissionRules: rebuildSessionPermissionRules(
      { ...child, sessionMetadata },
      profileService.getForSession(child).permissionDefaults,
    ),
  };
}

export function rebuildSessionPermissionRules(
  session: AgentSession,
  profilePermissionDefaults: PermissionRule[],
): PermissionRule[] {
  const config = readSessionPermissionConfig(session.sessionMetadata);
  const tierRules = resolveSessionPermissionRules(profilePermissionDefaults, {
    permissionTier: config.permissionTier,
    permissionOverrides: config.permissionOverrides,
  });
  const alwaysRules = config.alwaysPermissionRules;

  if (session.parentSessionId) {
    const parent = agentRuntimeStore.tryGetSession(session.parentSessionId);
    const inheritedRules = parent?.permissionRules ?? [];
    if (session.profileId === 'subagent') {
      const snapshot = session.sessionMetadata?.subagentProfile as { profile: SubagentProfileConfig } | undefined;
      return [...inheritedRules, ...subagentRestrictions(snapshot?.profile ?? {})];
    }
    return [...inheritedRules, ...tierRules, ...alwaysRules];
  }

  return [...tierRules, ...alwaysRules];
}

export function applySessionPermissionUpdate(
  sessionId: string,
  input: UpdateSessionPermissionRequest,
): AgentSession {
  if (input.permissionTier === undefined && input.permissionOverrides === undefined) {
    return agentRuntimeStore.getSession(sessionId);
  }

  return runtimeTransaction(() => {
  const session = agentRuntimeStore.getSession(sessionId);
  const profile = profileService.getForSession(session);

  const metadataPatch: Record<string, unknown> = {};
  if (input.permissionTier !== undefined) {
    metadataPatch[SESSION_PERMISSION_TIER_KEY] = canonicalPermissionTier(
      input.permissionTier,
    );
  }
  if (input.permissionOverrides !== undefined) {
    metadataPatch[SESSION_PERMISSION_OVERRIDES_KEY] = input.permissionOverrides;
  }

  const nextMetadata = { ...(session.sessionMetadata ?? {}), ...metadataPatch };
  const permissionRules = rebuildSessionPermissionRules(
    { ...session, sessionMetadata: nextMetadata },
    profile.permissionDefaults,
  );
  const nextTier = metadataPatch[SESSION_PERMISSION_TIER_KEY] as PermissionTier | undefined;

  const updated = agentRuntimeStore.updateSession(sessionId, {
    sessionMetadata: nextMetadata,
    permissionRules,
    updatedAt: nowIso(),
  });
  const pending = [...updated.childSessionIds];
  const seen = new Set([sessionId]);
  for (const childId of pending) {
    if (seen.has(childId)) continue;
    seen.add(childId);
    const child = agentRuntimeStore.tryGetSession(childId);
    if (!child) continue;
    const inherited = permissionChangeForChild(child, nextTier);
    agentRuntimeStore.updateSession(childId, {
      ...(nextTier === undefined ? {} : { sessionMetadata: inherited.sessionMetadata }),
      permissionRules: inherited.permissionRules,
      updatedAt: nowIso(),
    });
    pending.push(...child.childSessionIds);
  }
  return updated;
  });
}

export async function applySessionPermissionUpdateAuthoritative(
  sessionId: string,
  input: UpdateSessionPermissionRequest,
): Promise<AgentSession> {
  if (runtimeSessionControl.streamMode() !== 'authoritative') return applySessionPermissionUpdate(sessionId, input);
  if (input.permissionTier === undefined && input.permissionOverrides === undefined)
    return (await runtimeSessionControl.uiSnapshotAuthoritative(sessionId)).session;
  const session = agentRuntimeStore.getSession(sessionId);
  const profile = profileService.getForSession(session);
  const metadataPatch: Record<string, unknown> = {};
  if (input.permissionTier !== undefined)
    metadataPatch[SESSION_PERMISSION_TIER_KEY] = canonicalPermissionTier(
      input.permissionTier,
    );
  if (input.permissionOverrides !== undefined) metadataPatch[SESSION_PERMISSION_OVERRIDES_KEY] = input.permissionOverrides;
  const nextMetadata = { ...(session.sessionMetadata ?? {}), ...metadataPatch };
  const permissionRules = rebuildSessionPermissionRules({ ...session, sessionMetadata: nextMetadata }, profile.permissionDefaults);
  const nextTier = metadataPatch[SESSION_PERMISSION_TIER_KEY] as PermissionTier | undefined;
  const now = nowIso();
  const updated = await runtimeSessionControl.sessionPatch(sessionId, `permission-config:${sessionId}:${now}`, {
    sessionMetadata: metadataPatch,
    permissionRules,
    updatedAt: now,
  }) as AgentSession;
  try {
    agentRuntimeStore.updateSession(sessionId, { sessionMetadata: nextMetadata, permissionRules, updatedAt: now });
    const pending = [...session.childSessionIds];
    const seen = new Set([sessionId]);
    while (pending.length) {
      const childId = pending.shift()!;
      if (seen.has(childId)) continue;
      seen.add(childId);
      const child = agentRuntimeStore.tryGetSession(childId);
      if (!child) continue;
      const inherited = permissionChangeForChild(child, nextTier);
      await runtimeSessionControl.sessionPatch(childId, `permission-inherit:${sessionId}:${childId}:${now}`, {
        ...(nextTier === undefined ? {} : { sessionMetadata: inherited.metadataPatch }),
        permissionRules: inherited.permissionRules,
        updatedAt: now,
      });
      agentRuntimeStore.updateSession(childId, {
        ...(nextTier === undefined ? {} : { sessionMetadata: inherited.sessionMetadata }),
        permissionRules: inherited.permissionRules,
        updatedAt: now,
      });
      pending.push(...child.childSessionIds);
    }
  } catch {
  }
  return updated;
}













export async function pushLiveSessionPolicy(sessionId: string): Promise<boolean> {
  if (runtimeSessionControl.streamMode() !== 'authoritative') return false;
  try {
    const state = (await runtimeSessionControl.controlCommand({
      sessionId,
      requestId: `session-policy:${sessionId}:${nowIso()}`,
      operation: 'session_policy',
      payload: sessionPolicyUpdate(agentRuntimeStore.getSession(sessionId).permissionRules ?? []),
    })) as { applied?: boolean } | null;
    return state?.applied === true;
  } catch (error) {
    logger.warn(
      { sessionId, error },
      '[agent-runtime] could not hand the new permission policy to the live run',
    );
    return false;
  }
}

export interface SettledApproval {
  id: string;
  
  resumeToken: string;
  
  engine?: boolean;
}













export async function settleApprovalsForUnrestricted(
  sessionId: string,
): Promise<SettledApproval[]> {
  let state: { permissions?: unknown[] };
  try {
    state = (await runtimeSessionControl.controlState(sessionId)) as {
      permissions?: unknown[];
    };
  } catch (error) {
    logger.warn(
      { sessionId, error },
      '[agent-runtime] could not read approvals before switching to unrestricted access',
    );
    return [];
  }
  const settled: SettledApproval[] = [];
  for (const raw of state.permissions ?? []) {
    if (!raw || typeof raw !== 'object') continue;
    const approval = raw as {
      id?: unknown;
      action?: unknown;
      resolvedAt?: unknown;
      resumeToken?: unknown;
    };
    if (
      typeof approval.id !== 'string' ||
      approval.action !== 'ask' ||
      approval.resolvedAt ||
      typeof approval.resumeToken !== 'string'
    )
      continue;
    try {
      const engine = await answerEnginePermissionIfOwned({
        sessionId,
        permissionId: approval.id,
        reply: 'once',
        message: 'Approval skipped: the session switched to unrestricted access.',
      });
      if (!engine)
        await runtimeSessionControl.controlCommand({
          sessionId,
          requestId: `permission-unrestricted:${approval.id}`,
          operation: 'permission_reply',
          payload: {
            id: approval.id,
            reply: 'once',
            message: 'Approval skipped: the session switched to unrestricted access.',
          },
        });
      settled.push({
        id: approval.id,
        resumeToken: approval.resumeToken,
        ...(engine ? { engine: true } : {}),
      });
    } catch (error) {
      logger.warn(
        { sessionId, permissionId: approval.id, error },
        '[agent-runtime] failed to settle an approval made moot by unrestricted access',
      );
    }
  }
  return settled;
}

export function appendAlwaysPermissionRule(
  sessionId: string,
  rule: PermissionRule,
): AgentSession {
  const session = agentRuntimeStore.getSession(sessionId);
  const profile = profileService.getForSession(session);
  const config = readSessionPermissionConfig(session.sessionMetadata);
  const alwaysPermissionRules = [...config.alwaysPermissionRules, rule];

  agentRuntimeStore.updateSessionMetadata(sessionId, {
    [SESSION_ALWAYS_PERMISSION_RULES_KEY]: alwaysPermissionRules,
  });

  const updated = agentRuntimeStore.getSession(sessionId);
  const permissionRules = rebuildSessionPermissionRules(updated, profile.permissionDefaults);
  return agentRuntimeStore.updateSession(sessionId, {
    permissionRules,
    updatedAt: nowIso(),
  });
}

export function seedSessionPermissionMetadata(
  sessionMetadata: Record<string, unknown> | null | undefined,
  input: { permissionTier?: PermissionTier; permissionOverrides?: PermissionOverrides },
): Record<string, unknown> {
  const next = { ...(sessionMetadata ?? {}) };
  if (input.permissionTier !== undefined) {
    next[SESSION_PERMISSION_TIER_KEY] = input.permissionTier;
  }
  if (input.permissionOverrides !== undefined && Object.keys(input.permissionOverrides).length > 0) {
    next[SESSION_PERMISSION_OVERRIDES_KEY] = input.permissionOverrides;
  }
  if (!Array.isArray(next[SESSION_ALWAYS_PERMISSION_RULES_KEY])) {
    next[SESSION_ALWAYS_PERMISSION_RULES_KEY] = [];
  }
  return next;
}
