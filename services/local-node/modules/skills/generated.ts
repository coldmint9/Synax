export const GENERATED_SOURCE_ID = 'generated';


export const GENERATED_SKILL_PREFIXES = ['auto-', 'learned-', 'personal-mode-'] as const;


export function isGeneratedSkillName(name: string | undefined | null): boolean {
  const value = String(name ?? '').trim();
  return GENERATED_SKILL_PREFIXES.some((prefix) => value.startsWith(prefix));
}

export function isGeneratedProjectSkill(skill: {
  name: string;
  sourceKind?: string;
  sourceId?: string;
}): boolean {
  if (!isGeneratedSkillName(skill.name)) return false;
  return skill.sourceKind === 'project' || skill.sourceId === 'project';
}
