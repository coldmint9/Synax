import { describe, expect, it } from "vitest";
import {
  assembleFlowCapabilities,
  flowAssemblyFromText,
  flowRequestsExecution,
  inferFlowAssemblySignals,
  parseFlowCapabilityAssembly,
} from "../capability-assembly.js";
import { buildFlowStanceSection } from "../stance-prompt.js";

describe("Flow intent table", () => {
  it("matches top-down and stops at the first row", () => {
    expect(assembleFlowCapabilities({ conversational: true }).intent).toBe("reply");
    expect(assembleFlowCapabilities({ conversational: true, asksReview: true }).intent).toBe("independent-proof");
    expect(assembleFlowCapabilities(inferFlowAssemblySignals("进度怎么样了")).intent).toBe("reply");
    expect(assembleFlowCapabilities(inferFlowAssemblySignals("在吗")).intent).toBe("reply");
    expect(flowAssemblyFromText("写个登录页").intent).toBe("single-unit");
    expect(flowAssemblyFromText("登录后偶发白屏").intent).toBe("single-unit");
    expect(flowAssemblyFromText("好的").intent).toBe("reply");
  });

  it("treats a short work request as a unit, not as chitchat", () => {
    expect(assembleFlowCapabilities(inferFlowAssemblySignals("写个登录页"))).toMatchObject({
      intent: "single-unit",
      stance: "owner",
    });
    expect(assembleFlowCapabilities(inferFlowAssemblySignals("好的")).intent).toBe("reply");
  });

  it("treats a single closeable change as one owner, even when it sounds large", () => {
    const assembly = assembleFlowCapabilities(inferFlowAssemblySignals("重构整个模块，顺便把测试也做了"));
    expect(assembly).toMatchObject({
      intent: "single-unit",
      stance: "owner",
      enableLoop: false,
      enableSwarm: false,
      goal: "none",
    });
  });

  it("starts a goal only when a single unit needs cross-round acceptance", () => {
    expect(
      assembleFlowCapabilities({ needsCrossRoundAcceptance: true }).goal,
    ).toBe("start");
    expect(assembleFlowCapabilities(inferFlowAssemblySignals("给登录页加一个导出按钮")).goal).toBe("none");
  });

  it("identifies investigations separately from implementation work", () => {
    expect(flowRequestsExecution("fix 登录页白屏")).toBe(true);
    expect(flowAssemblyFromText("fix 登录页白屏").investigation).toBeUndefined();
    expect(flowAssemblyFromText("调查登录后白屏的原因").investigation).toBe(true);
  });

  it("keeps write access with the owner when independent proof is needed", () => {
    const review = assembleFlowCapabilities(inferFlowAssemblySignals("帮我看看这次改动有没有风险"));
    expect(review).toMatchObject({
      intent: "independent-proof",
      stance: "reviewer",
      goal: "reuse",
      enableSwarm: false,
    });
    const ready = assembleFlowCapabilities({ codeReady: true, needsDiverseVerification: true });
    expect(ready.enableSwarm).toBe(true);
    expect(ready.stance).toBe("reviewer");
  });

  it("enables a loop for a sustained predicate and never relaxes it in the stance text", () => {
    const assembly = assembleFlowCapabilities(inferFlowAssemblySignals("做到测绿为止，复现消失再收"));
    expect(assembly).toMatchObject({
      intent: "sustained-predicate",
      stance: "owner",
      goal: "start",
      enableLoop: true,
      enableSwarm: false,
    });
    const text = buildFlowStanceSection({ name: "阿澈", assembly });
    expect(text).toContain("你是「阿澈」");
    expect(text).toContain("沿用原来的完成判定");
    expect(text).toContain("跨小时周期巡检");
    expect(text).toContain("对用户保持安静");
    expect(text).not.toContain("仍不可用");
  });

  it("assigns a coordinator only to multi-unit or standing programs, and never lets that stance write code", () => {
    const assembly = assembleFlowCapabilities(
      inferFlowAssemblySignals("这几个互不依赖的改动面分头做，跨天盯住整盘"),
    );
    expect(assembly).toMatchObject({
      intent: "multi-unit",
      stance: "coordinator",
      enableLoop: true,
      enableSwarm: true,
    });
    const text = buildFlowStanceSection({ name: "老砚", assembly });
    expect(text).toContain("不写代码");
    expect(text).toContain("小需求默认一条事项");
  });

  it("ignores follow-up wording when classifying, so a supplement stays on the same kind of unit", () => {
    const first = assembleFlowCapabilities(inferFlowAssemblySignals("给登录页加一个导出按钮"));
    const follow = assembleFlowCapabilities(inferFlowAssemblySignals("刚才那个再补一下边界情况"));
    expect(first.intent).toBe("single-unit");
    expect(follow.intent).toBe("single-unit");
    expect(follow.stance).toBe("owner");
    expect(inferFlowAssemblySignals("刚才那个再补一下边界情况").followUp).toBe(true);
  });

  it("parses a stored assembly and rejects malformed metadata without throwing", () => {
    const ok = assembleFlowCapabilities({ conversational: true });
    expect(parseFlowCapabilityAssembly(ok)?.intent).toBe("reply");
    expect(parseFlowCapabilityAssembly({ intent: "reply" })).toBeUndefined();
    expect(parseFlowCapabilityAssembly({ stance: "owner", intent: "nope", goal: "none" })).toBeUndefined();
    expect(parseFlowCapabilityAssembly(null)).toBeUndefined();
    expect(parseFlowCapabilityAssembly("coordinator")).toBeUndefined();
  });
});
