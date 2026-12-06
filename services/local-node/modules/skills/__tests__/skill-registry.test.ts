import { ensureTestRuntime } from "../../../../test-fixtures/rust-runtime.js";
import { describe, expect, it, beforeAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as workspace from "../../agent-runtime/tools/workspace.js";
import { fileURLToPath } from "node:url";
import { listGitSkills, loadGitSkill, validateGitSkills } from "../../agent-runtime/git/skills.js";
import { skillRegistry } from "../skill-registry.js";
import { skillAgentBridge } from "../agent-bridge.js";
import { skillSourceService } from "../skill-source-service.js";
import { agentSessionRuntime } from "../../agent-runtime/session-runtime.js";
import {
  resetAgentRuntimeFixtures,
  explorerSessionInput,
} from "../../agent-runtime/__tests__/agent-runtime-fixtures.js";

describe("skillRegistry", () => {
  it("lists builtin skills for explorer profile", () => {
    const skills = skillRegistry.listSummaries({
      profileId: "explorer",
      projectId: "project-alpha",
    });
    expect(
      skills.some((skill) => skill.id === "synax-builtin/synax-explore"),
    ).toBe(true);
    expect(
      skills.some((skill) => skill.id === "synax-builtin/code-review"),
    ).toBe(false);
  });

  it("validates the bundled Git skills and rejects the retired MR skill", () => {
    validateGitSkills();
    expect(listGitSkills()).toHaveLength(4);
    expect(() => loadGitSkill("local-mr-review")).toThrow("Only bundled Git operation skills");
    expect(() => skillRegistry.getSummary("synax-builtin/synax-design")).toThrow("project/frontend-design");
  });

  it("offers every quick-action skill to the executor profile", () => {
    const ids = new Set(
      skillRegistry
        .listSummaries({ profileId: "executor", projectId: "project-alpha" })
        .map((skill) => skill.id),
    );
    for (const name of [
      "project-onboarding",
      "systematic-debugging",
      "test-augmentation",
      "change-digest",
      "requirement-breakdown",
      "release-readiness",
      "session-handoff",
      "verification-before-completion",
    ]) {
      expect(ids.has(`synax-builtin/${name}`), name).toBe(true);
    }
  });

  it("offers the Synax perf-discipline skill to coding profiles", () => {
    const executor = skillRegistry.listSummaries({
      profileId: "executor",
      projectId: "project-alpha",
    });
    const skill = executor.find((item) => item.id === "synax-builtin/perf-discipline");
    expect(skill).toMatchObject({
      name: "perf-discipline",
      label: "实现性能纪律",
      sourceKind: "builtin",
      status: "available",
      injection: "on-demand",
    });
    expect(skill?.description).toContain("必须加载");
    expect(
      skillRegistry
        .listSummaries({ profileId: "reviewer", projectId: "project-alpha" })
        .some((item) => item.id === "synax-builtin/perf-discipline"),
    ).toBe(true);
    expect(
      skillRegistry
        .listSummaries({ profileId: "explorer", projectId: "project-alpha" })
        .some((item) => item.id === "synax-builtin/perf-discipline"),
    ).toBe(false);
  });

  it("registers the builtin skill-authoring skill for authoring profiles", () => {
    const executorSkills = skillRegistry.listSummaries({
      profileId: "executor",
      projectId: "project-alpha",
    });
    expect(
      executorSkills.find((skill) => skill.id === "synax-builtin/skill-authoring"),
    ).toMatchObject({ label: "技能编写", sourceKind: "builtin", status: "available" });
    expect(
      skillRegistry
        .listSummaries({ profileId: "explorer", projectId: "project-alpha" })
        .some((skill) => skill.id === "synax-builtin/skill-authoring"),
    ).toBe(false);
  });

  it("loads skill content through the agent bridge", async () => {
    await resetAgentRuntimeFixtures();
    const session = agentSessionRuntime.create(explorerSessionInput);
    const skill = skillAgentBridge.loadForTool({
      sessionId: session.id,
      skillId: "synax-builtin/synax-explore",
      profileKind: "explorer",
    });

    expect(skill.content).toContain("Investigate architecture");
  });



  it("only advertises readable local skill files in an available state", () => {
    const installPath = fileURLToPath(
      new URL("./fixtures/sample-skill/SKILL.md", import.meta.url),
    );
    const spy = vi
      .spyOn(skillRegistry, "listSummaries")
      .mockReturnValue([
        summary({ id: "loaded", installPath }),
        summary({ id: "update", installPath, status: "update_available" }),
        summary({ id: "catalog-only" }),
        summary({ id: "missing", installPath: installPath + ".missing" }),
        summary({
          id: "directory",
          installPath: fileURLToPath(new URL("./fixtures", import.meta.url)),
        }),
        summary({ id: "disabled", installPath, status: "disabled" }),
        summary({
          id: "deterministic",
          installPath,
          injection: "deterministic",
        }),
      ]);
    try {
      expect(
        skillAgentBridge
          .listForPrompt({
            profileId: "explorer",
            projectId: "project-alpha",
            activeSkillIds: [],
          })
          .map((s) => s.id),
      ).toEqual(["loaded", "update"]);
      expect(spy).toHaveBeenCalledWith({
        profileId: "explorer",
        projectId: "project-alpha",
      });
    } finally {
      spy.mockRestore();
    }
  });
});

import { matchesProfile } from "../skill-registry.js";
import type { SkillSummary } from "../types.js";

function summary(overrides: Partial<SkillSummary>): SkillSummary {
  return {
    id: "builtin/test-skill",
    name: "test-skill",
    label: "Test Skill",
    description: "test",
    sourceId: "builtin",
    sourceKind: "builtin",
    version: "1.0.0",
    appliesTo: [],
    requiredCapabilities: [],
    permissionHints: [],
    status: "available",
    ...overrides,
  };
}

describe("matchesProfile — profileIds precedence", () => {
  it("matches only the listed profile id", () => {
    const skill = summary({
      appliesTo: ["executor"],
      profileIds: ["reviewer"],
    });
    expect(matchesProfile(skill, "reviewer")).toBe(true);
  });

  it("excludes other executors when profileIds is set", () => {
    const skill = summary({
      appliesTo: ["executor"],
      profileIds: ["reviewer"],
    });
    expect(matchesProfile(skill, "executor")).toBe(false);
  });

  it("falls back to appliesTo when profileIds is empty", () => {
    const skill = summary({ appliesTo: ["executor"], profileIds: [] });
    expect(matchesProfile(skill, "executor")).toBe(true);
  });

  it("falls back to appliesTo when profileIds is absent", () => {
    const skill = summary({ appliesTo: ["executor"] });
    expect(matchesProfile(skill, "executor")).toBe(true);
  });

  it("still matches everything when appliesTo and profileIds are both empty", () => {
    expect(matchesProfile(summary({}), "planner")).toBe(true);
  });

  it("lists seeded skill sources with their full record", () => {
    const sources = skillSourceService.listSources();
    const remote = sources.find((source) => source.id === "default-remote");
    expect(remote).toMatchObject({ id: "default-remote", label: "skills.sh", type: "skills-sh", priority: 60 });
    expect(sources.every((source) => typeof source.label === "string")).toBe(true);
  });
});

describe("skillAgentBridge — account scopes", () => {
  const installPath = fileURLToPath(
    new URL("./fixtures/sample-skill/SKILL.md", import.meta.url),
  );

  function idsFor(signedInAccounts?: string[]): string[] {
    const spy = vi.spyOn(skillRegistry, "listSummaries").mockReturnValue([
      summary({ id: "portal-skill", installPath }),
      summary({ id: "account-skill", installPath, requiresAccounts: ["enterprise"] }),
    ]);
    try {
      return skillAgentBridge
        .listForPrompt({
          profileId: "explorer",
          projectId: "project-alpha",
          activeSkillIds: [],
          signedInAccounts,
        })
        .map((skill) => skill.id);
    } finally {
      spy.mockRestore();
    }
  }

  it("hides account-scoped skills while the account is signed out", () => {
    expect(idsFor()).toEqual(["portal-skill"]);
    expect(idsFor([])).toEqual(["portal-skill"]);
  });

  it("offers account-scoped skills once the account is signed in", () => {
    expect(idsFor(["enterprise"])).toEqual(["account-skill", "portal-skill"]);
  });
});


beforeAll(ensureTestRuntime);
