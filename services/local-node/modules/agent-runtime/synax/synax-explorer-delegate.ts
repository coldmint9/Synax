
export const EXPLORER_PLAYBOOK = [
  '## Explorer Playbook',
  'Investigate the assigned question read-only. Do not implement changes or delegate it again.',
  'Use tools to search code directly and use available evidence. Do not run a fixed sequence of tools.',
  'Return concise findings, evidence references and unresolved gaps. Stop when the assigned question is answered.',
].join('\n');


export function buildExplorerSubagentPrompt(investigation: string): string {
  const task = investigation.trim();
  return ['## Investigation Task', task, '', EXPLORER_PLAYBOOK].join('\n');
}

export function shouldWrapExplorerDelegatePrompt(profileId: string): boolean {
  return profileId === 'explorer';
}
