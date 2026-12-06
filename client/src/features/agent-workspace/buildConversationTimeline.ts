import { visualizationReplyParts } from "./visualizationTranscript";
import { gitMergeReplyParts } from "./gitMergeTranscript";
import { readTurnReferences } from "./turnReferences";
import { readSessionUserPrompt } from "./sessionMetadata";
import { modelDisplayName } from "./modelReference";
import type { RuntimeContentPart } from "../../adapters/transport/runtimeMedia";
import type {
  AgentInteraction,
  ContextCompactionState,
  AgentRun,
  AgentRunStep,
  AgentRuntimeMessage,
  AgentSession,
  ToolCallRecord,
  TurnReference,
} from "../../adapters/transport/agentRuntime";
import {
  buildInterleavedTurns,
  type InterleavedTurn,
  type TurnContentBlock,
} from "./buildInterleavedTurns";
import { isSubagentCardBlock } from "./subagentCallMatch";
import { selectCloseouts, type CloseoutEntry } from "./closeout/closeoutModel";
import { closeoutTailSteps, projectCloseoutBlocks } from "./closeout/closeoutTranscript";

export type ConversationTimelineEntry =
  | {
      id: string;
      kind: "compaction";
      createdAt: string;
      label: string;
      state: ContextCompactionState;
    }
  | {
      id: string;
      kind: "error";
      createdAt: string;
      label: string;
      message: string;
      model: string | null;
    }
  | {
      id: string;
      kind: "interaction";
      createdAt: string;
      label: string;
      interaction: AgentInteraction;
      disabled?: boolean;
    }
  | {
      id: string;
      kind: "closeout";
      createdAt: string;
      label: string;
      session: AgentSession;
      closeout: CloseoutEntry;
    }
  | {
      id: string;
      kind: "model_switch";
      createdAt: string;
      label: string;
      fromModel: string;
      toModel: string;
    }
  | (UserMessageTimelineEntry & { kind: "user" })
  | {
      id: string;
      kind: "agent";
      createdAt: string;
      label: string;
      turn: InterleavedTurn;
      



      finalReply?: boolean;
    }
  | {
      id: string;
      kind: "work_log";
      createdAt: string;
      label: string;
      turns: InterleavedTurn[];
      stats: WorkLogStats;
    }
  | {
      
      id: string;
      kind: "delegations";
      createdAt: string;
      label: string;
      blocks: readonly TurnContentBlock[];
    };

export interface WorkLogStats {
  stepCount: number;
  toolCallCount: number;
  thinkingChars: number;
  
  elapsedMs: number;
}







export const WORK_LOG_MIN_TURNS = 1;

function truncate(text: string, max = 48): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

function toTimestamp(value: string): number {
  return new Date(value).getTime();
}

export function isSessionPromptUserMessage(
  message: AgentRuntimeMessage,
): boolean {
  return (
    message.role === "user" && message.metadata?.source === "session_prompt"
  );
}

export function sessionUserInputEntryId(sessionId: string): string {
  return `user-input-${sessionId}`;
}

export function extractSessionUserInput(
  session: AgentSession | undefined,
): string | null {
  if (!session) return null;
  
  
  if (session.sessionMetadata?.hideInitialPrompt === true) return null;
  return readSessionUserPrompt(session.sessionMetadata);
}






const INJECTED_PROMPT_MARKER = "## Language Output Directive";




const SUPER_CONTINUATION_MARKER = "[Super internal continuation]";

export function isSystemInjectedMessage(message: AgentRuntimeMessage): boolean {
  if (message.role !== "user") return false;
  if (message.metadata?.source === "system_injection") return true;
  const content = message.content.trimStart();
  return (
    content.startsWith(INJECTED_PROMPT_MARKER) ||
    content.startsWith(SUPER_CONTINUATION_MARKER)
  );
}






function isTimelineUserMessage(message: AgentRuntimeMessage): boolean {
  return (
    message.role === "user" &&
    (message.content.trim() !== "" || Boolean(message.contentParts?.length)) &&
    !isSessionPromptUserMessage(message) &&
    !isSystemInjectedMessage(message)
  );
}

export type UserMessageTimelineEntry = {
  id: string;
  createdAt: string;
  label: string;
  content: string;
  contentParts?: RuntimeContentPart[];
  
  references?: TurnReference[];
};






