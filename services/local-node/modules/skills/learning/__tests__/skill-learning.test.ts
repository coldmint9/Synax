import fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CorrectionRow } from '../contracts.js';
import { prepareLearnedSkill } from '../prepare.js';
import { correctLevelOf, draftPersonalMode, isDurable, learnFromCorrections, shouldReflectOnTurn, standingRuleFromUserText } from '../learn.js';
import { sanitizeText } from '../sanitize.js';
import { persistLearnedSkill, LEARNED_RECORD_FILE } from '../persist.js';
import { learnProjectSkills, standingMemoryCandidateFromTurn } from '../../../../composition/skill-learning.js';

import { shouldDistillTurn } from '../../../agent-runtime/memory-distill.js';

const roots: string[] = [];
function root(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'synax-learning-'));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const NOW = '2026-11-26T12:00:00.000Z';

function row(id: string, overrides: Partial<NonNullable<CorrectionRow['correction']>> = {}, extra: Partial<CorrectionRow> = {}): CorrectionRow {
  return {
    id,
    projectId: 'proj-1',
    scope: 'project',
    title: '改完要跑测试',
    status: 'active',
    ...extra,
    correction: {
      status: 'active',
      severity: 'medium',
      cause: 'user',
      enforcement: 'advise',
      occurrences: 2,
      firstOccurredAt: '2026-11-01T00:00:00.000Z',
      lastOccurredAt: '2026-11-20T00:00:00.000Z',
      remedy: null,
      rootCause: 'scope-creep',
      lesson: '只改用户点名的文件，不顺手重构别的模块',
      expected: '只改点名的文件',
      did: '顺手改了三个无关模块',
      violatedRule: '不要顺手重构',
      guardRules: [],
      ...overrides,
    },
  };
}

describe('sanitizer', () => {
  it('replaces paths, addresses and accounts with plain placeholders', () => {
    const result = sanitizeText(
      '改 /Users/fixture-user/workspace/app/src/a.ts 和 ~/notes/x.md，联系 dev@corp.example.com，' +
        '服务在 http://api.fixture.internal:8080/v1 和 10.2.3.4:9000，用户名: fixture-user，手机 14000000000',
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).not.toMatch(/fixture-user|corp\.example|fixture\.internal|10\.2\.3\.4|14000000000/);
    expect(result.text).toContain('<路径>');
    expect(result.text).toContain('<内部地址>');
    expect(result.redactions['absolute-path']).toBe(1);
  });

  it('keeps anything with a secret or personal number local and never quotes it', () => {
    const cases = [
      'token: ghp_abcdefghijklmnopqrstuvwxyz0123',
      '-----BEGIN RSA PRIVATE KEY-----',
      'password = hunter2hunter2',
      '密码：Abc123456',
      'curl https://bot:s3cr3t@git.example.com/repo',
      'Authorization: Bearer abcdefghijklmnop1234',
      '身份证 110101199003074514',
      '卡号 4111 1111 1111 1111',
      'blob Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MEFCQ0RFRkdISUpL',
    ];
    for (const text of cases) {
      const result = sanitizeText(text);
      expect(result.ok, text).toBe(false);
      if (!result.ok) expect(result.reasons.join(' ')).not.toMatch(/hunter2|s3cr3t|ghp_|4111|110101/);
    }
  });

  it('blocks configured customer names and internal domains', () => {
    expect(sanitizeText('给 Acme Bank 的报表', { customerTerms: ['acme bank'] }).ok).toBe(false);
    const result = sanitizeText('看 build.mycorp.cn 的日志', { internalDomains: ['mycorp.cn'] });
    expect(result.ok && result.text).toBe('看 <内部地址> 的日志');
  });

  it('leaves ordinary engineering prose and generated skill names alone', () => {
    const text = '改完先跑 vitest，再看 skill-sharing 的 outbox 是否为空；套用 auto-rg-file-read-file-edit-bash-3f9a1c。';
    expect(sanitizeText(text)).toEqual({ ok: true, text, redactions: {} });
  });
});

