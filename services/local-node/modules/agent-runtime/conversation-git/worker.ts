import { createHash } from 'node:crypto';
import * as z from 'zod/v4';
import type { AgentSession, RegisteredTool, SessionToolProvider, ToolExecutionInput, ToolExecutionResult } from '../contracts.js';
import { agentRuntimeStore } from '../session-store.js';
import { agentSessionRuntime } from '../session-runtime.js';
import { outsideExecutionContext } from '../../../infrastructure/runtime/execution-context.js';
import { logger } from '../../../infrastructure/runtime/logger.js';
import { ensureSessionRecovered } from '../session-recovery.js';
import { conversationGitService } from './service.js';
import type { ConversationGitActionName, ConversationGitSnapshot } from './contracts.js';
import type { ConversationGitWorker, MergeWorkerRunPort } from './worker-ports.js';
import { GitMrError } from '../../git-mr/errors.js';
import { mergeWorkerWatchdog, MERGE_WORKER_PROGRESS_TIMEOUT_MS } from './worker-watchdog.js';
import { withDeadline } from '../managed-process.js';
import { advanceMergeWorker } from './worker-flow.js';
import { parentFenceEvidence, parentStopReason, type ParentStopReason } from './parent-fence.js';
import { packetInput, resolveBatchInput } from './worker-schemas.js';
import { mergeProgressIdentity } from './worker-progress.js';
import { emitRuntimeBusEvent } from '../runtime-bus-bridge.js';
import {
  CONVERSATION_MERGE_WORKER_PROFILE_ID,
  CONVERSATION_MERGE_WORKER_PROVIDER_ID,
} from './worker-profile.js';

export { CONVERSATION_MERGE_WORKER_PROFILE_ID, CONVERSATION_MERGE_WORKER_PROVIDER_ID } from './worker-profile.js';
const bindingKey = 'mergeWorker';
type WorkerBinding = { parentSessionId: string; objectId: string; projectId: string; epoch: number; supervisorPid?: number };
type WorkerState = { childSessionId: string; promise: Promise<void>; epoch: number };
const activeWorkers = new Map<string, WorkerState>();
const launches = new Map<string, Promise<ConversationGitSnapshot>>();
const cancellations = new Map<string, Promise<ConversationGitSnapshot>>();
const workerWrites = new Map<string, Promise<unknown>>();
function hasLocalConversationMergeWorker(objectId: string): boolean {
  return activeWorkers.has(objectId) || launches.has(objectId);
}

function result(value: unknown, displaySummary: string): ToolExecutionResult { return { result: value, displaySummary, artifacts: [] }; }
function compact(snapshot: ConversationGitSnapshot) {
  return { objectId: snapshot.task.id, taskRevision: snapshot.task.revision, execution: snapshot.execution,
    mr: { id: snapshot.mr.id, status: snapshot.mr.status, version: snapshot.mr.version, target: snapshot.mr.target,
      targetOid: snapshot.mr.targetOid, steps: snapshot.mr.steps, candidateOid: snapshot.mr.candidateOid,
      candidateTree: snapshot.mr.candidateTree, error: snapshot.mr.error },
    stale: snapshot.stale, staleReason: snapshot.staleReason, files: snapshot.files };
}
function bindingFor(sessionId: string): WorkerBinding {
  const child = agentRuntimeStore.tryGetSession(sessionId);
  if (!child || child.profileId !== CONVERSATION_MERGE_WORKER_PROFILE_ID || !child.parentSessionId)
    throw new GitMrError('A dedicated merge worker session is required.', 'WORKER_AUTHORITY', 403);
  const binding = child.sessionMetadata?.[bindingKey] as WorkerBinding | undefined;
  if (!binding || binding.parentSessionId !== child.parentSessionId || binding.projectId !== child.projectId || !binding.objectId)
    throw new GitMrError('The merge worker binding is invalid.', 'WORKER_AUTHORITY', 403);
  return binding;
}
function argsOf(input: ToolExecutionInput) { return input.args && typeof input.args === 'object' ? input.args as Record<string, unknown> : {}; }
const requestId = (input: ToolExecutionInput) => `worker_${createHash('sha256').update(input.toolCallId).digest('hex')}`;
const empty = z.object({}).strict();
const fileInput = z.object({ fileId: z.string().min(1).max(200) }).strict();
const readInput = fileInput.extend({ side: z.enum(['base', 'target', 'source', 'result']).default('result'), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(48_000).default(24_000), byteOffset: z.number().int().min(0).optional(), expectedRevision: z.string().min(1).max(256).optional() }).strict().refine(value => value.byteOffset === undefined || Boolean(value.expectedRevision), 'Byte paging requires the current expectedRevision.');
const resolveInput = fileInput.extend({ expectedRevision: z.string().min(1).max(256), content: z.string().max(2 * 1024 * 1024).optional(), choice: z.enum(['target', 'source', 'delete']).optional(), rationale: z.string().max(16_000).optional() }).strict()
  .refine(value => value.choice ? value.content === undefined : value.content !== undefined, 'Provide content or a whole-file choice, never both.');
