









import type { FlowCard, FlowChoiceQuestion, FlowLiveEvent, FlowThreadResult, FlowThreadStatus } from "../../../../packages/contracts/flow.js";
import { acceptanceLabels, pendingAcceptance, withCurrentAcceptance } from "./thread-acceptance.js";
import { resultKey, settledResult, unknownResult } from "./thread-result-repository.js";
import { currentActivity, projectActivity, type FlowActivity } from "./activity-policy.js";
import type { FlowSignals } from "./flow-ports.js";
import type {
  FlowInteractionQuestion,
  FlowPendingInteraction,
  FlowPendingPermission,
  FlowRuntimePort,
  FlowSessionSnapshot,
  FlowTerminalTail,
} from "./delivery-adapter.js";
import { pendingEntries } from "./mailbox-service.js";
import type { FlowMailbox, FlowThreadRecord, FlowThreadRepository } from "./thread-repository.js";
import { stepsKey } from "./thread-repository.js";
import { deriveThreadStatus, isSettledThreadStatus } from "./thread-status-policy.js";



export const progressCardId = (threadId: string) => `progress:${threadId}`;
export const approvalCardId = (threadId: string, permissionId: string) => `approval:${threadId}:${permissionId}`;
export const interactionCardId = (threadId: string, interactionId: string) => `interaction:${threadId}:${interactionId}`;
export const terminalCardId = (threadId: string, terminalSessionId: string) => `terminal:${threadId}:${terminalSessionId}`;


function choiceQuestion(question: FlowInteractionQuestion): FlowChoiceQuestion {
  return {
    id: question.id,
    label: question.label,
    type: question.type,
    required: question.required !== false,
    ...(question.options?.length ? { options: question.options.map((option) => ({ value: option.value, label: option.label })) } : {}),
    ...(question.recommended?.length ? { recommended: question.recommended } : {}),
    ...(question.min !== undefined ? { min: question.min } : {}),
    ...(question.max !== undefined ? { max: question.max } : {}),
  };
}
export const resultCardId = (threadId: string, runId: string) => `result:${threadId}:${runId}`;


export const FLOW_LIVE_POINTS = 8;


export const FLOW_TERMINAL_TAIL_LINES = 200;

const BRIEF_MAX = 120;


const PERMISSION_LIVE_STATUSES = new Set(["waiting_permission", "running", "queued"]);

function brief(summary: string | null | undefined, fallback: string): string {
  const line = (summary ?? "").split("\n").map((l) => l.trim()).find(Boolean);
  if (!line) return fallback;
  return line.length > BRIEF_MAX ? `${line.slice(0, BRIEF_MAX - 1)}…` : line;
}

export interface FlowProjectionInput {
  channelId: string;
  record: FlowThreadRecord;
  session: FlowSessionSnapshot | null;
  mailbox: FlowMailbox;
  gateFull: boolean;
  
  failureNote?: string;
  
  sessionLost?: string;
}

export interface FlowSessionProjectorDeps {
  repo: FlowThreadRepository;
  runtime: FlowRuntimePort;
  signals: FlowSignals;
  now?: () => string;
}

export class FlowSessionProjector {
  private readonly now: () => string;
  private readonly live = new Map<string, Map<string, FlowLiveEvent>>();
  private readonly liveKeys = new Map<string, string>();
  
  private readonly tails = new Map<string, number>();

