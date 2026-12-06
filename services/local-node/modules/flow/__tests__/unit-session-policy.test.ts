import { describe, expect, it } from "vitest";
import {
  adjustWorkerEffort,
  flowAssemblyForExecutor,
  flowAssemblyFromTurn,
  flowUnitKindOf,
  modelFamilyOf,
  resolveFlowUnitMode,
  resolveFlowUnitSessionPolicy,
  startingWorkerEffort,
} from "../unit-session-policy.js";
import { flowAssemblyFromText } from "../capability-assembly.js";

const models = [
  { ref: "anthropic/claude-opus-4", providerId: "anthropic", modelId: "claude-opus-4" },
  { ref: "anthropic/claude-sonnet-4", providerId: "anthropic", modelId: "claude-sonnet-4" },
  { ref: "openai/gpt-5", providerId: "openai", modelId: "gpt-5" },
  { ref: "google/gemini-4-neon", providerId: "google", modelId: "gemini-4-neon" },
  { ref: "custom-api:deepseek/deepseek-chat", providerId: "custom-api:deepseek", modelId: "deepseek-chat" },
];

describe("modelFamilyOf", () => {
  it("keeps Fable as its own family and groups the usual vendors", () => {
    expect(modelFamilyOf("claude-fable-5-2-high")).toBe("fable");
    expect(modelFamilyOf("anthropic/claude-opus-4")).toBe("claude");
    expect(modelFamilyOf("google/gemini-4-neon")).toBe("gemini");
    expect(modelFamilyOf("openai/gpt-5")).toBe("openai");
    expect(modelFamilyOf("custom-api:deepseek/deepseek-chat")).toBe("deepseek");
    expect(modelFamilyOf("xai/grok-4")).toBe("grok");
  });
});

describe("effort ladder", () => {
  it("clamps hire-time max to xhigh and does not emit max", () => {
    expect(startingWorkerEffort("max")).toEqual({
      effort: "xhigh",
      note: "雇佣强度 max 已收成 xhigh，工人路径不超过 xhigh。",
    });
    expect(startingWorkerEffort("none").effort).toBe("high");
    expect(startingWorkerEffort(undefined).effort).toBe("high");
  });

  it("adjusts reasoning effort by the Flow unit's work type", () => {
    expect(adjustWorkerEffort("high", "hardest")).toBe("xhigh");
    expect(adjustWorkerEffort("xhigh", "hardest")).toBe("xhigh");
    expect(adjustWorkerEffort("xhigh", "judgment")).toBe("high");
    expect(adjustWorkerEffort("xhigh", "routine")).toBe("medium");
    expect(adjustWorkerEffort("high", "routine")).toBe("low");
    expect(adjustWorkerEffort("low", "routine")).toBe("low");
    expect(adjustWorkerEffort("xhigh", "reviewer")).toBe("high");
    expect(adjustWorkerEffort("medium", "reviewer")).toBe("medium");
    expect(adjustWorkerEffort("high", "implementation")).toBe("high");
  });
});

describe("resolveFlowUnitMode", () => {
  const startOwner = flowAssemblyFromText("做到测绿为止，复现消失再收");
  const review = flowAssemblyFromText("帮我看看这次改动有没有风险");
  const reply = flowAssemblyFromText("进度怎么样了");
  const coordinator = flowAssemblyFromText("这几个互不依赖的改动面分头做，跨天盯住整盘");

  it("lets a hire-time pin beat assembly and routing", () => {
    expect(resolveFlowUnitMode({ pinnedMode: "super", routeMode: "chat", assembly: startOwner })).toBe("super");
    expect(resolveFlowUnitMode({ pinnedMode: "goal", requestedMode: "chat", assembly: review })).toBe("goal");
  });

  it("keeps member sessions, review, replies, and coordinator stances in chat", () => {
    expect(resolveFlowUnitMode({ sessionRole: "member", assembly: startOwner, routeMode: "goal" })).toBe("chat");
    expect(resolveFlowUnitMode({ assembly: review, routeMode: "goal" })).toBe("chat");
    expect(resolveFlowUnitMode({ assembly: reply, routeMode: "super" })).toBe("chat");
    expect(resolveFlowUnitMode({ assembly: coordinator, routeMode: "goal", sessionRole: "member" })).toBe("chat");
  });

  it("opens goal for an auto owner when assembly.goal is start, then falls back to the request", () => {
    expect(resolveFlowUnitMode({ assembly: startOwner, routeMode: "chat" })).toBe("goal");
    expect(resolveFlowUnitMode({ routeMode: "super" })).toBe("super");
    expect(resolveFlowUnitMode({ requestedMode: "goal" })).toBe("goal");
    expect(resolveFlowUnitMode({})).toBe("chat");
    expect(resolveFlowUnitMode({ routeMode: "deep" })).toBe("chat");
  });
});

