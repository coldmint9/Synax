


import type { FlowStance } from "../flow/capability-assembly.js";

export const PERF_DISCIPLINE_SKILL_NAME = "perf-discipline";
export const PERF_DISCIPLINE_SKILL_ID = "synax-builtin/perf-discipline";


export const PERF_DISCIPLINE_STANCE_LINE =
  "实现 UI、动画、列表、客户端渲染或会话侧栏时，动手前必须加载 synax-builtin/perf-discipline，并遵守其中的硬约束。不得用「先跑通再优化」作为基础界面的实现借口。协调者要把这条约束写进负责人的事项说明。";

const UI_TEXT_RE =
  /动画|动效|过渡|闪烁|呼吸灯?|扫光|栅格|渲染|列表|虚拟列表|会话列表|侧栏|状态点|指示灯|页面|按钮|组件|样式|气泡|头像|视觉还原|视觉对齐|visual[- ]parity|animat(?:ion|e)|transition|raster|canvas|requestAnimationFrame|\brAF\b|compositor|virtuali[sz]|sidebar|status\s*dot|session list|keyframes|shimmer|avatar|thinking bubble|\bcss\b/i;

const UI_PATH_RE =
  /(^|\/)client\/|\.css$|q-avatar|desktopPerformance|sessionPerformance|SessionTree|SessionTimeGroups|sessionStatusDot|conversationFlow|agent-workspace|flow\/ui/i;

export interface PerfDisciplineSignals {
  message?: string;
  paths?: readonly string[];
  stance?: FlowStance | "";
  conversational?: boolean;
}

export function needsPerfDiscipline(input: PerfDisciplineSignals): boolean {
  if (input.stance === "reply" || input.conversational) return false;
  if (input.paths?.some((path) => UI_PATH_RE.test(path))) return true;
  const text = input.message?.trim() ?? "";
  return Boolean(text) && UI_TEXT_RE.test(text);
}


export function assemblePerfDisciplineSkills(input: PerfDisciplineSignals): string[] {
  return needsPerfDiscipline(input) ? [PERF_DISCIPLINE_SKILL_ID] : [];
}
