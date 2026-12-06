import type { AgentSession } from "../../adapters/transport/agentRuntime";
import type { TurnContentBlock } from "./buildInterleavedTurns";









const SUBAGENT_CALL_TOOL_IDS = new Set([
  "subagent.delegate",
  "subagent_delegate",
  "subagent.lifecycle",
  "subagent_lifecycle",
]);


const SUBAGENT_TOOL_ALIASES: Record<string, string> = {
  subagent_delegate: "subagent.delegate",
  subagent_lifecycle: "subagent.lifecycle",
};


export function canonicalSubagentToolId(toolId: string): string {
  return SUBAGENT_TOOL_ALIASES[toolId] ?? toolId;
}

export function isSubagentDelegationCall(call: { toolId: string }): boolean {
  return SUBAGENT_CALL_TOOL_IDS.has(canonicalSubagentToolId(call.toolId));
}









export function readSubagentSessionId(
  value: unknown,
  seen = new Set<unknown>(),
): string | null {
  if (!value || typeof value !== "object" || seen.has(value)) return null;
  seen.add(value);
  const record = value as Record<string, unknown>;
  for (const key of ["childSessionId", "taskId"]) {
    if (typeof record[key] === "string" && record[key].trim())
      return (record[key] as string).trim();
  }
  if (record.session && typeof record.session === "object") {
    const id = (record.session as Record<string, unknown>).id;
    if (typeof id === "string" && id.trim()) return id.trim();
  }
  for (const key of ["result", "output", "data", "payload"]) {
    const nested = readSubagentSessionId(record[key], seen);
    if (nested) return nested;
  }
  return null;
}


export interface SubagentCallTask {
  
  action?: string;
  name?: string;
  prompt?: string;
  
  childSessionId?: string;
}








export function readSubagentCallTask(
  inputRef: unknown,
): SubagentCallTask | undefined {
  if (!inputRef || typeof inputRef !== "object" || Array.isArray(inputRef))
    return undefined;
  const record = inputRef as Record<string, unknown>;
  const profile = record.profile;
  const profileName =
    profile && typeof profile === "object" && !Array.isArray(profile)
      ? (profile as Record<string, unknown>).name
      : undefined;
  const action = typeof record.action === "string" ? record.action.trim() : "";
  const name =
    typeof record.name === "string"
      ? record.name.trim()
      : typeof profileName === "string"
        ? profileName.trim()
        : "";
  const prompt = typeof record.prompt === "string" ? record.prompt.trim() : "";
  const childSessionId =
    typeof record.childSessionId === "string"
      ? record.childSessionId.trim()
      : "";
  const task: SubagentCallTask = {};
  if (action) task.action = action;
  if (name) task.name = name;
  if (prompt) task.prompt = prompt;
  if (childSessionId) task.childSessionId = childSessionId;
  return Object.keys(task).length ? task : undefined;
}









export function readSubagentCallTaskSummary(
  summary: string | undefined,
): SubagentCallTask | undefined {
  const text = summary?.trim();
  if (!text || !text.startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    const task = readSubagentCallTask(parsed);
    if (task) return task;
  } catch {
    
  }
  const field = (key: string): string | undefined => {
    const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(
      text,
    );
    if (!match) return undefined;
    try {
      const value: unknown = JSON.parse(`"${match[1]}"`);
      return typeof value === "string" && value.trim() ? value.trim() : undefined;
    } catch {
      return undefined;
    }
  };
  const task: SubagentCallTask = {};
  const action = field("action");
  const name = field("name");
  let prompt = field("prompt");
  if (!prompt) {
    
    
    
    const open = /"prompt"\s*:\s*"((?:[^"\\]|\\.)*)$/.exec(text);
    if (open) {
      try {
        const value: unknown = JSON.parse(`"${open[1]}"`);
        if (typeof value === "string" && value.trim()) prompt = value.trim();
      } catch {
        if (open[1].trim()) prompt = open[1].trim();
      }
    }
  }
  if (!prompt) prompt = field("actionTitle");
  if (action) task.action = action;
  if (name) task.name = name;
  if (prompt) task.prompt = prompt;
  return Object.keys(task).length ? task : undefined;
}








export function startsSubagentCall(call: {
  toolId: string;
  subagent?: SubagentCallTask;
}): boolean {
  const toolId = canonicalSubagentToolId(call.toolId);
  if (toolId === "subagent.delegate") return true;
  if (toolId !== "subagent.lifecycle") return false;
  if (call.subagent?.action === "start") return true;
  
  
  return Boolean(call.subagent?.prompt && !call.subagent?.childSessionId);
}







export interface PendingSubagentCard {
  callId: string;
  name?: string;
  
  prompt?: string;
  
  summary?: string;
  status: string;
  
  childSessionId?: string;
  
  startedAt?: string;
}

export interface SubagentCallReference {
  
  childSessionId?: string | null;
  inputRef?: unknown;
  outputRef?: unknown;
  startedAt?: string | null;
  
  inputSummary?: string;
  
  subagent?: SubagentCallTask;
}


export function subagentChildIdOf(call: SubagentCallReference): string | null {
  return (
    call.childSessionId ??
    readSubagentSessionId(call.inputRef) ??
    readSubagentSessionId(call.outputRef)
  );
}

function requestedAgentName(
  call: SubagentCallReference,
): string | undefined {
  const task =
    call.subagent ??
    readSubagentCallTask(call.inputRef) ??
    readSubagentCallTaskSummary(call.inputSummary);
  return task?.name?.trim() || undefined;
}









