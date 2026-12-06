import { usesGoalWorkflow, workflowMode } from './workflow-mode.js';
import { resolveSessionUserRequest } from './session-user-request.js';
import { isWorkContinuation } from './work-intent.js';
import type { AgentRun, ToolCallRecord } from './contracts.js';
import { agentRuntimeStore as store } from './session-store.js';
import { workStore, type WorkRecord } from './work-store.js';
import { TaskStore } from './tools/task-tools.js';
import { discardedGitSubcommands } from './tools/bash-command-policy.js';
import { interactionService } from './interaction-service.js';
import { AgentValidationError } from './runtime-errors.js';
import { digest } from './work-fingerprint.js';
import { nowIso } from './runtime-ids.js';
import { subagentBlocksParent, listOwnedSubagentSessions } from './subagent-control-broker.js';
import { isSuccessfulProofCall, workOwnedCalls } from './evidence-inventory.js';

const TERMINAL = new Set(['completed', 'cancelled']);

const NUDGE_AFTER_STALE_STEPS = 3;

const CLOSING_AFTER_STALE_STEPS = 6;

const LEDGER_LIMIT = 200;


export const successfulEvidence = isSuccessfulProofCall;

class WorkRuntime {
  
  resumePaused(sessionId: string): void {
    const session = store.getSession(sessionId);
    const stop = session.sessionMetadata?.manualStop;
    if (!stop) return;
    const work = workStore.current(sessionId);
    if (work?.status === 'cancelled' && work.reason === 'Stopped by user.') {
      work.status = 'active';
      work.reason = null;
      work.result = null;
      work.noProgressSteps = 0;
      work.decisionFailures = 0;
      workStore.save(work);
    }
    store.updateSessionMetadata(sessionId, { manualStop: null });
  }

  attach(sessionId: string, run: AgentRun): WorkRecord {
    let work = workStore.current(sessionId);
    const session = store.getSession(sessionId);
    const trigger = run.triggerMessageId ? store.getMessage(sessionId, run.triggerMessageId) : undefined;
    const text = resolveSessionUserRequest(session, trigger?.content ?? '');
    const user = trigger?.metadata.source !== 'system_injection';
    const hasMedia = Boolean(trigger?.contentParts?.some(part => part.type !== 'text'));
    const hasContent = Boolean(text) || hasMedia;
    
    if (trigger && user && hasContent && session.sessionMetadata?.manualStop)
      store.updateSessionMetadata(sessionId, { manualStop: null });
    const continuing = !hasMedia && (isWorkContinuation(text) || text.startsWith('Session was ') || text.startsWith('Session previously '));
    const startsNewWork =
      !work ||
      (TERMINAL.has(work.status) &&
        user &&
        hasContent &&
        (work.status === 'cancelled' || !usesGoalWorkflow(session) || !continuing));
    if (startsNewWork) {
      const wasCancelled = work?.status === 'cancelled';
      if (work && TERMINAL.has(work.status)) {
        store.updateSessionMetadata(sessionId, {
          plan: null,
          ...(wasCancelled ? { manualStop: null } : {}),
        });
      }
      const old = store.listRuns(sessionId).some(r => r.id !== run.id);
      const previousMessages = store.listMessages(sessionId).filter(m => m.role === 'user' && m.metadata.source !== 'system_injection' && !isWorkContinuation(m.content));
      const savedPlan = session.sessionMetadata?.plan as { objective?: string } | undefined;
      const lastProposal = old ? store.listToolCalls(sessionId).filter(c => c.toolId === 'plan.propose').at(-1)?.inputRef as { objective?: string } | undefined : undefined;
      const objective = continuing ? savedPlan?.objective ?? lastProposal?.objective ?? previousMessages.at(-1)?.content ?? session.prompt : text || (hasMedia ? 'Media input' : session.prompt);
      work = workStore.create(sessionId, objective, old);
      if (old) work.requirements = previousMessages.map(m => ({ messageId: m.id, text: m.content, ...(m.contentParts ? { contentParts: m.contentParts } : {}) }));
      if (old) for (const r of store.listRuns(sessionId)) {
        if (!r.metadata.workId) store.updateRun(r.id, { metadata: { workId: work.id } });
      }
    }
    if (!work) throw new AgentValidationError('Unable to establish the active work checkpoint.');
    const fresh = Boolean(trigger && user && hasContent) && !continuing &&
      !work.requirements.some(r => r.messageId === trigger!.id);
    if (trigger && user && hasContent && fresh)
      work.requirements.push({ messageId: trigger.id, text, ...(trigger.contentParts ? { contentParts: trigger.contentParts } : {}) });
    if (fresh) {
      work.progressVersion++;
      work.noProgressSteps = 0;
      work.decisionFailures = 0;
      if (work.status === 'waiting') {
        work.status = 'active';
        work.reason = null;
        work.result = null;
      }
    }
    if (work.status === 'waiting' && !interactionService.pending(sessionId)) {
      work.status = 'active';
      if (work.reason === 'awaiting_input') { work.progressVersion++; work.noProgressSteps = 0; }
    }
    this.syncPlan(work);
    store.updateRun(run.id, { metadata: { workId: work.id } });
    return workStore.save(work);
  }

  



