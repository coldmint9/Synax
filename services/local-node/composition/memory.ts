import { memorySwitchConfigPath, readMemoryEnabled } from './memory-switch.js';
import { DATA_ROOT } from '../infrastructure/runtime/env.js';
import { logger } from '../infrastructure/runtime/logger.js';
import {
  DEFAULT_MEMORY_BUDGET_TOKENS,
  getMemoryConfigFilePath,
  readMemorySettings,
  updateMemorySettings,
  type MemorySettings,
} from '../infrastructure/runtime/config/config-store.js';
import { countTokens } from '../modules/agent-runtime/context-tokenizer.js';
import {
  registerContextContributor,
  unregisterContextContributor,
  type ContextContributor,
} from '../modules/agent-runtime/context-contributors.js';
import {
  MEMORY_WRITE_TOOL_ID,
  createMemoryWriteTool,
} from '../modules/agent-runtime/tools/memory.js';
import {
  MEMORY_READ_TOOL_ID,
  createMemoryReadTool,
} from '../modules/agent-runtime/tools/memory-read.js';
import { toolRegistry } from '../modules/agent-runtime/tool-registry.js';
import { agentRuntimeStore } from '../modules/agent-runtime/session-store.js';
import { classifyMemory } from '../../../packages/memory/src/classification.js';
import { resolveTurnTail } from '../modules/agent-runtime/memory-distill.js';
import {
  analyzeCorrectionForRun,
  buildSettledCandidate,
  createMemoryCorrectionLoop,
  type CorrectionRunResult,
  type CorrectionTurnText,
} from '../modules/agent-runtime/memory-correction.js';
import {
  ALLOW_EVALUATION,
  evaluateGuards,
  setMemoryGuardEvaluator,
} from '../modules/agent-runtime/memory-guard-policy.js';
import { createMemoryGuardAudit } from '../modules/agent-runtime/memory-guard-audit.js';
import { runtimeHistory } from '../modules/agent-runtime/sidecar/runtime-history.js';
import {
  setMemoryHostWriter,
} from '../modules/agent-runtime/memory-host-bridge.js';
import { requestParentMemoryWrite } from '../infrastructure/runtime/ipc/memory-write-request.js';
import type {
  ContextSection,
  GuardSpec,
  MemoryHit,
  MemoryQuery,
  MemoryRecord,
  MemoryScope,
  MemoryWriteCandidate,
  MemoryWriteResult,
} from '../../../packages/memory/src/contracts.js';


























export type MemoryMode = 'off' | 'full';

export interface MemoryConfig {
  mode: MemoryMode;
  budgetTokens: number;
  
  profilesEnabled: boolean;
  
  correctionsEnabled: boolean;
  
  subjectId: string;
  rootDir: string;
  configPath: string;
  settingsPath: string;
}

export function resolveMemoryMode(enabled: boolean): MemoryMode {
  return enabled ? 'full' : 'off';
}

export function readMemoryConfig(dataRoot: string = DATA_ROOT): MemoryConfig {
  const configPath = memorySwitchConfigPath(dataRoot);
  const settings = readMemorySettings(dataRoot);
  return {
    mode: resolveMemoryMode(readMemoryEnabled(configPath)),
    budgetTokens: settings.budgetTokens,
    profilesEnabled: settings.profilesEnabled,
    correctionsEnabled: settings.correctionsEnabled,
    subjectId: settings.subjectId,
    rootDir: dataRoot,
    configPath,
    settingsPath: getMemoryConfigFilePath(dataRoot),
  };
}

export interface MemoryRegistrationState {
  mode: MemoryMode;
  imported: boolean;
  contributorId: string | null;
  writeToolId: string | null;
  profilesEnabled: boolean;
  correctionsEnabled: boolean;
  subjectId: string;
  error: string | null;
}

