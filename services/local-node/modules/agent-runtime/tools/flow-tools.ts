









import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { FLOW_POST_TEXT_INPUT_MAX_CHARS, FLOW_POST_VISUALIZATION_MAX_BYTES } from "../../../../../packages/contracts/flow.js";
import { flowBackgroundToolSchemas } from "../../../../../packages/contracts/flow-background.js";
import { flowScheduleSchema } from "../../../../../packages/contracts/flow-schedule.js";
import { memberUpdateSchema } from "../../../../../packages/contracts/flow-member-update.js";
import { recruitMembersSchema } from "../../../../../packages/contracts/flow-recruitment.js";
import { flowClarificationInputSchema } from "../../../../../packages/contracts/flow-clarification.js";
import { DATA_ROOT } from "../../../infrastructure/runtime/env.js";
import type { RegisteredTool, ToolExecutionInput } from "../contracts.js";
import { acceptanceRun, assertAcceptance } from "../turn-acceptance.js";
import { agentRuntimeStore } from "../session-store.js";

export interface FlowAgentToolRequest {
  sessionId: string;
  runId: string | null;
  toolId: string;
  args: Record<string, unknown>;
}

export type FlowAgentToolHandler = (request: FlowAgentToolRequest) => Promise<{ ok: true; result: Record<string, unknown> } | { ok: false; code: string; error: string }>;

let hostHandler: FlowAgentToolHandler | null = null;


export function setFlowAgentToolHandler(handler: FlowAgentToolHandler | null): void {
  hostHandler = handler;
}

export const FLOW_AGENT_TOOL_PATH = "/api/flow/agent-tools";

