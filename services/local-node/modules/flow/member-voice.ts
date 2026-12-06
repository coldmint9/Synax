





import { FLOW_POST_VISUALIZATION_MAX_BYTES, flowResultSupportsCompletion, type FlowEvidenceRef, type FlowPostVisualization, type FlowThreadResult } from "../../../../packages/contracts/flow.js";
import { fragmentError } from "../agent-runtime/visualization-manifest.js";
import { FlowProactiveBudget } from "./collaboration-policy.js";


export const FLOW_POST_MAX_CHARS = 200;

export const FLOW_MEMBER_RESULT_VOICE_HINT = "对用户发言时改写成对方能懂的结论，不要照抄下面的计数或事项 ID。";
export const FLOW_POST_MAX_LINES = 2;
export const FLOW_DETAIL_TITLE_MAX_CHARS = 60;
export const FLOW_DETAIL_BODY_MAX_CHARS = 6000;
export const FLOW_NOTE_MAX_CHARS = 1000;
export const FLOW_PEER_QUESTION_MAX_CHARS = 1000;

export class FlowVoiceError extends Error {
  constructor(message: string, readonly code: "IDENTITY" | "REFERENCE" | "RATE" | "VALIDATION", readonly retryInMs?: number) {
    super(message);
    this.name = "FlowVoiceError";
  }
}

export interface FlowVoiceIdentity {
  
  marker: { role?: string; channelId: string; agentId?: string; epoch?: number } | null;
  
  current: { sessionId: string; epoch: number } | null;
  sessionId: string;
  runId: string | null;
}


export function checkVoiceIdentity(input: FlowVoiceIdentity): { channelId: string; agentId: string; runId: string } {
  const { marker, current } = input;
  if (!marker || marker.role !== "member" || !marker.agentId) throw new FlowVoiceError("只有成员会话可以在群里发言。", "IDENTITY");
  if (!current || current.sessionId !== input.sessionId || current.epoch !== marker.epoch)
    throw new FlowVoiceError("这条成员会话已被替换，不能再发言。", "IDENTITY");
  if (!input.runId) throw new FlowVoiceError("没有进行中的成员轮。", "IDENTITY");
  return { channelId: marker.channelId, agentId: marker.agentId, runId: input.runId };
}


export function checkVoiceReferences(input: {
  replyTo: readonly string[];
  handedMessageIds: ReadonlySet<string>;
  evidence: readonly FlowEvidenceRef[];
  lookupResult: (threadId: string, runId: string) => FlowThreadResult | undefined;
}): void {
  for (const id of input.replyTo)
    if (!input.handedMessageIds.has(id)) throw new FlowVoiceError(`replyTo 里的消息 ${id} 没有交给你。`, "REFERENCE");
  for (const ref of input.evidence) {
    const result = ref.runId ? input.lookupResult(ref.threadId, ref.runId) : undefined;
    if (!result) throw new FlowVoiceError(`证据需要引用本对话事项 ${ref.threadId} 中已保存的 runId。`, "REFERENCE");
    if (ref.kind === "check" && !result.checks.some((check) => check.id === ref.ref))
      throw new FlowVoiceError(`证据引用的检查 ${ref.ref ?? "（缺少 ref）"} 不在这次结果里。`, "REFERENCE");
    if (ref.kind === "change" && !result.changes.some((change) => change.path === ref.ref))
      throw new FlowVoiceError(`证据引用的改动 ${ref.ref ?? "（缺少 ref）"} 不在这次结果里。`, "REFERENCE");
  }
}

const COMPLETION_CLAIM = /我(?:们)?(?:已经|已)?(?:完成了|修复了|交付了)|(?:已(?:经)?|全部|均)(?:完成|修复|交付|通过)|(?:修好|改好|做好|做完|收工|交付)了|\b(?:I|we)\s+(?:have\s+)?(?:completed|fixed|delivered|finished)\b|\b(?:all|the)\s+(?:required\s+)?(?:checks|tests)\s+(?:have\s+)?passed\b/i;

export function hasCompletionClaim(text: string): boolean {
  const statement = /待验|尚待验收|仍需验收|还需验证/u.test(text)
    ? text.replace(/(?:代码实现|代码|构建|类型检查|单元测试|单测)(?:部分)?(?:已经|已)?(?:完成|通过)(?:了)?/gu, "")
    : text;
  return COMPLETION_CLAIM.test(statement.trim());
}

