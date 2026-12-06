














import {
  isCollaborationFlowChannelKind,
  type FlowMember,
  type FlowMessageAttachment,
  type FlowStoredChannelKind,
  type FlowThread,
  type FlowThreadStatus,
} from "../../../../packages/contracts/flow.js";
import { assembleFlowCapabilities, flowRequestsSwarm } from "./capability-assembly.js";
import type { FlowRouteDecision } from "./flow-ports.js";
import type { FlowRouteModelDecision, FlowRouteModelOutput } from "./flow-schema.js";




export interface FlowRouteMessage {
  messageId: string;
  seq: number;
  text: string;
  
  authorAgentId?: string;
  
  hop?: number;
  
  correlationId?: string;
  replyToThreadId?: string;
  
  projectId?: string;
  
  mentionAgentIds?: string[];
  
  attachments?: FlowMessageAttachment[];
}





export interface FlowRouteWorkspace {
  id: string;
  name: string;
  



  repos?: string[];
}


export interface FlowRouteContext {
  channelId: string;
  channelKind: FlowStoredChannelKind;
  
  memberAgent?: boolean;
  members: FlowMember[];
  
  threads: FlowThread[];
  
  candidateRoles: string[];
  
  workspaces?: FlowRouteWorkspace[];
  




  memberCapabilities?: ReadonlyMap<string, FlowMemberCapabilities>;
}

export interface FlowMemberCapabilities {
  roleName: string;
  summary: string;
  capabilities: ReadonlyArray<{ id: string; description: string; examples?: readonly string[] }>;
}


export const FLOW_COORDINATOR_CAPABILITIES = ["dispatch", "plan"] as const;

export type FlowControlWord = NonNullable<FlowRouteDecision["control"]>;




export const FLOW_ACTIVE_STATUSES: ReadonlySet<FlowThreadStatus> = new Set(["running", "queued", "waiting", "blocked", "paused"]);


const CONTINUE_STATUSES: ReadonlySet<FlowThreadStatus> = new Set([
  "running", "queued", "waiting", "blocked", "paused", "stopped", "failed", "completed",
]);
const CONTROL_STATUSES: Record<FlowControlWord, ReadonlySet<FlowThreadStatus>> = {
  pause: new Set(["running", "queued", "waiting"]),
  resume: new Set(["paused", "stopped"]),
  stop: new Set(["running", "queued", "waiting", "paused", "blocked"]),
};


export const FLOW_CONTINUE_MIN_CONFIDENCE = 0.5;
export const FLOW_FOCUS_MAX_CHARS = 200;

export const FLOW_FOLLOW_UP_MAX_CHARS = 4;

const RULE_CONFIDENCE = 0.5;

export const FLOW_REPLY_MAX_CHARS = 500;
const CONTROL_LABEL: Record<FlowControlWord, string> = { pause: "暂停", resume: "继续", stop: "停止" };

const CONTROL_WORDS: Record<string, FlowControlWord> = {
  "暂停": "pause", "先暂停": "pause", "pause": "pause",
  "继续": "resume", "恢复": "resume", "resume": "resume",
  "停止": "stop", "停": "stop", "停下": "stop", "停下来": "stop", "别做了": "stop", "别做": "stop", "停手": "stop", "stop": "stop",
};


const ALL_WORDS = ["所有人", "全部", "所有", "全体", "大家", "统统", "全都", "一起", "都", "everyone", "everybody", "all"];

const COMMAND_FILLER = /一下|吧|了|啊|呀|先|的|手上|事项|工作|活儿?/gu;


const FOLLOW_UP_WORDS = ["前面", "刚才", "刚刚", "上面", "上个", "上一个", "继续", "接着", "那个", "它", "再", "还有", "顺便"];



export function isActiveThread(thread: Pick<FlowThread, "status">): boolean {
  return FLOW_ACTIVE_STATUSES.has(thread.status);
}

export function threadAllows(thread: Pick<FlowThread, "status">, action: FlowRouteDecision["action"], control?: FlowControlWord): boolean {
  if (action === "continue") return CONTINUE_STATUSES.has(thread.status);
  if (action === "control") return control !== undefined && CONTROL_STATUSES[control].has(thread.status);
  return true;
}


const refKey = (value: string): string => value.normalize("NFKC").toLowerCase().replace(/\s+/g, "");


export const flowMessageAlias = (index: number): string => `m${index + 1}`;
export const flowThreadAlias = (index: number): string => `t${index + 1}`;
export const flowWorkspaceAlias = (index: number): string => `w${index + 1}`;

export interface FlowRefEntry {
  id: string;
  
  alias?: string;
}