function recordProgress(input: ToolExecutionInput, output: unknown) {
  const identity = mergeProgressIdentity(input.toolId, input.args, output);
  if (!identity) return;
  const binding = bindingFor(input.sessionId);
  emitRuntimeBusEvent({ type: 'merge_worker_progress', sessionId: binding.parentSessionId,
    childSessionId: input.sessionId, patch: { identity } });
}
async function workerSnapshot(input: ToolExecutionInput, readOnly = false) {
  const binding = bindingFor(input.sessionId);
  const snapshot = await conversationGitService.workerSnapshot(binding.parentSessionId, binding.objectId);
  if (snapshot.execution?.epoch !== binding.epoch || snapshot.execution.childSessionId !== input.sessionId ||
      (!readOnly && !['queued', 'running', 'completed'].includes(snapshot.execution.status)))
    throw new GitMrError('This merge worker is stale or stopped. The parent agent can re-enter this task with git.merge.resume using its objectId; do not retry writes from the stopped execution.', 'WORKER_STALE', 409);
  return { binding, snapshot };
}
async function workerAction(input: ToolExecutionInput, action: ConversationGitActionName) {
  const { binding, snapshot } = await workerSnapshot(input);
  if (snapshot.execution?.status === 'completed' || ['merged', 'noop'].includes(snapshot.mr.status))
    return result(compact(snapshot), 'merge already completed');
  const next = await conversationGitService.workerAction(input.sessionId, binding.objectId, {
    action, expectedVersion: snapshot.mr.version, expectedTaskRevision: snapshot.task.revision,
    requestId: requestId(input),
  });
  return result(compact(next), `${action} completed`);
}
function workerTool(id: string, description: string, schema: z.ZodType, execute: (input: ToolExecutionInput) => Promise<ToolExecutionResult>, readOnly = false): RegisteredTool {
  return { id, label: id, description,
    ...(['git.merge.worker.next', 'git.merge.worker.resolveBatch'].includes(id) ? { executionTimeoutMs: 60 * 60_000 } : {}),
    progressiveDetails: 'Internal-only tool for the dedicated merge worker. The task binding comes from the worker session.',
    category: readOnly ? 'read' : 'task', internalGate: 'none', mutability: readOnly ? 'read' : 'task', resumeBehavior: 'auto', inputSchema: schema, getPattern: () => id, execute: async input => {
      const run = async () => {
        const value = await execute(input);
        recordProgress(input, value.result);
        return value;
      };
      if (readOnly) return run();
      
      const key = bindingFor(input.sessionId).objectId;
      const pending = (workerWrites.get(key) ?? Promise.resolve()).catch(() => undefined).then(run);
      workerWrites.set(key, pending);
      try { return await pending; }
      finally { if (workerWrites.get(key) === pending) workerWrites.delete(key); }
    } };
}

async function nextDecision(input: ToolExecutionInput): Promise<ToolExecutionResult> {
  const { binding } = await workerSnapshot(input, true);
  const decision = await advanceMergeWorker({
    snapshot: async () => (await workerSnapshot(input, true)).snapshot,
    action: async (action, snapshot) => {
      input.abortSignal?.throwIfAborted();
      const next = await conversationGitService.workerAction(input.sessionId, binding.objectId, {
        action, expectedVersion: snapshot.mr.version, expectedTaskRevision: snapshot.task.revision,
        requestId: requestId({ ...input, toolCallId: `${input.toolCallId}:${action}:${snapshot.mr.version}` }),
      });
      recordProgress({ ...input, toolId: `git.merge.worker.${action}`, args: {} }, compact(next));
    },
    packet: snapshot => conversationGitService.gitMr.conflictPacket(snapshot.task.projectId, snapshot.mr.id, {}, input.abortSignal),
    waiting: async (reason, snapshot) => {
      await conversationGitService.setWorkerExecution(binding.parentSessionId, binding.objectId,
        { status: 'waiting_user', phase: 'resolving', summary: reason }, snapshot.execution!.epoch);
    },
  });
  const labels = { conflicts: '等待冲突块决策', waiting: '合并等待处理', done: '合并流程已结束' };
  return result(decision, labels[decision.decision]);
}

