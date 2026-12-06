import fs from 'node:fs';
import path from 'node:path';
import { isGeneratedSkillName } from '../generated.js';
import type { PreparedLearnedSkill } from './contracts.js';







export const LEARNED_RECORD_FILE = 'learned.json';
export const MAX_LEARNED_SKILLS_PER_PROJECT = 12;

export interface LearnedSkillRecord {
  schema: 1;
  source: PreparedLearnedSkill['source'];
  level: PreparedLearnedSkill['level'];
  contentDigest: string;
  createdAt: string;
  updatedAt: string;
}

const PROMOTION_RECORD_FILE = 'generated.json';

function skillsRootOf(workDir: string): string {
  return path.join(workDir, '.synax', 'skills');
}

function writeAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temp, content, 'utf8');
  fs.renameSync(temp, filePath);
}

function oneLine(value: string, limit: number): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/"/g, "'").trim().slice(0, limit);
}

export function renderLearnedSkillMarkdown(skill: PreparedLearnedSkill): string {
  return [
    '---',
    `name: ${skill.name}`,
    `label: "${oneLine(skill.title, 60)}"`,
    `description: "${oneLine(skill.description, 240)}"`,
    'version: "1"',
    'synax:',
    '  injection: on-demand',
    '  required-capabilities: []',
    '---',
    '',
    skill.body.trim(),
    '',
  ].join('\n');
}

function learnedCount(root: string): number {
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && (entry.name.startsWith('learned-') || entry.name.startsWith('personal-mode-')))
      .length;
  } catch {
    return 0;
  }
}

export type PersistLearnedResult = 'written' | 'updated' | 'skipped' | 'capped';


export function persistLearnedSkill(workDir: string, skill: PreparedLearnedSkill, now: string): PersistLearnedResult {
  if (!isGeneratedSkillName(skill.name)) return 'skipped';
  const root = skillsRootOf(workDir);
  const dir = path.join(root, skill.name);
  const exists = fs.existsSync(dir);
  if (exists) {
    if (fs.existsSync(path.join(dir, PROMOTION_RECORD_FILE))) {
      return 'skipped';
    }
    if (!fs.existsSync(path.join(dir, LEARNED_RECORD_FILE)) && fs.existsSync(path.join(dir, 'SKILL.md'))) {
      return 'skipped';
    }
  } else if (learnedCount(root) >= MAX_LEARNED_SKILLS_PER_PROJECT) {
    return 'capped';
  }

  const previous = exists
    ? (() => {
        try {
          return JSON.parse(fs.readFileSync(path.join(dir, LEARNED_RECORD_FILE), 'utf8')) as LearnedSkillRecord;
        } catch {
          return null;
        }
      })()
    : null;
  if (previous?.contentDigest === skill.contentDigest) return 'skipped';

  const record: LearnedSkillRecord = {
    schema: 1,
    source: skill.source,
    level: skill.level,
    contentDigest: skill.contentDigest,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };
  fs.mkdirSync(dir, { recursive: true });
  writeAtomic(path.join(dir, 'SKILL.md'), renderLearnedSkillMarkdown(skill));
  writeAtomic(path.join(dir, LEARNED_RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`);
  return previous ? 'updated' : 'written';
}