export function resolveFlowRef(token: string, entries: readonly FlowRefEntry[]): string | undefined {
  const key = refKey(token).replace(/^[#@"'`[(（【]+|[\]"'`)）】]+$/gu, "");
  if (!key) return undefined;
  const exact = entries.find((e) => refKey(e.id) === key);
  if (exact) return exact.id;
  const compact = key.replace(/[-_.:：#]/g, "");
  const aliased = entries.find((e) => e.alias !== undefined && refKey(e.alias) === compact);
  if (aliased) return aliased.id;
  if (/^\d+$/.test(compact)) {
    const withAlias = entries.filter((e) => e.alias !== undefined);
    return withAlias[Number(compact) - 1]?.id;
  }
  return undefined;
}


export function resolveMember(token: string | undefined, members: readonly FlowMember[]): FlowMember | undefined {
  if (!token) return undefined;
  const key = refKey(token).replace(/^@+/, "");
  if (!key) return undefined;
  return members.find((m) => refKey(m.agentId) === key) ?? members.find((m) => refKey(m.name) === key);
}


export function resolveRole(token: string | undefined, roles: readonly string[]): string | undefined {
  if (!token) return undefined;
  const key = refKey(token);
  if (!key) return undefined;
  const exact = roles.find((r) => refKey(r) === key);
  if (exact) return exact;
  const partial = roles.filter((r) => refKey(r) && (key.includes(refKey(r)) || refKey(r).includes(key)));
  return partial.length === 1 ? partial[0] : undefined;
}


const looseKey = (value: string): string => refKey(value).replace(/[-_.:：/]/g, "");






export function resolveWorkspace(
  token: string | undefined,
  workspaces: readonly FlowRouteWorkspace[],
): FlowRouteWorkspace | undefined {
  if (!token || workspaces.length === 0) return undefined;
  const entries = workspaces.map((w, i) => ({ ...w, alias: flowWorkspaceAlias(i) }));
  const id = resolveFlowRef(token, entries);
  if (id) return entries.find((w) => w.id === id);
  const key = looseKey(token);
  if (!key) return undefined;
  const matches = entries.filter((w) =>
    [w.name, ...(w.repos ?? [])].some((candidate) => looseKey(candidate) === key),
  );
  return matches.length === 1 ? matches[0] : undefined;
}






export function resolveWorkspaceCandidates(
  tokens: readonly string[],
  workspaces: readonly FlowRouteWorkspace[],
  limit = 6,
): { projects: FlowRouteWorkspace[]; unknown: string[] } {
  const projects: FlowRouteWorkspace[] = [];
  const unknown: string[] = [];
  for (const token of tokens) {
    const resolved = resolveWorkspace(token, workspaces);
    if (!resolved) {
      unknown.push(token);
      continue;
    }
    if (!projects.some((w) => w.id === resolved.id)) projects.push(resolved);
  }
  return { projects: projects.slice(0, limit), unknown };
}






function workspaceKeys(workspace: FlowRouteWorkspace): string[] {
  const parts = workspace.name
    .split(/[\s/\\|、,，·]+/u)
    .map((part) => part.replace(/^[【\[（(]+|[】\]）)]+$/gu, ""))
    .filter(Boolean);
  const keys = new Set<string>();
  for (const candidate of [workspace.name, ...parts, ...(workspace.repos ?? [])]) {
    const key = looseKey(candidate);
    if (!key) continue;
    const han = [...key].filter((char) => /\p{Script=Han}/u.test(char)).length;
    
    if (han >= 3 || key.length >= 4) keys.add(key);
  }
  return [...keys];
}






export function matchWorkspaceInText(
  text: string,
  workspaces: readonly FlowRouteWorkspace[],
): FlowRouteWorkspace | undefined {
  if (workspaces.length === 0) return undefined;
  const haystack = looseKey(text);
  if (!haystack) return undefined;
  let best: { workspace: FlowRouteWorkspace; length: number } | undefined;
  let tied = false;
  for (const workspace of workspaces) {
    const hit = workspaceKeys(workspace)
      .filter((key) => haystack.includes(key))
      .sort((a, b) => b.length - a.length)[0];
    if (!hit) continue;
    if (!best || hit.length > best.length) {
      best = { workspace, length: hit.length };
      tied = false;
    } else if (hit.length === best.length && workspace.id !== best.workspace.id) {
      tied = true;
    }
  }
  return best && !tied ? best.workspace : undefined;
}

const MENTION = /@([^\s@，,。.!！?？:：]+)/gu;





export function mentionedMembers(text: string, members: FlowMember[]): FlowMember[] {
  const found = new Map<string, FlowMember>();
  for (const match of text.matchAll(MENTION)) {
    const token = match[1]!;
    const member =
      resolveMember(token, members) ??
      [...members].filter((m) => m.name && token.startsWith(m.name)).sort((a, b) => b.name.length - a.name.length)[0];
    if (member) found.set(member.agentId, member);
  }
  return [...found.values()];
}


export function mentionsOf(message: Pick<FlowRouteMessage, "text" | "mentionAgentIds">, members: FlowMember[]): FlowMember[] {
  const found = new Map<string, FlowMember>();
  for (const id of message.mentionAgentIds ?? []) {
    const member = resolveMember(id, members);
    if (member) found.set(member.agentId, member);
  }
  for (const member of mentionedMembers(message.text, members)) if (!found.has(member.agentId)) found.set(member.agentId, member);
  return [...found.values()];
}

export interface FlowControlCommand {
  control: FlowControlWord;
  
  all: boolean;
}





export function parseControlCommand(text: string): FlowControlCommand | null {
  let bare = text.replace(MENTION, "").replace(/[\s，,。.!！~～…]+/gu, "").toLowerCase();
  const exact = CONTROL_WORDS[bare];
  if (exact) return { control: exact, all: false };
  let all = false;
  for (const word of ALL_WORDS) {
    if (!bare.includes(word)) continue;
    bare = bare.split(word).join("");
    all = true;
  }
  const control = CONTROL_WORDS[bare] ?? CONTROL_WORDS[bare.replace(COMMAND_FILLER, "")];
  return control ? { control, all } : null;
}

export function parseControlWord(text: string): FlowControlWord | null {
  return parseControlCommand(text)?.control ?? null;
}


export function looksLikeFollowUp(text: string): boolean {
  const bare = text.replace(MENTION, "").replace(/[\s\p{P}\p{S}]+/gu, "");
  if (!bare) return false;
  if ([...bare].length <= FLOW_FOLLOW_UP_MAX_CHARS) return true;
  return FOLLOW_UP_WORDS.some((word) => bare.includes(word));
}

function byRecency(a: FlowThread, b: FlowThread): number {
  return a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0;
}

function activeLoad(member: FlowMember, ctx: FlowRouteContext): number {
  return ctx.threads.filter((t) => t.ownerAgentId === member.agentId && isActiveThread(t)).length;
}


export function pickMemberForRole(role: string | undefined, ctx: FlowRouteContext): FlowMember | undefined {
  const pool = role ? ctx.members.filter((m) => m.role === role) : ctx.members.length === 1 ? ctx.members : [];
  return [...pool].sort((a, b) => activeLoad(a, ctx) - activeLoad(b, ctx) || a.joinedSeq - b.joinedSeq)[0];
}








const DOMAIN_LEXICON: ReadonlyArray<{ keys: readonly string[]; terms: readonly string[] }> = [
  { keys: ["前端", "frontend", "front-end", "ui", "web", "客户端"], terms: ["前端", "页面", "界面", "按钮", "样式", "组件", "颜色", "布局", "css", "html", "react", "vue", "交互", "弹窗", "表单", "登录页", "首页", "图标", "动画", "响应式", "移动端"] },
  { keys: ["后端", "backend", "back-end", "server", "服务端", "api"], terms: ["后端", "接口", "api", "数据库", "服务", "sql", "索引", "缓存", "鉴权", "导出", "性能", "队列", "字段", "表结构", "存储", "并发", "redis", "mysql"] },
  { keys: ["测试", "qa", "test", "质量"], terms: ["测试", "用例", "单测", "回归", "bug", "复现", "覆盖率", "验证", "自动化", "e2e", "冒烟", "压测", "测一下", "测一测"] },
  { keys: ["设计", "design", "视觉", "ux"], terms: ["设计", "视觉", "设计稿", "配色", "原型", "图标", "插画"] },
  { keys: ["运维", "devops", "ops", "sre", "部署"], terms: ["部署", "发布", "上线", "服务器", "docker", "k8s", "监控", "告警", "ci", "流水线", "运维"] },
  { keys: ["产品", "pm", "product", "需求"], terms: ["需求", "文档", "prd", "排期", "竞品", "用户故事"] },
  { keys: ["数据", "data", "分析", "算法"], terms: ["数据", "报表", "埋点", "统计", "指标", "分析", "看板", "模型"] },
];

const STOP_TERMS = new Set(["负责", "一下", "这个", "那个", "可以", "需要", "我们", "你们", "进行", "相关", "工作", "处理", "帮我", "所有", "以及", "and", "the", "for"]);

function terms(text: string): string[] {
  const lower = text.normalize("NFKC").toLowerCase();
  const out: string[] = [];
  for (const word of lower.match(/[a-z0-9][a-z0-9+#.-]*/g) ?? []) if (word.length >= 2) out.push(word);
  for (const run of lower.match(/\p{Script=Han}+/gu) ?? []) {
    if (run.length >= 2 && run.length <= 4) out.push(run);
    for (let i = 0; i + 1 < run.length; i += 1) out.push(run.slice(i, i + 2));
  }
  return out.filter((t) => !STOP_TERMS.has(t));
}

function memberProfile(member: FlowMember): Map<string, number> {
  const weights = new Map<string, number>();
  const add = (term: string, weight: number) => weights.set(term, Math.max(weights.get(term) ?? 0, weight));
  for (const t of terms(member.role)) add(t, 3);
  for (const t of terms(member.name)) add(t, 3);
  for (const t of terms(member.instructions ?? "")) add(t, 1);
  const domainOf = (text: string) => DOMAIN_LEXICON.filter((d) => d.keys.some((k) => refKey(text).includes(k)));
  const domains = domainOf(member.role);
  for (const domain of domains.length ? domains : domainOf(member.instructions ?? ""))
    for (const t of domain.terms) add(t, 2);
  return weights;
}


export function ownerAffinity(text: string, member: FlowMember): number {
  const message = text.normalize("NFKC").toLowerCase();
  let score = 0;
  for (const [term, weight] of memberProfile(member)) if (message.includes(term)) score += weight;
  return score;
}






export function pickOwnerForText(text: string, ctx: FlowRouteContext, seq: number, extraLoad?: ReadonlyMap<string, number>): FlowMember | undefined {
  if (ctx.members.length === 0) return undefined;
  if (ctx.memberCapabilities) return pickOwnerByCapability(ctx, seq, extraLoad);
  const scored = ctx.members.map((m) => ({ m, score: ownerAffinity(text, m), load: activeLoad(m, ctx) + (extraLoad?.get(m.agentId) ?? 0) }));
  const best = Math.max(...scored.map((s) => s.score));
  const top = scored.filter((s) => s.score === best);
  const minLoad = Math.min(...top.map((s) => s.load));
  const pool = top.filter((s) => s.load === minLoad).sort((a, b) => a.m.joinedSeq - b.m.joinedSeq);
  return pool[Math.abs(seq) % pool.length]!.m;
}








export type FlowRouteMode = NonNullable<FlowThread["mode"]>;

export const FLOW_ROUTE_MODES: readonly FlowRouteMode[] = ["chat", "goal", "super"];






export function flowRouteMode(value: unknown): FlowRouteMode | undefined {
  if (typeof value !== "string") return undefined;
  const word = value.trim().toLowerCase();
  return (FLOW_ROUTE_MODES as readonly string[]).includes(word) ? (word as FlowRouteMode) : undefined;
}


export type FlowRouteDecisionWithMode = FlowRouteDecision & { mode?: FlowRouteMode };





export function flowRouteModeOf(decision: FlowRouteDecision): FlowRouteMode | undefined {
  return decision.action === "new_thread" ? flowRouteMode((decision as FlowRouteDecisionWithMode).mode) : undefined;
}


export function flowRouteModeFromText(text: string): FlowRouteMode | undefined {
  return assembleFlowCapabilities({ message: text }).goal === "start" ? "goal" : undefined;
}









export function pickOwnerByCapability(ctx: FlowRouteContext, seq: number, extraLoad?: ReadonlyMap<string, number>): FlowMember | undefined {
  if (ctx.members.length <= 1) return ctx.members[0];
  const load = (m: FlowMember) => activeLoad(m, ctx) + (extraLoad?.get(m.agentId) ?? 0);
  const coordinators = ctx.members.filter((m) =>
    ctx.memberCapabilities?.get(m.agentId)?.capabilities.some((c) => (FLOW_COORDINATOR_CAPABILITIES as readonly string[]).includes(c.id)));
  const pool = coordinators.length ? coordinators : ctx.members;
  const least = Math.min(...pool.map(load));
  const tied = pool.filter((m) => load(m) === least).sort((a, b) => a.joinedSeq - b.joinedSeq);
  return tied[Math.abs(seq) % tied.length];
}

interface NewThreadOptions {
  
  owner?: FlowMember;
  role?: string;
  focus?: string;
  
  workspace?: FlowRouteWorkspace;
  
  mode?: FlowRouteMode;
  extraLoad?: Map<string, number>;
}


function pickedWorkspaceOf(
  messages: readonly FlowRouteMessage[],
  ctx: FlowRouteContext,
): FlowRouteWorkspace | undefined {
  const id = [...messages].reverse().find((m) => m.projectId)?.projectId;
  return id ? (ctx.workspaces ?? []).find((w) => w.id === id) ?? { id, name: id } : undefined;
}

function newThreadFor(ctx: FlowRouteContext, messages: FlowRouteMessage[], source: FlowRouteDecision["source"], confidence: number, opts: NewThreadOptions = {}): FlowRouteDecisionWithMode {
  const text = messages.map((m) => m.text).join("\n");
  const seq = messages[0]?.seq ?? 0;
  const member = opts.owner ?? (opts.role ? pickMemberForRole(opts.role, ctx) : pickOwnerForText(text, ctx, seq, opts.extraLoad));
  if (member && opts.extraLoad) opts.extraLoad.set(member.agentId, (opts.extraLoad.get(member.agentId) ?? 0) + 1);
  const role = member?.role ?? opts.role;
  
  const workspace = opts.workspace ?? pickedWorkspaceOf(messages, ctx) ?? matchWorkspaceInText(text, ctx.workspaces ?? []);
  const mode = opts.mode ?? flowRouteModeFromText(text);
  return {
    channelId: ctx.channelId, messageIds: messages.map((m) => m.messageId), action: "new_thread", source, confidence,
    ...(role ? { role } : {}),
    ...(member ? { agentId: member.agentId } : {}),
    ...(workspace ? { projectId: workspace.id } : {}),
    ...(opts.focus ? { focus: opts.focus } : {}),
    ...(mode ? { mode } : {}),
  };
}


function mergeSameTarget(decisions: FlowRouteDecisionWithMode[]): FlowRouteDecisionWithMode[] {
  const out: FlowRouteDecisionWithMode[] = [];
  const byKey = new Map<string, FlowRouteDecisionWithMode>();
  for (const d of decisions) {
    const key = d.action === "continue" || d.action === "control" ? `${d.action}|${d.threadId}|${d.control ?? ""}|${Boolean(d.correction)}|${Boolean(d.stopFirst)}` : null;
    const prior = key ? byKey.get(key) : undefined;
    if (prior) {
      prior.messageIds.push(...d.messageIds.filter((id) => !prior.messageIds.includes(id)));
      continue;
    }
    const copy = { ...d, messageIds: [...d.messageIds] };
    if (key) byKey.set(key, copy);
    out.push(copy);
  }
  return out;
}

const continueDecision = (ctx: FlowRouteContext, thread: FlowThread, messageIds: string[], source: FlowRouteDecision["source"], confidence: number): FlowRouteDecision => ({
  channelId: ctx.channelId, messageIds, action: "continue", threadId: thread.id, agentId: thread.ownerAgentId, confidence, source,
});

const controlDecision = (ctx: FlowRouteContext, thread: FlowThread, control: FlowControlWord, messageIds: string[], source: FlowRouteDecision["source"], confidence: number): FlowRouteDecision => ({
  channelId: ctx.channelId, messageIds, action: "control", control, threadId: thread.id, agentId: thread.ownerAgentId, confidence, source,
});


function controlTargets(ctx: FlowRouteContext, control: FlowControlWord, owners: readonly FlowMember[]): FlowThread[] {
  const owned = owners.length ? ctx.threads.filter((t) => owners.some((m) => m.agentId === t.ownerAgentId)) : ctx.threads;
  return owned.filter((t) => threadAllows(t, "control", control));
}






function controlTargetsFor(ctx: FlowRouteContext, command: FlowControlCommand, mentioned: readonly FlowMember[]): FlowThread[] | null {
  const targets = controlTargets(ctx, command.control, mentioned);
  if (targets.length === 1) return targets;
  if (targets.length > 1 && (command.all || mentioned.length > 0)) return targets;
  return null;
}



export interface FlowFastPathResult {
  decisions: FlowRouteDecision[];
  
  rest: FlowRouteMessage[];
}

const CORRECTION_PREFIX = /^(?:更正(?:一下|[：:,，])|纠正一下|(?:刚才|我|项目|方向|目标|需求|仓库|分支)说错了|(?:项目|仓库|分支|方向|目标)(?:选错了|搞错了)|不是[^，,。！？!?\n]{1,40}[，,]\s*(?:而?是|应该是)|correction[: ,])/iu;

function fastDecisionFor(message: FlowRouteMessage, ctx: FlowRouteContext): FlowRouteDecision[] | null {
  const base = { channelId: ctx.channelId, messageIds: [message.messageId], confidence: 1, source: "fast" as const };
  const command = parseControlCommand(message.text);
  const control = command?.control;
  const mentioned = mentionsOf(message, ctx.members);
  const correction = !message.authorAgentId && CORRECTION_PREFIX.test(message.text.replace(MENTION, "").replace(/^[\s，,：:]+/u, ""));

  
  if (message.replyToThreadId) {
    const thread = ctx.threads.find((t) => t.id === message.replyToThreadId);
    if (!thread) return null;
    if (control && threadAllows(thread, "control", control))
      return [{ ...base, action: "control", control, threadId: thread.id, agentId: thread.ownerAgentId }];
    return [{ ...base, action: "continue", threadId: thread.id, agentId: thread.ownerAgentId, ...(correction ? { correction: true } : {}) }];
  }

  
  if (ctx.memberAgent && ctx.channelKind === "direct" && !message.authorAgentId &&
      message.mentionAgentIds?.some((id) => !ctx.members.some((m) => m.agentId === id)))
    return [{ ...base, action: "answer", agentId: ctx.members[0]?.agentId, ...(message.projectId ? { projectId: message.projectId } : {}) }];

  if (correction && ctx.channelKind === "direct") {
    const active = ctx.threads.filter(isActiveThread);
    const target = active.length === 1 ? active[0] : undefined;
    if (target && (!mentioned.length || mentioned.some((member) => member.agentId === target.ownerAgentId)))
      return [{ ...base, action: "continue", threadId: target.id, agentId: target.ownerAgentId, correction: true }];
  }

  
  if (command) {
    const targets = controlTargetsFor(ctx, command, mentioned);
    return targets ? targets.map((t) => controlDecision(ctx, t, command.control, base.messageIds, "fast", 1)) : null;
  }

  const swarm = ctx.memberAgent && flowRequestsSwarm(message.text);
  if (swarm) {
    if (mentioned.length !== 1 && ctx.channelKind !== "direct") return null;
    const decision = newThreadFor(ctx, [message], "fast", 1, { owner: mentioned[0] });
    return decision.projectId || (ctx.workspaces?.length ?? 0) <= 1 ? [decision] : null;
  }
  if (ctx.memberAgent && assembleFlowCapabilities({ message: message.text }).intent === "multi-unit") return null;

  
  
  
  if (mentioned.length === 1) {
    const member = mentioned[0]!;
    const active = ctx.threads.filter((t) => t.ownerAgentId === member.agentId && isActiveThread(t));
    if (active.length === 1) return [{ ...base, action: "continue", threadId: active[0]!.id, agentId: active[0]!.ownerAgentId, ...(correction ? { correction: true } : {}) }];
    const explicit = (message.mentionAgentIds ?? []).some((id) => resolveMember(id, ctx.members)?.agentId === member.agentId);
    if (active.length === 0 || explicit) {
      const decision = newThreadFor(ctx, [message], "fast", 1, { owner: member });
      
      if (!decision.projectId && (ctx.workspaces?.length ?? 0) > 1) return null;
      return [decision];
    }
  }
  return null;
}






export function planFastPath(batch: FlowRouteMessage[], ctx: FlowRouteContext): FlowFastPathResult {
  const decisions: FlowRouteDecision[] = [];
  const rest: FlowRouteMessage[] = [];
  for (const message of batch) {
    const decided = fastDecisionFor(message, ctx);
    if (decided) decisions.push(...decided);
    else rest.push(message);
  }
  if (rest.length === 1 && ctx.channelKind === "direct" && !ctx.threads.some(isActiveThread) && !parseControlWord(rest[0]!.text)) {
    const leftover = rest[0]!;
    const { intent } = assembleFlowCapabilities({ message: leftover.text });
    if (intent === "reply") {
      decisions.push({
        channelId: ctx.channelId, messageIds: [leftover.messageId], action: "reply", replyKind: "smalltalk",
        confidence: 1, source: "fast",
      });
      rest.length = 0;
    } else if (!ctx.memberAgent || intent !== "multi-unit") {
      const decision = newThreadFor(ctx, [leftover], "fast", 1);
      
      if (decision.projectId || (ctx.workspaces?.length ?? 0) <= 1) {
        decisions.push(decision);
        rest.length = 0;
      }
    }
  }
  return { decisions: mergeSameTarget(decisions), rest };
}



export interface FlowRejectedDecision {
  decision: FlowRouteModelDecision;
  reason: string;
}

export interface FlowModelValidationResult {
  decisions: FlowRouteDecisionWithMode[];
  rejected: FlowRejectedDecision[];
  
  uncovered: string[];
}

function cleanFocus(focus: string | undefined): string | undefined {
  const text = focus?.trim();
  return text ? text.slice(0, FLOW_FOCUS_MAX_CHARS) : undefined;
}

function validateOne(raw: FlowRouteModelDecision, batch: FlowRouteMessage[], ctx: FlowRouteContext, extraLoad: Map<string, number>): FlowRouteDecision[] | string {
  if (raw.messageIds.length === 0) return "no messageIds";
  const entries = batch.map((m, i) => ({ id: m.messageId, alias: flowMessageAlias(i) }));
  const resolved = raw.messageIds.map((token) => resolveFlowRef(token, entries));
  const foreign = raw.messageIds.filter((_, i) => resolved[i] === undefined);
  if (foreign.length) return `messageIds outside batch: ${foreign.join(",")}`;
  const messageIds = [...new Set(resolved as string[])];
  const messages = batch.filter((m) => messageIds.includes(m.messageId));
  if (raw.correction && (raw.action !== "continue" || raw.scope === "all")) return "correction requires one continuation target";
  if (raw.stopFirst && raw.action !== "continue") return "stopFirst is only valid for continue";

  const needsThread = raw.action === "continue" || raw.action === "control";
  const named: FlowThread[] = [];
  if (needsThread) {
    const threadEntries = ctx.threads.map((t) => ({ id: t.id }));
    for (const token of [...(raw.threadId !== undefined ? [raw.threadId] : []), ...(raw.threadIds ?? [])]) {
      const id = resolveFlowRef(token, threadEntries);
      const found = id ? ctx.threads.find((t) => t.id === id) : undefined;
      if (!found) return `threadId not a candidate: ${token}`;
      if (!named.includes(found)) named.push(found);
    }
  }

  
  let owner = resolveMember(raw.owner, ctx.members);
  let role: string | undefined;
  let roleProblem: string | undefined;
  if (raw.owner && !owner) {
    role = resolveRole(raw.owner, ctx.candidateRoles);
    if (!role) roleProblem = `owner not a member: ${raw.owner}`;
  }
  if (raw.role) {
    const asRole = resolveRole(raw.role, ctx.candidateRoles);
    const asMember = asRole ? undefined : resolveMember(raw.role, ctx.members);
    if (asRole) role ??= asRole;
    else if (asMember) owner ??= asMember;
    else roleProblem ??= `role not a candidate: ${raw.role}`;
  }
  let workspace: FlowRouteWorkspace | undefined;
  let workspaceProblem: string | undefined;
  if (raw.workspace) {
    workspace = resolveWorkspace(raw.workspace, ctx.workspaces ?? []);
    if (!workspace) workspaceProblem = `workspace not a candidate: ${raw.workspace}`;
  }
  
  const workspaceCandidates = resolveWorkspaceCandidates(raw.workspaceCandidates ?? [], ctx.workspaces ?? []);
  const mentioned = [...new Map(messages.flatMap((m) => mentionsOf(m, ctx.members)).map((m) => [m.agentId, m])).values()];
  const swarm = ctx.memberAgent && messages.some((message) => flowRequestsSwarm(message.text));
  const focus = swarm ? undefined : cleanFocus(raw.focus);
  
  const addressed = owner && mentioned.some((m) => m.agentId === owner!.agentId) ? owner : mentioned[0] ?? owner;
  const base = { channelId: ctx.channelId, messageIds, confidence: raw.confidence, source: "model" as const, ...(focus ? { focus } : {}) };
  const picked = pickedWorkspaceOf(messages, ctx);
  const chosenWorkspace = picked ?? workspace ?? (workspaceCandidates.projects.length === 1 ? workspaceCandidates.projects[0] : undefined);
  
  
  const routeMode = flowRouteMode((raw as { mode?: unknown }).mode);
  const newThread = () => newThreadFor(ctx, messages, "model", raw.confidence, {
    owner: addressed,
    ...(role ? { role } : {}),
    ...(chosenWorkspace ? { workspace: chosenWorkspace } : {}),
    ...(focus ? { focus } : {}),
    ...(routeMode ? { mode: routeMode } : {}),
    extraLoad,
  });

  const owns = (t: FlowThread) => mentioned.length === 0 || mentioned.some((m) => m.agentId === t.ownerAgentId);
  
  const targetsFor = (allows: (t: FlowThread) => boolean): FlowThread[] => {
    if (raw.scope !== "all") return named;
    const wide = ctx.threads.filter((t) => allows(t) && owns(t));
    return [...named, ...wide.filter((t) => !named.includes(t))];
  };

  switch (raw.action) {
    case "new_thread": {
      if (roleProblem && !mentioned.length) return roleProblem;
      if (!picked && workspaceProblem) return workspaceProblem;
      if (!picked && workspaceCandidates.unknown.length)
        return `workspace not a candidate: ${workspaceCandidates.unknown.join(",")}`;
      const named = chosenWorkspace ?? matchWorkspaceInText(messages.map((m) => m.text).join("\n"), ctx.workspaces ?? []);
      if (!named && workspaceCandidates.projects.length > 1) {
        return [{
          channelId: ctx.channelId, messageIds, action: "clarify", source: "model", confidence: raw.confidence,
          ...(addressed ? { agentId: addressed.agentId } : {}),
          ...(role ? { role } : {}),
          ...(focus ? { focus } : {}),
          ...(routeMode ? { pendingMode: routeMode } : {}),
          candidateProjects: workspaceCandidates.projects.map((w) => ({ id: w.id, name: w.name })),
        }];
      }
      return [newThread()];
    }
    case "continue": {
      
      const targets = targetsFor(isActiveThread);
      if (raw.correction && targets.length !== 1) return "correction requires one thread";
      if (targets.length === 0) return raw.scope === "all" ? "scope all matched no active thread" : "continue needs threadId";
      for (const thread of targets) {
        if (!threadAllows(thread, "continue")) return `thread ${thread.id} is ${thread.status}; continue not allowed`;
        if (!owns(thread)) return `continue ${thread.id} ignores mention of ${mentioned.map((m) => m.name).join(",")}`;
      }
      
      
      return targets.map((thread) => ({ ...base, action: "continue" as const, threadId: thread.id, agentId: thread.ownerAgentId, ...(raw.stopFirst ? { stopFirst: true } : raw.correction ? { correction: true } : {}) }));
    }
    case "control": {
      const control = raw.control;
      if (!control) return "control needs a control word";
      const targets = targetsFor((t) => threadAllows(t, "control", control));
      if (targets.length === 0) return raw.scope === "all" ? `scope all matched no thread to ${control}` : "control needs threadId";
      for (const thread of targets)
        if (!threadAllows(thread, "control", control)) return `thread ${thread.id} is ${thread.status}; ${control} not allowed`;
      return targets.map((thread) => ({ ...base, action: "control" as const, control, threadId: thread.id, agentId: thread.ownerAgentId }));
    }
    case "reply": {
      const replyKind = raw.replyKind ?? "smalltalk";
      const replyText = !ctx.memberAgent && replyKind === "smalltalk" ? raw.replyText?.trim().slice(0, FLOW_REPLY_MAX_CHARS) : undefined;
      const speaker = addressed;
      return [{
        ...base, action: "reply", replyKind,
        ...(replyText ? { replyText } : {}),
        ...(speaker ? { agentId: speaker.agentId } : {}),
      }];
    }
    case "clarify": {
      const threadEntries = ctx.threads.map((t) => ({ id: t.id }));
      const tokens = raw.candidateThreadIds ?? [];
      const ids = [...new Set(tokens.map((t) => resolveFlowRef(t, threadEntries)).filter((id): id is string => id !== undefined))];
      const unknown = tokens.filter((t) => resolveFlowRef(t, threadEntries) === undefined);
      const disallowed = ids.filter((id) => !ctx.threads.some((t) => t.id === id && threadAllows(t, "continue")));
      if (unknown.length || disallowed.length) return `clarify candidates not allowed: ${[...unknown, ...disallowed].join(",")}`;
      if (ids.length < 2) return [newThread()];
      return [{ ...base, action: "clarify", candidateThreadIds: ids }];
    }
  }
}


function opensThread(d: FlowRouteDecision, memberAgent: boolean): boolean {
  return d.action === "new_thread" || (!memberAgent && d.action === "reply" && d.replyKind !== "status_digest" && !d.replyText);
}







function duplicateOf(d: FlowRouteDecision, seen: ReadonlyMap<string, FlowRouteDecision[]>, memberAgent: boolean, swarmMessages: ReadonlySet<string>): string | null {
  for (const id of d.messageIds) {
    const prior = seen.get(id) ?? [];
    if (d.action === "reply" && d.replyKind === "status_digest") {
      if (prior.some((p) => p.action === "reply" && p.replyKind === "status_digest")) return `${id} already has a status digest`;
      continue;
    }
    if (d.action === "reply" && (memberAgent || d.replyText)) {
      if (prior.some((p) => p.action === "reply" && p.replyKind !== "status_digest" &&
        (memberAgent || p.replyText) && (p.agentId ?? "") === (d.agentId ?? "")))
        return `${id} already has a reply from ${d.agentId ?? "the same member"}`;
      continue;
    }
    if (!opensThread(d, memberAgent)) continue;
    if (swarmMessages.has(id) && prior.some((decision) => opensThread(decision, memberAgent)))
      return `${id} already has a Swarm coordinator; keep its slices in one thread`;
    if (d.focus) continue;
    if (prior.some((p) => opensThread(p, memberAgent) && !p.focus && (p.agentId === undefined || d.agentId === undefined || p.agentId === d.agentId)))
      return `${id} already opens a thread for ${d.agentId ?? "this member"}; a member takes one piece of work per message`;
  }
  return null;
}







export function validateModelOutput(output: FlowRouteModelOutput, batch: FlowRouteMessage[], ctx: FlowRouteContext): FlowModelValidationResult {
  const decisions: FlowRouteDecisionWithMode[] = [];
  const rejected: FlowRejectedDecision[] = [];
  const extraLoad = new Map<string, number>();
  const seen = new Map<string, FlowRouteDecision[]>();
  const swarmMessages = new Set(ctx.memberAgent ? batch.filter((message) => flowRequestsSwarm(message.text)).map((message) => message.messageId) : []);
  for (const raw of output.decisions) {
    const result = validateOne(raw, batch, ctx, extraLoad);
    if (typeof result === "string") {
      rejected.push({ decision: raw, reason: result });
      continue;
    }
    for (const decision of result) {
      const problem = duplicateOf(decision, seen, ctx.memberAgent === true, swarmMessages);
      if (problem) {
        rejected.push({ decision: raw, reason: problem });
        continue;
      }
      decisions.push(decision);
      for (const id of decision.messageIds) seen.set(id, [...(seen.get(id) ?? []), decision]);
    }
  }
  const covered = new Set(decisions.flatMap((d) => d.messageIds));
  const uncovered = batch.map((m) => m.messageId).filter((id) => !covered.has(id));
  return { decisions: mergeSameTarget(decisions), rejected, uncovered };
}












export function ruleDecisions(messages: FlowRouteMessage[], ctx: FlowRouteContext, source: FlowRouteDecision["source"] = "fallback"): FlowRouteDecision[] {
  const out: FlowRouteDecision[] = [];
  const extraLoad = new Map<string, number>();
  const latest = ctx.threads.filter((t) => threadAllows(t, "continue")).sort(byRecency)[0];
  let lastNew: FlowRouteDecision | undefined;
  for (const message of messages) {
    const ids = [message.messageId];
    const command = parseControlCommand(message.text);
    if (command) {
      const { control } = command;
      const targets = controlTargetsFor(ctx, command, mentionsOf(message, ctx.members));
      if (targets) out.push(...targets.map((t) => controlDecision(ctx, t, control, ids, source, RULE_CONFIDENCE)));
      else {
        const count = controlTargets(ctx, control, []).length;
        out.push({
          channelId: ctx.channelId, messageIds: ids, action: "reply", replyKind: "smalltalk", confidence: RULE_CONFIDENCE, source,
          replyText: count
            ? `有 ${count} 个事项可以${CONTROL_LABEL[control]}：说“全部${CONTROL_LABEL[control]}”，或回复到具体事项上。`
            : `现在没有可以${CONTROL_LABEL[control]}的事项。`,
        });
      }
      continue;
    }
    const mentioned = mentionsOf(message, ctx.members)[0];
    if (ctx.memberAgent && !message.replyToThreadId && flowRequestsSwarm(message.text)) {
      out.push((lastNew = newThreadFor(ctx, [message], source, RULE_CONFIDENCE, { owner: mentioned, extraLoad })));
      continue;
    }
    if (assembleFlowCapabilities({ message: message.text }).intent === "reply") {
      out.push({
        channelId: ctx.channelId, messageIds: ids, action: "reply", replyKind: "smalltalk",
        confidence: RULE_CONFIDENCE, source,
        ...(mentioned ? { agentId: mentioned.agentId } : {}),
      });
      continue;
    }
    if (mentioned) {
      const active = ctx.threads.filter((t) => t.ownerAgentId === mentioned.agentId && isActiveThread(t));
      if (active.length === 1) out.push(continueDecision(ctx, active[0]!, ids, source, RULE_CONFIDENCE));
      else if (lastNew?.agentId === mentioned.agentId && looksLikeFollowUp(message.text)) lastNew.messageIds.push(message.messageId);
      else out.push((lastNew = newThreadFor(ctx, [message], source, RULE_CONFIDENCE, { owner: mentioned, extraLoad })));
      continue;
    }
    if (looksLikeFollowUp(message.text)) {
      if (lastNew) {
        lastNew.messageIds.push(message.messageId);
        continue;
      }
      if (latest) {
        out.push(continueDecision(ctx, latest, ids, source, RULE_CONFIDENCE));
        continue;
      }
    }
    out.push((lastNew = newThreadFor(ctx, [message], source, RULE_CONFIDENCE, { extraLoad })));
  }
  return mergeSameTarget(out);
}



export interface FlowFallbackResult {
  decisions: FlowRouteDecision[];
  
  held: string[];
}







export function fallbackDecisions(messages: FlowRouteMessage[], ctx: FlowRouteContext): FlowFallbackResult {
  const ids = messages.map((m) => m.messageId);
  if (ids.length === 0) return { decisions: [], held: [] };
  if (isCollaborationFlowChannelKind(ctx.channelKind)) return { decisions: [], held: ids };
  const latest = ctx.threads.filter(isActiveThread).sort(byRecency)[0];
  if (latest) return { decisions: [continueDecision(ctx, latest, ids, "fallback", 0.5)], held: [] };
  const text = messages.map((m) => m.text).join("\n");
  if (assembleFlowCapabilities({ message: text }).intent === "reply") {
    return {
      decisions: [{ channelId: ctx.channelId, messageIds: ids, action: "reply", replyKind: "smalltalk", confidence: 0.5, source: "fallback" }],
      held: [],
    };
  }
  return { decisions: [newThreadFor(ctx, messages, "fallback", 0.5)], held: [] };
}