export function userAuthoredText(message: {
  content: string;
  contentParts?: RuntimeContentPart[];
}): string {
  const parts = message.contentParts?.filter((part) => part.type === "text") ?? [];
  if (!parts.length) return message.content;
  return parts
    .filter((part) => part.type === "text" && !part.attachmentName)
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n");
}

function userTimelineEntry(
  message: AgentRuntimeMessage,
): UserMessageTimelineEntry {
  const references = readTurnReferences(message.metadata?.references);
  const typed = userAuthoredText(message);
  return {
    id: message.id,
    createdAt: message.createdAt,
    label: truncate(typed || message.content),
    content: typed,
    contentParts: message.contentParts,
    ...(references.length ? { references } : {}),
  };
}

export function buildUserMessageEntries(
  messages: AgentRuntimeMessage[],
  session?: AgentSession,
  includeInitialPrompt = true,
): UserMessageTimelineEntry[] {
  const uniqueMessages = new Map<string, AgentRuntimeMessage>();
  for (const message of messages) uniqueMessages.set(message.id, message);
  const fromMessages = [...uniqueMessages.values()]
    .filter(isTimelineUserMessage)
    .map((message) => ({ message, at: toTimestamp(message.createdAt) }))
    .sort((a, b) => a.at - b.at)
    .map(({ message }) => userTimelineEntry(message));

  const userInput = extractSessionUserInput(session);
  if (!userInput || !session) return fromMessages;
  if (!includeInitialPrompt) return fromMessages;

  
  const supplied = new Set<string>();
  for (const entry of fromMessages) {
    supplied.add(entry.content.trim());
    for (const part of entry.contentParts ?? []) {
      if (part.type === "text" && part.attachmentName) supplied.add(part.text.trim());
    }
  }
  if (supplied.has(userInput)) return fromMessages;

  const forkCreatedAt = (
    session.sessionMetadata?.fork as { sourceCreatedAt?: string } | undefined
  )?.sourceCreatedAt;
  const initial: UserMessageTimelineEntry = {
    id: sessionUserInputEntryId(session.id),
    createdAt:
      messages.find(isSessionPromptUserMessage)?.createdAt ??
      forkCreatedAt ??
      session.createdAt,
    label: truncate(userInput),
    content: userInput,
  };

  return [initial, ...fromMessages];
}

function agentEntry(
  turn: InterleavedTurn,
  step: AgentRunStep | undefined,
): ConversationTimelineEntry {
  let label = `Step ${turn.index}`;
  for (const block of turn.blocks) {
    if (block.type === "git_merge") {
      label = truncate(block.reference.title);
      break;
    }
    if (block.type === "text" && block.content.trim()) {
      label = truncate(block.content);
      break;
    }
    if (block.type === "tool_call") {
      label = block.call.toolId;
      break;
    }
    if (block.type === "tool_call_group" && block.calls[0]) {
      label = block.calls[0].toolId;
      break;
    }
  }

  return {
    id: turn.stepId,
    kind: "agent",
    createdAt: step?.startedAt ?? turn.stepId,
    label,
    turn,
  };
}

interface TimelineItem {
  timestamp: number;
  entry: ConversationTimelineEntry;
}





type AgentTimelineItem = {
  timestamp: number;
  entry: Extract<ConversationTimelineEntry, { kind: "agent" }>;
};

type ModelSwitchEntry = Extract<
  ConversationTimelineEntry,
  { kind: "model_switch" }
>;

interface ModelSwitchPlan {
  
  runs: ModelSwitchEntry[];
  
  byStep: Map<string, ModelSwitchEntry>;
}










