export const SYNAX_MD_FILENAME = 'SYNAX.md';
export const CLAUDE_MD_FILENAME = 'CLAUDE.md';
export const AGENTS_MD_FILENAME = 'AGENTS.md';
export const SYNAX_DIR = '.synax';
export const SYNAX_RULES_DIR = 'rules';








export const PROJECT_RULE_FILES = [
  CLAUDE_MD_FILENAME,
  AGENTS_MD_FILENAME,
] as const;

export interface LoadedInstructions {
  sourceFile: string;
  workDir: string;
  body: string;
  raw: string;
}