describe('reflect / correct / automate-me', () => {
  it('keeps only lessons seen twice, still active, and not just drift', () => {
    expect(isDurable(row('a'))).toBe(true);
    expect(isDurable(row('b', { occurrences: 1 }))).toBe(false);
    expect(isDurable(row('c', { status: 'resolved' }))).toBe(false);
    expect(isDurable(row('d', { lesson: 'v1.2.3 abc1234f', remedy: null, violatedRule: null }, { title: '1.0' }))).toBe(false);
  });

  it('climbs correct\'s ladder: guard, then backlog for a repeat, then check, then prose', () => {
    expect(correctLevelOf(row('g', { guardRules: [{ tool: 'bash', commandRegex: 'git push' }] }))).toBe('guard');
    expect(correctLevelOf(row('t', { guardRules: [{ tool: 'bash' }] }))).toBe('prose');
    expect(correctLevelOf(row('b', { rootCause: 'rule-ignored', occurrences: 3 }))).toBe('backlog');
    expect(correctLevelOf(row('b2', { rootCause: 'rule-ignored', occurrences: 2 }))).toBe('prose');
    expect(correctLevelOf(row('u', { rootCause: 'unverified' }))).toBe('check');
    expect(correctLevelOf(row('p'))).toBe('prose');
  });

  it('folds one subject\'s own lessons into one personal draft without naming them', () => {
    const rows = [
      row('u1', { rootCause: 'expression', lesson: '回复用中文，少用列表' }, { scope: 'user', subjectId: 'fixture-user@corp' }),
      row('u2', { rootCause: 'expression', lesson: '先说结论再说过程' }, { scope: 'user', subjectId: 'fixture-user@corp' }),
      row('u3', { lesson: '别人的习惯不该混进来' }, { scope: 'user', subjectId: 'someone-else' }),
    ];
    const draft = draftPersonalMode(rows, 'fixture-user@corp');
    expect(draft?.source).toBe('automate-me');
    expect(draft?.body).toContain('先说结论再说过程');
    expect(draft?.body).not.toContain('别人的习惯');
    expect(JSON.stringify(draft)).not.toContain('fixture-user@corp');
    const drafts = learnFromCorrections({ rows: [...rows, row('p1')], subjectId: 'fixture-user@corp' });
    expect(drafts.map((d) => d.source)).toEqual(['reflect', 'automate-me']);
  });
});

describe('prepared skill', () => {
  it('drops a guard rule that only made sense with a local path, and falls back to prose', () => {
    const [draft] = learnFromCorrections({
      rows: [row('g', { guardRules: [{ pathGlob: '/Users/fixture-user/app/*.lock' }] })],
    });
    const result = prepareLearnedSkill(draft!);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.skill.guardRules).toEqual([]);
    expect(result.skill.level).toBe('prose');
    expect(result.skill.body).not.toContain('/Users/fixture-user');
  });

  it('is stable across runs and refuses a draft that carries a secret', () => {
    const [draft] = learnFromCorrections({ rows: [row('p')] });
    const a = prepareLearnedSkill(draft!);
    const b = prepareLearnedSkill(draft!, {});
    expect(a.ok && b.ok && a.skill.contentDigest === b.skill.contentDigest).toBe(true);
    const leaked = prepareLearnedSkill({ ...draft!, body: `${draft!.body}\napi_key=sk-abcdefghijklmnopqrstuvwx` });
    expect(leaked.ok).toBe(false);
  });
});