export const conversationMergeWorkerTools: RegisteredTool[] = [
  workerTool('git.merge.worker.next', 'Start here. Automatically prepare/recover, continue resolved merges and apply the completed candidate. Returns only the next decision: conflicts (bounded packet), waiting or done. Do not manually orchestrate those steps.', empty, nextDecision),
  workerTool('git.merge.worker.packet', 'Read a bounded conflict packet with all three hunk sides, context and revisions. Use nextOffset for more files, or fileId + nextHunkOffset for more blocks. Truncated blocks are previews: use read to inspect missing context. No complete-file reads are required for untruncated blocks.', packetInput, async input => {
    const { snapshot } = await workerSnapshot(input, true);
    const packet = await conversationGitService.gitMr.conflictPacket(snapshot.task.projectId, snapshot.mr.id, packetInput.parse(argsOf(input)), input.abortSignal);
    return result(packet, `${packet.files.length}/${packet.totalFiles} 个冲突文件`);
  }, true),
  workerTool('git.merge.worker.resolveBatch', 'Resolve multiple files/blocks in one call. Each file needs the packet revision; each block needs its hunkId and choice=target/source/base or exact replacement content (preserve newlines). Only selected blocks change; automatic non-conflicting merges are retained. Whole-file choices are only for binary/structural conflicts. Partial block decisions remain drafts. Automatically advances to the next decision after applying.', resolveBatchInput, async input => {
    const { binding, snapshot } = await workerSnapshot(input);
    const args = resolveBatchInput.parse(argsOf(input));
    await conversationGitService.workerResolveBatch(input.sessionId, binding.objectId, { ...args,
      expectedVersion: snapshot.mr.version, expectedTaskRevision: snapshot.task.revision, requestId: requestId(input) });
    return nextDecision(input);
  }),
  workerTool('git.merge.worker.inspect', 'Inspect durable progress, including stopped/completed tasks, before resuming the next unfinished step.', empty, async input => result(compact((await workerSnapshot(input, true)).snapshot), 'merge task inspected'), true),
  workerTool('git.merge.worker.prepare', 'Create the isolated worktree and run the real Git merge.', empty, input => workerAction(input, 'prepare')),
  workerTool('git.merge.worker.files', 'List files currently requiring a resolution.', empty, async input => { const { snapshot } = await workerSnapshot(input, true); const files = await conversationGitService.gitMr.files(snapshot.task.projectId, snapshot.mr.id); return result(files, `${files.filter(file => file.conflicted).length} conflict files`); }, true),
  workerTool('git.merge.worker.read', 'Read one bounded side. Partial previews require byteOffset=nextByteOffset and expectedRevision for subsequent pages; never treat a preview as complete.', readInput, async input => {
    const { binding } = await workerSnapshot(input, true); const args = readInput.parse(argsOf(input));
    if (args.byteOffset !== undefined && args.expectedRevision) {
      const page = await conversationGitService.fileSlice(binding.parentSessionId, binding.objectId, args.fileId, { side: args.side, byteOffset: args.byteOffset, maxBytes: Math.max(4, args.limit), expectedRevision: args.expectedRevision }, input.abortSignal);
      return result({ fileId: args.fileId, side: args.side, ...page, contentState: 'partial', editable: false, truncated: !page.eof }, page.path);
    }
    const file = await conversationGitService.file(binding.parentSessionId, binding.objectId, args.fileId); const content = file[args.side];
    const partial = file.truncatedSides?.includes(args.side) === true;
    if (partial) {
      const page = await conversationGitService.fileSlice(binding.parentSessionId, binding.objectId, args.fileId, { side: args.side, byteOffset: args.offset, maxBytes: Math.max(4, args.limit), expectedRevision: file.revision }, input.abortSignal);
      return result({ fileId: file.id, side: args.side, ...page, offsetUnit: 'bytes', contentState: file.contentState, editable: file.editable, truncated: !page.eof }, file.path);
    }
    return result({ fileId: file.id, path: file.path, revision: file.revision, side: args.side, baseExists: file.baseExists, targetExists: file.targetExists, sourceExists: file.sourceExists, kind: file.kind, offset: args.offset, content: content.slice(args.offset, args.offset + args.limit), totalCharacters: content.length, totalBytes: file.byteSizes?.[args.side], contentState: file.contentState, editable: file.editable, truncated: args.offset + args.limit < content.length }, file.path);
  }, true),
  workerTool('git.merge.worker.resolve', 'Resolve and stage one file with complete content OR choice=target/source/delete. A missing chosen side accepts that branch\'s deletion; do not replace a deleted file with empty content. Read its current revision first.', resolveInput, async input => {
    const { binding, snapshot } = await workerSnapshot(input); const args = resolveInput.parse(argsOf(input));
    const next = await conversationGitService.workerSaveFile(input.sessionId, binding.objectId, args.fileId, { expectedVersion: snapshot.mr.version, expectedTaskRevision: snapshot.task.revision, expectedRevision: args.expectedRevision, content: args.content, choice: args.choice, resolve: true, requestId: requestId(input) });
    return result(compact(next), `resolved ${args.fileId}`);
  }),
  workerTool('git.merge.worker.continue', 'Continue the real Git merge after all conflict files are staged.', empty, input => workerAction(input, 'continue')),
  workerTool('git.merge.worker.recover', 'Reconcile a failed/interrupted merge against actual Git state before continuing. Never reset user files.', empty, input => workerAction(input, 'resume')),
  workerTool('git.merge.worker.finalize', 'Apply the completed candidate to the target branch.', empty, input => workerAction(input, 'finalize')),
  workerTool('git.merge.worker.waiting', 'Record that the worker cannot safely decide and needs user input.', z.object({ reason: z.string().trim().min(1).max(4_000) }).strict(), async input => {
    const { binding, snapshot } = await workerSnapshot(input, true); const reason = z.object({ reason: z.string().trim().min(1).max(4_000) }).parse(argsOf(input)).reason;
    if (snapshot.execution?.status === 'waiting_user' && snapshot.execution.summary === reason) return result(snapshot.execution, 'waiting for user input');
    const execution = await conversationGitService.setWorkerExecution(binding.parentSessionId, binding.objectId, { status: 'waiting_user', phase: 'resolving', summary: reason, error: undefined }, binding.epoch);
    return result(execution, 'waiting for user input');
  }),
  workerTool('git.merge.worker.report', 'Send a bounded summary to the parent. Set joinMode=async only when the parent no longer needs to wait.', z.object({ summary: z.string().trim().min(1).max(4_000), joinMode: z.enum(['blocking', 'async']).optional() }).strict(), async input => {
    const { binding, snapshot } = await workerSnapshot(input);
    const args = z.object({ summary: z.string().trim().min(1).max(4_000), joinMode: z.enum(['blocking', 'async']).optional() }).parse(input.args);
    const execution = await conversationGitService.setWorkerExecution(binding.parentSessionId, binding.objectId, { summary: args.summary, joinMode: args.joinMode ?? snapshot.execution!.joinMode }, binding.epoch);
    return result(execution, 'merge summary reported');
  }),
];