type MemoryContributorHandle = ContextContributor & {
  mode?: 'read' | 'full';
  readOnly?: boolean;
  close?: () => void;
  list: (projectId: string, filter?: Record<string, unknown>) => {
    items: MemoryRecord[];
    total: number;
  };
  get: (id: string) => MemoryRecord | null;
  search: (query: MemoryQuery) => MemoryHit[];
  profile?: (
    scope: MemoryScope,
    subjectId?: string,
    projectId?: string,
  ) => ContextSection | null;
  guards?: (projectId: string, subjectId?: string) => ContextSection | null;
  guardSpecs?: (projectId: string, subjectId?: string) => GuardSpec[];
  listCorrections?: (filter?: Record<string, unknown>) => MemoryRecord[];
  
  reclassifyLegacyPreferences?: (subjectId: string) => {
    reclassified: number;
    duplicates: number;
    readOnly: boolean;
    ids: string[];
  };
  stats: (projectId: string) => Record<string, unknown>;
  write?: (candidate: MemoryWriteCandidate) => MemoryWriteResult;
  update?: (
    id: string,
    patch: Partial<
      Pick<
        MemoryRecord,
        'title' | 'content' | 'tags' | 'confidence' | 'status' | 'expiresAt' | 'facet' | 'pinned'
      >
    >,
  ) => MemoryRecord | null;
  feedback?: (id: string, accepted: boolean) => MemoryRecord | null;
  remove?: (id: string) => boolean;
  consolidate?: (projectId?: string) => {
    before: number;
    after: number;
    segments: number;
  };
};

const OFF: MemoryRegistrationState = {
  mode: 'off',
  imported: false,
  contributorId: null,
  writeToolId: null,
  profilesEnabled: false,
  correctionsEnabled: false,
  subjectId: 'local',
  error: null,
};

let active: MemoryContributorHandle | null = null;
let activeMode: MemoryMode = 'off';
let activeSignature: string | null = null;
let activeWriteTool: string | null = null;
let activeReadTool: string | null = null;
let lastState: MemoryRegistrationState = OFF;
let pending: Promise<MemoryRegistrationState> | null = null;
const backgroundWrites = new Set<Promise<unknown>>();


export async function withMemoryHostWriter<T>(
  write: () => Promise<T>,
  readOnly: () => Error,
  dataRoot: string = DATA_ROOT,
): Promise<T> {
  await ensureMemoryRegistered(dataRoot);
  while (pending) await pending;
  if (activeMode !== 'full' || active?.readOnly !== false) throw readOnly();
  const writing = write();
  backgroundWrites.add(writing);
  try {
    return await writing;
  } finally {
    backgroundWrites.delete(writing);
  }
}


const TRANSCRIPT_SCAN_LIMIT = 32;










function triggerMessageOfRun(
  sessionId: string,
  runId: string,
): { text: string; messageId: string | null; injected: boolean } {
  try {
    const run = agentRuntimeStore.getRun(runId);
    const message = run.triggerMessageId
      ? agentRuntimeStore.getMessage(sessionId, run.triggerMessageId)
      : undefined;
    
    const injected = message?.metadata?.source === 'system_injection';
    return {
      text: injected ? '' : String(message?.content ?? '').trim(),
      messageId: run.triggerMessageId ?? null,
      injected,
    };
  } catch {
    return { text: '', messageId: null, injected: false };
  }
}

function requestTextOfRun(sessionId: string, runId: string): string {
  return triggerMessageOfRun(sessionId, runId).text;
}










export async function lastTurnTranscript(
  sessionId: string,
  runId: string,
): Promise<{ userText: string; assistantText: string }> {
  const requestText = requestTextOfRun(sessionId, runId);
  try {
    const recent = await runtimeHistory.listRecentMessages(sessionId, TRANSCRIPT_SCAN_LIMIT);
    const tail = resolveTurnTail({ requestText, messages: recent });
    if (tail.userText || tail.assistantText) return tail;
  } catch (error) {
    logger.warn(
      `memory transcript unavailable from the runtime; falling back to the working set: ${String(error)}`,
    );
  }
  try {
    const messages = agentRuntimeStore.listMessages(sessionId);
    return resolveTurnTail({ requestText, messages: [...messages].reverse() });
  } catch {
    
    return { userText: requestText, assistantText: '' };
  }
}


function correctionsEnabled(): boolean {
  return lastState.mode === 'full' && lastState.correctionsEnabled;
}








