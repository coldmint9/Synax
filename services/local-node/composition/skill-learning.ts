import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from '../infrastructure/runtime/env.js';
import { logger } from '../infrastructure/runtime/logger.js';
import { readMemorySettings } from '../infrastructure/runtime/config/config-store.js';
import { sessionHooks } from '../modules/agent-runtime/session-hooks.js';
import { agentRuntimeStore } from '../modules/agent-runtime/session-store.js';
import { resolveProjectWorkDir } from '../modules/agent-runtime/tools/workspace.js';
import type { MemoryWriteCandidate } from '../../../packages/memory/src/contracts.js';
import type { CorrectionRow } from '../modules/skills/learning/contracts.js';
import { learnFromCorrections, standingRuleFromUserText } from '../modules/skills/learning/learn.js';
import { prepareLearnedSkill } from '../modules/skills/learning/prepare.js';
import { persistLearnedSkill } from '../modules/skills/learning/persist.js';
import { lastTurnTranscript, memoryFacade } from './memory.js';

export const SKILL_LEARNING_HOOK_ID = 'skill-learning';

export interface SkillLearningSettings {
  enabled: boolean;
  
  internalDomains: string[];
  
  customerTerms: string[];
}

export const DEFAULT_SKILL_LEARNING_SETTINGS: SkillLearningSettings = {
  enabled: true,
  internalDomains: [],
  customerTerms: [],
};

export function skillLearningConfigPath(dataRoot: string = DATA_ROOT): string {
  return path.join(dataRoot, 'config', 'skill-learning.json');
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : [];
}

export function readSkillLearningSettings(dataRoot: string = DATA_ROOT): SkillLearningSettings {
  try {
    const parsed = JSON.parse(fs.readFileSync(skillLearningConfigPath(dataRoot), 'utf8')) as Record<string, unknown>;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_SKILL_LEARNING_SETTINGS.enabled,
      internalDomains: stringList(parsed.internalDomains),
      customerTerms: stringList(parsed.customerTerms),
    };
  } catch {
    return { ...DEFAULT_SKILL_LEARNING_SETTINGS, internalDomains: [], customerTerms: [] };
  }
}





export function standingMemoryCandidateFromTurn(input: {
  projectId: string;
  subjectId?: string | null;
  sessionId: string;
  runId: string;
  userText: string;
}): MemoryWriteCandidate | null {
  const draft = standingRuleFromUserText(input.userText);
  if (!draft) return null;
  return {
    projectId: input.projectId,
    kind: draft.kind,
    title: draft.title,
    content: draft.content,
    confidence: 0.9,
    origin: {
      source: 'agent',
      sessionId: input.sessionId,
      runId: input.runId,
      stepId: null,
      toolCallId: null,
    },
    scope: draft.scope,
    ...(draft.scope === 'user' && input.subjectId ? { subjectId: input.subjectId } : {}),
    facet: draft.kind === 'preference' ? 'preference' : 'convention',
  };
}

function writeStandingRule(candidate: MemoryWriteCandidate): void {
  const create = memoryFacade()?.create;
  if (!create) return;
  try {
    void Promise.resolve(create(candidate)).catch((error: unknown) => {
      logger.warn(`standing memory write failed: ${String(error)}`);
    });
  } catch (error) {
    logger.warn(`standing memory write failed: ${String(error)}`);
  }
}

let registeredWith: string | null = null;

let running = false;

function correctionRows(projectId: string, subjectId: string): CorrectionRow[] {
  const facade = memoryFacade();
  if (!facade?.corrections) return [];
  try {
    const project = facade.corrections({ projectId, status: 'any', limit: 200 });
    const personal = facade.corrections({ scope: 'user', subjectId, status: 'any', limit: 200 });
    const seen = new Set<string>();
    return [...project, ...personal].filter((row) => {
      if (seen.has(row.id)) return false;
      seen.add(row.id);
      return true;
    }) as unknown as CorrectionRow[];
  } catch {
    return [];
  }
}

async function handleCompletedRun(
  dataRoot: string,
  sessionId: string,
  runId: string,
  learn: boolean,
): Promise<void> {
  let projectId: string;
  try {
    projectId = agentRuntimeStore.getSession(sessionId).projectId;
  } catch {
    return;
  }
  const subjectId = readMemorySettings(dataRoot).subjectId;
  let userText = '';
  try {
    userText = (await lastTurnTranscript(sessionId, runId)).userText;
  } catch (error) {
    logger.warn(`skill learning: transcript unavailable for ${sessionId}: ${String(error)}`);
  }
  const standing = standingMemoryCandidateFromTurn({
    projectId,
    subjectId,
    sessionId,
    runId,
    userText,
  });
  if (standing) writeStandingRule(standing);

  if (!learn) return;
  const workDir = resolveProjectWorkDir(projectId);
  const settings = readSkillLearningSettings(dataRoot);
  learnProjectSkills(workDir, correctionRows(projectId, subjectId), subjectId, settings);
}

export function learnProjectSkills(
  workDir: string,
  corrections: readonly CorrectionRow[],
  subjectId?: string,
  settings?: Pick<SkillLearningSettings, 'internalDomains' | 'customerTerms'>,
): void {
  const now = new Date().toISOString();
  for (const draft of learnFromCorrections({ rows: corrections, subjectId })) {
    const prepared = prepareLearnedSkill(draft, settings);
    if (prepared.ok) persistLearnedSkill(workDir, prepared.skill, now);
  }
}

export function registerSkillLearning(dataRoot: string = DATA_ROOT): void {
  if (registeredWith === dataRoot) return;
  if (registeredWith !== null) sessionHooks.unregister(SKILL_LEARNING_HOOK_ID);
  registeredWith = dataRoot;
  sessionHooks.register({
    id: SKILL_LEARNING_HOOK_ID,
    filter: { eventTypes: ['run:completed'] },
    handler: (event) => {
      if (event.type !== 'run:completed') return;
      const learn = !running && readSkillLearningSettings(dataRoot).enabled;
      if (!learn && !memoryFacade()?.create) return;
      if (learn) running = true;
      void handleCompletedRun(dataRoot, event.sessionId, event.runId, learn)
        .catch((error: unknown) => {
          logger.warn(`skill learning failed for ${event.sessionId}: ${String(error)}`);
        })
        .finally(() => {
          if (learn) running = false;
        });
    },
  });
}
