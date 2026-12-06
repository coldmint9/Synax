

const retirementNotes = new Map<string, string>([
  ['local-mr-review', '本地 MR 评审技能已移除。Git Manager 可直接读取当前 MR 和差异。'],
  ['synax-design', '设计入口已退役。当前项目提供 frontend-design 时可选择 project/frontend-design。'],
]);

export function builtinSkillRetirement(id: string): string | undefined {
  return retirementNotes.get(id.trim().replace(/^synax-builtin\//, ''));
}