export const conversationMergeWorkerToolProvider: SessionToolProvider = { id: CONVERSATION_MERGE_WORKER_PROVIDER_ID, getTools(sessionId) { try { bindingFor(sessionId); return conversationMergeWorkerTools; } catch { return []; } }, getHooks() { return []; } };

export function createConversationMergeWorker(runs: MergeWorkerRunPort): ConversationGitWorker {
  return {
    hasLocalWorker: hasLocalConversationMergeWorker,
    start: (sessionId, objectId, replaceMissing) =>
      launchWorker(sessionId, objectId, () => startWorker(runs, sessionId, objectId, replaceMissing)),
    wait: waitForConversationMergeWorker,
    pause: (sessionId, objectId) => pauseConversationMergeWorker(runs, sessionId, objectId),
    resume: (sessionId, objectId, instructions) =>
      launchWorker(sessionId, objectId, () => resumeWorker(runs, sessionId, objectId, instructions)),
    cancel: (sessionId, objectId) => cancelConversationMergeWorker(runs, sessionId, objectId),
  };
}

async function finishWorker(parentSessionId: string, objectId: string, childSessionId: string, epoch: number, error?: unknown) {
  const snapshot = await conversationGitService.get(parentSessionId, objectId); const child = agentRuntimeStore.tryGetSession(childSessionId); const mr = snapshot.mr;
  if (snapshot.execution?.epoch !== epoch) return;
  if (['pausing', 'paused', 'cancelling', 'cancelled', 'cancelled_cleanup_pending', 'waiting_user', 'recovery_required'].includes(snapshot.execution.status)) return;
  if (error) { await conversationGitService.setWorkerExecution(parentSessionId, objectId, { status: 'failed', phase: 'settled', error: error instanceof Error ? error.message : String(error), summary: child?.resultSummary ?? child?.blockedReason ?? undefined }, epoch); return; }
  if (mr.status === 'merged' || mr.status === 'noop') await conversationGitService.setWorkerExecution(parentSessionId, objectId, { status: 'completed', phase: 'settled', summary: child?.resultSummary ?? `Merge ${mr.status}.`, error: undefined });
  else if (mr.status === 'conflicted') await conversationGitService.setWorkerExecution(parentSessionId, objectId, { status: 'waiting_user', phase: 'resolving', summary: child?.resultSummary ?? 'The worker stopped with unresolved conflicts.' });
  else if (child?.status === 'waiting_input' || child?.status === 'waiting_permission') await conversationGitService.setWorkerExecution(parentSessionId, objectId, { status: 'waiting_user', phase: 'resolving', summary: child.blockedReason ?? 'The merge worker requires input.' });
  else if (!['cancelled', 'paused'].includes(snapshot.execution?.status ?? '')) await conversationGitService.setWorkerExecution(parentSessionId, objectId, { status: 'failed', phase: 'settled', error: child?.blockedReason ?? `Merge worker ended as ${child?.status ?? 'unknown'}.` });
}
function progressDeadline(): number {
  const test = process.env.SYNAX_RUNTIME_TEST_MODE === '1' ? Number(process.env.SYNAX_MERGE_WORKER_IDLE_MS) : NaN;
  return Number.isFinite(test) && test >= 100 ? test : MERGE_WORKER_PROGRESS_TIMEOUT_MS;
}
async function driveWorker(runs: MergeWorkerRunPort, parentSessionId: string, objectId: string, childSessionId: string, epoch: number, prompt: string, mode: 'turn' | 'continue' = 'turn') {
  const watchdog = mergeWorkerWatchdog.watch(childSessionId, async () => {
    const current = await conversationGitService.workerSnapshot(parentSessionId, objectId);
    if (current.execution?.epoch !== epoch || current.execution.childSessionId !== childSessionId) return;
    const settled = ['completed', 'cancelled', 'cancelled_cleanup_pending', 'paused', 'waiting_user', 'recovery_required'].includes(current.execution.status);
    let publicationError: unknown;
    if (!settled) try {
      await conversationGitService.setWorkerExecution(parentSessionId, objectId, {
        status: 'recovery_required', phase: 'settled', error: 'Merge worker made no progress before its deadline.',
        summary: '合并执行器长时间无进展，已暂停写入；继续将核对真实 Git 状态。',
      }, epoch);
    } catch (error) { publicationError = error; }
    try {
      await withDeadline(runs.interrupt(childSessionId, 'Merge worker progress deadline expired.'),
        10_000, 'Merge worker shutdown could not be confirmed.');
      if (publicationError) throw publicationError;
    } catch (error) {
      if (!settled) await conversationGitService.setWorkerExecution(parentSessionId, objectId, {
        status: 'recovery_required', phase: 'settled', error: error instanceof Error ? error.message : String(error),
        summary: '合并写入已阻止，但执行器停止尚未确认；继续前将再次核对。',
      });
      throw error;
    }
  }, progressDeadline());
  try {
    const execution = (async () => {
      await conversationGitService.awaitWorkerAdmission(objectId);
      await runs.submit({
        sessionId: childSessionId,
        message: prompt,
        requestId: `${mode === 'turn' ? 'merge-worker' : 'merge-worker-resume'}:${objectId}:${epoch}`,
        mode,
      });
      await runs.waitForIdle(childSessionId);
    })();
    await Promise.race([execution, watchdog.expired.then(error => { throw error ?? new Error('Merge progress deadline expired.'); })]);
    if (!watchdog.timedOut) await finishWorker(parentSessionId, objectId, childSessionId, epoch);
  } catch (error) {
    if (!watchdog.timedOut) await finishWorker(parentSessionId, objectId, childSessionId, epoch, error).catch(() => undefined);
  } finally {
    watchdog.dispose();
    if (activeWorkers.get(objectId)?.childSessionId === childSessionId && activeWorkers.get(objectId)?.epoch === epoch) activeWorkers.delete(objectId);
  }
}

