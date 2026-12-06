




import type { FlowCapabilityAssembly } from "./capability-assembly.js";
import { assembleFlowCapabilities, flowAssemblyFromText } from "./capability-assembly.js";

export const WORKER_REASONING_EFFORTS = ["xhigh", "high", "medium", "low"] as const;
export type WorkerReasoningEffort = (typeof WORKER_REASONING_EFFORTS)[number];


export const DEFAULT_WORKER_REASONING_EFFORT: WorkerReasoningEffort = "high";

export const FLOW_SWARM_PIN_CONFLICT = "这个 Bot 固定使用目标模式。请为 Swarm 选择支持 Super 模式的负责人。";

export const FLOW_WORKFLOW_MODES = ["chat", "goal", "super"] as const;
export type FlowWorkflowMode = (typeof FLOW_WORKFLOW_MODES)[number];

export type FlowUnitKind = "implementation" | "hardest" | "judgment" | "routine" | "reviewer";
export type FlowUnitSessionRole = "member" | "executor";

export interface FlowUnitModelOption {
  
  ref: string;
  providerId?: string;
  modelId: string;
}

export interface FlowUnitSessionPolicyInput {
  
  pinnedMode?: string;
  
  routeMode?: unknown;
  assembly?: FlowCapabilityAssembly;
  
  sessionRole?: FlowUnitSessionRole;
  ownerModel?: string;
  ownerEffort?: string;
  requestedMode?: unknown;
  requestedModel?: string;
  requestedEffort?: string;
  availableModels?: readonly FlowUnitModelOption[];
  unitKind?: FlowUnitKind;
}

export interface FlowUnitSessionPolicy {
  mode: FlowWorkflowMode;
  model?: string;
  reasoningEffort?: WorkerReasoningEffort;
  family?: string;
  explanations: string[];
  
  error?: string;
}

const LADDER: readonly WorkerReasoningEffort[] = WORKER_REASONING_EFFORTS;

export function parseWorkflowMode(value: unknown): FlowWorkflowMode | undefined {
  if (typeof value !== "string") return undefined;
  const word = value.trim().toLowerCase();
  return (FLOW_WORKFLOW_MODES as readonly string[]).includes(word) ? (word as FlowWorkflowMode) : undefined;
}

export function parseWorkerReasoningEffort(value: unknown): WorkerReasoningEffort | undefined {
  if (typeof value !== "string") return undefined;
  const word = value.trim().toLowerCase();
  return (LADDER as readonly string[]).includes(word) ? (word as WorkerReasoningEffort) : undefined;
}





export function startingWorkerEffort(value: unknown): { effort: WorkerReasoningEffort; note?: string } {
  if (typeof value === "string") {
    const word = value.trim().toLowerCase();
    if (word === "max") return { effort: "xhigh", note: "雇佣强度 max 已收成 xhigh，工人路径不超过 xhigh。" };
    const parsed = parseWorkerReasoningEffort(word);
    if (parsed) return { effort: parsed };
    if (word === "none") return { effort: DEFAULT_WORKER_REASONING_EFFORT, note: `雇佣强度 none 不是工人档，按 ${DEFAULT_WORKER_REASONING_EFFORT} 起算。` };
    if (word) return { effort: DEFAULT_WORKER_REASONING_EFFORT, note: `无法识别的雇佣强度「${value}」，按 ${DEFAULT_WORKER_REASONING_EFFORT} 起算。` };
  }
  return { effort: DEFAULT_WORKER_REASONING_EFFORT, note: `未设置雇佣推理强度，按 ${DEFAULT_WORKER_REASONING_EFFORT} 起算。` };
}

export function adjustWorkerEffort(start: WorkerReasoningEffort, kind: FlowUnitKind): WorkerReasoningEffort {
  const index = LADDER.indexOf(start);
  const at = index < 0 ? LADDER.indexOf(DEFAULT_WORKER_REASONING_EFFORT) : index;
  if (kind === "hardest") return LADDER[Math.max(0, at - 1)]!;
  if (kind === "judgment") return LADDER[Math.min(LADDER.length - 1, at + 1)]!;
  if (kind === "routine") return LADDER[Math.min(LADDER.length - 1, at + 2)]!;
  if (kind === "reviewer") {
    const workerFloor = LADDER.indexOf("high");
    return LADDER[Math.max(at, workerFloor)]!;
  }
  return LADDER[at]!;
}

