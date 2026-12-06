














import type {
  FlowCard,
  FlowCardActionKind,
  FlowCardActionRequest,
  FlowCardActionResponse,
  FlowCardAnswers,
  FlowErrorBody,
} from "../../../../packages/contracts/flow.js";
import type { FlowDecisionApplier } from "./flow-ports.js";
import type { FlowInteractionReply, FlowRuntimePort } from "./delivery-adapter.js";
import type { FlowMailboxService } from "./mailbox-service.js";
import { FlowMergeRefusal, type FlowMergePort } from "./merge-changes.js";
import type { FlowReconciler } from "./reconciler.js";
import type { FlowRouteDecisionWithMode } from "./router-policy.js";
import { createTerminalHostClient, FlowTerminalHostError, type FlowTerminalHostPort } from "./terminal-host-client.js";
import type { FlowCardRecord, FlowThreadRecord, FlowThreadRepository } from "./thread-repository.js";

export class FlowActionError extends Error {
  constructor(message: string, readonly code: FlowErrorBody["code"]) {
    super(message);
    this.name = "FlowActionError";
  }
}


const ALLOWED: Record<FlowCard["kind"], ReadonlySet<FlowCardActionKind>> = {
  approval: new Set(["allow", "deny"]),
  choice: new Set(["pick", "answer", "skip"]),
  plan: new Set(["approve", "deny"]),
  progress: new Set(["retry"]),
  
  result: new Set(["retry", "merge"]),
  report: new Set(),
  trend: new Set(),
  digest: new Set(),
  handoff: new Set(),
  
  
  
  
  terminal: new Set(["takeover", "handback", "reply-secret"]),
};






const NON_SETTLING: ReadonlySet<FlowCardActionKind> = new Set(["retry", "takeover", "handback", "reply-secret"]);

export function resolutionOf(
  request: Pick<FlowCardActionRequest, "action" | "option" | "answers">,
): string {
  if (request.action === "pick") return `pick:${request.option ?? 0}`;
  
  if (request.action === "answer") return `answer:${JSON.stringify(request.answers ?? {})}`;
  return request.action;
}







