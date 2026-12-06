import { isDeepStrictEqual } from "node:util";
import { flowScheduleSchema } from "../../../../packages/contracts/flow-schedule.js";
import { FlowLedgerError } from "./flow-ports.js";
import type { FlowMemberBoardRecord, FlowMemberBoardRepository, PendingFlowTimer } from "./member-board-repository.js";
import type { FlowMemberInboxItem, FlowMemberInboxService } from "./member-inbox-service.js";
import { flowWorkId } from "./work-ledger.js";
import { nextChatOccurrence, resumeSchedule } from "./member-schedule-policy.js";
import { decideWaitTick, threadWaitKey, waitTickKind, waitTimerText, type FlowThreadWait } from "./thread-wait-policy.js";

export class FlowMemberScheduleService {
  constructor(
    private readonly boards: FlowMemberBoardRepository,
    private readonly inbox: FlowMemberInboxService,
    private readonly now: () => string,
  ) {}

  async create(channelId: string, agentId: string, args: Record<string, unknown>, batch: FlowMemberInboxItem[], defaultProject: string) {
    const parsed = flowScheduleSchema.safeParse(args);
    if (!parsed.success) throw new FlowLedgerError(parsed.error.message, "VALIDATION");
    const spec = parsed.data;
    const source = batch.find((entry) => entry.kind === "user_message" && entry.messageId === spec.sourceMessageId);
    if (!source) throw new FlowLedgerError("定时任务需要关联本轮用户消息。", "VALIDATION");
    const key = "schedule_" + threadWaitKey([JSON.stringify([source.messageId, spec.slot])]);
    const until = new Date(spec.at).toISOString();
    const board = await this.boards.update(channelId, agentId, (b) => {
      if (b.waits.some((w) => w.key === key) || b.handed.some((m) => m.messageId === source.messageId && m.scheduleKeys?.includes(key))) return;
      if (Date.parse(until) <= Date.parse(this.now())) throw new FlowLedgerError("首次执行时间必须在未来。", "VALIDATION");
      const scheduled = {
        instruction: spec.instruction,
        mode: spec.mode,
        projectId: source.projectId ?? defaultProject,
        sourceMessageId: source.messageId,
        firstAt: until,
        repeat: spec.repeat,
        assigneeAgentIds: source.assigneeAgentIds,
      };
      const wait: FlowThreadWait = { key, until, threadIds: [], scheduled, intervalSec: spec.intervalSec };
      return { ...b, waits: [...b.waits, wait], handed: b.handed.map((m) => m.messageId === source.messageId
        ? { ...m, scheduleKeys: [...(m.scheduleKeys ?? []), key] } : m) };
    });
    const saved = board.waits.find((w) => w.key === key);
    return { key, until: saved?.until, enabled: !!saved && !saved.pausedAt, instruction: saved?.scheduled?.instruction };
  }

  async setEnabled(channelId: string, agentId: string, key: string, enabled: boolean) {
    await this.boards.update(channelId, agentId, (b) => {
      const wait = b.waits.find((w) => w.key === key);
      if (!wait) throw new FlowLedgerError("定时任务已结束或不存在。", "NOT_FOUND");
      if (enabled === !wait.pausedAt) return;
      const now = this.now();
      return { ...b, waits: b.waits.map((w) => w !== wait ? w : enabled ? resumeSchedule(w, now) : { ...w, pausedAt: now }) };
    });
  }

  async tick(channelId: string, agentId: string, board: FlowMemberBoardRecord, nowMs: number, fingerprints: Map<string, string>) {
    const due = new Map<string, { original: FlowThreadWait; next?: FlowThreadWait; mail: PendingFlowTimer }>();
    const at = new Date(nowMs).toISOString();
    for (const wait of board.waits) {
      if (wait.pausedAt) continue;
      let mail: PendingFlowTimer;
      let next: FlowThreadWait | undefined;
      if (wait.scheduled) {
        if (Date.parse(wait.until) > nowMs) continue;
        const until = nextChatOccurrence(wait, nowMs);
        if (until) next = { ...wait, until };
        const messageId = `scheduled_${wait.key}_${wait.until}`;
        mail = {
          messageId, at, scheduled: true,
          text: wait.scheduled.instruction,
          projectId: wait.scheduled.projectId,
          assigneeAgentIds: wait.scheduled.assigneeAgentIds,
          ...(wait.scheduled.mode === "remind" ? { replyOnly: true } : { workId: flowWorkId(channelId, [messageId]) }),
        };
      } else {
        const evidenceKey = fingerprints.get(wait.key) ?? "";
        const decision = decideWaitTick({ wait, nowMs, evidenceKey });
        if (decision.action === "hold") continue;
        const kind = waitTickKind(decision.action)!;
        if (decision.action === "heartbeat-wake") next = { ...wait, until: decision.rearmUntil, evidenceKey };
        mail = { messageId: `wait_${wait.key}_${kind}_${nowMs}`, text: waitTimerText(wait, kind), at,
          quietToUser: true, ...(wait.threadIds.length === 1 && { threadId: wait.threadIds[0] }) };
      }
      due.set(wait.key, { original: wait, next, mail });
    }

    
    const claimed = due.size ? await this.boards.update(channelId, agentId, (b) => {
      const deliveries: PendingFlowTimer[] = [];
      const waits = b.waits.flatMap((wait) => {
        const item = due.get(wait.key);
        if (!item || !isDeepStrictEqual(item.original, wait)) return [wait];
        deliveries.push(item.mail);
        return item.next ? [item.next] : [];
      });
      if (deliveries.length) return { ...b, waits, pendingTimers: [...(b.pendingTimers ?? []), ...deliveries] };
    }) : board;
    const pending = claimed.pendingTimers;
    if (!pending?.length) return claimed;
    await this.inbox.enqueue(channelId, agentId, pending.map((m) => ({ ...m, kind: "timer" })));
    const sent = new Set(pending.map((m) => m.messageId));
    return this.boards.update(channelId, agentId, (b) => {
      const remaining = b.pendingTimers?.filter((m) => !sent.has(m.messageId));
      if (remaining?.length !== b.pendingTimers?.length) return { ...b, pendingTimers: remaining };
    });
  }
}
