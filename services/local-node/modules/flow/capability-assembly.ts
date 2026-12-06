





export const FLOW_STANCES = ["reply", "owner", "reviewer", "coordinator"] as const;
export type FlowStance = (typeof FLOW_STANCES)[number];

export const FLOW_INTENT_KINDS = [
  "reply",
  "single-unit",
  "independent-proof",
  "sustained-predicate",
  "multi-unit",
] as const;
export type FlowIntentKind = (typeof FLOW_INTENT_KINDS)[number];

export type FlowGoalMode = "none" | "start" | "reuse";

export interface FlowAssemblySignals {
  message?: string;
  
  conversational?: boolean;
  
  asksReview?: boolean;
  
  codeReady?: boolean;
  
  multiUnit?: boolean;
  
  sustainedPredicate?: boolean;
  
  needsCrossRoundAcceptance?: boolean;
  
  needsDiverseVerification?: boolean;
  
  waitingForEvent?: boolean;
  
  followUp?: boolean;
}

export interface FlowCapabilityAssembly {
  intent: FlowIntentKind;
  stance: FlowStance;
  investigation?: true;
  goal: FlowGoalMode;
  




  enableLoop: boolean;
  enableSwarm: boolean;
  
  swarm?: true;
  reasons: string[];
}

const FOLLOW_UP_RE =
  /前面|刚才|刚刚|上面|上个|上一个|继续|接着|那个|再(?:补|改|修|加)?|还有|顺便|补充|追问/;
const REVIEW_RE =
  /(?:请|帮我|麻烦)?(?:审查|评审|验收|独立验证|独立审查)|code review|\breview\b|帮我看看这次(?:改动|diff|PR)/i;
const SUSTAINED_RE =
  /做到测绿|测绿为止|直到(?:测绿|通过|复现消失)|复现消失|一直做到|不要停(?:下来)?直到|同一判定/;
const MULTI_UNIT_RE =
  /多个(?:独立)?(?:单元|PR|改动面)|互不依赖|分别(?:负责|改|做)|分头|跨天|常驻(?:计划|项目)|好几(?:个|件)互不/;
const PROGRESS_RE =
  /(?:进度|怎么样了|做到哪了|现在如何|有没有好|还在做吗|看板|有多少(?:需求|事项)|在吗|你好|谢谢|收到)/;
const WORK_RE =
  /(?:修复|实现|重构|改一下|改一个|改个|修一下|补测试|加(?:一个|个)|提交|落地|排查|复现|改代码|写(?:一个|个|一下)|做(?:一个|个|一下)|\b(?:fix|implement|refactor|investigate|debug|reproduce)\b)/i;

function isInvestigation(text: string): boolean {
  return !/修复|修一下|缺陷|重构|\b(?:fix|bug|debug|refactor(?:ing)?)\b/i.test(text)
    && /调查|调研|排查|分析原因|\binvestigat(?:e|ion)\b/i.test(text);
}

export function flowRequestsSwarm(text: string): boolean {
  const request = text.replace(/^(?:[\s，,、：:]|@[^\s@，,。.!！?？:：]+)+/u, "");
  return /^(?:(?:请|帮我|麻烦)\s*)?(?:(?:用|使用|启动)\s*Super\s*并行|(?:并行|同时)(?:派发|执行|处理|验证|调查))|^(?:please\s+)?(?:use\s+super\s+to\s+)?(?:run|work)\s+in\s+parallel\b/i.test(request);
}


export function flowRequestsExecution(text: string): boolean {
  return flowRequestsSwarm(text) || WORK_RE.test(text) || REVIEW_RE.test(text) || SUSTAINED_RE.test(text) || MULTI_UNIT_RE.test(text);
}

export function inferFlowAssemblySignals(
  message: string,
  extras: Omit<FlowAssemblySignals, "message"> = {},
): FlowAssemblySignals {
  const text = message.trim();
  const asksReview = extras.asksReview ?? REVIEW_RE.test(text);
  const sustainedPredicate = extras.sustainedPredicate ?? SUSTAINED_RE.test(text);
  const multiUnit = extras.multiUnit ?? (flowRequestsSwarm(text) || MULTI_UNIT_RE.test(text));
  const followUp = extras.followUp ?? FOLLOW_UP_RE.test(text);
  const looksLikeWork = WORK_RE.test(text);
  
  
  
  const conversational =
    extras.conversational ??
    (!asksReview &&
      !sustainedPredicate &&
      !multiUnit &&
      !looksLikeWork &&
      !followUp &&
      (PROGRESS_RE.test(text) || /^(?:好的?|嗯|哦|行|ok|明白了|知道了|没问题)$/i.test(text)));
  return {
    message: text,
    conversational,
    asksReview,
    codeReady: extras.codeReady,
    multiUnit,
    sustainedPredicate,
    needsCrossRoundAcceptance: extras.needsCrossRoundAcceptance,
    needsDiverseVerification: extras.needsDiverseVerification,
    waitingForEvent: extras.waitingForEvent,
    followUp,
  };
}