function workerPrompt(objectId: string, instructions?: string): string {
  return `Continue bound merge task ${objectId} using only git.merge.worker.* tools. Call git.merge.worker.next first: the program advances Git operations and returns the next decision. For conflicts, review the packet's three-sided blocks and batch decisions with resolveBatch; preserve automatic non-conflicting edits and do not read entire files by default. Fetch additional packet pages or read context only when necessary. Batch resolution automatically advances the merge. Reuse durable progress. When decision=done or waiting, finish the turn; when intent is unclear call waiting and finish.${instructions ? `\n\nCurrent instructions from the parent agent:\n${instructions}` : ''}`;
}

async function startWorker(runs: MergeWorkerRunPort, parentSessionId: string, objectId: string, replaceMissing = false, instructions?: string): Promise<ConversationGitSnapshot> {
  await agentRuntimeStore.hydrateSessionSummary(parentSessionId, true);
  const parent = agentRuntimeStore.getSession(parentSessionId);
  const joinMode = parent.status === 'completed' ? 'async' as const : 'blocking' as const;
  const current = await conversationGitService.get(parentSessionId, objectId);
  const fence = parentStopReason(parent);
  if (fence) throw new GitMrError(await reportParentFence(parentSessionId, objectId, parent, fence, 'starting', !current.execution), 'PARENT_STOPPED', 409);
  if (['merged', 'noop', 'cancelled'].includes(current.mr.status)) return current;
  if (current.execution && !replaceMissing) {
    if (!current.execution.stopRequested && ['failed', 'recovery_required'].includes(current.execution.status)) return resumeWorker(runs, parentSessionId, objectId, instructions);
    if (activeWorkers.has(objectId)) return current;
    const childId = current.execution.childSessionId;
    if (childId) { await ensureSessionRecovered(childId); await agentRuntimeStore.hydrateSessionSummary(childId, true); }
    const child = childId ? agentRuntimeStore.tryGetSession(childId) : undefined;
    if (child && ['queued', 'running'].includes(current.execution.status) && child.status === 'completed') {
      await finishWorker(parentSessionId, objectId, child.id, current.execution.epoch);
      return conversationGitService.get(parentSessionId, objectId);
    }
    if (['queued', 'running'].includes(current.execution.status) && (!child || ['failed', 'cancelled', 'interrupted'].includes(child.status))) {
      await conversationGitService.setWorkerExecution(parentSessionId, objectId, { status: 'recovery_required', phase: 'settled', summary: '合并执行器已中断；继续将核对真实 Git 状态后恢复。' });
      return resumeWorker(runs, parentSessionId, objectId, instructions);
    }
    return current;
  }
  const epoch = (current.execution?.epoch ?? 0) + 1;
  const prompt = workerPrompt(objectId, instructions);
  const child = agentSessionRuntime.create({ projectId: current.task.projectId, profileId: CONVERSATION_MERGE_WORKER_PROFILE_ID, parentSessionId, backendId: 'native', mcpServerIds: [], skillIds: [], prompt, thinkingMode: 'deep', sessionMetadata: { mode: 'chat', titleSummarized: true, [bindingKey]: { parentSessionId, objectId, projectId: current.task.projectId, epoch, supervisorPid: process.pid }, subagentTask: { joinMode, state: 'running', phase: 'starting' } } });
  agentRuntimeStore.updateSession(child.id, { title: `合并：${current.mr.title}` });
  await agentRuntimeStore.flushSession(child.id);
  const retireUnlaunched = async () => {
    agentRuntimeStore.updateSession(child.id, { status: 'cancelled', activeRunId: null, completedAt: new Date().toISOString(), blockedReason: 'Merge task stopped before worker launch.' });
    agentRuntimeStore.updateSessionMetadata(child.id, { subagentTask: { joinMode, state: 'cancelled', phase: 'settled' } });
    await agentRuntimeStore.flushSession(child.id);
    return conversationGitService.get(parentSessionId, objectId);
  };
  try {
    const queued = await conversationGitService.setWorkerExecution(parentSessionId, objectId, { status: 'queued', phase: 'preparing', childSessionId: child.id, joinMode, epoch, summary: 'Merge worker queued.' });
    if (queued.status !== 'queued' || queued.epoch !== epoch) return retireUnlaunched();
    const started = await conversationGitService.setWorkerExecution(parentSessionId, objectId, { status: 'running', phase: 'preparing', summary: 'Merge worker started.' }, epoch);
    if (started.status !== 'running') return retireUnlaunched();
  } catch (error) {
    if (error instanceof GitMrError && error.code === 'WORKER_FENCED') return retireUnlaunched();
    throw error;
  }
  const running: WorkerState = { childSessionId: child.id, epoch, promise: Promise.resolve() }; running.promise = driveWorker(runs, parentSessionId, objectId, child.id, epoch, prompt); activeWorkers.set(objectId, running);
  return conversationGitService.get(parentSessionId, objectId);
}
async function launchWorker(parentSessionId: string, objectId: string, start: () => Promise<ConversationGitSnapshot>): Promise<ConversationGitSnapshot> {
  
  await conversationGitService.get(parentSessionId, objectId);
  const existing = launches.get(objectId); if (existing) return existing;
  const launch = outsideExecutionContext(() => conversationGitService.store.exclusive(`merge-worker-start:${objectId}`, start));
  launches.set(objectId, launch);
  try { return await launch; } finally { if (launches.get(objectId) === launch) launches.delete(objectId); }
}
async function waitForConversationMergeWorker(parentSessionId: string, snapshot: ConversationGitSnapshot, signal?: AbortSignal): Promise<ConversationGitSnapshot> {
  const childSessionId = snapshot.execution?.childSessionId;
  if (!childSessionId || snapshot.execution?.joinMode === 'async' || !['queued', 'running', 'pausing', 'cancelling'].includes(snapshot.execution?.status ?? '')) return snapshot;
  const { subagentCompletionBroker } = await import('../subagent-control-broker.js');
  await subagentCompletionBroker.recover(parentSessionId, childSessionId);
  const outcome = await subagentCompletionBroker.wait({ parentSessionId, childSessionIds: [childSessionId], signal });
  if (outcome.event) await subagentCompletionBroker.acknowledge(parentSessionId, childSessionId, outcome.event.eventSeq);
  if (outcome.reason === 'recovery_required' && !signal?.aborted) {
    
    const owned = activeWorkers.get(snapshot.task.id);
    if (owned) await withDeadline(owned.promise, 10_000, 'The failed merge worker has not settled yet.');
  }
  return conversationGitService.get(parentSessionId, snapshot.task.id);
}
async function pauseConversationMergeWorker(runs: MergeWorkerRunPort, parentSessionId: string, objectId: string): Promise<ConversationGitSnapshot> {
  const snapshot = await conversationGitService.get(parentSessionId, objectId); const childId = snapshot.execution?.childSessionId; if (!childId) return snapshot;
  await agentRuntimeStore.hydrateSessionSummary(childId, true);
  const pausing = await conversationGitService.setWorkerExecution(parentSessionId, objectId, { status: 'pausing', stopRequested: 'pause', phase: snapshot.execution?.phase ?? 'resolving', summary: 'Stopping merge worker.' });
  if (['completed', 'cancelled'].includes(pausing.status)) return conversationGitService.get(parentSessionId, objectId);
  try { await runs.interrupt(childId, 'Merge worker paused by the user.'); await runs.waitForIdle(childId); await activeWorkers.get(objectId)?.promise; }
  catch (error) { await conversationGitService.setWorkerExecution(parentSessionId, objectId, { status: 'recovery_required', phase: 'settled', error: error instanceof Error ? error.message : String(error) }); throw error; }
  await conversationGitService.setWorkerExecution(parentSessionId, objectId, { status: 'paused', phase: snapshot.execution?.phase ?? 'resolving', summary: 'Merge worker paused; isolated candidate retained.' }); return conversationGitService.get(parentSessionId, objectId);
}
async function resumeWorker(runs: MergeWorkerRunPort, parentSessionId: string, objectId: string, instructions?: string): Promise<ConversationGitSnapshot> {
  let snapshot = await conversationGitService.get(parentSessionId, objectId);
  if (['completed', 'cancelled'].includes(snapshot.execution?.status ?? '') || ['merged', 'noop'].includes(snapshot.mr.status)) return snapshot;
  if (['queued', 'running', 'pausing', 'cancelling'].includes(snapshot.execution?.status ?? '')) {
    if (instructions) throw new GitMrError('The merge worker is still active. Retry git.merge.resume with these instructions after it settles.', 'WORKER_BUSY');
    return snapshot;
  }
  
  const previous = activeWorkers.get(objectId);
  if (previous) {
    await withDeadline(previous.promise, 10_000, 'The previous merge worker has not stopped yet.');
    snapshot = await conversationGitService.get(parentSessionId, objectId);
    if (['completed', 'cancelled', 'pausing', 'cancelling'].includes(snapshot.execution?.status ?? '')) return snapshot;
  }
  if (snapshot.execution?.status === 'cancelled_cleanup_pending') { await conversationGitService.cancelWorkerMr(parentSessionId, objectId); return conversationGitService.get(parentSessionId, objectId); }
  if (snapshot.execution?.stopRequested === 'cancel') return cancelConversationMergeWorker(runs, parentSessionId, objectId);
  await agentRuntimeStore.hydrateSessionSummary(parentSessionId, true);
  const parent = agentRuntimeStore.getSession(parentSessionId);
  const fence = parentStopReason(parent);
  if (fence) throw new GitMrError(await reportParentFence(parentSessionId, objectId, parent, fence, 'resuming', !snapshot.execution), 'PARENT_STOPPED', 409);
  const joinMode = parent.status === 'completed' ? 'async' as const : 'blocking' as const;
  const childId = snapshot.execution?.childSessionId; if (!childId) return startWorker(runs, parentSessionId, objectId, true, instructions);
  await ensureSessionRecovered(childId);
  await agentRuntimeStore.hydrateSessionSummary(childId, true);
  const child = agentRuntimeStore.tryGetSession(childId); if (!child) return startWorker(runs, parentSessionId, objectId, true, instructions);
  const epoch = (snapshot.execution?.epoch ?? 0) + 1; const prompt = workerPrompt(objectId, instructions);
  await runs.reconcileFence(child.id);
  await withDeadline(runs.waitForIdle(child.id), 10_000, 'The previous merge worker has not released its session.');
  agentRuntimeStore.updateSessionMetadata(child.id, { [bindingKey]: { parentSessionId, objectId, projectId: child.projectId, epoch, supervisorPid: process.pid }, subagentTask: { joinMode, state: 'running', phase: 'resuming' } });
  await agentRuntimeStore.flushSession(child.id);
  await conversationGitService.setWorkerExecution(parentSessionId, objectId, { status: 'running', phase: snapshot.execution?.phase ?? 'resolving', epoch, joinMode, summary: 'Merge worker resumed.', error: undefined, stopRequested: undefined }, { epoch: snapshot.execution!.epoch, revision: snapshot.execution!.revision });
  const running: WorkerState = { childSessionId: child.id, epoch, promise: Promise.resolve() }; running.promise = outsideExecutionContext(() => driveWorker(runs, parentSessionId, objectId, child.id, epoch, prompt, 'continue')); activeWorkers.set(objectId, running); return conversationGitService.get(parentSessionId, objectId);
}
async function cancelConversationMergeWorker(runs: MergeWorkerRunPort, parentSessionId: string, objectId: string): Promise<ConversationGitSnapshot> {
  
  await conversationGitService.workerSnapshot(parentSessionId, objectId);
  const existing = cancellations.get(objectId);
  if (existing) return existing;
  const cancellation = outsideExecutionContext(() => cancelWorker(runs, parentSessionId, objectId));
  cancellations.set(objectId, cancellation);
  try { return await cancellation; }
  finally { if (cancellations.get(objectId) === cancellation) cancellations.delete(objectId); }
}
async function cancelWorker(runs: MergeWorkerRunPort, parentSessionId: string, objectId: string): Promise<ConversationGitSnapshot> {
  const snapshot = await conversationGitService.get(parentSessionId, objectId); const childId = snapshot.execution?.childSessionId;
  if (['completed', 'cancelled'].includes(snapshot.execution?.status ?? '') || ['merged', 'noop'].includes(snapshot.mr.status)) return snapshot;
  const cancelling = await conversationGitService.setWorkerExecution(parentSessionId, objectId, { status: 'cancelling', stopRequested: 'cancel', epoch: (snapshot.execution?.epoch ?? 0) + 1, phase: snapshot.execution?.phase ?? 'resolving', summary: 'Cancelling merge worker.' });
  if (['completed', 'cancelled'].includes(cancelling.status)) return conversationGitService.get(parentSessionId, objectId);
  if (childId) {
    await agentRuntimeStore.hydrateSessionSummary(childId, true);
    try { await runs.interrupt(childId, 'Merge cancelled by the user.'); await runs.waitForIdle(childId); await activeWorkers.get(objectId)?.promise; }
    catch (error) { await conversationGitService.setWorkerExecution(parentSessionId, objectId, { status: 'recovery_required', phase: 'settled', error: error instanceof Error ? error.message : String(error) }); throw error; }
  }
  await conversationGitService.cancelWorkerMr(parentSessionId, objectId); return conversationGitService.get(parentSessionId, objectId);
}









async function reportParentFence(parentSessionId: string, objectId: string, parent: AgentSession, fence: ParentStopReason,
  phase: 'starting' | 'resuming', recordUnlaunched: boolean): Promise<string> {
  const error = phase === 'starting'
    ? 'Continue the parent conversation before starting its merge worker.'
    : 'Continue the parent conversation before resuming its merge worker.';
  logger.warn({ parentSessionId, objectId, fence, phase, ...parentFenceEvidence(parent) },
    'Conversation merge worker fenced by the owning session stop state');
  if (!recordUnlaunched) return error;
  await conversationGitService.setWorkerExecution(parentSessionId, objectId, {
    status: 'failed', phase: 'settled', error,
    summary: '合并执行器未启动：所属会话已停止，请在该会话中继续对话后重试。',
  }).catch(catchError => logger.warn({ objectId, catchError: String(catchError) },
    'Could not record the fenced merge worker launch'));
  return error;
}