export function flowUnitKindOf(assembly: FlowCapabilityAssembly | undefined, explicit?: FlowUnitKind): FlowUnitKind {
  if (explicit) return explicit;
  if (!assembly) return "implementation";
  if (assembly.stance === "reviewer" || assembly.intent === "independent-proof") return "reviewer";
  if (assembly.intent === "sustained-predicate") return "hardest";
  if (assembly.investigation) return "judgment";
  return "implementation";
}





export function modelFamilyOf(refOrId: string): string {
  const raw = refOrId.trim().toLowerCase();
  if (!raw) return "unknown";
  const slash = raw.indexOf("/");
  const provider = slash >= 0 ? raw.slice(0, slash) : "";
  const modelId = slash >= 0 ? raw.slice(slash + 1) : raw;
  const hay = `${provider} ${modelId}`;
  if (/fable/.test(hay)) return "fable";
  if (/claude|anthropic|opus|sonnet|haiku/.test(hay)) return "claude";
  if (/gemini/.test(hay)) return "gemini";
  if (/(?:gpt|openai|chatgpt|(?:^|[^a-z])o[1-9](?:[^a-z]|$))/.test(hay)) return "openai";
  if (/deepseek/.test(hay)) return "deepseek";
  if (/grok|(?:^|[^a-z])xai(?:[^a-z]|$)/.test(hay)) return "grok";
  if (/qwen|dashscope/.test(hay)) return "qwen";
  if (/glm|zhipu|chatglm|bigmodel/.test(hay)) return "zhipu";
  if (/mistral|mixtral/.test(hay)) return "mistral";
  if (/llama|meta-llama/.test(hay)) return "llama";
  return provider || modelId.split(/[-_]/)[0] || "unknown";
}

export function findAvailableModel(
  wanted: string,
  available: readonly FlowUnitModelOption[],
): FlowUnitModelOption | undefined {
  const needle = wanted.trim().toLowerCase();
  if (!needle) return undefined;
  const matches = available.filter((option) => modelOptionMatches(option, needle));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    return matches.find((option) => option.ref.toLowerCase() === needle) ?? matches[0];
  }
  return undefined;
}

function modelOptionMatches(option: FlowUnitModelOption, needle: string): boolean {
  if (option.ref.toLowerCase() === needle) return true;
  if (option.modelId.toLowerCase() === needle) return true;
  const slash = needle.indexOf("/");
  if (slash < 0) return false;
  const provider = needle.slice(0, slash);
  const modelId = needle.slice(slash + 1);
  return option.modelId.toLowerCase() === modelId
    && (option.providerId?.toLowerCase() === provider || option.ref.toLowerCase().startsWith(`${provider}/`));
}

function sameFamilyOption(
  family: string,
  available: readonly FlowUnitModelOption[],
  preferredModelId?: string,
): FlowUnitModelOption | undefined {
  const pool = available.filter((option) => modelFamilyOf(option.ref || option.modelId) === family);
  if (!pool.length) return undefined;
  if (preferredModelId) {
    const sameId = pool.find((option) => option.modelId.toLowerCase() === preferredModelId.toLowerCase());
    if (sameId) return sameId;
  }
  return pool[0];
}

export function resolveFlowUnitMode(input: Pick<
  FlowUnitSessionPolicyInput,
  "pinnedMode" | "routeMode" | "assembly" | "sessionRole" | "requestedMode"
>): FlowWorkflowMode {
  const pinned = parseWorkflowMode(input.pinnedMode);
  if (pinned === "goal" || pinned === "super") return pinned;
  if (input.sessionRole === "member") return "chat";
  const assembly = input.assembly;
  if (assembly?.swarm) return "super";
  if (assembly) {
    if (
      assembly.stance === "reply"
      || assembly.intent === "reply"
      || assembly.stance === "reviewer"
      || assembly.intent === "independent-proof"
      || assembly.stance === "coordinator"
    ) {
      return "chat";
    }
    if (assembly.goal === "start") return "goal";
  }
  return parseWorkflowMode(input.requestedMode) ?? parseWorkflowMode(input.routeMode) ?? "chat";
}






