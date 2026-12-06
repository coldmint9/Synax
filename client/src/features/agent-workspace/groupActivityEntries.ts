import type { TurnContentBlock } from "./buildInterleavedTurns";
import type { ConversationTimelineEntry } from "./buildConversationTimeline";

type AgentTimelineEntry = Extract<ConversationTimelineEntry, { kind: "agent" }>;
type BuildingAgentEntry = Omit<AgentTimelineEntry, "turn"> & {
  turn: Omit<AgentTimelineEntry["turn"], "blocks"> & {
    blocks: TurnContentBlock[];
  };
};
type BuildingEntry =
  | Exclude<ConversationTimelineEntry, { kind: "agent" }>
  | BuildingAgentEntry;


function carriesReply(blocks: readonly TurnContentBlock[]): boolean {
  return blocks.some((block) =>
    block.type === "text"
      ? block.content.trim() !== ""
      : block.type === "media" ||
        block.type === "visualization" ||
        block.type === "git_merge",
  );
}













function settleFinalReply(
  entries: BuildingEntry[],
  runByStep?: ReadonlyMap<string, string>,
): BuildingEntry[] {
  let turn: BuildingEntry[] = [];
  let turnRunId: string | undefined;
  const settleTurn = (rows: BuildingEntry[]) => {
    let lastAgent = -1;
    let lastContent = -1;
    rows.forEach((row, index) => {
      if (row.kind === "agent") lastAgent = index;
      if (row.kind === "agent" || row.kind === "work_log" || row.kind === "interaction")
        lastContent = index;
    });
    rows.forEach((row, index) => {
      if (row.kind !== "agent" || !row.finalReply) return;
      if (index === lastAgent && index === lastContent && carriesReply(row.turn.blocks))
        return;
      row.finalReply = false;
    });
  };
  for (const entry of entries) {
    const entryRunId =
      entry.kind === "agent" ? runByStep?.get(entry.turn.stepId) : undefined;
    
    
    if (
      entry.kind === "user" ||
      (entryRunId !== undefined &&
        turnRunId !== undefined &&
        entryRunId !== turnRunId)
    ) {
      settleTurn(turn);
      turn = [];
      turnRunId = undefined;
    }
    if (entryRunId !== undefined) turnRunId = entryRunId;
    turn.push(entry);
  }
  settleTurn(turn);
  return entries;
}


export function groupActivityEntries(
  entries: ConversationTimelineEntry[],
  runByStep?: ReadonlyMap<string, string>,
): ConversationTimelineEntry[] {
  
  const result: BuildingEntry[] = [];
  let pending: BuildingAgentEntry | undefined;
  
  let activityStepId: string | undefined;
  let activityIndex = 0;
  const flush = () => {
    if (pending) result.push(pending);
    pending = undefined;
  };
  for (const entry of entries) {
    if (entry.kind !== "agent") {
      flush();
      result.push(entry);
      continue;
    }
    
    let contentIndex = 0;
    entry.turn.blocks.forEach((block) => {
      const activity =
        block.type === "thinking" ||
        block.type === "tool_call" ||
        block.type === "tool_call_group";
      if (block.type === "text" && !block.content.trim()) return;
      if (activity) {
        if (!pending) {
          if (activityStepId !== entry.id) {
            activityStepId = entry.id;
            activityIndex = 0;
          }
          pending = {
            ...entry,
            id: `${entry.id}:activity:${activityIndex++}`,
            turn: { ...entry.turn, blocks: [] },
          };
        }
        pending.turn.blocks.push(block);
        pending.turn.status = entry.turn.status;
      } else {
        flush();
        const previous = result[result.length - 1];
        const messageId = "messageId" in block ? block.messageId : undefined;
        const previousBlock =
          previous?.kind === "agent"
            ? previous.turn.blocks[previous.turn.blocks.length - 1]
            : undefined;
        if (
          messageId &&
          previous?.kind === "agent" &&
          previousBlock &&
          "messageId" in previousBlock &&
          previousBlock.messageId === messageId
        ) {
          previous.turn.blocks.push(block);
          return;
        }
        result.push({
          ...entry,
          id: `${entry.id}:content:${contentIndex++}`,
          turn: { ...entry.turn, blocks: [block] },
        });
      }
    });
  }
  flush();
  return settleFinalReply(result, runByStep);
}
