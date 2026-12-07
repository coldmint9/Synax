import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore as store } from "../session-store.js";
import { toolRegistry } from "../tool-registry.js";
import { createConfiguredSubagent } from "../subagent-delegation.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { businessStore } from "../../../infrastructure/persistence/business-store.js";
import {
  DEFAULT_WORKFLOW_SKILL_ID,
  isDefaultWorkflowSkillId,
  resolveDefaultWorkflowSkill,
} from "../default-workflow-skill.js";
import type { ToolExecutionInput } from "../contracts.js";

describe("default workflow skill", () => {
  it("resolves the workflow skill only when the profile can load skills", () => {
    const skills = [{ id: "synax-builtin/poteto-mode", name: "poteto-mode" }];
    expect(resolveDefaultWorkflowSkill(skills, ["skill.load"])).toEqual(skills[0]);
    expect(resolveDefaultWorkflowSkill(skills, ["file.read"])).toBeUndefined();
    expect(resolveDefaultWorkflowSkill([{ id: "project/other", name: "other" }], ["skill.load"]))
      .toBeUndefined();
  });

  it("recognises the workflow skill under every install source", () => {
    expect(isDefaultWorkflowSkillId(DEFAULT_WORKFLOW_SKILL_ID)).toBe(true);
    expect(isDefaultWorkflowSkillId("project/poteto-mode")).toBe(true);
    expect(isDefaultWorkflowSkillId("synax-builtin/synax-explore")).toBe(false);
  });

  describe("subagent assignment", () => {
    let root: string;
    let parentId: string;
    const input = () => ({ sessionId: parentId, toolId: "subagent.delegate", args: {},
      category: "task", mutability: "task" }) as ToolExecutionInput;

    beforeEach(async () => {
      await resetAgentRuntimeFixtures();
      ensureSynaxAgentRegistered();
      root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "synax-default-skill-")));
      parentId = agentSessionRuntime.create({ projectId: "project-alpha", profileId: "synax",
        prompt: "Implement", workDir: root, permissionTier: "unrestricted",
        sessionMetadata: { mode: "chat" } }).id;
    });

    afterEach(async () => {
      await store.flush();
      await businessStore.flush();
      fs.rmSync(root, { recursive: true, force: true });
    });

    it("lets a child load the workflow skill without adding it to the delegation", async () => {
      const { child } = await createConfiguredSubagent(input(), {
        prompt: "Inspect the retry",
        profile: { capabilities: ["skill.load"] },
      });
      expect(toolRegistry.listForSession(child.id).map(tool => tool.id)).toContain("skill.load");

      const allowed = await toolRegistry.execute(child.id, "skill.load", { skillId: DEFAULT_WORKFLOW_SKILL_ID });
      expect(allowed.record.error).toBeNull();
      expect(allowed.record.status).toBe("completed");

      // The exemption stays narrow: an unassigned skill still needs the parent's selection.
      const denied = await toolRegistry.execute(child.id, "skill.load", { skillId: "synax-builtin/systematic-debugging" });
      expect(denied.record.error).toContain("outside the subagent assignment");
    });
  });
});
