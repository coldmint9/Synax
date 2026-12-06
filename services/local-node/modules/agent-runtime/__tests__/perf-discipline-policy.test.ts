import { describe, expect, it } from "vitest";
import {
  assembleFlowCapabilities,
  inferFlowAssemblySignals,
} from "../../flow/capability-assembly.js";
import { buildFlowStanceSection } from "../../flow/stance-prompt.js";
import {
  PERF_DISCIPLINE_SKILL_ID,
  PERF_DISCIPLINE_STANCE_LINE,
  assemblePerfDisciplineSkills,
  needsPerfDiscipline,
} from "../perf-discipline-policy.js";

describe("perf-discipline assembly", () => {
  it("assembles the skill for UI, animation, list, and session-sidebar work", () => {
    const cases = [
      "给会话列表加一个状态点的渲染",
      "加个小动画",
      "把思考气泡的扫光改一下",
      "给侧栏做个指示灯",
      "Add a status dot to the session list",
      "implement a CSS animation for the avatar",
    ];
    for (const message of cases) {
      expect(assemblePerfDisciplineSkills({ message }), message).toEqual([
        PERF_DISCIPLINE_SKILL_ID,
      ]);
    }
    expect(
      assemblePerfDisciplineSkills({
        message: "修压缩逻辑",
        paths: ["client/src/features/agent-workspace/SessionTreeItem.tsx"],
      }),
    ).toEqual([PERF_DISCIPLINE_SKILL_ID]);
    expect(assemblePerfDisciplineSkills({ message: "做视觉还原" })).toEqual([
      PERF_DISCIPLINE_SKILL_ID,
    ]);
  });

  it("does not assemble the skill for chitchat or unrelated backend work", () => {
    expect(assemblePerfDisciplineSkills({ message: "进度怎么样了" })).toEqual([]);
    expect(
      assemblePerfDisciplineSkills({
        message: "进度怎么样了",
        conversational: true,
      }),
    ).toEqual([]);
    expect(
      assemblePerfDisciplineSkills({
        message: "修复 sidecar 密封前缀压缩",
        paths: ["runtime-sidecar/src/storage/v3/seal.rs"],
      }),
    ).toEqual([]);
    expect(
      assemblePerfDisciplineSkills({
        message: "给会话列表加一个状态点",
        stance: "reply",
      }),
    ).toEqual([]);
    expect(needsPerfDiscipline({ message: "实现登录 API 的重试" })).toBe(false);
  });

  it("puts a forced reminder on implementation stances, not on reply", () => {
    const owner = buildFlowStanceSection({
      name: "阿澈",
      assembly: assembleFlowCapabilities(inferFlowAssemblySignals("给会话列表加一个状态点")),
    });
    expect(owner).toContain(PERF_DISCIPLINE_STANCE_LINE);
    expect(owner).toContain("synax-builtin/perf-discipline");

    const reply = buildFlowStanceSection({
      assembly: assembleFlowCapabilities(inferFlowAssemblySignals("进度怎么样了")),
    });
    expect(reply).not.toContain(PERF_DISCIPLINE_STANCE_LINE);
  });
});