export function childForSubagentCall(
  call: SubagentCallReference,
  parentSessionId: string,
  childSessions: readonly AgentSession[],
  claimed: ReadonlySet<string>,
): AgentSession | undefined {
  const available = childSessions.filter(
    (child) => child.parentSessionId === parentSessionId && !claimed.has(child.id),
  );
  const explicitId = subagentChildIdOf(call);
  if (explicitId) {
    const explicit = available.find((child) => child.id === explicitId);
    if (explicit) return explicit;
    
    if (
      childSessions.some(
        (child) =>
          child.id === explicitId && child.parentSessionId === parentSessionId,
      )
    )
      return undefined;
  }
  if (!available.length) return undefined;
  const requestedName = requestedAgentName(call);
  if (requestedName) {
    const named = available.filter(
      (child) => child.sessionMetadata?.subagentName?.trim() === requestedName,
    );
    if (named.length === 1) return named[0];
    if (named.length > 1) {
      const startedAt = call.startedAt ? Date.parse(call.startedAt) : Number.NaN;
      if (!Number.isFinite(startedAt)) return named[0];
      return [...named].sort(
        (a, b) =>
          Math.abs(Date.parse(a.createdAt) - startedAt) -
          Math.abs(Date.parse(b.createdAt) - startedAt),
      )[0];
    }
  }
  const startedAt = call.startedAt ? Date.parse(call.startedAt) : Number.NaN;
  if (!Number.isFinite(startedAt)) return available[0];
  return [...available].sort(
    (a, b) =>
      Math.abs(Date.parse(a.createdAt) - startedAt) -
      Math.abs(Date.parse(b.createdAt) - startedAt),
  )[0];
}

export type SubagentCardTarget =
  | { kind: "child"; child: AgentSession }
  | { kind: "pending"; card: PendingSubagentCard };








export function subagentCardTarget(
  call: SubagentCallReference & {
    id: string;
    toolId: string;
    status: string;
    inputSummary?: string;
  },
  parentSessionId: string,
  childSessions: readonly AgentSession[] | undefined,
  claimed: ReadonlySet<string>,
): SubagentCardTarget | null {
  const children = childSessions ?? [];
  const child = childForSubagentCall(
    call,
    parentSessionId,
    children,
    claimed,
  );
  if (child) return { kind: "child", child };
  const explicitId = subagentChildIdOf(call);
  
  if (
    explicitId &&
    children.some(
      (item) =>
        item.id === explicitId && item.parentSessionId === parentSessionId,
    )
  )
    return null;
  const task =
    call.subagent ??
    readSubagentCallTask(call.inputRef) ??
    readSubagentCallTaskSummary(call.inputSummary);
  if (!startsSubagentCall({ toolId: call.toolId, subagent: task })) return null;
  
  
  const requestedName = task?.name?.trim();
  if (
    requestedName &&
    children.some(
      (item) =>
        item.parentSessionId === parentSessionId &&
        claimed.has(item.id) &&
        item.sessionMetadata?.subagentName?.trim() === requestedName,
    )
  )
    return null;
  
  
  
  if (childSessions !== undefined && !explicitId && call.status === "completed")
    return null;
  return {
    kind: "pending",
    card: {
      callId: call.id,
      status: call.status,
      ...(explicitId ? { childSessionId: explicitId } : {}),
      ...(call.startedAt ? { startedAt: call.startedAt } : {}),
      ...(task?.name ? { name: task.name } : {}),
      ...(task?.prompt
        ? { prompt: task.prompt }
        : call.inputSummary?.trim() && !call.inputSummary.trim().startsWith("{")
          ? { summary: call.inputSummary.trim() }
          : {}),
    },
  };
}


export function isSubagentCardBlock(block: TurnContentBlock): boolean {
  return block.type === "sub_session" || block.type === "sub_session_pending";
}







export function hoistSubagentCards(
  blocks: readonly TurnContentBlock[],
): TurnContentBlock[] {
  const cards: TurnContentBlock[] = [];
  const rest: TurnContentBlock[] = [];
  for (const block of blocks) {
    if (isSubagentCardBlock(block)) cards.push(block);
    else rest.push(block);
  }
  return cards.length ? [...rest, ...cards] : [...blocks];
}









export function withSubagentCards(
  blocks: readonly TurnContentBlock[],
  options: {
    parentSessionId?: string | null;
    childSessions?: readonly AgentSession[];
    
    startedAt?: string | null;
  },
): TurnContentBlock[] {
  const rows = [...blocks];
  const { parentSessionId, childSessions, startedAt } = options;
  if (!parentSessionId) return hoistSubagentCards(rows);
  const claimed = new Set(
    rows.flatMap((block) =>
      block.type === "sub_session" ? [block.session.id] : [],
    ),
  );
  const cardedCalls = new Set(
    rows.flatMap((block) =>
      block.type === "sub_session_pending" ? [block.card.callId] : [],
    ),
  );
  const result: TurnContentBlock[] = [];
  const cards: TurnContentBlock[] = [];
  for (const block of rows) {
    result.push(block);
    const calls =
      block.type === "tool_call"
        ? [block.call]
        : block.type === "tool_call_group"
          ? block.calls
          : [];
    for (const call of calls) {
      if (!isSubagentDelegationCall(call)) continue;
      const target = subagentCardTarget(
        {
          id: call.id,
          toolId: call.toolId,
          status: call.status,
          childSessionId: call.childSessionId,
          subagent: call.subagent,
          inputSummary: call.inputSummary,
          startedAt: call.startedAt ?? startedAt,
        },
        parentSessionId,
        childSessions,
        claimed,
      );
      if (!target) continue;
      if (target.kind === "pending") {
        if (cardedCalls.has(call.id)) continue;
        cardedCalls.add(call.id);
        cards.push({ type: "sub_session_pending", card: target.card });
        continue;
      }
      claimed.add(target.child.id);
      cards.push({ type: "sub_session", session: target.child });
    }
  }
  return hoistSubagentCards([...result, ...cards]);
}