  onModeChanged(sessionId: string, previousMode: ReturnType<typeof workflowMode>): void {
    if (workflowMode(store.getSession(sessionId)) === previousMode) return;
    const work = workStore.current(sessionId);
    if (!work) return;
    work.status = 'active';
    work.result = null; work.reason = null;
    work.nextAction = null; work.expectedEvidence = null;
    work.noProgressSteps = 0; work.decisionFailures = 0;
    this.syncPlan(work);
    workStore.save(work);
  }

  syncPlan(work: WorkRecord): void {
    if (!usesGoalWorkflow(store.getSession(work.sessionId))) {
      work.planRevision = null;
      work.acceptanceCriteria = [];
      return;
    }
    const plan = store.getSession(work.sessionId).sessionMetadata?.plan as { revision?: number; status?: string; acceptanceCriteria?: string[] } | undefined;
    if (plan?.status === 'approved') {
      work.planRevision = plan.revision ?? null;
      work.planSnapshot = store.getSession(work.sessionId).sessionMetadata?.plan as Record<string, unknown>;
      work.acceptanceCriteria = plan.acceptanceCriteria ?? [];
    }
  }

  calls(work: WorkRecord): ToolCallRecord[] {
    return workOwnedCalls(work);
  }

  toolError(sessionId: string, toolId: string, args?: unknown): string | null {
    const work = workStore.current(sessionId);
    if (!work) return null;
    const command = (args as { command?: string } | undefined)?.command;
    if (toolId === 'bash' && command) {
      const blocked = discardedGitSubcommands(command);
      if (blocked.size) {
        const allowed = new Set(work.requirements.flatMap(r => [...discardedGitSubcommands(r.text)]));
        if ([...blocked].some(sub => !allowed.has(sub)))
          return 'Do not discard user changes for automatic baseline comparisons. An explicit user instruction is required. Read-only git queries (for example `git stash list`) remain allowed.';
      }
    }
    if (TERMINAL.has(work.status)) return `Work ${work.id} is ${work.status}; do not perform more operations.`;
    return null;
  }

  markWorkspaceDirty(sessionId: string): void {
    const work = workStore.current(sessionId);
    if (!work || TERMINAL.has(work.status) || work.workspaceDirty) return;
    work.workspaceDirty = true;
    workStore.save(work);
  }

  recordTool(call: ToolCallRecord): void {
    const work = workStore.current(call.sessionId);
    if (!work || TERMINAL.has(work.status)) return;
    this.syncPlan(work);
    let progressed = false;
    
    const output = call.outputRef as { path?: string; changed?: boolean; files?: Array<{ path: string; movePath?: string }>; error?: unknown } | null;
    const successful = ['completed', 'compacted'].includes(call.status) && !call.error && !output?.error;
    const changedPaths = !successful ? []
      : ['file.write', 'file.delete'].includes(call.toolId) && output?.path ? [output.path]
      : ['file.edit', 'file.multi_edit'].includes(call.toolId) && output?.path && output.changed !== false ? [output.path]
      : call.toolId === 'file.generate'
        ? (output?.files ?? []).flatMap(file => file.movePath ? [file.path, file.movePath] : [file.path]) : [];
    if (changedPaths.length) {
      work.hasChanges = true; work.changeVersion++;
      work.changedPaths = [...new Set([...work.changedPaths, ...changedPaths])];
      progressed = true;
    }
    
    if (call.outputRef !== null || call.error) {
      const key = `${call.toolId}:${call.argsHash}`;
      const outcome = digest({ status: call.status, error: call.error ?? null, result: call.outputRef });
      const entry = work.ledger.find(e => e.key === key);
      if (!entry) {
        work.ledger.push({ key, outcome, count: 1, at: nowIso() });
        if (work.ledger.length > LEDGER_LIMIT) work.ledger.splice(0, work.ledger.length - LEDGER_LIMIT);
        progressed = true;
      } else {
        if (entry.outcome !== outcome) progressed = true;
        entry.outcome = outcome; entry.count += 1; entry.at = nowIso();
      }
    }
    if (progressed) {
      work.progressVersion++;
      work.noProgressSteps = 0;
      work.nextAction = null; work.expectedEvidence = null;
      if (work.status === 'closing') work.status = 'active';
      if (work.reason?.startsWith('No new information') || work.reason?.startsWith('No closing decision')) work.reason = null;
    }
    workStore.patch(work);
  }

