import type { ConversationGitSnapshot, ConversationGitActionName } from './contracts.js';
import type { GitMrService } from '../../git-mr/service.js';

export interface MergeWorkerFlow {
  snapshot(): Promise<ConversationGitSnapshot>;
  action(action: ConversationGitActionName, snapshot: ConversationGitSnapshot): Promise<void>;
  packet(snapshot: ConversationGitSnapshot): ReturnType<GitMrService['conflictPacket']>;
  waiting(reason: string, snapshot: ConversationGitSnapshot): Promise<void>;
}


export async function advanceMergeWorker(flow: MergeWorkerFlow) {
  let recovered = false;
  const visited = new Set<string>();
  for (;;) {
    const snapshot = await flow.snapshot();
    const { mr, execution } = snapshot;
    const state = { objectId: snapshot.task.id, status: mr.status, candidateOid: mr.candidateOid };
    if (['merged', 'noop', 'cancelled'].includes(mr.status)) return { ...state, decision: 'done' as const };
    if (!execution || !['queued', 'running'].includes(execution.status))
      return { ...state, decision: 'waiting' as const, reason: execution?.summary ?? 'The merge worker is stopped.' };
    
    const fingerprint = JSON.stringify([mr.status, mr.currentStep, mr.candidateOid,
      mr.steps.map(step => step.status)]);
    if (visited.has(fingerprint)) {
      const reason = 'Git state did not advance. Inspect the retained candidate before continuing.';
      await flow.waiting(reason, snapshot);
      return { ...state, decision: 'waiting' as const, reason };
    }
    visited.add(fingerprint);
    if (mr.status === 'draft') { await flow.action('prepare', snapshot); continue; }
    if (mr.status === 'conflicted') {
      const packet = await flow.packet(snapshot);
      if (packet.totalFiles) return { ...state, decision: 'conflicts' as const, packet };
      await flow.action('continue', snapshot); continue;
    }
    
    if (mr.status === 'ready') { await flow.action('finalize', snapshot); continue; }
    if (!recovered && ['failed', 'interrupted', 'preparing', 'applying'].includes(mr.status)) {
      recovered = true; await flow.action('resume', snapshot); continue;
    }
    const reason = `Merge state ${mr.status} requires inspection; automatic recovery did not reach a decision point.`;
    await flow.waiting(reason, snapshot);
    return { ...state, decision: 'waiting' as const, reason };
  }
}