function classifiedCandidate(candidate: MemoryWriteCandidate): MemoryWriteCandidate {
  if (candidate.facet || candidate.scope) return candidate;
  const classification = classifyMemory(candidate.kind);
  return {
    ...candidate,
    scope: classification.scope,
    ...(classification.scope === 'user'
      ? { subjectId: candidate.subjectId ?? lastState.subjectId }
      : {}),
    ...(classification.facet ? { facet: classification.facet } : {}),
  };
}


function writeThroughFacade(
  candidate: MemoryWriteCandidate,
): MemoryWriteResult | Promise<MemoryWriteResult> {
  const facade = memoryFacade();
  if (!facade?.create) return { status: 'rejected', reason: 'unavailable' };
  return facade.create(candidate);
}








async function correctionTranscript(
  sessionId: string,
  runId: string,
): Promise<CorrectionTurnText> {
  const { messageId, injected } = triggerMessageOfRun(sessionId, runId);
  if (injected) return { userText: '', assistantText: '', messageId, injected: true };
  const tail = await lastTurnTranscript(sessionId, runId);
  return {
    userText: tail.userText,
    assistantText: tail.assistantText,
    messageId,
  };
}

const corrections = createMemoryCorrectionLoop({
  enabled: correctionsEnabled,
  projectId: (sessionId) => agentRuntimeStore.getSession(sessionId).projectId,
  transcript: correctionTranscript,
  analyze: (request) =>
    analyzeCorrectionForRun(request, {
      enabled: correctionsEnabled,
      writer: (candidate) => writeThroughFacade(candidate),
      subjectId: lastState.subjectId,
      logger: { info: (message) => logger.info(message) },
    }),
  logger: { info: (message) => logger.info(message) },
});






const guardAudit = createMemoryGuardAudit({
  enabled: correctionsEnabled,
  projectId: (sessionId) => agentRuntimeStore.getSession(sessionId).projectId,
  subjectId: () => lastState.subjectId,
  guardSpecs: (projectId, subjectId) =>
    memoryFacade()?.guardSpecs?.(projectId, subjectId ?? undefined) ?? [],
  record: (guardId) => memoryFacade()?.get(guardId) ?? null,
  runActions: (_sessionId, runId) =>
    agentRuntimeStore.listRunToolCalls(runId).map((call) => ({
      toolId: call.toolId,
      args: call.inputRef,
    })),
  write: (candidate) => writeThroughFacade(candidate),
  logger: { info: (message) => logger.info(message) },
});







function wireGuardEvaluator(
  specsOf: (projectId: string, subjectId: string) => GuardSpec[],
  subjectId: string,
): void {
  setMemoryGuardEvaluator((query) =>
    query.projectId
      ? evaluateGuards({
          projectId: query.projectId,
          subjectId,
          toolId: query.toolId,
          args: query.args,
          specs: specsOf(query.projectId, subjectId),
        })
      : ALLOW_EVALUATION,
  );
}





export function ensureMemoryRegistered(
  dataRoot: string = DATA_ROOT,
): Promise<MemoryRegistrationState> {
  return pending ?? startRegistration(dataRoot, readMemoryConfig(dataRoot).mode);
}


export function applyMemoryEnabled(
  enabled: boolean,
  dataRoot: string = DATA_ROOT,
): Promise<MemoryRegistrationState> {
  return applyMode(resolveMemoryMode(enabled), dataRoot);
}







export async function applyMemorySettings(
  patch: Partial<MemorySettings>,
  dataRoot: string = DATA_ROOT,
): Promise<MemoryRegistrationState> {
  updateMemorySettings(patch, dataRoot);
  return applyMode(readMemoryConfig(dataRoot).mode, dataRoot);
}

function applyMode(
  mode: MemoryMode,
  dataRoot: string,
): Promise<MemoryRegistrationState> {
  return startRegistration(dataRoot, mode);
}

function startRegistration(dataRoot: string, mode: MemoryMode): Promise<MemoryRegistrationState> {
  const previous = pending;
  const registration = (previous ?? Promise.resolve()).then(() => sync(dataRoot, mode)).finally(() => {
    if (pending === registration) pending = null;
  });
  pending = registration;
  return registration;
}








function registrationSignature(config: MemoryConfig): string {
  return [
    config.rootDir,
    config.mode,
    config.budgetTokens,
    config.profilesEnabled ? 'profiles' : '-',
    config.correctionsEnabled ? 'corrections' : '-',
    config.subjectId,
  ].join('|');
}