  constructor(private readonly deps: FlowSessionProjectorDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  liveValues(channelId: string): FlowLiveEvent[] {
    return [...(this.live.get(channelId)?.values() ?? [])];
  }

  
  async project(input: FlowProjectionInput): Promise<void> {
    const { channelId, record, session, mailbox } = input;
    const threadId = record.view.id;
    
    if (record.publishedRevision === 0 && !session && !input.sessionLost) return;
    const sessionId = record.view.rootSessionId;
    const swarmRunning = session?.swarm === "running" && (session.status === "completed" || session.status === "idle");
    const runtimeStatus = deriveThreadStatus({
      blocked: Boolean(mailbox.blocked),
      session: input.sessionLost ? "failed" : swarmRunning ? "running" : session?.status ?? null,
      inflight: Boolean(mailbox.inflight),
      hasPending: pendingEntries(mailbox).length > 0,
      gateFull: input.gateFull,
    });
    const result = record.memberAgent && session && !swarmRunning && (session.status === "completed" || session.status === "failed")
      ? await this.settledRun(channelId, record, session) : null;
    const missing = runtimeStatus === "completed" && record.memberAgent
      ? pendingAcceptance(record, result) : [];
    const awaitingVerification = runtimeStatus === "completed" && Boolean(record.memberAgent)
      && (missing.length > 0 || (session?.status === "completed" && result?.outcome !== "done"));
    const status = awaitingVerification ? "waiting" : runtimeStatus;
    const exists = session !== null;
    const steps = exists ? await this.deps.runtime.readSteps(sessionId).catch(() => record.view.steps ?? []) : record.view.steps ?? [];
    const labels = acceptanceLabels(record, [...new Set([...missing, ...(result?.missingChecks ?? []), ...(result?.unpassedChecks ?? [])])]);
    const reason = awaitingVerification
      ? labels.length ? `待验：${labels.join("、")}` : "待验"
      : status === "blocked"
        ? mailbox.blocked?.reason
        : status === "failed"
          ? input.sessionLost ?? input.failureNote ?? session?.blockedReason ?? undefined
          : undefined;

    
    await this.deps.repo.publishThread(channelId, threadId);
    await this.deps.repo.updateThread(channelId, threadId, (current) => {
      const view = current.view;
      const nextBrief = awaitingVerification ? view.brief : brief(session?.resultSummary, view.brief);
      const same =
        view.status === status &&
        stepsKey(view.steps) === stepsKey(steps) &&
        (view.reason ?? undefined) === (reason ?? undefined) &&
        view.brief === nextBrief;
      if (same) return undefined;
      const { reason: _old, ...rest } = view;
      return {
        ...current,
        view: {
          ...rest,
          status,
          brief: nextBrief,
          ...(steps.length ? { steps } : {}),
          ...(reason ? { reason } : {}),
          revision: view.revision + 1,
          updatedAt: this.now(),
        },
      };
    });
    await this.deps.repo.publishThread(channelId, threadId);

    if (mailbox.deliveredThrough > 0 || (session && session.status !== "idle")) {
      await this.deps.repo.upsertCard(channelId, {
        cardId: progressCardId(threadId),
        kind: "progress",
        threadId,
        sourceId: sessionId,
        state: isSettledThreadStatus(status) ? "resolved" : "open",
        ...(isSettledThreadStatus(status) ? { resolution: status } : {}),
        data: { title: record.view.title },
      } as Omit<FlowCard, "revision">);
      const activity = exists
        ? projectActivity(await this.deps.runtime.readToolCalls(sessionId).catch(() => []), FLOW_LIVE_POINTS)
        : undefined;
      this.emitProgressLive(channelId, progressCardId(threadId), awaitingVerification ? [] : steps, status, activity);
    }

    if (!exists) return;
    await this.projectInteractions(channelId, threadId, sessionId, session);
    await this.projectTerminals(channelId, threadId, sessionId, record.projectId);
  }

  




  private async projectTerminals(
    channelId: string,
    threadId: string,
    sessionId: string,
    projectId: string,
  ): Promise<void> {
    const read = this.deps.runtime.readTerminals;
    if (!read) return;
    const terminals = await read.call(this.deps.runtime, sessionId, projectId).catch(() => null);
    if (!terminals) return;
    const open = new Set<string>();
    for (const terminal of terminals) {
      const cardId = terminalCardId(threadId, terminal.sessionId);
      const ended = terminal.state === "exited" || terminal.state === "unconfirmed";
      if (!ended) open.add(cardId);
      await this.deps.repo.upsertCard(channelId, {
        cardId,
        kind: "terminal",
        threadId,
        sourceId: terminal.sessionId,
        state: ended ? "resolved" : "open",
        ...(ended ? { resolution: terminal.state } : {}),
        data: {
          projectId,
          sessionId: terminal.sessionId,
          terminalId: terminal.terminalId,
          title: terminal.title,
          subtitle: terminal.subtitle,
          transport: terminal.transport,
          state: terminal.state,
          leaseOwner: terminal.leaseOwner,
          ...(terminal.lastCommand ? { lastCommand: terminal.lastCommand } : {}),
          ...(terminal.pendingKind ? { pendingKind: terminal.pendingKind } : {}),
        },
      } as Omit<FlowCard, "revision">);
      
      if (!ended) await this.projectTerminalTail(channelId, cardId, sessionId, projectId, terminal.sessionId);
    }
    
    
    const cards = await this.deps.repo.ledger.listMeta<{ card: FlowCard }>(channelId, "card:");
    for (const { value } of cards) {
      const card = value.card;
      if (card.kind !== "terminal" || card.threadId !== threadId) continue;
      if (card.state !== "open" || open.has(card.cardId)) continue;
      await this.deps.repo.upsertCard(channelId, { ...withoutRevision(card), state: "resolved", resolution: card.resolution ?? "closed" });
    }
  }

  




  private async projectTerminalTail(
    channelId: string,
    cardId: string,
    sessionId: string,
    projectId: string,
    terminalSessionId: string,
  ): Promise<void> {
    const read = this.deps.runtime.readTerminalTail;
    if (!read) return;
    const tail = await read
      .call(this.deps.runtime, sessionId, projectId, terminalSessionId, this.tails.get(cardId))
      .catch(() => null);
    if (!tail) return;
    this.tails.set(cardId, tail.cursor);
    this.emitTerminalTail(channelId, cardId, tail);
  }

  




  emitTerminalTail(channelId: string, cardId: string, tail: FlowTerminalTail): void {
    const lines = tail.lines.slice(-FLOW_TERMINAL_TAIL_LINES);
    const truncated = tail.truncated || lines.length < tail.lines.length;
    if (!lines.length && !truncated) return;
    const event: FlowLiveEvent = { type: "terminal.tail", channelId, cardId, lines, cursor: tail.cursor, truncated };
    this.emitLive(channelId, cardId, event, JSON.stringify([tail.cursor, truncated, lines]));
  }

  private async projectInteractions(
    channelId: string,
    threadId: string,
    sessionId: string,
    session: FlowSessionSnapshot,
  ): Promise<void> {
    
    const [permissions, interactions] = await Promise.all([
      PERMISSION_LIVE_STATUSES.has(session.status ?? "") ? this.deps.runtime.pendingPermissions(sessionId) : Promise.resolve([] as FlowPendingPermission[]),
      session.status === "waiting_input" ? this.deps.runtime.pendingInteractions(sessionId) : Promise.resolve([] as FlowPendingInteraction[]),
    ]);
    const openIds = new Set<string>();
    for (const permission of permissions) {
      const cardId = approvalCardId(threadId, permission.id);
      openIds.add(cardId);
      await this.ensureOpen(channelId, {
        cardId,
        kind: "approval",
        threadId,
        sourceId: permission.id,
        state: "open",
        data: { why: permission.reason, interactionId: permission.id, ...(permission.command ? { command: permission.command } : {}) },
      } as Omit<FlowCard, "revision">);
    }
    for (const interaction of interactions) {
      const cardId = interactionCardId(threadId, interaction.id);
      openIds.add(cardId);
      const desired: Omit<FlowCard, "revision"> =
        interaction.kind === "plan_approval"
          ? { cardId, kind: "plan", threadId, sourceId: interaction.id, state: "open",
              data: { title: interaction.title, items: interaction.planSteps ?? [], interactionId: interaction.id } }
          : { cardId, kind: "choice", threadId, sourceId: interaction.id, state: "open",
              data: { question: interaction.questions?.[0]?.label ?? interaction.title,
                      options: (interaction.questions?.[0]?.options ?? []).map((o) => o.label),
                      ...(interaction.questions?.length ? { questions: interaction.questions.map(choiceQuestion) } : {}),
                      interactionId: interaction.id } };
      await this.ensureOpen(channelId, desired);
    }
    
    const cards = await this.deps.repo.ledger.listMeta<{ card: FlowCard }>(channelId, "card:");
    for (const { value } of cards) {
      const card = value.card;
      if (card.threadId !== threadId || card.state !== "open" || openIds.has(card.cardId)) continue;
      if (card.kind !== "approval" && !card.cardId.startsWith("interaction:")) continue;
      await this.deps.repo.upsertCard(channelId, { ...withoutRevision(card), state: "resolved", resolution: card.resolution ?? "handled" });
    }
  }

  
  private async ensureOpen(channelId: string, desired: Omit<FlowCard, "revision">): Promise<void> {
    const existing = await this.deps.repo.getCard(channelId, desired.cardId);
    if (existing && existing.card.state === "resolved") return;
    await this.deps.repo.upsertCard(channelId, desired);
  }

  private async settledRun(channelId: string, record: FlowThreadRecord, session: FlowSessionSnapshot) {
    const threadId = record.view.id;
    const [latest] = await this.deps.runtime.listRuns(session.id);
    if (!latest || (latest.status !== "completed" && latest.status !== "failed")) return null;
    const stored = await this.deps.repo.read<FlowThreadResult>(channelId, resultKey(threadId, latest.runId));
    const result = settledResult(stored ?? unknownResult({
      threadId, runId: latest.runId, sessionId: session.id, at: record.view.updatedAt,
    }), latest.status);
    return withCurrentAcceptance(record, result);
  }

  




  private emitProgressLive(
    channelId: string,
    cardId: string,
    steps: Array<{ state: string; text: string }>,
    status: FlowThreadStatus,
    recorded?: FlowActivity,
  ): void {
    const done = steps.filter((s) => s.state === "done").length;
    const percent = status === "completed" ? 100 : steps.length ? Math.round((done / steps.length) * 100) : undefined;
    const points = recorded?.points ?? [];
    const activity = status === "running" ? currentActivity(points) ?? steps.find((s) => s.state === "now")?.text : undefined;
    const event: FlowLiveEvent = {
      type: "live.card",
      channelId,
      cardId,
      ...(percent !== undefined ? { percent } : {}),
      ...(activity ? { activity } : {}),
      ...(points.length ? { points } : {}),
      ...(recorded && recorded.counts.all ? { counts: recorded.counts } : {}),
    };
    const key = JSON.stringify([percent ?? null, activity ?? null, points.map((p) => [p.id, p.state]), recorded?.counts ?? null]);
    this.emitLive(channelId, cardId, event, key);
  }

  




  private emitLive(channelId: string, cardId: string, event: FlowLiveEvent, key: string): void {
    if (this.liveKeys.get(cardId) === key) return;
    this.liveKeys.set(cardId, key);
    let values = this.live.get(channelId);
    if (!values) this.live.set(channelId, (values = new Map()));
    values.set(cardId, event);
    this.deps.signals.emitLive(event);
  }

  

  private readonly resolving = new Set<string>();
  private readonly queued = new Set<string>();

  




  watch(run: (sessionId: string) => Promise<void>, onError?: (sessionId: string, error: unknown) => void): () => void {
    return this.deps.runtime.subscribe((sessionId) => {
      if (this.resolving.has(sessionId)) {
        this.queued.add(sessionId);
        return;
      }
      this.resolving.add(sessionId);
      void (async () => {
        do {
          this.queued.delete(sessionId);
          try {
            await run(sessionId);
          } catch (error) {
            onError?.(sessionId, error);
          }
        } while (this.queued.has(sessionId));
      })().finally(() => this.resolving.delete(sessionId));
    });
  }
}

function withoutRevision(card: FlowCard): Omit<FlowCard, "revision"> {
  const { revision: _revision, ...rest } = card;
  return rest as Omit<FlowCard, "revision">;
}
