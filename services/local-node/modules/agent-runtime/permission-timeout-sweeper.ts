import { PERMISSION_TIMEOUT_MS } from '../../infrastructure/runtime/env.js';
import { logger } from '../../infrastructure/runtime/logger.js';
import { answerEnginePermissionIfOwned } from './session-engine-answers.js';
import { runtimeSessionControl } from './sidecar/runtime-session-control.js';

const SWEEP_INTERVAL_MS = 30_000;

let pendingSweep: Promise<number> | undefined;
let generation = 0;

export function sweepExpiredPermissionsAuthoritative(): Promise<number> {
  
  return pendingSweep ??= sweepExpiredPermissions().finally(() => { pendingSweep = undefined; });
}

async function sweepExpiredPermissions(): Promise<number> {
  const current = generation;
  const cutoff = Date.now() - PERMISSION_TIMEOUT_MS;
  let swept = 0;
  const { pendingApprovals } = await runtimeSessionControl.sessionMaintenance();
  for (const sessionId of pendingApprovals) {
    if (current !== generation) break;
    let state: { permissions?: unknown[] };
    try {
      state = await runtimeSessionControl.controlState(sessionId) as { permissions?: unknown[] };
    } catch (error) {
      logger.debug({ sessionId, error }, '[agent-runtime] authoritative permission sweep read failed');
      continue;
    }
    for (const rawPermission of state.permissions ?? []) {
      if (current !== generation) break;
      if (!rawPermission || typeof rawPermission !== 'object') continue;
      const permission = rawPermission as {
        id?: unknown; action?: unknown; resolvedAt?: unknown; createdAt?: unknown;
        metadata?: { approvalSource?: unknown; expiresAt?: unknown };
      };
      if (typeof permission.id !== 'string' || permission.action !== 'ask' || permission.resolvedAt) continue;
      if (permission.metadata?.approvalSource === 'delegated-acp') {
        const deadline = permission.metadata.expiresAt;
        if (typeof deadline === 'number' && deadline > Date.now()) continue;
        try {
          await runtimeSessionControl.controlCommand({
            sessionId,
            requestId: `acp-permission-expire:${permission.id}`,
            operation: 'permission_expire',
            payload: { id: permission.id },
          });
          swept++;
        } catch (error) {
          logger.debug({ sessionId, permissionId: permission.id, error }, '[agent-runtime] delegated approval expiry did not commit');
        }
        continue;
      }
      const createdAt = typeof permission.createdAt === 'string' ? Date.parse(permission.createdAt) : NaN;
      if (!Number.isFinite(createdAt) || createdAt >= cutoff) continue;
      try {
        
        if (
          await answerEnginePermissionIfOwned({
            sessionId,
            permissionId: permission.id,
            reply: 'reject',
            message: 'Permission timed out.',
          })
        ) {
          swept++;
          logger.warn({ sessionId, permissionId: permission.id }, '[agent-runtime] Rust engine permission timed out and was auto-rejected');
          continue;
        }
        await runtimeSessionControl.controlCommand({
          sessionId,
          requestId: `permission-timeout:${permission.id}`,
          operation: 'permission_reply',
          payload: { id: permission.id, reply: 'reject', message: 'Permission timed out.' },
        });
        swept++;
        logger.warn({ sessionId, permissionId: permission.id }, '[agent-runtime] Rust permission request timed out and was auto-rejected');
      } catch (error) {
        logger.error({ sessionId, permissionId: permission.id, error }, '[agent-runtime] failed to sweep Rust permission');
      }
    }
  }
  return swept;
}






export async function retireExpiredPermission(sessionId: string, permissionId: string): Promise<void> {
  try {
    
    if (
      await answerEnginePermissionIfOwned({
        sessionId,
        permissionId,
        reply: 'reject',
        message: 'The execution that asked for this permission has ended.',
      })
    )
      return;
    await runtimeSessionControl.controlCommand({
      sessionId,
      requestId: `permission-expired:${permissionId}`,
      operation: 'permission_reply',
      payload: { id: permissionId, reply: 'reject', message: 'The execution that asked for this permission has ended.' },
    });
  } catch (error) {
    logger.warn({ sessionId, permissionId, error }, '[agent-runtime] failed to retire an expired permission');
  }
}

let sweepTimer: ReturnType<typeof setInterval> | null = null;

export function startPermissionTimeoutSweeper(): void {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => {
    void sweepExpiredPermissionsAuthoritative().then((count) => {
      if (count > 0) logger.info({ count }, '[agent-runtime] swept expired permission requests');
    }).catch((err) => logger.error({ err }, '[agent-runtime] permission timeout sweep failed'));
  }, SWEEP_INTERVAL_MS);
  sweepTimer.unref?.();
}

export function stopPermissionTimeoutSweeper(): Promise<void> {
  generation++;
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
  return pendingSweep?.then(() => {}, () => {}) ?? Promise.resolve();
}