export function flowAssemblyForExecutor(assembly: FlowCapabilityAssembly, swarm = false): FlowCapabilityAssembly {
  if (assembly.swarm) return assembly;
  if (swarm) return {
    ...assembly,
    stance: "coordinator",
    goal: "none",
    enableLoop: false,
    enableSwarm: true,
    swarm: true,
    reasons: ["同一事项中的多个并行工作单元共用一个 Super 工作流，由本会话汇总并验收。"],
  };
  if (assembly.stance !== "coordinator" && assembly.intent !== "multi-unit") return assembly;
  return {
    ...assembly,
    intent: "single-unit",
    stance: "owner",
    goal: "start",
    enableLoop: true,
    enableSwarm: false,
    reasons: ["这是程序里的一个可交付单元：由一名负责人做完，协调者姿态不带到执行会话。"],
  };
}

export interface FlowTurnEntry {
  kind?: string;
  text?: string;
  settledUpdate?: string;
  recoverWork?: boolean;
  focus?: string;
  replyOnly?: boolean;
  respondOnly?: boolean;
}


export function flowAssemblyFromTurn(entries: readonly FlowTurnEntry[]): FlowCapabilityAssembly {
  const messages = entries.filter((entry) => entry.kind === "user_message" || entry.kind === "mention");
  const actionable = messages.filter((entry) => !entry.replyOnly && !entry.respondOnly);
  const text = actionable.map((entry) => (entry.focus || entry.text || "").trim()).filter(Boolean).join("\n");
  if (text) {
    const allScoped = actionable.every((entry) => entry.focus);
    return flowAssemblyFromText(text, allScoped ? { multiUnit: new Set(actionable.map((entry) => entry.focus?.trim())).size > 1 } : {});
  }
  if (entries.some(entry => entry.recoverWork)) return {
    intent: "sustained-predicate", stance: "coordinator", goal: "reuse",
    enableLoop: false, enableSwarm: false,
    reasons: ["原事项尚有阻塞，负责人继续调度工具和同事直到验收或出现需要用户决定的阻塞。"],
  };
  if (messages.length) return assembleFlowCapabilities({ conversational: true });
  const settledText = entries.filter((entry) => entry.kind === "thread_settled")
    .map((entry) => entry.settledUpdate ?? entry.text ?? "").join("\n");
  return /(?:请(?:审查|评审|验收)|独立验证)/.test(settledText)
    ? assembleFlowCapabilities({ asksReview: true })
    : assembleFlowCapabilities({ conversational: true });
}