async function sync(
  dataRoot: string,
  mode: MemoryMode,
): Promise<MemoryRegistrationState> {
  const config = mode === 'full' ? readMemoryConfig(dataRoot) : null;
  const signature = config && registrationSignature(config);
  if (config && active && activeMode === mode && activeSignature === signature) {
    return lastState;
  }

  if (active) {
    if (backgroundWrites.size) await Promise.allSettled(backgroundWrites);
    releaseActive();
  }
  if (!config) {
    lastState = OFF;
    return lastState;
  }

  try {
    const module = await import('../../../packages/memory/src/index.js');
    const contributor = (await module.createMemoryContributor({
      rootDir: config.rootDir,
      budgetTokens: config.budgetTokens,
      mode: mode === 'full' ? 'full' : 'read',
      logger,
      counter: (text: string) => countTokens(text),
    })) as MemoryContributorHandle;
    
    const exposed: MemoryContributorHandle = config.profilesEnabled
      ? {
          ...contributor,
          contribute: (input) =>
            contributor.contribute({
              ...input,
              subjectId: input.subjectId ?? config.subjectId,
            }),
        }
      : contributor;
    registerContextContributor(exposed);
    toolRegistry.register(
      createMemoryReadTool({
        search: (query) => contributor.search(query),
      }),
    );
    activeReadTool = MEMORY_READ_TOOL_ID;
    active = contributor;
    activeMode = mode;
    activeSignature = signature;
    setMemoryHostWriter((candidate) => {
      const facade = memoryFacade();
      if (!facade?.create) {
        return { status: 'rejected', reason: 'unavailable' } as const;
      }
      return facade.create(candidate);
    });
    if (mode === 'full' && typeof contributor.write === 'function') {
      toolRegistry.register(
        createMemoryWriteTool({
          write: (candidate) => contributor.write!(candidate as MemoryWriteCandidate),
        }),
      );
      activeWriteTool = MEMORY_WRITE_TOOL_ID;
    }

    
    if (mode === 'full' && config.profilesEnabled && config.subjectId) {
      try {
        const migrated = contributor.reclassifyLegacyPreferences?.(config.subjectId);
        if (migrated?.reclassified) {
          logger.info(
            `memory: re-emitted ${migrated.reclassified} legacy preference row(s) under ${config.subjectId}`,
          );
        }
      } catch (error) {
        logger.warn(`memory: legacy preference reclassification failed: ${String(error)}`);
      }
    }

    if (config.correctionsEnabled && mode === 'full') {
      corrections.register();
      guardAudit.register();
      wireGuardEvaluator(
        (projectId, subjectId) =>
          contributor.guardSpecs?.(projectId, subjectId) ?? [],
        config.subjectId,
      );
    }

    lastState = {
      mode,
      imported: true,
      contributorId: contributor.id,
      writeToolId: activeWriteTool,
      profilesEnabled: config.profilesEnabled,
      correctionsEnabled: config.correctionsEnabled && mode === 'full',
      subjectId: config.subjectId,
      error: null,
    };
  } catch (error) {
    logger.warn(
      `memory package failed to load; continuing without it: ${String(error)}`,
    );
    
    releaseActive();
    lastState = {
      mode,
      imported: false,
      contributorId: null,
      writeToolId: null,
      profilesEnabled: false,
      correctionsEnabled: false,
      subjectId: 'local',
      error: String(error),
    };
  }
  return lastState;
}

function releaseActive(): void {
  corrections.unregister();
  guardAudit.unregister();
  setMemoryGuardEvaluator(null);
  setMemoryHostWriter(null);
  if (activeWriteTool) {
    toolRegistry.unregister(activeWriteTool);
    activeWriteTool = null;
  }
  if (activeReadTool) {
    toolRegistry.unregister(activeReadTool);
    activeReadTool = null;
  }
  activeSignature = null;
  if (!active) return;
  unregisterContextContributor(active.id);
  try {
    active.close?.();
  } catch (error) {
    logger.warn(`memory contributor failed to close: ${String(error)}`);
  }
  active = null;
  activeMode = 'off';
}

export function memoryRegistrationState(): MemoryRegistrationState {
  return lastState;
}