  afterStep(sessionId: string, stepId: string, previousVersion: number): WorkRecord | null {
    const work = workStore.current(sessionId);
    if (!work || TERMINAL.has(work.status) || work.observedSteps.includes(stepId)) return work;
    work.observedSteps.push(stepId);
    if (interactionService.pending(sessionId)) { work.status = 'waiting'; work.reason = 'awaiting_input'; return workStore.save(work); }
    const children = this.pendingChildren(work);
    if (work.progressVersion === previousVersion && !children) work.noProgressSteps++;
    else if (work.progressVersion !== previousVersion) work.noProgressSteps = 0;
    if (children) return workStore.save(work);
    if (!['active', 'closing'].includes(work.status)) return workStore.save(work);
    const tasks = TaskStore.fromEvents(sessionId).list();
    work.remaining = tasks.filter(t => t.status !== 'completed').map(t => t.subject);
    if (work.noProgressSteps >= CLOSING_AFTER_STALE_STEPS) {
      work.status = 'closing'; work.decisionFailures = 0;
      work.reason = `No new information in ${work.noProgressSteps} steps. ${this.stallDetail(sessionId)}`.trim();
    } else if (work.noProgressSteps >= NUDGE_AFTER_STALE_STEPS) {
      work.reason = `No new information in ${work.noProgressSteps} steps. ${this.stallDetail(sessionId)}`.trim();
    } else if (tasks.length && !work.remaining.length && !work.nextAction) {
      work.status = 'closing'; work.decisionFailures = 0; work.reason = 'All tracked tasks are done; submit results or identify a specific remaining requirement.';
    }
    return workStore.save(work);
  }

  
  stallDetail(sessionId: string): string {
    const counts = new Map<string, { count: number; summary: string }>();
    for (const call of store.listToolCalls(sessionId).slice(-30)) {
      const key = `${call.toolId}:${call.argsHash}`;
      const summary = (call.inputSummary || call.toolId).replace(/\s+/g, ' ').trim().slice(0, 120);
      const entry = counts.get(key);
      if (entry) entry.count += 1;
      else counts.set(key, { count: 1, summary });
    }
    const repeated = [...counts.values()].filter(entry => entry.count > 1).sort((a, b) => b.count - a.count).slice(0, 3);
    return repeated.length ? `Repeated: ${repeated.map(entry => `${entry.summary} (x${entry.count})`).join('; ')}.` : '';
  }

  
  rejectedCompletion(sessionId: string, message: string): WorkRecord | null {
    const work = workStore.current(sessionId);
    if (!work || TERMINAL.has(work.status)) return work;
    work.noProgressSteps += 1;
    if (work.noProgressSteps >= CLOSING_AFTER_STALE_STEPS) { work.status = 'closing'; work.decisionFailures = 0; }
    else work.status = 'active';
    work.reason = `${message} (No new information in ${work.noProgressSteps} steps.)`;
    return workStore.save(work);
  }

  


  pendingChildren(work: WorkRecord): number {
    return listOwnedSubagentSessions(work.sessionId, store).filter(s => subagentBlocksParent(s) &&
      (!workStore.current(s.id) || !TERMINAL.has(workStore.current(s.id)!.status))).length;
  }

  
  prompt(sessionId: string): string {
    if (!workStore.current(sessionId)) return '';
    return workflowMode(store.getSession(sessionId)) === 'plan'
      ? 'Session mode: plan. Writes and execution are allowed here; a proposal is advisory until the user acts on it. A final response ends this turn, not an implementation or goal acceptance.'
      : '';
  }
}
export const workRuntime = new WorkRuntime();
