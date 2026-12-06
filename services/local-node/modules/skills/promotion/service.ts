import fs from 'node:fs';
import path from 'node:path';
import type {
  GeneratedSkillRecord,
  PromotionOutcome,
  RunDigest,
} from './contracts.js';
import { MAX_AUTO_SKILLS_PER_PROJECT, planPromotions } from './policy.js';
import { renderSkillMarkdown } from './render.js';














export const DIGEST_DIR_NAME = 'skill-promotion';
export const GENERATED_SKILL_PREFIX = 'auto-';
export const GENERATED_RECORD_FILE = 'generated.json';
export const ARCHIVED_DIR_NAME = '_archived';
export const TRIAL_DAYS = 30;

export const DIGEST_MAX_ROWS = 2000;

export interface SkillPromotionLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface SkillPromotionOptions {
  
  root: string;
  trialDays?: number;
  maxSkills?: number;
}

function safeSegment(value: string): string {
  return String(value ?? '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120) || 'project';
}

function readJson<T>(filePath: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

export class SkillPromotionService {
  private readonly root: string;
  private readonly trialDays: number;
  private readonly maxSkills: number;

  constructor(
    options: SkillPromotionOptions,
    private readonly logger: SkillPromotionLogger,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    this.root = options.root;
    this.trialDays = Math.max(1, options.trialDays ?? TRIAL_DAYS);
    this.maxSkills = Math.max(1, options.maxSkills ?? MAX_AUTO_SKILLS_PER_PROJECT);
  }

  private digestPath(projectId: string): string {
    return path.join(this.root, DIGEST_DIR_NAME, `${safeSegment(projectId)}.jsonl`);
  }

  
  record(digest: RunDigest): void {
    try {
      const filePath = this.digestPath(digest.projectId);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.appendFileSync(filePath, `${JSON.stringify(digest)}\n`, 'utf8');
    } catch (error) {
      this.logger.warn(`skill promotion: digest not recorded: ${String(error)}`);
    }
  }

  listDigests(projectId: string): RunDigest[] {
    const filePath = this.digestPath(projectId);
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch {
      return [];
    }
    const digests: RunDigest[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let parsed: RunDigest;
      try {
        parsed = JSON.parse(line) as RunDigest;
      } catch {
        continue;
      }
      if (Array.isArray(parsed.tools) && typeof parsed.fingerprint === 'string') {
        digests.push(parsed);
      }
    }
    return digests.slice(-DIGEST_MAX_ROWS);
  }

  
  private retireExpired(skillsRoot: string): string[] {
    const retired: string[] = [];
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(skillsRoot, { withFileTypes: true });
    } catch {
      return retired;
    }
    const nowMs = Date.parse(this.now());
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith(GENERATED_SKILL_PREFIX)) continue;
      const dir = path.join(skillsRoot, entry.name);
      const record = readJson<GeneratedSkillRecord>(path.join(dir, GENERATED_RECORD_FILE));
      if (!record?.trialUntil) continue;
      const until = Date.parse(record.trialUntil);
      if (Number.isNaN(until) || until > nowMs) continue;
      try {
        const archived = path.join(skillsRoot, ARCHIVED_DIR_NAME);
        fs.mkdirSync(archived, { recursive: true });
        fs.renameSync(dir, path.join(archived, entry.name));
        retired.push(entry.name);
      } catch (error) {
        this.logger.warn(`skill promotion: could not archive ${entry.name}: ${String(error)}`);
      }
    }
    return retired;
  }

  private archivedSkillNames(skillsRoot: string): Set<string> {
    try {
      return new Set(
        fs
          .readdirSync(path.join(skillsRoot, ARCHIVED_DIR_NAME), { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name),
      );
    } catch {
      return new Set<string>();
    }
  }

  private installedAutoSkills(skillsRoot: string): number {
    try {
      return fs
        .readdirSync(skillsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.startsWith(GENERATED_SKILL_PREFIX))
        .filter((entry) =>
          fs.existsSync(path.join(skillsRoot, entry.name, 'SKILL.md')),
        ).length;
    } catch {
      return 0;
    }
  }

  





  promote(input: {
    projectId: string;
    workDir: string;
    existingNames?: ReadonlySet<string>;
  }): PromotionOutcome {
    const skillsRoot = path.join(input.workDir, '.synax', 'skills');
    const retired = this.retireExpired(skillsRoot);
    const plan = planPromotions({
      digests: this.listDigests(input.projectId),
      existingNames: input.existingNames ?? new Set<string>(),
      installedAuto: this.installedAutoSkills(skillsRoot),
      maxSkills: this.maxSkills,
    });

    
    try {
      fs.mkdirSync(skillsRoot, { recursive: true });
    } catch (error) {
      this.logger.warn(`skill promotion: skills directory unavailable: ${String(error)}`);
      return { promoted: [], skipped: [], retired };
    }

    
    const archivedNames = this.archivedSkillNames(skillsRoot);
    const taken = new Set<string>([...(input.existingNames ?? []), ...archivedNames]);
    const guardedPlan = plan.map((entry) =>
      entry.action === 'promote' && taken.has(entry.name)
        ? { ...entry, action: 'skip' as const, reason: 'a retired skill already holds this name' }
        : entry,
    );

    const promoted: string[] = [];
    const skipped: Array<{ fingerprint: string; reason: string }> = [];
    for (const entry of guardedPlan) {
      if (entry.action === 'skip') {
        if (entry.reason) skipped.push({ fingerprint: entry.fingerprint, reason: entry.reason });
        continue;
      }
      const dir = path.join(skillsRoot, entry.name);
      if (fs.existsSync(dir)) {
        skipped.push({ fingerprint: entry.fingerprint, reason: 'target directory already exists' });
        continue;
      }
      const createdAt = this.now();
      const trialUntil = new Date(
        Date.parse(createdAt) + this.trialDays * 86_400_000,
      ).toISOString();
      const record: GeneratedSkillRecord = {
        schema: 1,
        fingerprint: entry.fingerprint,
        sessions: entry.sessions,
        createdAt,
        trialUntil,
      };
      try {
        fs.mkdirSync(dir, { recursive: false });
        fs.writeFileSync(
          path.join(dir, 'SKILL.md'),
          renderSkillMarkdown({ name: entry.name, tools: entry.tools, record }),
          'utf8',
        );
        fs.writeFileSync(
          path.join(dir, GENERATED_RECORD_FILE),
          `${JSON.stringify(record, null, 2)}\n`,
          'utf8',
        );
        promoted.push(entry.name);
        this.logger.info(
          `skill promotion: ${entry.name} from ${entry.sessions.length} sessions`,
        );
      } catch (error) {
        this.logger.warn(`skill promotion: could not write ${entry.name}: ${String(error)}`);
      }
    }
    return { promoted, skipped, retired };
  }
}
