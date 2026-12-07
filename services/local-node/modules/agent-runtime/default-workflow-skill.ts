/**
 * The workflow skill every session starts from: poteto-mode ships with the
 * runtime, so the prompt can name one stable entry point without depending on
 * a per-project install. Resolution happens once per step context; the default
 * skill body still travels through skill.load like any other skill.
 */
export const DEFAULT_WORKFLOW_SKILL_NAME = "poteto-mode";
export const DEFAULT_WORKFLOW_SKILL_ID = `synax-builtin/${DEFAULT_WORKFLOW_SKILL_NAME}`;

/** Sessions without skill.load (git-manager, restricted profiles) get no default. */
export function resolveDefaultWorkflowSkill<T extends { name: string }>(
  skills: readonly T[],
  availableToolIds: readonly string[],
): T | undefined {
  return availableToolIds.includes("skill.load")
    ? skills.find((skill) => skill.name === DEFAULT_WORKFLOW_SKILL_NAME)
    : undefined;
}

/**
 * The runtime resolves the default skill by name, so a project or user install
 * of the same name keeps its own id. The subagent assignment gate uses this to
 * exempt the default workflow skill from per-child skill assignment.
 */
export function isDefaultWorkflowSkillId(skillId: unknown): boolean {
  return typeof skillId === "string" && skillId.split("/").pop() === DEFAULT_WORKFLOW_SKILL_NAME;
}
