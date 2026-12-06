import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore as store } from "../session-store.js";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { pendingPerfDisciplineSkillLoads } from "../perf-discipline-loads.js";
import { rememberLoadedSkill } from "../skill-context.js";
import { skillAgentBridge } from "../../skills/agent-bridge.js";
import { PERF_DISCIPLINE_SKILL_ID } from "../perf-discipline-policy.js";
import { stageTurnReferences } from "../turn-reference-state.js";

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
  ensureSynaxAgentRegistered();
});
afterEach(() => vi.restoreAllMocks());

function startRun(sessionId: string, content: string, index = 1) {
  const id = `${sessionId}-run-${index}`;
  const inputId = `input-${id}`;
  store.appendMessage({
    id: inputId,
    sessionId,
    runId: id,
    stepId: null,
    role: "user",
    content,
    metadata: {},
    createdAt: new Date(index).toISOString(),
  });
  store.appendRun({
    id,
    sessionId,
    status: "running",
    startedAt: new Date(index).toISOString(),
    completedAt: null,
    triggerMessageId: inputId,
    currentStep: 1,
    stopReason: null,
    model: null,
    metadata: {},
  });
  store.updateSession(sessionId, { activeRunId: id });
  return id;
}

describe("pending perf-discipline skill loads", () => {
  it("auto-loads the skill for session-list status-dot work and skips chitchat", () => {
    const ui = agentSessionRuntime.create({
      projectId: "project-alpha",
      profileId: "executor",
      prompt: "Implement the change",
      sessionMetadata: { mode: "chat" },
    });
    startRun(ui.id, "给会话列表加一个状态点的渲染");
    const loads = pendingPerfDisciplineSkillLoads(ui.id);
    expect(loads).toHaveLength(1);
    expect(loads[0]).toMatchObject({
      toolId: "skill.load",
      args: { skillId: PERF_DISCIPLINE_SKILL_ID },
    });

    const chat = agentSessionRuntime.create({
      projectId: "project-alpha",
      profileId: "executor",
      prompt: "Chat",
      sessionMetadata: { mode: "chat" },
    });
    startRun(chat.id, "进度怎么样了");
    expect(pendingPerfDisciplineSkillLoads(chat.id)).toEqual([]);
  });

  it("assembles the skill when the turn references a client file, even if the prompt is generic", () => {
    const session = agentSessionRuntime.create({
      projectId: "project-alpha",
      profileId: "executor",
      prompt: "Implement the change",
      sessionMetadata: { mode: "chat" },
    });
    startRun(session.id, "修一下这块逻辑");
    const release = stageTurnReferences(session.id, {
      references: [
        {
          kind: "file",
          id: "client/src/features/agent-workspace/SessionTreeItem.tsx",
        },
      ],
      content: "",
      skillIds: [],
      mcpServerIds: [],
    });
    try {
      expect(pendingPerfDisciplineSkillLoads(session.id)).toEqual([
        expect.objectContaining({
          toolId: "skill.load",
          args: { skillId: PERF_DISCIPLINE_SKILL_ID },
        }),
      ]);
    } finally {
      release();
    }
  });

  it("assembles the skill for a visual-parity request and does not reload a retained body", () => {
    const session = agentSessionRuntime.create({
      projectId: "project-alpha",
      profileId: "executor",
      prompt: "Match the baseline",
      sessionMetadata: { mode: "chat" },
    });
    const runId = startRun(session.id, "视觉对齐这两个实现");
    const loads = pendingPerfDisciplineSkillLoads(session.id);
    expect(loads).toHaveLength(1);
    vi.spyOn(skillAgentBridge, "canRetainForContext").mockReturnValue(true);
    rememberLoadedSkill(session.id, runId, {
      id: PERF_DISCIPLINE_SKILL_ID,
      name: "perf-discipline",
      label: "实现性能纪律",
      description: "UI work",
      sourceId: "synax-builtin",
      sourceKind: "builtin",
      version: "1.0.0",
      appliesTo: ["executor"],
      requiredCapabilities: [],
      permissionHints: [],
      status: "available",
      injection: "on-demand",
      contentDigest: "",
      content: "hard constraints",
    });
    expect(pendingPerfDisciplineSkillLoads(session.id)).toEqual([]);
  });
});