describe("resolveFlowUnitSessionPolicy", () => {
  it("starts from the owner's model and effort, keeping the family", () => {
    const policy = resolveFlowUnitSessionPolicy({
      ownerModel: "anthropic/claude-opus-4",
      ownerEffort: "high",
      availableModels: models,
      assembly: flowAssemblyFromText("给登录页加一个导出按钮"),
    });
    expect(policy.model).toBe("anthropic/claude-opus-4");
    expect(policy.reasoningEffort).toBe("high");
    expect(policy.family).toBe("claude");
    expect(policy.mode).toBe("chat");
    expect(policy.error).toBeUndefined();
  });

  it("raises effort one step for a sustained predicate, never above xhigh", () => {
    const policy = resolveFlowUnitSessionPolicy({
      ownerModel: "anthropic/claude-opus-4",
      ownerEffort: "high",
      availableModels: models,
      assembly: flowAssemblyFromText("做到测绿为止，复现消失再收"),
    });
    expect(policy.mode).toBe("goal");
    expect(policy.reasoningEffort).toBe("xhigh");
    expect(flowUnitKindOf(policy && flowAssemblyFromText("做到测绿为止，复现消失再收"))).toBe("hardest");
  });

  it("uses the worker tier for a reviewer and stays in chat", () => {
    const policy = resolveFlowUnitSessionPolicy({
      ownerModel: "anthropic/claude-opus-4",
      ownerEffort: "xhigh",
      availableModels: models,
      assembly: flowAssemblyFromText("帮我看看这次改动有没有风险"),
    });
    expect(policy.mode).toBe("chat");
    expect(policy.reasoningEffort).toBe("high");
    expect(policy.explanations.some((line) => line.includes("工人档"))).toBe(true);
  });

  it("switches only to a resolved same-family model when the owner's is unavailable", () => {
    const policy = resolveFlowUnitSessionPolicy({
      ownerModel: "anthropic/claude-opus-5",
      ownerEffort: "high",
      availableModels: models,
    });
    expect(policy.model).toBe("anthropic/claude-opus-4");
    expect(policy.family).toBe("claude");
    expect(policy.explanations.some((line) => line.includes("同一家族"))).toBe(true);
  });

  it("omits the model and explains when no same-family replacement exists", () => {
    const policy = resolveFlowUnitSessionPolicy({
      ownerModel: "xai/grok-4",
      ownerEffort: "medium",
      availableModels: models,
    });
    expect(policy.model).toBeUndefined();
    expect(policy.explanations.some((line) => line.includes("改用工作区默认模型"))).toBe(true);
  });

  it("rejects an explicit request that leaves the owner's family", () => {
    const policy = resolveFlowUnitSessionPolicy({
      ownerModel: "anthropic/claude-opus-4",
      ownerEffort: "high",
      requestedModel: "openai/gpt-5",
      availableModels: models,
    });
    expect(policy.error).toMatch(/家族不一致/);
    expect(policy.model).toBe("anthropic/claude-opus-4");
  });

  it("rejects max as a requested worker effort", () => {
    const policy = resolveFlowUnitSessionPolicy({
      ownerEffort: "high",
      requestedEffort: "max",
    });
    expect(policy.error).toMatch(/只能是/);
    expect(policy.reasoningEffort).toBe("high");
  });

  it("turns a coordinator brief into an owner unit with a goal, without carrying the coordinator stance", () => {
    const program = flowAssemblyFromText("这几个互不依赖的改动面分头做，跨天盯住整盘");
    expect(program.stance).toBe("coordinator");
    const unit = flowAssemblyForExecutor(program);
    expect(unit).toMatchObject({ stance: "owner", intent: "single-unit", goal: "start", enableSwarm: false });
    const policy = resolveFlowUnitSessionPolicy({
      assembly: program,
      ownerEffort: "high",
      sessionRole: "executor",
    });
    expect(policy.mode).toBe("goal");
  });
});

describe("flowAssemblyFromTurn", () => {
  it("answers an ordinary settlement without kicking off a review", () => {
    expect(flowAssemblyFromTurn([{ kind: "user_message", text: "进度怎么样了" }]).intent).toBe("reply");
    expect(flowAssemblyFromTurn([{ kind: "user_message", text: "写个登录页" }])).toMatchObject({
      intent: "single-unit",
      stance: "owner",
    });
    const settled = flowAssemblyFromTurn([
      { kind: "thread_settled", text: "执行结束", settledUpdate: "「登录页」已完成，导出按钮可用" },
    ]);
    expect(settled.intent).toBe("reply");
    expect(flowAssemblyFromTurn([{ kind: "thread_settled", text: "已完成，请独立验证" }]).stance).toBe("reviewer");
  });

  it("honors reply-only routing and does not split a unit already scoped by the router", () => {
    const first = { kind: "user_message", text: "把互不依赖的事项分头做", focus: "修复白屏" };
    expect(flowAssemblyFromTurn([{ ...first, replyOnly: true }]).intent).toBe("reply");
    expect(flowAssemblyFromTurn([first])).toMatchObject({ intent: "single-unit", stance: "owner" });
    expect(flowAssemblyFromTurn([first, { ...first, focus: "新增导出" }]).stance).toBe("coordinator");
  });
});
