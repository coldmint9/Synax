import fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseSkillFile } from '../../skill-parser.js';
import type { RunDigest } from '../contracts.js';
import { buildRunDigest, fingerprintOf, toolSequenceOf } from '../digest.js';
import { autoSkillNameOf, planPromotions } from '../policy.js';
import {
  ARCHIVED_DIR_NAME,
  GENERATED_RECORD_FILE,
  SkillPromotionService,
} from '../service.js';

const roots: string[] = [];
function root(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'synax-promotion-'));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const TOOLS = ['rg', 'file.read', 'file.edit', 'bash'];

function digest(sessionId: string, overrides: Partial<RunDigest> = {}): RunDigest {
  const tools = overrides.tools ?? TOOLS;
  return {
    schema: 1,
    sessionId,
    runId: `run-${sessionId}`,
    projectId: 'proj-1',
    createdAt: '2026-11-10T00:00:00.000Z',
    tools,
    clean: true,
    fingerprint: fingerprintOf(tools),
    ...overrides,
  };
}

const silent = { info: () => {}, warn: () => {} };

describe('run digest', () => {
  it('collapses consecutive repeats and keeps the order', () => {
    expect(toolSequenceOf(['rg', 'rg', 'file.read', 'rg'])).toEqual(['rg', 'file.read', 'rg']);
  });

  it('refuses a sequence too short to describe a way of working', () => {
    expect(
      buildRunDigest({
        sessionId: 's1',
        runId: 'r1',
        projectId: 'p1',
        createdAt: '2026-11-10T00:00:00.000Z',
        toolIds: ['bash', 'bash'],
        clean: true,
      }),
    ).toBeNull();
  });

  it('fingerprints the tool order, not the tool set', () => {
    expect(fingerprintOf(['a', 'b'])).not.toBe(fingerprintOf(['b', 'a']));
  });
});

describe('promotion policy', () => {
  const options = (digests: RunDigest[], extra: Record<string, unknown> = {}) => ({
    digests,
    existingNames: new Set<string>(),
    installedAuto: 0,
    ...extra,
  });

  it('needs three distinct sessions before a pattern is offered', () => {
    const plan = planPromotions(options([digest('s1'), digest('s2')]));
    expect(plan).toHaveLength(1);
    expect(plan[0]!.action).toBe('skip');
    expect(plan[0]!.reason).toContain('sessions 2 < 3');
  });

  it('promotes a clean pattern seen in three sessions', () => {
    const plan = planPromotions(options([digest('s1'), digest('s2'), digest('s3')]));
    expect(plan[0]!.action).toBe('promote');
    expect(plan[0]!.name.startsWith('auto-')).toBe(true);
    expect(plan[0]!.sessions).toHaveLength(3);
  });

  it('skips repeated search and read digests already on disk', () => {
    const runs = ['s1', 's2', 's3'].map(id => digest(id, { tools: ['rg', 'file.read', 'rg'] }));
    expect(planPromotions(options(runs))[0]).toMatchObject({ action: 'skip', reason: 'generic search and read sequence' });
  });

  it('disqualifies the whole pattern when any run was corrected', () => {
    const plan = planPromotions(
      options([digest('s1'), digest('s2'), digest('s3', { clean: false })]),
    );
    expect(plan[0]!.action).toBe('skip');
    expect(plan[0]!.reason).toContain('corrected');
  });

  it('never reuses a name that is already offered', () => {
    const name = autoSkillNameOf(TOOLS);
    const plan = planPromotions(
      options([digest('s1'), digest('s2'), digest('s3')], {
        existingNames: new Set([name]),
      }),
    );
    expect(plan[0]!.action).toBe('skip');
    expect(plan[0]!.reason).toContain('already taken');
  });

  it('stops at the per-project cap', () => {
    const plan = planPromotions(
      options([digest('s1'), digest('s2'), digest('s3')], { installedAuto: 3 }),
    );
    expect(plan[0]!.action).toBe('skip');
    expect(plan[0]!.reason).toContain('auto skills');
  });
});

describe('skill promotion service', () => {
  it('writes a generated SKILL.md the registry can already scan', () => {
    const dataRoot = root();
    const workDir = root();
    const service = new SkillPromotionService({ root: dataRoot }, silent, () =>
      '2026-11-10T00:00:00.000Z',
    );
    for (const session of ['s1', 's2', 's3']) service.record(digest(session));

    const outcome = service.promote({ projectId: 'proj-1', workDir });
    expect(outcome.promoted).toHaveLength(1);

    const name = outcome.promoted[0]!;
    const dir = path.join(workDir, '.synax', 'skills', name);
    const skill = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
    expect(skill).toContain('injection: on-demand');
    
    expect(parseSkillFile(path.join(dir, 'SKILL.md'))).toMatchObject({
      appliesTo: ['executor'], injection: 'on-demand', requiredCapabilities: [],
    });
    expect(skill).toContain('rg → file.read → file.edit → bash');
    expect(fs.existsSync(path.join(dir, GENERATED_RECORD_FILE))).toBe(true);
  });

  it('retains the executor restriction from an older generated skill', () => {
    const dir = path.join(root(), 'auto-legacy');
    fs.mkdirSync(dir);
    const file = path.join(dir, 'SKILL.md');
    fs.writeFileSync(file, '---\nname: auto-legacy\ndescription: Generated workflow\nappliesTo: [executor]\n---\n');
    expect(parseSkillFile(file).appliesTo).toEqual(['executor']);
  });

  it('does not promote twice and never overwrites an existing directory', () => {
    const dataRoot = root();
    const workDir = root();
    const service = new SkillPromotionService({ root: dataRoot }, silent, () =>
      '2026-11-10T00:00:00.000Z',
    );
    for (const session of ['s1', 's2', 's3']) service.record(digest(session));

    const first = service.promote({ projectId: 'proj-1', workDir });
    expect(first.promoted).toHaveLength(1);
    const second = service.promote({ projectId: 'proj-1', workDir });
    expect(second.promoted).toHaveLength(0);
    expect(second.skipped.length).toBeGreaterThan(0);
  });

  it('archives a generated skill whose trial window has passed', () => {
    const dataRoot = root();
    const workDir = root();
    const old = () => '2026-11-10T00:00:00.000Z';
    const service = new SkillPromotionService({ root: dataRoot, trialDays: 1 }, silent, old);
    for (const session of ['s1', 's2', 's3']) service.record(digest(session));
    const name = service.promote({ projectId: 'proj-1', workDir }).promoted[0]!;

    const later = new Date('2026-12-31T00:00:00.000Z').toISOString();
    const reopened = new SkillPromotionService({ root: dataRoot, trialDays: 1 }, silent, () => later);
    const outcome = reopened.promote({ projectId: 'proj-1', workDir });
    expect(outcome.retired).toContain(name);
    expect(fs.existsSync(path.join(workDir, '.synax', 'skills', name))).toBe(false);
    
    expect(
      fs.existsSync(
        path.join(workDir, '.synax', 'skills', ARCHIVED_DIR_NAME, name, 'SKILL.md'),
      ),
    ).toBe(true);
  });
});
