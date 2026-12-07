import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { isCollaborationFlowChannelKind } from "../../../../packages/contracts/flow";
import type { FlowStoredChannelKind } from "../../../../packages/contracts/flow";
import { flowChannelPath } from "../flow/attach/open-workbench-channel";
import { flowThreadState } from "../flow/data/flow-thread-state";
import type {
  FlowChannelState,
  FlowChannelSummary,
  FlowMember,
  FlowThread,
} from "../flow/data/flow-types";
import { isAgentWorkspaceSession, sessionRowTitle } from "./sessionBuckets";
import { sessionPath } from "./sessionRoutes";
import { applyWorkbenchView } from "./workbenchMainView";

export type WorkbenchBoardColumnId = "working" | "waiting" | "done";

export interface WorkbenchBoardCard {
  id: string;
  column: WorkbenchBoardColumnId;
  title: string;
  note: string;
  href: string;
  kind: "session" | "group" | "bot" | "thread";
  sessionId?: string;
  channelId?: string;
  threadId?: string;
  ownerName?: string;
  ownerAgentId?: string;
  ownerHue?: number;
  updatedAt: string;
}

export const WORKBENCH_BOARD_COLUMNS: readonly WorkbenchBoardColumnId[] = [
  "working",
  "waiting",
  "done",
];

const DONE_LIMIT = 12;

export interface WorkbenchBoardSource {
  sessions: readonly AgentSession[];
  projectIds: ReadonlySet<string>;
  summaries: readonly FlowChannelSummary[];
  channels: Readonly<Record<string, FlowChannelState>>;
  membersById?: ReadonlyMap<string, Pick<FlowMember, "agentId" | "name" | "hue">>;
  membersByChannel?: ReadonlyMap<string, readonly Pick<FlowMember, "agentId" | "name" | "hue">[]>;
}

function sessionColumn(status: AgentSession["status"]): WorkbenchBoardColumnId | null {
  if (status === "waiting_permission" || status === "waiting_input") return "waiting";
  if (
    status === "running" ||
    status === "queued" ||
    status === "stopping"
  ) {
    return "working";
  }
  if (status === "completed" || status === "failed" || status === "interrupted" || status === "cancelled") return "done";
  return null;
}

function threadColumn(thread: FlowThread): WorkbenchBoardColumnId {
  const bucket = flowThreadState(thread.status).bucket;
  if (bucket === "need") return "waiting";
  if (bucket === "done") return "done";
  return "working";
}

function channelLabel(kind: FlowStoredChannelKind | undefined, name: string): string {
  return kind !== undefined && isCollaborationFlowChannelKind(kind) ? `#${name}` : name;
}

function threadNote(
  channelName: string,
  channelKind: FlowStoredChannelKind | undefined,
  ownerName: string | undefined,
): string {
  const scope = channelLabel(channelKind, channelName);
  return [ownerName, scope].filter(Boolean).join(" · ");
}





export function selectWorkbenchBoardItems(
  source: WorkbenchBoardSource,
): WorkbenchBoardCard[] {
  const coveredSessions = new Set<string>();
  const coveredChannels = new Set<string>();
  const summaryById = new Map(source.summaries.map((row) => [row.channelId, row]));
  const cards: WorkbenchBoardCard[] = [];

  for (const state of Object.values(source.channels)) {
    const summary = summaryById.get(state.channelId);
    const channelName = summary?.name ?? state.channel?.name ?? state.channelId;
    const channelKind = summary?.kind ?? state.channel?.kind;
    for (const thread of Object.values(state.threads)) {
      coveredSessions.add(thread.rootSessionId);
      coveredChannels.add(thread.channelId);
      const owner = source.membersById?.get(thread.ownerAgentId);
      cards.push({
        id: `thread:${thread.id}`,
        column: threadColumn(thread),
        title: thread.title || thread.brief || thread.id,
        note: threadNote(channelName, channelKind, owner?.name),
        href: applyWorkbenchView(flowChannelPath(thread.channelId), "chat"),
        kind: "thread",
        sessionId: thread.rootSessionId,
        channelId: thread.channelId,
        threadId: thread.id,
        ownerName: owner?.name,
        ownerAgentId: owner?.agentId ?? thread.ownerAgentId,
        ownerHue: owner?.hue,
        updatedAt: thread.updatedAt || thread.createdAt,
      });
    }
  }

  for (const summary of source.summaries) {
    if (coveredChannels.has(summary.channelId)) continue;
    const waiting = summary.waitingThreads ?? 0;
    const active = summary.activeThreads;
    if (waiting <= 0 && active <= 0) continue;
    const face = source.membersByChannel?.get(summary.channelId)?.[0];
    cards.push({
      id: `channel:${summary.channelId}`,
      column: waiting > 0 ? "waiting" : "working",
      title: summary.name,
      note: channelLabel(summary.kind, summary.name),
      href: applyWorkbenchView(flowChannelPath(summary.channelId), "chat"),
      kind: summary.kind === "direct" ? "bot" : "group",
      channelId: summary.channelId,
      ownerName: face?.name,
      ownerAgentId: face?.agentId,
      ownerHue: face?.hue,
      updatedAt: summary.lastAt ?? "",
    });
  }

  for (const session of source.sessions) {
    if (session.parentSessionId) continue;
    if (!source.projectIds.has(session.projectId)) continue;
    if (!isAgentWorkspaceSession(session)) continue;
    if (coveredSessions.has(session.id)) continue;
    const column = sessionColumn(session.status);
    if (!column) continue;
    cards.push({
      id: `session:${session.id}`,
      column,
      title: sessionRowTitle(session),
      note: "",
      href: applyWorkbenchView(sessionPath(session.projectId, session.id), "chat"),
      kind: "session",
      sessionId: session.id,
      updatedAt: session.updatedAt || session.createdAt,
    });
  }

  cards.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  const done = cards.filter((card) => card.column === "done");
  if (done.length <= DONE_LIMIT) return cards;
  const keep = new Set(done.slice(0, DONE_LIMIT).map((card) => card.id));
  return cards.filter((card) => card.column !== "done" || keep.has(card.id));
}

export function groupWorkbenchBoardItems(
  cards: readonly WorkbenchBoardCard[],
): Record<WorkbenchBoardColumnId, WorkbenchBoardCard[]> {
  return {
    working: cards.filter((card) => card.column === "working"),
    waiting: cards.filter((card) => card.column === "waiting"),
    done: cards.filter((card) => card.column === "done"),
  };
}