describe('persist learned skills', () => {
  it('writes sanitized reflect and personal-mode drafts into the project skills directory, and leaves auto and held drafts alone', async () => {
    const workDir = root();
    const rows = [
      row('p'),
      row('u1', { rootCause: 'expression', lesson: '回复用中文，少用列表' }, { scope: 'user', subjectId: 'local' }),
      row('s', { lesson: '部署前先确认 token=ghp_abcdefghijklmnopqrstuvwxyz0123 有效' }),
    ];
    learnProjectSkills(workDir, rows, 'local');
    const skillsRoot = path.join(workDir, '.synax', 'skills');
    const names = fs.readdirSync(skillsRoot).sort();
    expect(names.some((name) => name.startsWith('learned-'))).toBe(true);
    expect(names.some((name) => name.startsWith('personal-mode-'))).toBe(true);
    expect(names.some((name) => name.includes('ghp_') || fs.existsSync(path.join(skillsRoot, name, 'SKILL.md')) && fs.readFileSync(path.join(skillsRoot, name, 'SKILL.md'), 'utf8').includes('ghp_'))).toBe(false);
    const learned = names.find((name) => name.startsWith('learned-'))!;
    const markdown = fs.readFileSync(path.join(skillsRoot, learned, 'SKILL.md'), 'utf8');
    const record = JSON.parse(fs.readFileSync(path.join(skillsRoot, learned, LEARNED_RECORD_FILE), 'utf8')) as { source: string };
    expect(markdown).toContain('injection: on-demand');
    expect(markdown).toContain('required-capabilities: []');
    expect(markdown).toContain('只改用户点名的文件');
    expect(record.source).toBe('reflect');

    
    learnProjectSkills(workDir, rows, 'local');
    expect(fs.readdirSync(skillsRoot).filter((name) => name.startsWith('learned-'))).toHaveLength(1);
  });

  it('does not overwrite a skill directory it did not create', () => {
    const workDir = root();
    const name = 'learned-owned-by-person';
    const dir = path.join(workDir, '.synax', 'skills', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: x\ndescription: hand written\n---\n\nkeep me\n');
    const envelope = {
      contentDigest: 'digest-1',
      source: 'reflect' as const,
      level: 'prose' as const,
      name,
      title: 'should not land',
      description: 'should not land',
      body: '# overwritten',
      guardRules: [],
      evidence: { occurrences: 2, sessions: 1, firstAt: null, lastAt: null },
    };
    expect(persistLearnedSkill(workDir, envelope, NOW)).toBe('skipped');
    expect(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')).toContain('keep me');
  });
});

describe('reflect gate and standing rules', () => {
  const longReply =
    '结论：本地记忆写入链路已验证，索引在 1 ms 内重建，落盘为 memory/records/000001.jsonl。实践上每次都要先核对写入结果。';

  it('does not open reflect just because the assistant reply is long', () => {
    const userText = '现在本地memory能正常工作了吗';
    expect(shouldDistillTurn({ userText, assistantText: longReply })).toBe(true);
    expect(shouldReflectOnTurn({ userText, hasDurableCorrections: false })).toBe(false);
    expect(standingRuleFromUserText(userText)).toBeNull();
    expect(
      standingMemoryCandidateFromTurn({
        projectId: 'proj-1',
        subjectId: 'local',
        sessionId: 'sess_1',
        runId: 'run_1',
        userText,
      }),
    ).toBeNull();
  });

  it('opens reflect for a standing user instruction or for durable corrections, not for a short task', () => {
    expect(shouldReflectOnTurn({ userText: '以后统一用中文回复。', hasDurableCorrections: false })).toBe(true);
    expect(shouldReflectOnTurn({ userText: '提交前必须跑定向测试。', hasDurableCorrections: false })).toBe(true);
    expect(shouldReflectOnTurn({ userText: '好', hasDurableCorrections: true })).toBe(true);
    expect(shouldReflectOnTurn({ userText: '好', hasDurableCorrections: false })).toBe(false);
    expect(shouldReflectOnTurn({ userText: '帮我看一下这个报错', hasDurableCorrections: false })).toBe(false);
  });

  it('writes a real preference or convention from the user text, never a distilled origin', () => {
    const preference = standingMemoryCandidateFromTurn({
      projectId: 'proj-1',
      subjectId: 'local',
      sessionId: 'sess_1',
      runId: 'run_1',
      userText: '以后统一用中文回复。',
    });
    expect(preference).toMatchObject({
      projectId: 'proj-1',
      kind: 'preference',
      scope: 'user',
      subjectId: 'local',
      facet: 'preference',
      origin: { source: 'agent', sessionId: 'sess_1', runId: 'run_1' },
    });
    expect(preference?.origin.source).not.toBe('distilled');
    expect(preference?.content).toContain('中文');

    const convention = standingRuleFromUserText('以后不要用 ZIP 打包。');
    expect(convention).toMatchObject({ kind: 'convention', scope: 'project' });
    expect(standingRuleFromUserText('提交前必须跑定向测试。')).toMatchObject({
      kind: 'convention',
      scope: 'project',
    });
  });

  it('does not write a memory from a one-off task that merely mentions a weak cue', () => {
    expect(standingRuleFromUserText('注意看一下这个报错')).toBeNull();
    expect(standingRuleFromUserText('我决定用这个方案')).toBeNull();
    expect(standingRuleFromUserText('帮我修一下必须先合进去的 PR')).toBeNull();
  });
});