export function resolveFlowUnitSessionPolicy(input: FlowUnitSessionPolicyInput): FlowUnitSessionPolicy {
  const explanations: string[] = [];
  const sessionRole = input.sessionRole ?? "executor";
  const rawAssembly = input.assembly;
  const assembly = sessionRole === "executor" && rawAssembly
    ? flowAssemblyForExecutor(rawAssembly)
    : rawAssembly;
  const mode = resolveFlowUnitMode({ ...input, assembly, sessionRole });
  if (sessionRole === "executor" && assembly?.swarm && mode !== "super")
    return { mode, explanations, error: FLOW_SWARM_PIN_CONFLICT };
  if ((parseWorkflowMode(input.pinnedMode) === "goal" || parseWorkflowMode(input.pinnedMode) === "super")
    && parseWorkflowMode(input.requestedMode)
    && parseWorkflowMode(input.requestedMode) !== mode) {
    explanations.push(`成员已钉死「${mode}」模式，请求的「${String(input.requestedMode)}」不会生效。`);
  } else if (assembly?.goal === "start" && mode === "goal") {
    explanations.push("本单元需要跨轮验收，执行会话进入目标模式。");
  } else if (mode === "chat" && sessionRole === "executor" && (rawAssembly?.stance === "coordinator" || rawAssembly?.stance === "reviewer" || rawAssembly?.stance === "reply")) {
    explanations.push("协调者本人、纯审查或一句话回复保持普通对话，不进入目标模式。");
  }

  if (sessionRole === "member") {
    return { mode, explanations };
  }

  const kind = flowUnitKindOf(assembly, input.unitKind);
  const started = startingWorkerEffort(input.ownerEffort);
  if (started.note) explanations.push(started.note);
  let effort = adjustWorkerEffort(started.effort, kind);
  if (kind === "reviewer") explanations.push("审查使用工人档推理强度，不上调到 xhigh。");
  else if (kind === "hardest") explanations.push("最难或最细的工作上调一档推理强度，上限 xhigh。");
  else if (kind === "judgment") explanations.push("判断类工作下调一档推理强度。");
  else if (kind === "routine") explanations.push("例行工作下调两档推理强度。");

  if (input.requestedEffort?.trim()) {
    const requested = parseWorkerReasoningEffort(input.requestedEffort);
    if (!requested) {
      return {
        mode,
        reasoningEffort: effort,
        explanations,
        error: `推理强度只能是 ${LADDER.join("、")}，不能使用「${input.requestedEffort}」。`,
      };
    }
    effort = requested;
    explanations.push(`采用请求的推理强度 ${effort}。`);
  }

  const available = input.availableModels ?? [];
  const ownerModel = input.ownerModel?.trim();
  const requestedModel = input.requestedModel?.trim();
  const familyAnchor = ownerModel ? modelFamilyOf(ownerModel) : undefined;

  const pickFromCatalog = (wanted: string): FlowUnitModelOption | undefined => {
    if (!available.length) return { ref: wanted, modelId: wanted.includes("/") ? wanted.slice(wanted.lastIndexOf("/") + 1) : wanted };
    return findAvailableModel(wanted, available);
  };

  let model: string | undefined;
  if (requestedModel) {
    const requestedFamily = modelFamilyOf(requestedModel);
    if (familyAnchor && requestedFamily !== familyAnchor) {
      return {
        mode,
        reasoningEffort: effort,
        family: familyAnchor,
        ...(ownerModel ? { model: resolveOwnerModel(ownerModel, available, explanations) } : {}),
        explanations,
        error: `请求的模型「${requestedModel}」属于 ${requestedFamily} 家族，与成员已配置的 ${familyAnchor} 家族不一致，不能跨家族更换。`,
      };
    }
    const resolved = pickFromCatalog(requestedModel);
    if (!resolved && available.length) {
      const fallback = familyAnchor ? sameFamilyOption(familyAnchor, available, modelIdOf(requestedModel)) : undefined;
      if (fallback) {
        model = fallback.ref;
        explanations.push(`请求的模型「${requestedModel}」当前不可用，已在同一家族 ${familyAnchor} 换成 ${fallback.ref}。`);
      } else {
        model = resolveOwnerModel(ownerModel, available, explanations);
        explanations.push(`请求的模型「${requestedModel}」当前不可用，且没有同一家族的替代，已省略该请求。`);
      }
    } else {
      model = resolved?.ref ?? requestedModel;
      if (resolved?.ref && resolved.ref !== requestedModel) explanations.push(`采用已解析的模型 ${resolved.ref}。`);
    }
  } else if (ownerModel) {
    model = resolveOwnerModel(ownerModel, available, explanations);
  }

  return {
    mode,
    ...(model ? { model } : {}),
    reasoningEffort: effort,
    ...(familyAnchor || model ? { family: familyAnchor ?? (model ? modelFamilyOf(model) : undefined) } : {}),
    explanations,
  };
}

function modelIdOf(refOrId: string): string {
  const slash = refOrId.lastIndexOf("/");
  return slash >= 0 ? refOrId.slice(slash + 1) : refOrId;
}

function resolveOwnerModel(
  ownerModel: string | undefined,
  available: readonly FlowUnitModelOption[],
  explanations: string[],
): string | undefined {
  if (!ownerModel) return undefined;
  if (!available.length) return ownerModel;
  const resolved = findAvailableModel(ownerModel, available);
  if (resolved) return resolved.ref;
  const family = modelFamilyOf(ownerModel);
  const fallback = sameFamilyOption(family, available, modelIdOf(ownerModel));
  if (fallback) {
    explanations.push(`成员已配置的模型「${ownerModel}」当前不可用，已在同一家族 ${family} 换成 ${fallback.ref}。`);
    return fallback.ref;
  }
  explanations.push(`成员已配置的模型「${ownerModel}」当前不可用，且没有同一家族的替代，改用工作区默认模型。`);
  return undefined;
}