function planModelSwitches(
  runs: AgentRun[],
  steps: AgentRunStep[],
): ModelSwitchPlan {
  const observations: Array<{
    runId: string;
    stepId: string | null;
    model: string;
    startedAt: string;
  }> = [];
  for (const run of runs) {
    if (!run.model) continue;
    observations.push({
      runId: run.id,
      stepId: null,
      model: run.model,
      startedAt: run.startedAt,
    });
  }
  for (const step of steps) {
    if (!step.model) continue;
    observations.push({
      runId: step.runId,
      stepId: step.id,
      model: step.model,
      startedAt: step.startedAt,
    });
  }
  
  const startedAt = new Map(
    observations.map((observation) => [observation, toTimestamp(observation.startedAt)]),
  );
  observations.sort(
    (a, b) =>
      startedAt.get(a)! - startedAt.get(b)! ||
      Number(b.stepId === null) - Number(a.stepId === null),
  );

  const firstStepByRun = new Map<string, string>();
  for (const observation of observations) {
    if (observation.stepId && !firstStepByRun.has(observation.runId))
      firstStepByRun.set(observation.runId, observation.stepId);
  }

  const plan: ModelSwitchPlan = { runs: [], byStep: new Map() };
  const chipByRun = new Map<string, ModelSwitchEntry>();
  let previousModel: string | null = null;
  let previousName: string | null = null;
  for (const observation of observations) {
    const name = modelDisplayName(observation.model);
    const fromModel = previousModel;
    const fromName = previousName;
    previousModel = observation.model;
    previousName = name;
    
    if (!fromModel || fromName === name) continue;
    const chip = chipByRun.get(observation.runId);
    if (
      observation.stepId &&
      chip &&
      firstStepByRun.get(observation.runId) === observation.stepId
    ) {
      
      chip.toModel = observation.model;
      chip.label = `${chip.fromModel} → ${observation.model}`;
      continue;
    }
    const entry: ModelSwitchEntry = {
      id: observation.stepId
        ? `model-switch-${observation.stepId}`
        : `model-switch-run-${observation.runId}`,
      kind: "model_switch",
      createdAt: observation.startedAt,
      label: `${fromModel} → ${observation.model}`,
      fromModel,
      toModel: observation.model,
    };
    if (!observation.stepId) {
      chipByRun.set(observation.runId, entry);
      plan.runs.push(entry);
      continue;
    }
    plan.byStep.set(observation.stepId, entry);
  }
  return plan;
}

function buildTimelineItems(
  runs: AgentRun[],
  steps: AgentRunStep[],
  agentTurns: InterleavedTurn[],
  userEntries: UserMessageTimelineEntry[],
): TimelineItem[] {
  const stepById = new Map(steps.map((step) => [step.id, step]));
  const items: TimelineItem[] = [];

  for (const user of userEntries) {
    items.push({
      timestamp: toTimestamp(user.createdAt),
      entry: { kind: "user", ...user },
    });
  }

  
  const modelSwitches = planModelSwitches(runs, steps);
  for (const entry of modelSwitches.runs) {
    items.push({ timestamp: toTimestamp(entry.createdAt), entry });
  }

  for (const turn of agentTurns) {
    const step = stepById.get(turn.stepId);
    const modelSwitch = modelSwitches.byStep.get(turn.stepId);
    if (modelSwitch) {
      items.push({
        timestamp: toTimestamp(modelSwitch.createdAt),
        entry: modelSwitch,
      });
    }
    items.push({
      timestamp: step ? toTimestamp(step.startedAt) : 0,
      entry: agentEntry(turn, step),
    });
  }

  items.sort((a, b) => a.timestamp - b.timestamp);
  return items;
}








