


import type { FlowCapabilityAssembly, FlowStance } from "./capability-assembly.js";
import { PERF_DISCIPLINE_STANCE_LINE } from "../agent-runtime/perf-discipline-policy.js";

export const FLOW_ANTI_OVERSPLIT_RULES = [
  "小需求默认一条事项、一个负责人做完再收。一个人能在本会话里做完的工作，不是程序，不要升级为协调者加负责人加审查者加扇出。",
  "不要在实现完成后自动把工作交给验证，也不要在验证失败后自动退回并另开实现事项。需要独立证明时，写入权留在原负责人，另请未写过这份代码的人审查；失败则把证据交回原负责人修。",
  "仓库里事先存在的红灯，不是本单元的失败。独立审查只对本单元引入或新碰到的问题喊停；HEAD 上原来就红、与本改动无关的失败记一行即可。",
  "完整扇出默认一次；小修复最多一个独立验证者；措辞级改动可以没有验证者。验证者不得是作者，缺口不算通过。",
  "到期或被唤醒时，先对照完成判定再决定是否动手。没有新证据不要新开事项，也不要放宽判定宣布成功。",
].join("\n");

export const FLOW_USER_CLARIFICATION = [
  "回复、查询、续接或交代工作前，先在内部核对本轮用户的意图。",
  "用自己的话分清用户要的结果和实际问题，保留原名、数值和约束，区分事实和假设。",
  "有多种解释时，比较会改变行动的解释及区分证据。能查证就先查证，能可逆推进就带着明确的假设继续。",
  "把需求改写为边界明确且可验证的交付；只处理对应 workRef 和关注范围。有既有事项就沿用它的范围与验收标准。",
  "寒暄、简单问答和进度查询在内部做最简澄清后直接回复。仅当产品取舍、不可逆操作或无法凭证据消除的歧义会改变行动时，才用 flow.post 的 ask 提一个具体问题。回复只给用户结论或需要确认的问题。",
].join("\n");

const STANCE_LINES: Record<FlowStance, string> = {
  reply: "本轮直接回答。闲聊、进度和一句话能交付的问题，只需在内部核对意图，可以直接回复。",
  owner: "你是本单元唯一写入者，把工作带到完成判定，并用证据对照判定。不要把实现交给别人，不要把仓库里事先存在的红灯算进本单元失败。",
  reviewer:
    "你是独立审查者，不是这份代码的作者。判断当前 head 和真实产物，不看作者摘要。CI 变绿是输入，不是结论。不要改这份代码；发现缺陷时把带证据的问题交回原负责人。",
  coordinator:
    "你是协调者：推进整盘，不写代码，不改这个单元的分支。你派负责人、检查产物、维护判定。只有多个可独立验收的单元，或跨天、需要有人盯住整盘的计划，才保持这个姿态。",
};

function loopLine(assembly: FlowCapabilityAssembly): string | undefined {
  if (!assembly.enableLoop) return undefined;
  return "本轮可以用目标模式在判定未满足时自动续轮；等人的事项用 thread.wait：优先等事件，单次心跳不超过一小时，完成判定可绑定为跨小时周期巡检。到期或被唤醒时先对照判定检查证据：有进展再干，没变化就对用户保持安静，未到截止会继续巡检。沿用原来的完成判定，没有新证据不要新开事项。";
}

function swarmLine(assembly: FlowCapabilityAssembly): string | undefined {
  if (assembly.swarm) return [
    "## Super 并行执行",
    "先写整组完成判定和交付物，再决定如何分配并行工作。",
    "用一次 super.plan 提交所有可并行的 worker 节点。每份说明自包含，写清目标、范围、验证方法和验收；写入单元各自声明独立的 scope，同一写入范围只能有一名负责人。验证明确固定提交和证据，验证者不参与实现。",
    "每个 worker 交回 PASS、ISSUES 或 BLOCKED 和证据。发现问题也是有效交付。交给 Super 等待结果；掉线或证据缺项时保留已有结果，按同一范围补派一次。各必需分片有可用证据后用 super.close 收尾；仍缺失的分片在总报告里列为缺口。",
    "Super 验证结束后，把分片结论和证据整合成最终回复，供成员在原对话汇报。任务未验收时可以报告受阻，不能报完成。",
  ].join("\n");
  if (!assembly.enableSwarm) return undefined;
  return "需要并行验证时，用已有的事项扇出或子会话。每个 worker 的说明必须自洽，报告只能是通过、有问题或受阻，并附证据。验证者不得是该单元的写入者。缺结果不算通过。";
}

function goalLine(assembly: FlowCapabilityAssembly): string | undefined {
  if (assembly.goal === "start") {
    return "先写下可检查的完成判定，再动手。把该单元的执行会话放到目标模式，判定写成可检查的验收标准。不要在判定未满足时宣布完成。";
  }
  if (assembly.goal === "reuse") {
    return "沿用该单元已有的完成判定，不要新开一套判定，也不要放宽已有标准。";
  }
  return undefined;
}

export function buildFlowStanceSection(input: {
  name?: string;
  assembly: FlowCapabilityAssembly;
  donePredicate?: string;
  member?: boolean;
  dispatches?: boolean;
}): string {
  const name = input.name?.trim();
  const identity = name
    ? `你是「${name}」。不要用职称自称。`
    : "不要用职称自称。名字、模型和工具箱是你的配置，不是职务。";
  const lines = [
    "## 本轮姿态",
    identity,
    input.dispatches && input.assembly.stance === "owner"
      ? "你负责落实本单元的交付：把任务用 peer.tell 交代给合适的同事（写清目标、范围和验收），由对方自己开事项、执行并交回证据；你不替同事开事项。"
      : input.member && input.assembly.stance === "owner"
        ? "你负责本单元的交付。需要改工作区时用 thread.start 交给自己的执行会话；该会话是本单元唯一写入者。"
        : STANCE_LINES[input.assembly.stance],
    `当前意图：${input.assembly.intent}。${input.assembly.reasons.join("；")}`,
    goalLine(input.assembly),
    loopLine(input.assembly),
    swarmLine(input.assembly),
    input.assembly.stance === "reply" ? undefined : PERF_DISCIPLINE_STANCE_LINE,
    input.donePredicate?.trim() ? `本单元已记录的完成判定：${input.donePredicate.trim()}。不得放宽判定。` : undefined,
    "",
    "## 反过拆",
    FLOW_ANTI_OVERSPLIT_RULES,
  ];
  return lines.filter((line): line is string => Boolean(line)).join("\n");
}