export interface WorkerMemoryState {
  mode: MemoryMode;
  contributorId: string | null;
  writeToolId: string | null;
  profilesEnabled: boolean;
  correctionsEnabled: boolean;
  subjectId: string;
  error: string | null;
}

const IDLE_WORKER_STATE: WorkerMemoryState = {
  mode: 'off',
  contributorId: null,
  writeToolId: null,
  profilesEnabled: false,
  correctionsEnabled: false,
  subjectId: 'local',
  error: null,
};

let workerRegistration: Promise<WorkerMemoryState> | null = null;
let workerContributorId: string | null = null;

let workerReadTool = false;
let workerWriteTool = false;

let workerMode: MemoryMode = 'off';

let workerSignature: string | null = null;

let workerGuardWired = false;














export function ensureWorkerMemoryRegistered(
  dataRoot: string = DATA_ROOT,
): Promise<WorkerMemoryState> {
  if (!workerRegistration) {
    const config = readMemoryConfig(dataRoot);
    workerMode = config.mode;
    workerRegistration = registerWorker(config);
  }
  return workerRegistration;
}


function workerSignatureOf(config: MemoryConfig): string {
  return [
    config.mode,
    config.profilesEnabled ? 'profiles' : '-',
    config.correctionsEnabled ? 'corrections' : '-',
    config.subjectId,
  ].join('|');
}














export async function syncWorkerMemoryRegistration(
  dataRoot: string = DATA_ROOT,
): Promise<WorkerMemoryState> {
  const config = readMemoryConfig(dataRoot);
  const signature = workerSignatureOf(config);
  if (workerRegistration) {
    const state = await workerRegistration;
    if (state.error) {
      
      releaseWorkerRegistration();
      workerMode = 'off';
    } else if (config.mode === workerMode && workerSignature === signature) {
      return state;
    }
  }
  if (config.mode !== 'full') {
    releaseWorkerRegistration();
    workerMode = 'off';
    return IDLE_WORKER_STATE;
  }
  releaseWorkerRegistration();
  workerMode = config.mode;
  workerRegistration = registerWorker(config);
  return workerRegistration;
}

async function registerWorker(
  config: MemoryConfig,
): Promise<WorkerMemoryState> {
  if (config.mode !== 'full') return IDLE_WORKER_STATE;
  try {
    const module = await import('../../../packages/memory/src/index.js');
    const contributor = (await module.createMemoryContributor({
      rootDir: config.rootDir,
      budgetTokens: config.budgetTokens,
      mode: 'read',
      readOnly: true,
      logger,
      counter: (text: string) => countTokens(text),
    })) as MemoryContributorHandle;
    const exposed: MemoryContributorHandle = config.profilesEnabled
      ? {
          ...contributor,
          contribute: (input) =>
            contributor.contribute({
              ...input,
              subjectId: input.subjectId ?? config.subjectId,
            }),
        }
      : contributor;
    registerContextContributor(exposed);
    workerContributorId = contributor.id;
    toolRegistry.register(
      createMemoryReadTool({
        search: (query) => contributor.search(query),
      }),
    );
    workerReadTool = true;
    toolRegistry.register(
      createMemoryWriteTool({
        write: (candidate) =>
          requestParentMemoryWrite(candidate as MemoryWriteCandidate),
      }),
    );
    workerWriteTool = true;
    if (config.correctionsEnabled) {
      wireGuardEvaluator(
        (projectId, subjectId) =>
          contributor.guardSpecs?.(projectId, subjectId) ?? [],
        config.subjectId,
      );
      workerGuardWired = true;
    }
    workerSignature = workerSignatureOf(config);
    return {
      mode: 'full',
      contributorId: contributor.id,
      writeToolId: MEMORY_WRITE_TOOL_ID,
      profilesEnabled: config.profilesEnabled,
      correctionsEnabled: config.correctionsEnabled,
      subjectId: config.subjectId,
      error: null,
    };
  } catch (error) {
    logger.warn(
      `worker memory registration failed; continuing without it: ${String(error)}`,
    );
    
    releaseWorkerRegistration();
    return {
      mode: config.mode,
      contributorId: null,
      writeToolId: null,
      profilesEnabled: false,
      correctionsEnabled: false,
      subjectId: config.subjectId,
      error: String(error),
    };
  }
}