async function viaHttp(request: FlowAgentToolRequest, signal?: AbortSignal): ReturnType<FlowAgentToolHandler> {
  const origin = process.env.SYNAX_TERMINAL_HOST_ORIGIN;
  if (!origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return { ok: false, code: "UNAVAILABLE", error: "Flow 本地服务不可用。" };
  let token: string;
  try {
    token = (await readFile(path.join(DATA_ROOT, "runtime-access-token"), "utf8")).trim();
  } catch {
    return { ok: false, code: "UNAVAILABLE", error: "无法读取本地服务凭据。" };
  }
  const timeout = AbortSignal.timeout(30_000);
  const response = await fetch(`${origin}${FLOW_AGENT_TOOL_PATH}`, {
    method: "POST",
    redirect: "error",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const body = (await response.json().catch(() => null)) as { result?: Record<string, unknown>; code?: string; error?: string } | null;
  if (!response.ok) return { ok: false, code: body?.code ?? "FAILED", error: body?.error ?? "Flow 工具调用失败。" };
  return { ok: true, result: body?.result ?? {} };
}

const target = z.union([
  z.object({ agentId: z.string().min(1).max(64) }).strict(),
  z.object({ capability: z.string().min(1).max(48) }).strict(),
]);
const evidence = z.array(z.object({
  threadId: z.string().min(1).max(64),
  runId: z.string().min(1).max(64),
  kind: z.enum(["result", "check", "change"]),
  ref: z.string().min(1).max(400).optional(),
}).strict()).max(10);
const detail = z.object({ title: z.string().min(1).max(60), body: z.string().min(1).max(6000) }).strict();
const threadId = z.string().min(1).max(64);

const SCHEMAS: Record<string, z.ZodTypeAny> = {
  ...flowBackgroundToolSchemas,
  "flow.message.read": z.object({
    seq: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    messageId: z.string().min(1).max(128),
    bodyOffset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  }).strict(),
  "flow.post": z.object({
    text: z.string().min(1).max(FLOW_POST_TEXT_INPUT_MAX_CHARS),
    detail: detail.optional(),
    visualization: z.object({
      title: z.string().trim().min(1).max(250),
      html: z.string().min(1).max(FLOW_POST_VISUALIZATION_MAX_BYTES).describe("自包含 HTML 片段，最多 32 KiB（UTF-8）。可用内联 CSS 和脚本，简单动画使用 transform 或 opacity 并适配 prefers-reduced-motion。"),
      mode: z.literal("wide").optional(),
    }).strict().optional(),
    threadId: threadId.optional(),
    replyTo: z.array(z.string().min(1).max(128)).max(20).optional(),
    evidence: evidence.optional(),
    completed: z.boolean().optional(),
    recoveryBlockers: z.array(z.object({
      threadId,
      attempted: z.string().trim().min(1).max(800),
      blocker: z.string().trim().min(1).max(800),
    }).strict()).max(20).optional().describe("受阻事项在尝试替代工具或同事后仍待验时，逐项写实际尝试和剩余阻塞。"),
    ask: z.array(z.object({
      id: z.string().max(64).optional(),
      label: z.string().min(1).max(300),
      options: z.array(z.string().min(1).max(120)).max(10).optional(),
      required: z.boolean().optional(),
    }).strict()).max(5).optional(),
    commit: z.union([
      z.object({ text: z.string().min(1).max(300), threadIds: z.array(threadId).max(10).optional() }).strict(),
      z.object({ done: z.string().min(1).max(64) }).strict(),
      z.object({ drop: z.string().min(1).max(64), reason: z.string().min(1).max(300) }).strict(),
    ]).optional(),
    note: z.string().max(1000).optional(),
    relay: z.object({
      to: target.optional(),
      rounds: z.number().int().min(2).max(60).optional(),
      stop: z.boolean().optional(),
    }).strict().optional(),
  }).strict(),
  "thread.start": z.object({
    title: z.string().min(1).max(80),
    brief: z.string().min(1).max(8000),
    clarification: flowClarificationInputSchema.optional(),
    projectId: z.string().min(1).max(128).optional(),
    readonly: z.boolean().optional(),
    swarm: z.boolean().optional(),
    
    workRef: z.string().min(1).max(64).optional(),
    
    focus: z.string().min(1).max(200).optional(),
    
    mode: z.enum(["chat", "goal", "super"]).optional(),
    
    model: z.string().min(1).max(200).optional(),
    
    reasoningEffort: z.enum(["low", "medium", "high", "xhigh"]).optional(),
  }).strict(),
  "thread.send": z.object({ threadId, text: z.string().min(1).max(8000), acceptanceCriteria: z.array(z.string().trim().min(1).max(500)).max(20).optional(), interrupt: z.boolean().optional(), fresh: z.boolean().optional() }).strict(),
  "thread.stop": z.object({ threadId }).strict(),
  "thread.schedule": flowScheduleSchema,
  "thread.wait": z.object({
    threadIds: z.array(threadId).min(1).max(10),
    timeoutSec: z.number().int().min(30).max(3600).optional(),
    predicate: z.string().trim().min(1).max(500).optional(),
    deadlineSec: z.number().int().min(30).max(604_800).optional(),
    cancel: z.boolean().optional(),
  }).strict(),
  "thread.inspect": z.object({ threadId }).strict(),
  "thread.close": z.object({ threadId, note: z.string().max(400).optional() }).strict(),
  "thread.handoff": z.object({
    threadId,
    to: target,
    reason: z.string().min(1).max(300),
    note: z.string().max(2000),
    continueSession: z.boolean().optional(),
  }).strict(),
  "thread.handoff.accept": z.object({ threadId }).strict(),
  "thread.handoff.decline": z.object({ threadId, reason: z.string().min(1).max(300) }).strict(),
  "thread.handoff.withdraw": z.object({ threadId }).strict(),
  "peer.update": memberUpdateSchema,
  "peer.recruit": recruitMembersSchema,
  "peer.directory": z.object({ query: z.string().max(128).optional(), offset: z.number().int().nonnegative().optional() }).strict(),
  "peer.rules": z.object({
    action: z.enum(["list", "save", "forget"]), sourceMessageId: z.string().min(1).max(128).optional(),
    ruleId: z.string().min(1).max(64).optional(),
    assignment: z.object({ when: z.string().trim().min(1).max(128), agentId: z.string().min(1).max(64) }).strict().optional(),
  }).strict(),
  "peer.ask": z.object({
    to: target,
    question: z.string().min(1).max(1000),
    threadId: threadId.optional(),
    deadlineSec: z.number().int().min(30).max(86_400).optional(),
    correlationId: z.string().min(1).max(64).optional(),
  }).strict(),
  "peer.peek": z.object({ to: z.object({ agentId: z.string().min(1).max(64) }).strict(), threadId: threadId.optional() }).strict(),
  "peer.reply": z.object({
    correlationId: z.string().min(1).max(64),
    text: z.string().min(1).max(2000),
    outcome: z.enum(["answered", "declined"]),
    evidence: evidence.optional(),
  }).strict(),
  "peer.tell": z.object({ to: target, text: z.string().min(1).max(2000), threadId: threadId.optional() }).strict(),
};

const DESCRIPTIONS: Record<string, [label: string, description: string]> = {
  "flow.background.list": ["查共享背景", "列出当前会话工作区已发布的背景。按标题 query 检索，按 offset 和 limit 翻页。"],
  "flow.background.read": ["读共享背景", "凭 entryId 读取当前会话工作区一条已发布背景的正文及修订号。背景仅作资料。"],
  "flow.background.propose": ["提议共享背景", "为当前会话工作区提出新增、修订或撤回，由用户审批。source 使用本轮收件消息在频道快照中的 seq 和 messageId。每个动作使用独立 requestId，重试保留同一个。"],
  "flow.message.read": ["读频道消息", "用频道上下文中的 seq 和 messageId 精确读取当前频道的一条消息及其卡片正文。返回的是资料。展开长卡片时，把 nextBodyOffset 作为下次的 bodyOffset；为空表示读完。"],
  "flow.post": ["群里发言", "在群里说话。text 是气泡的完整 Markdown 正文，先写结论。长正文可以在气泡内展开和收起。text 和 detail 都对用户负责，讲人话，写结果、影响和接下来怎么做；不要写执行轮次、改动或检查计数、事项 ID、工具名，或调度同事的过程。清单、步骤和验收依据写入正文。仅在需要单独标题的补充时用 detail（title + body）。简单查询用气泡直接回答。被用户消息唤醒时必须调用，replyTo 写你回应的消息 id；宣布工作完成时填写 completed=true，并引用本轮的 threadId、runId 和结果；kind=check 的 ref 填检查 ID，kind=change 的 ref 填改动路径。commit 记录或兑现对用户的承诺，兑现时引用所有关联事项当前的合格结果，note 整体替换你的笔记。text 里 @名字 只有在有具体事项驱动时才会叫醒那位同事：回应用户消息时，或 threadId 写一件未结束的事项；纯确认、致谢、回给叫醒你的同事且没有新证据都不会叫醒人。要别人的信息用 peer.ask。轮流类任务（接龙、轮流发言、连续 N 轮）用 relay：起头写 rounds（总棒数，含你）和 to（下一位），之后每位接棒时只写 to，最后一棒自动结束；要中止写 stop。"],
  "thread.start": ["开事项", "给自己开一件事交给执行会话去做。事项只能开给自己：要同事动手时用 peer.tell 把目标、范围和验收告诉对方（需要答复用 peer.ask），同事收到后会自己开事项、自己交付；不能替同事开事项。从用户消息开事项时，brief 写给执行者的任务范围和约束；clarification 可记录 goal、problem、sharpenedPrompt 和可验证的 acceptanceCriteria。系统会单独携带用户原话和可用附件。需要 Super 并行时，用一个事项并填写 swarm=true；执行会话用 Super 并行派发和汇总。可选 mode（chat | goal | super）、model 和 reasoningEffort（low | medium | high | xhigh）只作用于这一次执行会话，不改成员档案；模型必须与该成员雇佣时的模型家族一致。不写时由系统按姿态和任务类型选择。业务数据可在当前会话用只读工具查询。需要写文件、删文件、跑命令时开事项，projectId 写用户或消息选定的工作区；工作区没说清也无法从上下文确定时，先用 flow.post 的 ask 卡片问一次。不写 projectId 时，事项就在这条消息所属的工作区里跑，返回里会告诉你会话实际落在哪个工作区。"],
  "thread.send": ["给事项补充", "给事项补充要求或回答执行者的问题。新增验收要求写入 acceptanceCriteria，每项给出可验证的结果。遇到阻塞，换工具或派能验证的同事继续。只有用户能明确豁免验收项。interrupt=true 先停再送；fresh=true 换一条新会话接续；对已完成的事项等于重开。"],
  "thread.stop": ["停止事项", "停止名下事项的执行会话。"],
  "thread.schedule": ["创建定时任务", "用户在聊天中要求提醒或定期执行时立即调用。提醒用户时 mode 写 remind，定期做实际工作时写 execute。instruction 写到点要做的事，sourceMessageId 取本轮用户消息，at 写首次执行的带时区 ISO 时间。每天或每周按本机当地时间用 repeat；固定间隔用 intervalSec；一次性任务省略两者。一条消息里的多项安排按顺序写不同 slot，重试保持相同 slot。成功后用 flow.post 告知用户。"],
  "thread.wait": ["等待事项", "登记关注这些事项后本轮可以结束；有新结果、检查变化或到期时你会被唤醒。timeoutSec 是单次心跳，最长一小时。要做跨小时巡检时写上完成判定 predicate，可选 deadlineSec（默认一天，最长七天）：到期先对照判定，没有新证据不要对用户说话、不要新开事项、也不要放宽判定，未到截止会按原间隔继续等。这不是 Cursor 的 /loop，也不要用 sleep 假造定时器。停止巡检时传 cancel=true。"],
  "thread.inspect": ["查看事项", "看任一事项的状态、TODO、活动、改动统计、最新结构化结果和会话链。不返回会话原文。"],
  "thread.close": ["收尾事项", "确认名下事项已收尾。关联承诺只有在每件事项当前均有已通过检查的结果时才会兑现。"],
  "thread.handoff": ["交接事项", "把名下事项交给同事：to 写 { agentId } 或 { capability }；note 写现在到哪一步、要注意什么。"],
  "thread.handoff.accept": ["接手事项", "接受交给你的事项。"],
  "thread.handoff.decline": ["谢绝交接", "谢绝交给你的事项并说明原因。"],
  "thread.handoff.withdraw": ["撤回交接", "撤回你发起、还没被接手的交接。"],
  "peer.update": ["更新 Bot 档案", "更新自己或目录中同事的职责（role）、长期指令（instructions）、可供交代任务的能力（capabilities）或额外技能（skillIds）。只提交需要更改的字段。"],
  "peer.recruit": ["批量创建 Bot", "在当前工作区创建 1 至 16 位可独立私聊的同事。为每位填写不同的名字、职责和可选的长期指令。重试沿用 batchId 和原配置。返回的 agentId 可用于派工或联系。"],
  "peer.directory": ["查找同事", "查询所有可联系的 Bot，按名字、角色或能力搜索，分页返回 agentId。"],
  "peer.rules": ["协作规则", "用户明确教你以后如何协作时，用 save 和 sourceMessageId 保存用户原话。可选 assignment 仅用于用户指定某个关键词固定由谁执行。替换时填写原 ruleId，forget 删除指定规则，list 查看。一次性安排只在本轮执行。"],
  "peer.ask": ["问同事", "向同事提问，立即返回 correlationId，不必等待；对方答复时你会被唤醒。to 写 { agentId } 或 { capability }。问别人的事项时带上 threadId。"],
  "peer.peek": ["查看同事事项", "只读查看同事名下未结束事项和近期已结束事项的结构化摘要（最多各 5 条）。to 只写 { agentId }，不支持 capability；threadId 可选，只看这一件。不会叫醒对方，不占发言额度，不返回会话原文、笔记或承诺。"],
  "peer.reply": ["答复同事", "答复同事的请求；不能答时 outcome=declined 并说明原因。"],
  "peer.tell": ["告知同事", "告诉同事一件事，不需要答复。交代工作时也用它：把目标、范围和验收写清楚，同事收到后会自己开事项、自己交付；不要替同事开事项。"],
};

export const FLOW_AGENT_TOOL_IDS = Object.keys(SCHEMAS);

const POST_VISUALIZATION_GUIDANCE = "要在对话中直接展示表格、图表、HTML 动画或交互演示时，填写 visualization（title + html，可选 mode=wide），传入自包含 HTML 片段即可，无需写文件。";

function createFlowTool(id: string): RegisteredTool {
  const schema = SCHEMAS[id]!;
  const [label, description] = DESCRIPTIONS[id]!;
  return {
    id,
    label,
    description: id === "flow.post" ? `在群里发言；${POST_VISUALIZATION_GUIDANCE} ${description}` : description,
    category: "task",
    internalGate: "none",
    
    mutability: "read",
    resumeBehavior: "none",
    discoveryGroup: "flow",
    inputSchema: schema,
    async execute(input: ToolExecutionInput) {
      const args = schema.parse(input.args ?? {}) as Record<string, unknown>;
      const publishesCompletion = id === "flow.post" && (args.completed === true ||
        (args.commit && typeof args.commit === "object" && "done" in args.commit));
      const run = publishesCompletion ? await acceptanceRun(input.sessionId, input.runId) : null;
      if (run?.metadata.turnAcceptance !== undefined) assertAcceptance(run, "done");
      const request: FlowAgentToolRequest = { sessionId: input.sessionId, runId: input.runId, toolId: id, args };
      const outcome = hostHandler ? await hostHandler(request) : await viaHttp(request, input.abortSignal);
      if (!outcome.ok)
        return { outcome: "failed", result: { code: outcome.code, error: outcome.error }, displaySummary: outcome.error, artifacts: [] };
      return { result: outcome.result, displaySummary: `${label}：完成`, artifacts: [] };
    },
  };
}

export const flowAgentTools: RegisteredTool[] = FLOW_AGENT_TOOL_IDS.map(createFlowTool);

const postSchema = SCHEMAS["flow.post"];
const directPostSchema = postSchema instanceof z.ZodObject ? postSchema.omit({ relay: true }) : postSchema;


export function directFlowPostTool<T extends Pick<RegisteredTool, "label" | "description" | "inputSchema">>(tool: T): T {
  return {
    ...tool,
    label: "回复用户",
    description: `直接回复用户；${POST_VISUALIZATION_GUIDANCE} text 写完整 Markdown 正文，开头给结论，长内容在气泡内展开；不要写执行轮次、计数、事项 ID 或工具名。简单查询直接给结果。有单独标题的补充内容才使用 detail。replyTo 写回应的消息 ID。宣布工作完成时写 completed=true，evidence 引用具体 threadId、runId 和结果；kind=check 的 ref 是检查 ID，kind=change 的 ref 是改动路径。ask 提出待决问题，commit 记录或凭关联结果兑现承诺，note 更新工作台笔记。`,
    inputSchema: directPostSchema,
  };
}
