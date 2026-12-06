import type { GeneratedSkillRecord } from './contracts.js';












export function renderSkillMarkdown(input: {
  name: string;
  label?: string;
  tools: readonly string[];
  record: GeneratedSkillRecord;
}): string {
  const steps = input.tools
    .map((tool, index) => `${index + 1}. \`${tool}\``)
    .join('\n');
  const evidence = input.record.sessions.map((session) => `- ${session}`).join('\n');
  return [
    '---',
    `name: ${input.name}`,
    `label: ${input.label ?? `重复出现的工作顺序（${input.tools.length} 步）`}`,
    `description: 在 ${input.record.sessions.length} 个会话中重复出现的相同工具顺序；符合条件时按此顺序执行，不符合时忽略。`,
    'version: 1',
    'synax:',
    '  applies-to: [executor]',
    '  injection: on-demand',
    '  required-capabilities: []',
    '---',
    '',
    '# 重复出现的工作顺序',
    '',
    '## 适用条件',
    '',
    `- 当前任务的目标与这些工具的组合一致：${input.tools.join(' → ')}。`,
    '- 任一步的产物与预期不符时，停止套用本顺序，按实际情况处理。',
    '',
    '## 步骤',
    '',
    steps,
    '',
    '## 验证',
    '',
    '- 完成后确认改动与验证结果都出现在最终回复里，而不是只在工具输出里。',
    '',
    '## 失败信号',
    '',
    '- 套用过程中出现退回或用户纠正：本顺序对该任务不成立。',
    '- 缺少可运行的验证手段：不要凭工具返回的“看起来正常”下结论。',
    '',
    '## 退出条件',
    '',
    `- 试用期至 ${input.record.trialUntil}；期间未被使用或再次被纠正则自动归档。`,
    '',
    '## 证据',
    '',
    evidence,
    '',
  ].join('\n');
}