function asActionError(error: unknown): unknown {
  if (error instanceof FlowActionError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : "";
  if (code === "VALIDATION" || code === "VALIDATION_ERROR" || code === "RECOVERY_REQUIRED")
    return new FlowActionError(message || "This answer was rejected.", "VALIDATION");
  if (code === "INTERACTION_CONFLICT" || code === "REVISION_CONFLICT")
    return new FlowActionError(message || "The form changed. Reload it before answering.", "REVISION_CONFLICT");
  if (code === "NOT_FOUND") return new FlowActionError(message || "The card's thread is gone.", "NOT_FOUND");
  
  return error;
}


function asTerminalHostError(error: unknown): unknown {
  if (!(error instanceof FlowTerminalHostError)) return error;
  if (error.code === "NOT_FOUND") return new FlowActionError(error.message, "NOT_FOUND");
  if (error.code === "VALIDATION") return new FlowActionError(error.message, "VALIDATION");
  return new FlowActionError(error.message, "UNAVAILABLE");
}

export interface FlowCardActionServiceDeps {
  repo: FlowThreadRepository;
  runtime: FlowRuntimePort;
  mailbox: FlowMailboxService;
  reconciler: FlowReconciler;
  applier: FlowDecisionApplier;
  
  merge: FlowMergePort;
  
  terminal?: FlowTerminalHostPort;
  
  memberAsk?: {
    answer(channelId: string, card: FlowCard, request: FlowCardActionRequest): Promise<boolean>;
  };
}

export class FlowCardActionService {
  private readonly terminal: FlowTerminalHostPort;

  constructor(private readonly deps: FlowCardActionServiceDeps) {
    this.terminal = deps.terminal ?? createTerminalHostClient();
  }

  async handle(channelId: string, cardId: string, request: FlowCardActionRequest): Promise<FlowCardActionResponse> {
    const before = await this.deps.repo.getCard(channelId, cardId);
    if (!before) throw new FlowActionError(`Card ${cardId} not found.`, "NOT_FOUND");
    const prior = before.actions[request.actionId];
    if (prior) {
      if (prior.action !== request.action || prior.option !== request.option)
        throw new FlowActionError("This actionId was already used for a different action.", "IDEMPOTENCY_CONFLICT");
      if (prior.status === "done") return { card: before.card, duplicate: true };
    } else {
      this.validate(before, request);
    }

    let owner = false;
    const recorded = await this.deps.repo.updateCard(channelId, cardId, (current) => {
      owner = false;
      if (!current) return undefined;
      const existing = current.actions[request.actionId];
      if (existing) return undefined;
      this.validate(current, request);
      owner = true;
      return {
        ...current,
        actions: {
          ...current.actions,
          [request.actionId]: { action: request.action, ...(request.option !== undefined ? { option: request.option } : {}), status: "pending" },
        },
      };
    });
    if (!recorded) throw new FlowActionError(`Card ${cardId} not found.`, "NOT_FOUND");

    
    const outcome = await this.effect(channelId, recorded.card, request);

    
    const settles = !NON_SETTLING.has(request.action);
    await this.deps.repo.publishCard(channelId, cardId);
    await this.deps.repo.updateCard(channelId, cardId, (current) => {
      if (!current) return undefined;
      const action = current.actions[request.actionId];
      if (action?.status === "done") return undefined;
      const card = settles && current.card.state !== "resolved"
        ? ({ ...current.card, state: "resolved", resolution: outcome ?? resolutionOf(request), revision: current.card.revision + 1 } as FlowCard)
        : current.card;
      return { ...current, card, actions: { ...current.actions, [request.actionId]: { ...action!, status: "done" } } };
    });
    const after = (await this.deps.repo.publishCard(channelId, cardId))!;
    if (recorded.card.threadId) await this.deps.reconciler.reconcileThread(channelId, recorded.card.threadId).catch(() => undefined);
    return { card: after.card, duplicate: !owner };
  }

  private validate(record: FlowCardRecord, request: FlowCardActionRequest): void {
    const card = record.card;
    if (!ALLOWED[card.kind].has(request.action))
      throw new FlowActionError(`Action ${request.action} is not available on a ${card.kind} card.`, "VALIDATION");
    if (card.revision !== request.expectedRevision)
      throw new FlowActionError(`Card revision is ${card.revision}, expected ${request.expectedRevision}.`, "REVISION_CONFLICT");
    if (card.state === "resolved" && request.action !== "retry")
      throw new FlowActionError("This card was already handled.", "REVISION_CONFLICT");
    if (request.action === "pick") {
      const options = (card.data as { options?: string[] }).options ?? [];
      if (request.option === undefined || request.option < 0 || request.option >= options.length)
        throw new FlowActionError("Pick an existing option.", "VALIDATION");
    }
    if (request.action === "answer") {
      const questions = (card.data as { questions?: Array<{ id: string }> }).questions ?? [];
      const answers = Object.keys(request.answers ?? {});
      if (!answers.length) throw new FlowActionError("Answer at least one question.", "VALIDATION");
      if (questions.length && answers.some((id) => !questions.some((q) => q.id === id)))
        throw new FlowActionError("This question belongs to another form.", "VALIDATION");
    }
    if (request.action === "reply-secret") {
      
      const secret = request.secret;
      if (!secret?.formId || !secret.ivB64 || !secret.ctB64)
        throw new FlowActionError("The sealed answer is incomplete.", "VALIDATION");
    }
  }

  private async effect(channelId: string, card: FlowCard, request: FlowCardActionRequest): Promise<string | void> {
    const thread = card.threadId ? await this.deps.repo.getThread(channelId, card.threadId) : null;
    const sessionId = thread?.view.rootSessionId;
    switch (card.kind) {
      case "approval": {
        if (!sessionId) throw new FlowActionError("The card's thread is gone.", "NOT_FOUND");
        try {
          await this.deps.runtime.replyPermission(sessionId, card.data.interactionId, request.action === "allow" ? "once" : "reject");
        } catch (error) {
          if ((error as { code?: unknown }).code === "PERMISSION_EXPIRED") return "expired";
          throw error;
        }
        return;
      }
      case "plan": {
        if (!sessionId) throw new FlowActionError("The card's thread is gone.", "NOT_FOUND");
        const pending = await this.pendingInteraction(sessionId, card.data.interactionId);
        if (!pending) return;
        try {
          await this.deps.runtime.replyInteraction(sessionId, pending.id, {
            revision: pending.revision,
            action: request.action === "approve" ? "execute" : "cancel",
          });
        } catch (error) {
          throw asActionError(error);
        }
        return;
      }
      case "choice": {
        const option = request.option ?? 0;
        if (request.action === "pick" && card.data.candidateProjectIds?.length) {
          
          const projectId = card.data.candidateProjectIds[option];
          if (!projectId || !card.data.messageIds?.length) throw new FlowActionError("Pick an existing option.", "VALIDATION");
          const route = card.data.route ?? {};
          const decision: FlowRouteDecisionWithMode = {
            channelId,
            messageIds: card.data.messageIds,
            action: "new_thread",
            projectId,
            ...(route.agentId ? { agentId: route.agentId } : {}),
            ...(route.role ? { role: route.role } : {}),
            ...(route.focus ? { focus: route.focus } : {}),
            ...(route.mode ? { mode: route.mode } : {}),
            confidence: 1,
            source: "fast",
          };
          await this.deps.applier.apply(decision);
          return;
        }
        if (request.action === "pick" && card.data.candidateThreadIds?.length) {
          
          const threadId = card.data.candidateThreadIds[option];
          if (!threadId || !card.data.messageIds?.length) throw new FlowActionError("Pick an existing option.", "VALIDATION");
          await this.deps.applier.apply({
            channelId,
            messageIds: card.data.messageIds,
            action: "continue",
            threadId,
            confidence: 1,
            source: "fast",
          });
          return;
        }
        if (!card.data.interactionId && (await this.deps.memberAsk?.answer(channelId, card, request))) return;
        if (!sessionId || !card.data.interactionId) throw new FlowActionError("The card's thread is gone.", "NOT_FOUND");
        const pending = await this.pendingInteraction(sessionId, card.data.interactionId);
        if (!pending) return;
        if (request.action === "skip") {
          
          try {
            await this.deps.runtime.replyInteraction(sessionId, pending.id, { revision: pending.revision, action: "skip" });
          } catch (error) {
            throw asActionError(error);
          }
          return;
        }
        if (request.action === "answer") {
          
          await this.submitForm(sessionId, pending, request.answers ?? {});
          return;
        }
        const question = pending.questions?.[0];
        const value = question?.options?.[option]?.value;
        if (!question || value === undefined) throw new FlowActionError("Pick an existing option.", "VALIDATION");
        await this.submitForm(sessionId, pending, { [question.id]: value });
        return;
      }
      case "terminal": {
        
        
        
        const terminalSessionId = card.data.sessionId;
        const caller = thread?.view.rootSessionId;
        if (!terminalSessionId) throw new FlowActionError("The card's terminal is gone.", "NOT_FOUND");
        if (!caller) throw new FlowActionError("The card's thread is gone.", "NOT_FOUND");
        try {
          if (request.action === "reply-secret") {
            const secret = request.secret;
            if (!secret) throw new FlowActionError("The sealed answer is incomplete.", "VALIDATION");
            await this.terminal.answerSecret(terminalSessionId, secret, caller);
            return;
          }
          await this.terminal.lease(terminalSessionId, request.action === "takeover" ? "take" : "release", caller);
        } catch (error) {
          throw asTerminalHostError(error);
        }
        return;
      }
      case "progress":
      case "result": {
        
        if (request.action === "merge") return this.mergeResult(card.kind === "result" ? card.data.files : [], thread);
        if (!card.threadId) throw new FlowActionError("Nothing to retry.", "VALIDATION");
        await this.deps.mailbox.retry(channelId, card.threadId);
        await this.deps.reconciler.reconcileThread(channelId, card.threadId, { force: true });
        return;
      }
      default:
        throw new FlowActionError(`Action ${request.action} is not available on a ${card.kind} card.`, "VALIDATION");
    }
  }

  



  private async mergeResult(
    files: ReadonlyArray<{ path: string }>,
    thread: FlowThreadRecord | null,
  ): Promise<string> {
    
    if (!thread) throw new FlowActionError("The card's thread is gone.", "NOT_FOUND");
    try {
      await this.deps.merge.mergeSessionChanges({
        sessionId: thread.view.rootSessionId,
        projectId: thread.projectId,
        paths: files.map((file) => file.path),
      });
    } catch (error) {
      if (error instanceof FlowMergeRefusal) throw new FlowActionError(error.message, error.code);
      throw error;
    }
    return "merge";
  }

  private async pendingInteraction(sessionId: string, interactionId: string) {
    return (await this.deps.runtime.pendingInteractions(sessionId)).find((i) => i.id === interactionId) ?? null;
  }

  




  private async submitForm(
    sessionId: string,
    pending: { id: string; revision: number; questions?: Array<{ id: string }> },
    answers: FlowCardAnswers,
  ): Promise<void> {
    const known = new Set((pending.questions ?? []).map((question) => question.id));
    const scoped = Object.fromEntries(
      Object.entries(answers).filter(([id]) => !known.size || known.has(id)),
    ) as Record<string, string | string[]>;
    if (!Object.keys(scoped).length) throw new FlowActionError("Answer at least one question.", "VALIDATION");
    const reply: FlowInteractionReply = { revision: pending.revision, action: "submit", answers: scoped };
    try {
      await this.deps.runtime.replyInteraction(sessionId, pending.id, reply);
    } catch (error) {
      throw asActionError(error);
    }
  }
}
