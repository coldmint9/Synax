










import { z } from "zod";

export const FLOW_ROUTE_ACTIONS = ["new_thread", "continue", "reply", "control", "clarify"] as const;
type FlowRouteModelAction = (typeof FLOW_ROUTE_ACTIONS)[number];


export const FLOW_ROUTE_DEFAULT_CONFIDENCE = 0.6;

const isBlank = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === "string" && value.trim() === "");

const wordKey = (value: string): string => value.trim().toLowerCase().replace(/[\s-]+/g, "_");

const ACTION_ALIASES: Record<string, FlowRouteModelAction> = {
  new: "new_thread", newthread: "new_thread", new_task: "new_thread", create: "new_thread", 新开: "new_thread", 新建: "new_thread",
  append: "continue", follow_up: "continue", followup: "continue", 续写: "continue", 继续: "continue",
  answer: "reply", 回复: "reply",
  ask: "clarify", 澄清: "clarify",
  控制: "control",
};
const CONTROL_ALIASES: Record<string, "pause" | "resume" | "stop"> = {
  pause: "pause", 暂停: "pause", resume: "resume", continue: "resume", 继续: "resume", 恢复: "resume", stop: "stop", 停止: "stop", cancel: "stop",
};
const REPLY_KIND_ALIASES: Record<string, "status_digest" | "smalltalk"> = {
  status_digest: "status_digest", status: "status_digest", digest: "status_digest", progress: "status_digest", 进度: "status_digest",
  smalltalk: "smalltalk", small_talk: "smalltalk", chat: "smalltalk", 寒暄: "smalltalk",
};

const text = (value: unknown): unknown => {
  if (isBlank(value)) return undefined;
  if (typeof value === "number") return String(value);
  return typeof value === "string" ? value.trim() : value;
};


const idList = (value: unknown): unknown => {
  if (isBlank(value)) return undefined;
  const items = Array.isArray(value) ? value : [value];
  return items
    .filter((item) => !isBlank(item))
    .flatMap((item) => (typeof item === "string" ? item.split(/[,，、;；\s]+/u) : [String(item)]))
    .map((item) => item.trim())
    .filter(Boolean);
};


function parseJsonText(value: string): unknown {
  const body = value.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(body);
  } catch {
    return value;
  }
}

const aliased = <T extends string>(aliases: Record<string, T>) => (value: unknown): unknown => {
  if (isBlank(value) || typeof value !== "string") return isBlank(value) ? undefined : value;
  return aliases[wordKey(value)] ?? aliases[value.trim()] ?? undefined;
};

const optionalString = z.preprocess(text, z.string().optional());
const optionalIds = z.preprocess(idList, z.array(z.string()).optional());


const KEY_ALIASES: Record<string, string> = {
  messageId: "messageIds", message_ids: "messageIds", messages: "messageIds", ids: "messageIds",
  thread_id: "threadId", thread: "threadId",
  thread_ids: "threadIds", threads: "threadIds", targets: "threadIds",
  agentId: "owner", agent: "owner", assignee: "owner", member: "owner",
  stop_first: "stopFirst", candidate_thread_ids: "candidateThreadIds", candidates: "candidateThreadIds", reply_kind: "replyKind",
  workspaceId: "workspace", workspace_id: "workspace", projectId: "workspace", project_id: "workspace", project: "workspace",
  workspace_candidates: "workspaceCandidates", workspaces: "workspaceCandidates", project_candidates: "workspaceCandidates",
  reply_text: "replyText", reply: "replyText", answer: "replyText", text: "replyText",
};


const ALL_THREADS = new Set(["all", "*", "everyone", "全部", "所有", "所有人", "大家"]);

function normalizeDecisionKeys(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
    const target = KEY_ALIASES[key] ?? key;
    if (target in out && !isBlank(out[target])) continue;
    out[target] = field;
  }
  if (Array.isArray(out.threadId)) {
    out.threadIds = [...(Array.isArray(out.threadIds) ? out.threadIds : []), ...out.threadId];
    delete out.threadId;
  }
  
  if (Array.isArray(out.workspace)) {
    out.workspaceCandidates = [...(Array.isArray(out.workspaceCandidates) ? out.workspaceCandidates : []), ...out.workspace];
    delete out.workspace;
  }
  if (typeof out.threadId === "string" && ALL_THREADS.has(out.threadId.trim().toLowerCase())) {
    out.scope ??= "all";
    delete out.threadId;
  }
  return out;
}

const routeDecisionShape = z.object({
  
  messageIds: z.preprocess((v) => idList(v) ?? [], z.array(z.string())),
  action: z.preprocess(
    (v) => (typeof v === "string" ? ACTION_ALIASES[wordKey(v)] ?? ACTION_ALIASES[v.trim()] ?? wordKey(v) : v),
    z.enum(FLOW_ROUTE_ACTIONS),
  ),
  
  threadId: optionalString,
  
  threadIds: optionalIds,
  
  scope: z.preprocess((v) => {
    if (isBlank(v)) return undefined;
    return typeof v === "string" && ALL_THREADS.has(v.trim().toLowerCase()) ? "all" : undefined;
  }, z.enum(["all"]).optional()),
  
  owner: optionalString,
  role: optionalString,
  
  workspace: optionalString,
  
  workspaceCandidates: optionalIds,
  correction: z.boolean().optional(),
  stopFirst: z.preprocess((v) => {
    if (isBlank(v)) return undefined;
    if (typeof v === "string") return v.trim().toLowerCase() === "true";
    if (typeof v === "number") return v !== 0;
    return v;
  }, z.boolean().optional()),
  focus: optionalString,
  control: z.preprocess(aliased(CONTROL_ALIASES), z.enum(["pause", "resume", "stop"]).optional()),
  candidateThreadIds: optionalIds,
  replyKind: z.preprocess(aliased(REPLY_KIND_ALIASES), z.enum(["status_digest", "smalltalk"]).optional()),
  
  replyText: optionalString,
  confidence: z.preprocess((v) => {
    const n = isBlank(v) ? Number.NaN : Number(v);
    if (!Number.isFinite(n)) return FLOW_ROUTE_DEFAULT_CONFIDENCE;
    const scaled = n > 1 && n <= 100 ? n / 100 : n;
    return Math.min(1, Math.max(0, scaled));
  }, z.number().min(0).max(1)),
});

export const flowRouteModelDecisionSchema = z.preprocess(normalizeDecisionKeys, routeDecisionShape);
const flowMemberRouteModelDecisionSchema = z.preprocess(normalizeDecisionKeys, routeDecisionShape.omit({ replyText: true }));

function normalizeRouteOutput(input: unknown): unknown {
  const value = typeof input === "string" ? parseJsonText(input) : input;
  if (Array.isArray(value)) return { decisions: value };
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (isBlank(record.decisions) && ("messageIds" in record || "action" in record)) return { decisions: [record] };
    if (isBlank(record.decisions)) return { ...record, decisions: [] };
  }
  return value;
}

export const flowRouteModelOutputSchema = z.preprocess(normalizeRouteOutput, z.object({ decisions: z.array(flowRouteModelDecisionSchema) }));
export const flowMemberRouteModelOutputSchema = z.preprocess(normalizeRouteOutput, z.object({ decisions: z.array(flowMemberRouteModelDecisionSchema) }));

export type FlowRouteModelDecision = z.output<typeof flowRouteModelDecisionSchema>;
export type FlowRouteModelOutput = z.output<typeof flowRouteModelOutputSchema> & {
  
  raw?: string;
};