export function checkCompletionEvidence(
  refs: readonly FlowEvidenceRef[],
  lookupResult: (threadId: string, runId: string) => FlowThreadResult | undefined,
): void {
  if (!refs.some((ref) => ref.kind !== "change") || !refs.every((ref) => {
    const result = ref.runId ? lookupResult(ref.threadId, ref.runId) : undefined;
    return result && flowResultSupportsCompletion(result) && (ref.kind !== "check" || result.checks.some((check) => check.id === ref.ref && check.status === "passed"));
  })) throw new FlowVoiceError("只有结果与必需检查均已完成，才能宣布完成。请引用对应事项本轮的结果或通过的检查。", "REFERENCE");
}

const LIST_LINE = /^\s*(?:[-*+•]\s|\d+(?:[.)]\s|、)|[（(]\d+[)）])/;




export function checkPostShape(text: string): void {
  const hint = "结算摘要只写一两句结论，正文可用 flow.post 发出。";
  if (text.length > FLOW_POST_MAX_CHARS) throw new FlowVoiceError(`气泡最多 ${FLOW_POST_MAX_CHARS} 字。${hint}`, "VALIDATION");
  const lines = text.split("\n").filter((line) => line.trim());
  if (lines.length > FLOW_POST_MAX_LINES) throw new FlowVoiceError(`气泡最多 ${FLOW_POST_MAX_LINES} 行。${hint}`, "VALIDATION");
  if (text.includes("```") || lines.some((line) => LIST_LINE.test(line)))
    throw new FlowVoiceError(`气泡里不放列表或代码块。${hint}`, "VALIDATION");
}


export function checkPostDetail(value: unknown): { title: string; body: string } | undefined {
  if (value === undefined || value === null) return undefined;
  const v = value as { title?: unknown; body?: unknown };
  const title = typeof v.title === "string" ? v.title.trim() : "";
  const body = typeof v.body === "string" ? v.body.trim() : "";
  if (!title || !body) throw new FlowVoiceError("detail 需要 title 和 body。", "VALIDATION");
  if (title.length > FLOW_DETAIL_TITLE_MAX_CHARS) throw new FlowVoiceError(`detail.title 最多 ${FLOW_DETAIL_TITLE_MAX_CHARS} 字。`, "VALIDATION");
  if (body.length > FLOW_DETAIL_BODY_MAX_CHARS) throw new FlowVoiceError(`detail.body 最多 ${FLOW_DETAIL_BODY_MAX_CHARS} 字。`, "VALIDATION");
  return { title, body };
}


export function checkPostVisualization(value: unknown): FlowPostVisualization | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new FlowVoiceError("visualization 需要 title 和 html。", "VALIDATION");
  const { title, html, mode } = value as Record<string, unknown>;
  if (typeof title !== "string" || !title.trim() || title.trim().length > 250 || typeof html !== "string")
    throw new FlowVoiceError("visualization 需要 title（最多 250 字）和 html。", "VALIDATION");
  if (mode !== undefined && mode !== "wide")
    throw new FlowVoiceError("visualization.mode 仅支持 wide。", "VALIDATION");
  if (Buffer.byteLength(html) > FLOW_POST_VISUALIZATION_MAX_BYTES)
    throw new FlowVoiceError("预览内容过大，请将 HTML 片段简化到 32 KiB 以内。", "VALIDATION");
  const error = fragmentError(html);
  if (error) throw new FlowVoiceError(error, "VALIDATION");
  return { title: title.trim(), html: html.trim(), ...(mode === "wide" ? { mode } : {}) };
}


export class FlowMemberVoiceBudget {
  private readonly budget: FlowProactiveBudget;
  constructor(now?: () => number) {
    this.budget = new FlowProactiveBudget(now ? { now } : {});
  }
  take(channelId: string, agentId: string, perMinute: number): void {
    const key = `${channelId}:${agentId}`;
    if (!this.budget.take(key, perMinute)) {
      const retry = this.budget.retryInMs(key);
      throw new FlowVoiceError(`发言太频繁，${Math.ceil(retry / 1000)} 秒后再试。`, "RATE", retry);
    }
  }
}







export function ngramContainment(message: string, source: string, n = 8): number {
  const norm = (s: string) => s.replace(/\s+/g, "");
  const a = [...norm(message)];
  const b = norm(source);
  if (a.length < n || b.length < n) return 0;
  const grams = new Set<string>();
  for (let i = 0; i + n <= a.length; i += 1) grams.add(a.slice(i, i + n).join(""));
  let hit = 0;
  for (const gram of grams) if (b.includes(gram)) hit += 1;
  return grams.size ? hit / grams.size : 0;
}
