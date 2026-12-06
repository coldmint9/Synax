import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  QUICK_ACTIONS,
  QUICK_ACTION_CATEGORIES,
  buildQuickActionLaunch,
  findQuickAction,
  quickActionAttachment,
  quickActionPromptPart,
  quickActionSkills,
  restrictQuickActionSkills,
  visibleQuickActions,
  type QuickAction,
} from "./quickActions";

const builtinSkillsRoot = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..", "..", "..", "..",
  "services", "local-node", "skills", "builtin",
);

const launches = QUICK_ACTIONS.filter((action) => action.kind === "launch");

describe("quick action catalog", () => {
  it("keeps ids unique and every action in a known category", () => {
    const ids = QUICK_ACTIONS.map((action) => action.id);
    expect(new Set(ids).size).toBe(ids.length);
    const categories = new Set(QUICK_ACTION_CATEGORIES.map((item) => item.id));
    for (const action of QUICK_ACTIONS) {
      expect(categories.has(action.category)).toBe(true);
      expect(action.title.zh.length).toBeGreaterThan(0);
      expect(action.title.en.length).toBeGreaterThan(0);
    }
  });

  it("mounts skill files that actually exist", () => {
    for (const action of launches) {
      const skills = quickActionSkills(action, true);
      expect(skills.length).toBeGreaterThan(0);
      for (const skill of skills) {
        const name = skill.id.replace(/^synax-builtin\//, "");
        const file = path.join(builtinSkillsRoot, name, "SKILL.md");
        expect(fs.existsSync(file), `${action.id} -> ${skill.id}`).toBe(true);
        expect(fs.readFileSync(file, "utf8")).toContain(`name: ${name}`);
      }
    }
  });

  it("describes composite procedures, not single prompts", () => {
    const byId = new Map(QUICK_ACTIONS.map((action) => [action.id, action]));
    const gate = byId.get("release-gate")!;
    expect(gate.kind).toBe("launch");
    if (gate.kind !== "launch") return;
    expect(gate.mode).toBe("goal");
    expect(gate.skills.map((item) => item.id)).toEqual([
      "synax-builtin/release-readiness",
      "synax-builtin/code-review",
      "synax-builtin/test-augmentation",
      "synax-builtin/verification-before-completion",
    ]);

    const onboarding = byId.get("project-onboarding")!;
    expect(onboarding.kind).toBe("launch");
    if (onboarding.kind !== "launch") return;
    expect(onboarding.skills.map((item) => item.id)).toContain("synax-builtin/visualize");
    expect(QUICK_ACTIONS.filter((action) => action.featured).map((action) => action.id))
      .toEqual(["project-onboarding", "release-gate"]);
  });

  it("separates procedures that need user context from instant ones", () => {
    const compose = QUICK_ACTIONS.filter(
      (action) => action.kind === "launch" && action.policy === "compose",
    ).map((action) => action.id);
    expect(compose).toEqual(["requirement-breakdown", "visual-explainer", "diagnose"]);

    
    for (const action of QUICK_ACTIONS) {
      if (action.kind !== "launch" || action.policy !== "compose") continue;
      expect(action.input, action.id).toBeDefined();
      expect(action.input!.hint.zh.length).toBeGreaterThan(0);
      expect(action.input!.placeholder.en.length).toBeGreaterThan(0);
    }

    const diagnose = QUICK_ACTIONS.find((action) => action.id === "diagnose")!;
    const diagnoseLaunch = buildQuickActionLaunch(diagnose, { locale: "en" })!;
    expect(quickActionAttachment(diagnose, diagnoseLaunch, "en")).toMatchObject({
      actionId: "diagnose",
      requiresInput: true,
      hint: "observed behavior, reproduction steps and expectations",
      placeholder: "Describe the symptom, then the steps to reproduce and expected behavior…",
      skillIds: ["synax-builtin/systematic-debugging", "synax-builtin/synax-explore"],
    });

    const review = QUICK_ACTIONS.find((action) => action.id === "code-review")!;
    const reviewLaunch = buildQuickActionLaunch(review, { locale: "zh" })!;
    expect(quickActionAttachment(review, reviewLaunch, "zh")).toMatchObject({
      actionId: "code-review",
      requiresInput: false,
    });
  });

  it("drops unavailable skills from both the mount list and the kickoff text", () => {
    const action = QUICK_ACTIONS.find((entry) => entry.id === "project-onboarding")!;
    const launch = buildQuickActionLaunch(action, { locale: "en" })!;
    expect(launch.skillIds).toContain("synax-builtin/visualize");

    const restricted = restrictQuickActionSkills(action, launch, "en", ["synax-builtin/project-onboarding"]);
    expect(restricted.skillIds).toEqual(["synax-builtin/project-onboarding"]);
    expect(restricted.text).toContain("Project onboarding");
    expect(restricted.text).not.toContain("Visualize");
    expect(restrictQuickActionSkills(action, launch, "en", undefined)).toBe(launch);
  });

  it("builds a localized, deduplicated kickoff for every launch action", () => {
    for (const action of launches) {
      for (const locale of ["zh", "en"] as const) {
        const launch = buildQuickActionLaunch(action, { locale })!;
        expect(launch.text.length).toBeGreaterThan(80);
        expect(new Set(launch.skillIds).size).toBe(launch.skillIds.length);
        expect(["chat", "goal"]).toContain(launch.mode);
      }
    }
  });

  it("filters by category", () => {
    expect(visibleQuickActions(QUICK_ACTIONS, { category: "quality" }).map((action) => action.id))
      .toEqual(["code-review", "diagnose", "test-gap"]);
  });

  it("ships the procedure as a text attachment, never as the user's message", () => {
    const action: QuickAction = QUICK_ACTIONS[0]!;
    const launch = buildQuickActionLaunch(action, { locale: "en" })!;
    expect(launch.text).toContain("Skills attached to this session");

    const part = quickActionPromptPart(action, launch, "en");
    expect(part).toEqual({
      type: "text",
      text: launch.text,
      attachmentName: "Explore project.md",
      
      quickActionId: "project-onboarding",
    });
    
    expect(part.text.startsWith("# Explore project (procedure)")).toBe(true);
    expect(part.text).toContain("the message body holds whatever the user typed");
    expect(quickActionPromptPart(action, launch, "zh").attachmentName).toBe("理解项目.md");
  });

  it("routes any typed question through the visualize skill", () => {
    const action = findQuickAction("visual-explainer")!;
    expect(action.kind).toBe("launch");
    if (action.kind !== "launch") return;
    expect(action.policy).toBe("compose");
    expect(action.skills.map((item) => item.id)).toEqual(["synax-builtin/visualize"]);

    const launch = buildQuickActionLaunch(action, { locale: "zh" })!;
    expect(launch.skillIds).toEqual(["synax-builtin/visualize"]);
    expect(launch.text).toContain("交互式图解");
    expect(launch.text).toContain("交互图解");
    expect(buildQuickActionLaunch(action, { locale: "en" })!.text).toContain("interactive visualization");

    const attachment = quickActionAttachment(action, launch, "zh")!;
    expect(attachment).toMatchObject({
      actionId: "visual-explainer",
      requiresInput: true,
      skillIds: ["synax-builtin/visualize"],
    });
    const part = quickActionPromptPart(action, launch, "zh");
    expect(part.text).toContain("要图解的问题是用户消息正文");
    expect(part.text).not.toContain("待图解的问题：");
  });
});