function releaseWorkerRegistration(): void {
  if (workerContributorId) unregisterContextContributor(workerContributorId);
  workerContributorId = null;
  if (workerGuardWired) {
    setMemoryGuardEvaluator(null);
    workerGuardWired = false;
  }
  workerSignature = null;
  if (workerReadTool) {
    toolRegistry.unregister(MEMORY_READ_TOOL_ID);
    workerReadTool = false;
  }
  if (workerWriteTool) {
    toolRegistry.unregister(MEMORY_WRITE_TOOL_ID);
    workerWriteTool = false;
  }
  workerRegistration = null;
}

export function resetWorkerMemoryRegistration(): void {
  releaseWorkerRegistration();
  workerMode = 'off';
}








export interface MemoryFacade {
  mode: 'read' | 'full';
  list: MemoryContributorHandle['list'];
  get: MemoryContributorHandle['get'];
  stats: MemoryContributorHandle['stats'];
  create?: MemoryContributorHandle['write'];
  update?: MemoryContributorHandle['update'];
  feedback?: MemoryContributorHandle['feedback'];
  remove?: MemoryContributorHandle['remove'];
  consolidate?: MemoryContributorHandle['consolidate'];
  
  profile?: MemoryContributorHandle['profile'];
  
  guards?: MemoryContributorHandle['guards'];
  
  guardSpecs?: MemoryContributorHandle['guardSpecs'];
  
  corrections?: MemoryContributorHandle['listCorrections'];
  
  exception?: (id: string) => MemoryRecord | null;
  
  resolve?: (id: string) => MemoryRecord | null;
}

function settleCorrection(
  handle: MemoryContributorHandle,
  id: string,
  status: 'exception' | 'resolved',
): MemoryRecord | null {
  if (!handle.write) return null;
  const record = handle.get(id);
  if (!record) return null;
  const candidate = buildSettledCandidate(record, status);
  if (!candidate) return null;
  const written = handle.write(candidate);
  return written.status === 'rejected' ? null : written.record;
}

export function memoryFacade(): MemoryFacade | null {
  if (!active || activeMode === 'off') return null;
  const handle = active;
  const mode = activeMode === 'full' ? 'full' : 'read';
  
  const correctionReads =
    mode === 'full'
      ? {
          ...(handle.profile ? { profile: handle.profile } : {}),
          ...(handle.guards ? { guards: handle.guards } : {}),
          ...(handle.guardSpecs ? { guardSpecs: handle.guardSpecs } : {}),
          ...(handle.listCorrections
            ? { corrections: handle.listCorrections }
            : {}),
        }
      : {};
  const correctionWrites =
    mode === 'full' && lastState.correctionsEnabled
      ? {
          exception: (id: string) => settleCorrection(handle, id, 'exception'),
          resolve: (id: string) => settleCorrection(handle, id, 'resolved'),
        }
      : {};
  return {
    mode,
    list: handle.list,
    get: handle.get,
    stats: handle.stats,
    ...(mode === 'full'
      ? {
          create: handle.write
            ? (candidate: MemoryWriteCandidate) => handle.write!(classifiedCandidate(candidate))
            : undefined,
          update: handle.update,
          feedback: handle.feedback,
          remove: handle.remove,
          consolidate: handle.consolidate,
        }
      : {}),
    ...correctionReads,
    ...correctionWrites,
  };
}


export function resetMemoryRegistration(): void {
  releaseActive();
  lastState = OFF;
  pending = null;
}


export const DEFAULT_MEMORY_BUDGET = DEFAULT_MEMORY_BUDGET_TOKENS;









export interface MemorySettingsView {
  budgetTokens: number;
  memoryProfilesEnabled: boolean;
  memoryCorrectionsEnabled: boolean;
  memorySubjectId: string;
}

export function memorySettingsView(
  dataRoot: string = DATA_ROOT,
): MemorySettingsView {
  const settings = readMemorySettings(dataRoot);
  return {
    budgetTokens: settings.budgetTokens,
    memoryProfilesEnabled: settings.profilesEnabled,
    memoryCorrectionsEnabled: settings.correctionsEnabled,
    memorySubjectId: settings.subjectId,
  };
}

export type { CorrectionRunResult };
