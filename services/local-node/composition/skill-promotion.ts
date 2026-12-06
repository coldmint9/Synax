import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from '../infrastructure/runtime/env.js';
import { logger } from '../infrastructure/runtime/logger.js';
import { sessionHooks } from '../modules/agent-runtime/session-hooks.js';
import { agentRuntimeStore } from '../modules/agent-runtime/session-store.js';
import { resolveProjectWorkDir } from '../modules/agent-runtime/tools/workspace.js';
import { buildRunDigest } from '../modules/skills/promotion/digest.js';
import { SkillPromotionService } from '../modules/skills/promotion/service.js';
import { memoryFacade } from './memory.js';


















export const SKILL_PROMOTION_HOOK_ID = 'skill-promotion';

export interface SkillPromotionSettings {
  enabled: boolean;
}






export const DEFAULT_SKILL_PROMOTION_SETTINGS: SkillPromotionSettings = {
  enabled: true,
};

export function skillPromotionConfigPath(dataRoot: string = DATA_ROOT): string {
  return path.join(dataRoot, 'config', 'skill-promotion.json');
}

export function readSkillPromotionSettings(
  dataRoot: string = DATA_ROOT,
): SkillPromotionSettings {
  try {
    const raw = fs.readFileSync(skillPromotionConfigPath(dataRoot), 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      enabled:
        typeof parsed.enabled === 'boolean'
          ? parsed.enabled
          : DEFAULT_SKILL_PROMOTION_SETTINGS.enabled,
    };
  } catch {
    return { ...DEFAULT_SKILL_PROMOTION_SETTINGS };
  }
}

let service: SkillPromotionService | null = null;
let registeredWith: string | null = null;

function wasCorrected(projectId: string, runId: string): boolean {
  const facade = memoryFacade();
  if (!facade?.corrections) return false;
  try {
    const rows = facade.corrections({ projectId, status: 'any', limit: 200 });
    return rows.some((row) => row.correction?.evidence?.runId === runId);
  } catch {
    return false;
  }
}

async function handleCompletedRun(dataRoot: string, sessionId: string, runId: string): Promise<void> {
  const current = service ?? new SkillPromotionService({ root: dataRoot }, logger);
  service = current;
  let projectId: string;
  try {
    projectId = agentRuntimeStore.getSession(sessionId).projectId;
  } catch {
    return;
  }
  const toolIds = agentRuntimeStore.listRunToolCalls(runId).map((call) => call.toolId);
  const digest = buildRunDigest({
    sessionId,
    runId,
    projectId,
    createdAt: new Date().toISOString(),
    toolIds,
    clean: !wasCorrected(projectId, runId),
  });
  if (!digest) return;
  current.record(digest);

  let workDir: string;
  try {
    workDir = resolveProjectWorkDir(projectId);
  } catch {
    
    return;
  }
  current.promote({ projectId, workDir });
}

export function registerSkillPromotion(dataRoot: string = DATA_ROOT): void {
  if (registeredWith === dataRoot) return;
  if (registeredWith !== null) sessionHooks.unregister(SKILL_PROMOTION_HOOK_ID);
  registeredWith = dataRoot;
  sessionHooks.register({
    id: SKILL_PROMOTION_HOOK_ID,
    filter: { eventTypes: ['run:completed'] },
    handler: (event) => {
      if (event.type !== 'run:completed') return;
      if (!readSkillPromotionSettings(dataRoot).enabled) return;
      void handleCompletedRun(dataRoot, event.sessionId, event.runId).catch((error: unknown) => {
        logger.warn(`skill promotion failed for ${event.sessionId}: ${String(error)}`);
      });
    },
  });
}

export function releaseSkillPromotion(): void {
  sessionHooks.unregister(SKILL_PROMOTION_HOOK_ID);
  registeredWith = null;
  service = null;
}


export function skillPromotionService(): SkillPromotionService | null {
  return service;
}