function isRunComplete(status: AgentRun["status"] | undefined): boolean {
  if (!status) return true;
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

function turnToolCallCount(turn: InterleavedTurn): number {
  let count = 0;
  for (const block of turn.blocks) {
    if (block.type === "tool_call") count += 1;
    if (block.type === "tool_call_group") count += block.calls.length;
  }
  return count;
}

function turnThinkingChars(turn: InterleavedTurn): number {
  return turn.blocks.reduce(
    (total, block) =>
      block.type === "thinking" ? total + block.content.length : total,
    0,
  );
}

function workLogEntry(
  turns: InterleavedTurn[],
  stepById: Map<string, AgentRunStep>,
  anchorId: string,
): ConversationTimelineEntry {
  const first = stepById.get(turns[0].stepId);
  let startMs = Infinity;
  let endMs = -Infinity;
  let waitMs = 0;
  for (const turn of turns) {
    const step = stepById.get(turn.stepId);
    if (!step) continue;
    const startedAt = toTimestamp(step.startedAt);
    if (!Number.isFinite(startedAt)) continue;
    const completedAt = toTimestamp(step.completedAt ?? step.startedAt);
    const end = Number.isFinite(completedAt) ? completedAt : startedAt;
    startMs = Math.min(startMs, startedAt);
    endMs = Math.max(endMs, startedAt, end);
    waitMs += recordedUserWaitMs(step, end - startedAt);
  }

  return {
    
    id: `work-log-${anchorId}`,
    kind: "work_log",
    createdAt: first?.startedAt ?? turns[0].stepId,
    label: `Work log · ${turns.length} steps`,
    turns,
    stats: {
      stepCount: turns.length,
      toolCallCount: turns.reduce(
        (total, turn) => total + turnToolCallCount(turn),
        0,
      ),
      thinkingChars: turns.reduce(
        (total, turn) => total + turnThinkingChars(turn),
        0,
      ),
      
      elapsedMs: Number.isFinite(startMs)
        ? Math.max(0, endMs - startMs - waitMs)
        : 0,
    },
  };
}







function recordedUserWaitMs(step: AgentRunStep, spanMs: number): number {
  const recorded = step.metadata?.analyticsUserWaitMs;
  if (typeof recorded !== "number" || !Number.isFinite(recorded) || recorded <= 0) return 0;
  return Math.min(recorded, Math.max(0, spanMs));
}

function isReplyBlock(block: TurnContentBlock): boolean {
  if (block.type === "text") return block.content.trim() !== "";
  return (
    block.type === "media" ||
    block.type === "visualization" ||
    block.type === "git_merge"
  );
}


function splitTurnAnswer(turn: InterleavedTurn): {
  process: readonly TurnContentBlock[];
  answer: readonly TurnContentBlock[];
} {
  const visualIndex = turn.blocks.findIndex(
    (block) => block.type === "visualization" || block.type === "git_merge",
  );
  if (visualIndex >= 0) {
    let start = visualIndex;
    const visual = turn.blocks[visualIndex];
    const messageId = "messageId" in visual ? visual.messageId : undefined;
    while (start > 0) {
      const previous = turn.blocks[start - 1];
      if (
        !messageId ||
        !("messageId" in previous) ||
        previous.messageId !== messageId
      )
        break;
      start--;
    }
    return {
      process: turn.blocks.slice(0, start),
      answer: turn.blocks.slice(start),
    };
  }
  
  let end = turn.blocks.length;
  while (end > 0 && !isReplyBlock(turn.blocks[end - 1])) end -= 1;
  let start = end;
  while (start > 0 && isReplyBlock(turn.blocks[start - 1])) start -= 1;
  if (start === end) return { process: turn.blocks, answer: [] };
  return {
    process: [...turn.blocks.slice(0, start), ...turn.blocks.slice(end)],
    answer: turn.blocks.slice(start, end),
  };
}

function turnWithBlocks(
  turn: InterleavedTurn,
  blocks: readonly TurnContentBlock[],
): InterleavedTurn {
  return { ...turn, blocks };
}

function foldSegment(
  segment: AgentTimelineItem[],
  stepById: Map<string, AgentRunStep>,
): TimelineItem[] {
  if (segment.length === 0) return [];
  const turns = segment.map((item) => item.entry.turn);
  if (turns.length < WORK_LOG_MIN_TURNS)
    return segment.map((item) => ({
      timestamp: item.timestamp,
      entry: item.entry,
    }));
  return [
    {
      timestamp: segment[0].timestamp,
      entry: workLogEntry(turns, stepById, segment[0].entry.id),
    },
  ];
}









function foldRound(
  round: AgentTimelineItem[],
  stepById: Map<string, AgentRunStep>,
): TimelineItem[] {
  const cards: TurnContentBlock[] = [];
  const trailingCards: TurnContentBlock[] = [];
  let latest = -Infinity;
  let trailingLatest = -Infinity;
  let answerRoundIndex = -1;
  for (let index = round.length - 1; index >= 0; index -= 1) {
    const blocks = round[index].entry.turn.blocks;
    if (
      blocks.some(
        (block) =>
          block.type === "visualization" ||
          block.type === "git_merge" ||
          (block.type === "text" && block.content.trim() !== ""),
      )
    ) {
      answerRoundIndex = index;
      break;
    }
  }
  const body: AgentTimelineItem[] = [];
  for (let index = 0; index < round.length; index += 1) {
    const item = round[index];
    const kept: TurnContentBlock[] = [];
    let carriedCard = false;
    for (const block of item.entry.turn.blocks) {
      if (isSubagentCardBlock(block)) {
        carriedCard = true;
        if (answerRoundIndex >= 0 && index > answerRoundIndex) {
          trailingCards.push(block);
          trailingLatest = Math.max(trailingLatest, item.timestamp);
        } else {
          cards.push(block);
          latest = Math.max(latest, item.timestamp);
        }
      } else {
        kept.push(block);
      }
    }
    
    
    if (carriedCard && kept.length === 0) continue;
    body.push(
      kept.length === item.entry.turn.blocks.length
        ? item
        : {
            ...item,
            entry: {
              ...item.entry,
              turn: { ...item.entry.turn, blocks: kept },
            },
          },
    );
  }
  const folded = foldRoundCore(body, stepById);
  const delegationEntry = (
    blocks: TurnContentBlock[],
    timestamp: number,
    id: string,
    fallbackCreatedAt: string,
  ): TimelineItem => ({
    timestamp,
    entry: {
      id,
      kind: "delegations",
      createdAt:
        Number.isFinite(timestamp) && timestamp > 0
          ? new Date(timestamp).toISOString()
          : fallbackCreatedAt,
      label: "",
      blocks,
    },
  });
  if (cards.length) {
    const entry = delegationEntry(
      cards,
      latest,
      
      `delegations:${round[0]?.entry.id ?? "round"}`,
      round[0]?.entry.createdAt ?? "",
    );
    const answerIndex = folded.findIndex(
      (item) => item.entry.kind === "agent" && item.entry.finalReply === true,
    );
    if (answerIndex >= 0) folded.splice(answerIndex, 0, entry);
    else folded.push(entry);
  }
  if (trailingCards.length) {
    const last = round[round.length - 1];
    folded.push(
      delegationEntry(
        trailingCards,
        trailingLatest,
        `delegations:${last?.entry.id ?? "tail"}:tail`,
        last?.entry.createdAt ?? "",
      ),
    );
  }
  return folded;
}









function foldRoundCore(
  round: AgentTimelineItem[],
  stepById: Map<string, AgentRunStep>,
): TimelineItem[] {
  
  const visualTurn = round.findIndex((item) =>
    item.entry.turn.blocks.some((block) => block.type === "visualization" || block.type === "git_merge"),
  );
  if (visualTurn >= 0 && visualTurn < round.length - 1)
    return [
      ...foldRoundCore(round.slice(0, visualTurn + 1), stepById),
      ...foldRoundCore(round.slice(visualTurn + 1), stepById),
    ];
  let answerIndex = -1;
  for (let i = round.length - 1; i >= 0; i -= 1) {
    if (
      round[i].entry.turn.blocks.some(
        (block) =>
          block.type === "visualization" ||
          block.type === "git_merge" ||
          (block.type === "text" && block.content.trim() !== ""),
      )
    ) {
      answerIndex = i;
      break;
    }
  }

  if (answerIndex < 0) {
    return foldSegment(round, stepById);
  }

  const answerItem = round[answerIndex];
  const { process, answer } = splitTurnAnswer(answerItem.entry.turn);
  if (!answer.length) return foldSegment(round, stepById);

  const leading = round.slice(0, answerIndex);
  let trailing = round.slice(answerIndex + 1);
  
  const answerRunId = stepById.get(answerItem.entry.turn.stepId)?.runId;
  let ownTail = 0;
  if (answerRunId) {
    while (
      ownTail < trailing.length &&
      stepById.get(trailing[ownTail].entry.turn.stepId)?.runId === answerRunId
    )
      ownTail += 1;
  }
  const absorbed =
    leading.length > 0 || process.length > 0 ? trailing.slice(0, ownTail) : [];
  trailing = trailing.slice(absorbed.length);

  const folded: TimelineItem[] = [];
  
  const leadingSegment =
    process.length > 0
      ? [
          ...leading,
          {
            timestamp: answerItem.timestamp,
            entry: {
              ...answerItem.entry,
              turn: turnWithBlocks(answerItem.entry.turn, process),
            },
          },
          ...absorbed,
        ]
      : [...leading, ...absorbed];
  folded.push(...foldSegment(leadingSegment, stepById));
  folded.push({
    timestamp: answerItem.timestamp,
    entry: {
      ...answerItem.entry,
      
      finalReply: true,
      label:
        truncate(
          answer
            .filter((block) => block.type === "text")
            .map((block) => block.content)
            .join(" "),
        ) || answer.find((block) => block.type === "git_merge")?.reference.title || "交互预览",
      turn: turnWithBlocks(answerItem.entry.turn, answer),
    },
  });
  folded.push(...foldSegment(trailing, stepById));
  return folded;
}


function isRunStopped(status: AgentRun["status"] | undefined): boolean {
  return status === "cancelled" || status === "interrupted";
}











function foldCompletedRounds(
  items: TimelineItem[],
  stepById: Map<string, AgentRunStep>,
  runStatusByStepId: Map<string, AgentRun["status"] | undefined>,
  standaloneReplyIds: Set<string>,
): TimelineItem[] {
  const folded: TimelineItem[] = [];
  let index = 0;
  while (index < items.length) {
    const entry = items[index].entry;
    if (entry.kind !== "agent" || standaloneReplyIds.has(entry.id)) {
      folded.push(items[index]);
      index += 1;
      continue;
    }

    let end = index;
    while (
      end < items.length &&
      items[end].entry.kind === "agent" &&
      !standaloneReplyIds.has(items[end].entry.id)
    )
      end += 1;

    const round = items.slice(index, end) as AgentTimelineItem[];
    
    const complete = round.every((item) =>
      isRunComplete(runStatusByStepId.get(item.entry.turn.stepId)),
    );
    
    const stopped = round.some((item) =>
      isRunStopped(runStatusByStepId.get(item.entry.turn.stepId)),
    );
    if (!complete || stopped) {
      for (const item of round)
        folded.push({ timestamp: item.timestamp, entry: item.entry });
    } else {
      folded.push(...foldRound(round, stepById));
    }
    index = end;
  }

  return folded;
}










function markFinalReplyRows(
  items: TimelineItem[],
  stepById: Map<string, AgentRunStep>,
  runStatusByStepId: Map<string, AgentRun["status"] | undefined>,
): TimelineItem[] {
  const rows = items.slice();
  const rowsByRun = new Map<
    string,
    { status?: AgentRun["status"]; indexes: number[] }
  >();
  rows.forEach((item, index) => {
    if (item.entry.kind !== "agent") return;
    const stepId = item.entry.turn.stepId;
    const step = stepById.get(stepId);
    const key = step ? `run:${step.runId}` : `entry:${item.entry.id}`;
    const bucket = rowsByRun.get(key);
    if (bucket) bucket.indexes.push(index);
    else
      rowsByRun.set(key, {
        status: runStatusByStepId.get(stepId),
        indexes: [index],
      });
  });
  for (const { status, indexes } of rowsByRun.values()) {
    const marked = indexes.some((index) => {
      const entry = rows[index].entry;
      return entry.kind === "agent" && entry.finalReply;
    });
    if (marked) continue;
    if (!isRunComplete(status)) continue;
    let last: number | undefined;
    for (const index of indexes) {
      const entry = rows[index].entry;
      if (
        entry.kind === "agent" &&
        entry.turn.blocks.some(
          (block) =>
            block.type === "media" ||
            block.type === "visualization" ||
            block.type === "git_merge" ||
            (block.type === "text" && block.content.trim() !== ""),
        )
      )
        last = index;
    }
    if (last === undefined) continue;
    const entry = rows[last].entry;
    if (entry.kind !== "agent") continue;
    rows[last] = { ...rows[last], entry: { ...entry, finalReply: true } };
  }
  return rows;
}








function lastRunIndexBySession(runs: AgentRun[]): Map<string, number> {
  const latest = new Map<string, number>();
  runs.forEach((run, index) => {
    const previous = latest.get(run.sessionId);
    if (previous === undefined) {
      latest.set(run.sessionId, index);
      return;
    }
    const previousAt = toTimestamp(runs[previous]!.startedAt);
    const currentAt = toTimestamp(run.startedAt);
    if (!Number.isFinite(currentAt)) return;
    if (!Number.isFinite(previousAt) || currentAt >= previousAt)
      latest.set(run.sessionId, index);
  });
  return latest;
}

export function buildConversationTimeline(
  runs: AgentRun[],
  steps: AgentRunStep[],
  messages: AgentRuntimeMessage[],
  toolCalls: ToolCallRecord[],
  childSessions?: AgentSession[],
  options?: {
    excludeStepId?: string | null;
    
    excludeStepIds?: readonly string[];
    
    excludeRunIds?: readonly string[];
    closeoutTailStepIds?: ReadonlySet<string>;
    session?: AgentSession;
    foldWorkRuns?: boolean;
    includeInitialPrompt?: boolean;
    interactions?: AgentInteraction[];
  },
): ConversationTimelineEntry[] {
  messages = options?.session
    ? messages.filter((message) => message.sessionId === options.session!.id)
    : messages;
  
  messages = [...new Map(messages.map((message) => [message.id, message])).values()];
  const excludedStepIds = new Set(options?.excludeStepIds ?? []);
  for (const step of steps) if (step.metadata?.kind === "context-compaction") excludedStepIds.add(step.id);
  if (options?.excludeStepId) excludedStepIds.add(options.excludeStepId);
  const excludedRunIds = new Set(options?.excludeRunIds ?? []);
  const filteredSteps = excludedStepIds.size
    ? steps.filter((step) => !excludedStepIds.has(step.id))
    : steps;
  
  const failedRunIds = new Set(
    runs.filter((run) => run.status === "failed").map((run) => run.id),
  );
  const failedStepIds = new Set(
    filteredSteps
      .filter((step) => failedRunIds.has(step.runId))
      .map((step) => step.id),
  );
  const closeoutTailStepIds = options?.closeoutTailStepIds ??
    closeoutTailSteps(options?.session, steps, toolCalls);
  const agentTurns = buildInterleavedTurns(
    filteredSteps,
    toolCalls,
    messages,
    childSessions,
  ).flatMap((turn) => {
    const blocks = projectCloseoutBlocks(turn.blocks, closeoutTailStepIds.has(turn.stepId));
    if (!blocks.length && (blocks !== turn.blocks || failedStepIds.has(turn.stepId))) return [];
    return [blocks === turn.blocks ? turn : { ...turn, blocks }];
  });
  const userEntries = buildUserMessageEntries(
    messages,
    options?.session,
    options?.includeInitialPrompt,
  );

  const items = buildTimelineItems(
    runs,
    filteredSteps,
    agentTurns,
    userEntries,
  );
  for (const message of messages) {
    if (message.metadata?.source !== "context_compaction") continue;
    const state = message.metadata.contextCompaction as
      | ContextCompactionState
      | undefined;
    if (!state) continue;
    items.push({
      timestamp: toTimestamp(state.status === "completed" && state.compacted && state.boundaryAt ? state.boundaryAt : message.createdAt),
      entry: {
        id: message.id,
        kind: "compaction",
        createdAt: message.createdAt,
        label: message.content,
        state,
      },
    });
  }

  
  const stepIds = new Set(steps.map((step) => step.id));
  const runIdsWithSteps = new Set(steps.map((step) => step.runId));
  const seenOrphans = new Set<string>();
  const standaloneReplyIds = new Set<string>();
  for (const message of messages) {
    
    if (
      message.role !== "assistant" ||
      (message.stepId !== null && excludedStepIds.has(message.stepId)) ||
      (!message.stepId && message.runId !== null && excludedRunIds.has(message.runId)) ||
      message.metadata?.partial ||
      message.metadata?.type === "thinking" ||
      message.metadata?.kind === "thought" ||
      ["artifact_publisher", "artifact_request", "artifact_job", "command_completion"].includes(
        String(message.metadata?.source),
      ) ||
      (message.stepId && stepIds.has(message.stepId)) ||
      (!message.stepId &&
        message.runId &&
        runIdsWithSteps.has(message.runId)) ||
      seenOrphans.has(message.id)
    )
      continue;
    const isForkReply =
      typeof message.metadata?.forkedFromMessageId === "string";
    const blocks: TurnContentBlock[] = gitMergeReplyParts(message) ?? visualizationReplyParts(message);
    
    const orphanText = message.content.trim();
    if (!isForkReply && orphanText && blocks.length === 0)
      blocks.push({
        type: "text",
        content: orphanText,
        messageId: message.id,
      });
    if (
      !isForkReply &&
      !blocks.some((block) => block.type === "visualization" || block.type === "git_merge") &&
      !message.content.trim() &&
      !message.contentParts?.length
    )
      continue;
    if (
      isForkReply &&
      message.contentParts?.some((part) => part.type !== "text")
    ) {
      blocks.unshift({
        type: "media",
        parts: message.contentParts,
        messageId: message.id,
      });
    }
    if (!blocks.length) continue;
    seenOrphans.add(message.id);
    
    standaloneReplyIds.add(`reply-${message.id}`);
    items.push({
      timestamp: toTimestamp(message.createdAt),
      entry: {
        id: `reply-${message.id}`,
        kind: "agent",
        createdAt: message.createdAt,
        label:
          blocks.find((block) => block.type === "git_merge")?.reference.title ||
          truncate(message.content) || (isForkReply ? "助手回复" : "交互预览"),
        turn: {
          stepId: `reply-${message.id}`,
          startedAt: message.createdAt,
          index: 0,
          status: "completed",
          duration: null,
          completedAt: message.createdAt,
          blocks,
        },
      },
    });
  }
  const session = options?.session;
  if (session) {
    for (const closeout of selectCloseouts(session, runs)) {
      const { report, run } = closeout;
      if (!run && !runIdsWithSteps.has(report.runId)) continue;
      const createdAt = run?.completedAt ?? report.createdAt;
      items.push({
        timestamp: toTimestamp(createdAt),
        entry: {
          id: `closeout-${report.runId}`,
          kind: "closeout",
          createdAt,
          label: report.recap,
          session,
          closeout,
        },
      });
    }
  }
  items.sort((a, b) => a.timestamp - b.timestamp);
  
  const timestamps = items.map((item) => item.timestamp);
  const firstAfter = (value: number) => {
    let low = 0;
    let high = timestamps.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (timestamps[mid]! <= value) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  const stepRowIndex = new Map<string, number>();
  items.forEach((item, index) => {
    if (item.entry.kind !== "agent") return;
    const stepId = item.entry.turn.stepId;
    if (!stepRowIndex.has(stepId)) stepRowIndex.set(stepId, index);
  });
  const insertions: Array<{ at: number; order: number; row: TimelineItem }> = [];
  
  const lastRunIndex = lastRunIndexBySession(runs);
  for (const [runIndex, run] of runs.entries()) {
    if (lastRunIndex.get(run.sessionId) !== runIndex) continue;
    if (
      run.status !== "failed" ||
      (options?.session && run.sessionId !== options.session.id)
    )
      continue;
    const createdAt = run.completedAt ?? run.startedAt;
    const message = run.stopReason?.trim() || "Request failed";
    insertions.push({
      at: firstAfter(toTimestamp(createdAt)),
      order: insertions.length,
      row: {
        timestamp: toTimestamp(createdAt),
        entry: {
          id: `run-error-${run.id}`,
          kind: "error",
          createdAt,
          label: message,
          message,
          model: run.model,
        },
      },
    });
  }
  
  for (const interaction of options?.interactions ?? []) {
    if (options?.session && interaction.sessionId !== options.session.id)
      continue;
    const anchor = stepRowIndex.get(interaction.stepId);
    const row: TimelineItem = {
      timestamp: toTimestamp(interaction.createdAt),
      entry: {
        id: `interaction-${interaction.id}`,
        kind: "interaction",
        createdAt: interaction.createdAt,
        label: interaction.request.title,
        interaction,
        disabled: options?.session?.status === "cancelled",
      },
    };
    insertions.push({
      at: anchor === undefined ? firstAfter(row.timestamp) : anchor + 1,
      order: insertions.length,
      row,
    });
  }
  if (insertions.length) {
    insertions.sort((a, b) => a.at - b.at || a.order - b.order);
    const merged: TimelineItem[] = [];
    let cursor = 0;
    for (const { at, row } of insertions) {
      while (cursor < at) merged.push(items[cursor++]!);
      merged.push(row);
    }
    while (cursor < items.length) merged.push(items[cursor++]!);
    items.length = 0;
    for (const row of merged) items.push(row);
  }

  const stepById = new Map(filteredSteps.map((step) => [step.id, step]));
  const runStatusById = new Map(runs.map((run) => [run.id, run.status]));
  const runStatusByStepId = new Map(
    filteredSteps.map((step) => [step.id, runStatusById.get(step.runId)]),
  );

  const rows =
    options?.foldWorkRuns === false
      ? items
      : foldCompletedRounds(
          items,
          stepById,
          runStatusByStepId,
          standaloneReplyIds,
        );
  return markFinalReplyRows(rows, stepById, runStatusByStepId).map(
    (item) => item.entry,
  );
}

export function sessionEntryDomId(entryId: string): string {
  return `session-entry-${entryId}`;
}









export function pinnedPreviewEntryIds(
  entries: readonly ConversationTimelineEntry[],
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== "agent") continue;
    if (entry.turn.blocks.some((block) => block.type === "visualization")) {
      ids.add(entry.id);
    }
  }
  return ids;
}


const MAX_LIVE_PREVIEW_FRAMES = 2;









export function autoExpandedPreviewIds(
  entries: readonly ConversationTimelineEntry[],
): ReadonlySet<string> {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.kind !== "agent") continue;
    const ids: string[] = [];
    for (const block of entry.turn.blocks) {
      if (block.type === "visualization") ids.push(block.reference.id);
    }
    if (ids.length === 0) continue;
    return new Set(
      ids.length > MAX_LIVE_PREVIEW_FRAMES ? ids.slice(-1) : ids,
    );
  }
  return new Set();
}