export function flowAssemblyFromText(
  text: string,
  extras: Omit<FlowAssemblySignals, "message"> = {},
): FlowCapabilityAssembly {
  return assembleFlowCapabilities(inferFlowAssemblySignals(text, extras));
}





export function assembleFlowCapabilities(input: FlowAssemblySignals): FlowCapabilityAssembly {
  const signals = input.message ? inferFlowAssemblySignals(input.message, input) : { ...input };
  if (isReply(signals)) {
    return {
      intent: "reply",
      stance: "reply",
      goal: "none",
      enableLoop: false,
      enableSwarm: false,
      reasons: ["闲聊、进度或一句话能交付，直接回答"],
    };
  }
  if (isSingleUnit(signals)) {
    return {
      intent: "single-unit",
      stance: "owner",
      ...(isInvestigation(signals.message ?? "") ? { investigation: true } : {}),
      goal: signals.needsCrossRoundAcceptance ? "start" : "none",
      enableLoop: false,
      enableSwarm: false,
      reasons: ["一个人在本事项里做完的单一改动，由一个负责人自己给出证据"],
    };
  }
  if (signals.asksReview || signals.codeReady) {
    return {
      intent: "independent-proof",
      stance: "reviewer",
      goal: "reuse",
      enableLoop: Boolean(signals.waitingForEvent),
      enableSwarm: Boolean(signals.needsDiverseVerification),
      reasons: ["需要独立证明：原负责人保持写入权，另请未写过这份代码的人审查"],
    };
  }
  if (signals.sustainedPredicate) {
    return {
      intent: "sustained-predicate",
      stance: "owner",
      goal: "start",
      enableLoop: true,
      enableSwarm: false,
      reasons: ["同一判定要一直做到满足；先写判定，优先事件唤醒"],
    };
  }
  if (signals.multiUnit) {
    return {
      intent: "multi-unit",
      stance: "coordinator",
      goal: "start",
      enableLoop: true,
      enableSwarm: true,
      reasons: ["多个可独立验收的单元或常驻计划：协调者不写代码，每单元一名负责人"],
    };
  }
  return {
    intent: "single-unit",
    stance: "owner",
    goal: signals.needsCrossRoundAcceptance ? "start" : "none",
    enableLoop: false,
    enableSwarm: false,
    reasons: ["默认按单会话小单元处理，不升级为协调者"],
  };
}

function isReply(signals: FlowAssemblySignals): boolean {
  return Boolean(
    signals.conversational &&
      !signals.asksReview &&
      !signals.codeReady &&
      !signals.multiUnit &&
      !signals.sustainedPredicate,
  );
}

function isSingleUnit(signals: FlowAssemblySignals): boolean {
  return !signals.asksReview && !signals.codeReady && !signals.multiUnit && !signals.sustainedPredicate && !signals.conversational;
}

export function parseFlowCapabilityAssembly(value: unknown): FlowCapabilityAssembly | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (!FLOW_INTENT_KINDS.includes(record.intent as FlowIntentKind)) return undefined;
  if (!FLOW_STANCES.includes(record.stance as FlowStance)) return undefined;
  const goal = record.goal === "start" || record.goal === "reuse" || record.goal === "none" ? record.goal : undefined;
  if (!goal) return undefined;
  const investigation = record.investigation === true || record.playbookHint === "investigation" || record.playbookHint === "session-pickup";
  return {
    intent: record.intent as FlowIntentKind,
    stance: record.stance as FlowStance,
    ...(investigation ? { investigation: true } : {}),
    goal,
    enableLoop: record.enableLoop === true,
    enableSwarm: record.enableSwarm === true,
    ...(record.swarm === true ? { swarm: true } : {}),
    reasons: Array.isArray(record.reasons)
      ? record.reasons.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).slice(0, 8)
      : [],
  };
}
