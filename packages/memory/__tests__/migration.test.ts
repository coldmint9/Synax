import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MemoryRecord } from '../src/contracts.js';
import { planLegacyPreferenceReclassification } from '../src/migration.js';
import { MemoryService } from '../src/service.js';

const NOW = '2026-11-07T00:00:00.000Z';
const roots: string[] = [];

function root(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'synax-memory-migration-'));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function record(id: string, overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id,
    schema: 1,
    projectId: 'proj_test',
    kind: 'preference',
    title: `标题 ${id}`,
    content: `内容 ${id}`,
    tags: [],
    confidence: 0.8,
    key: id,
    origin: { source: 'distilled', sessionId: null, runId: null, stepId: null, toolCallId: null },
    supersedes: [],
    stats: { retrievals: 0, lastRetrievedAt: null, accepted: 0, rejected: 0 },
    status: 'active',
    createdAt: '2026-11-03T00:00:00.000Z',
    updatedAt: '2026-11-03T00:00:00.000Z',
    expiresAt: null,
    ...overrides,
  };
}

describe('planLegacyPreferenceReclassification', () => {
  it('moves a pre-scope preference row to the user profile without editing the fact', () => {
    const legacy = record('mem_legacy');
    const plan = planLegacyPreferenceReclassification({
      records: [legacy],
      subjectId: 'local',
      now: NOW,
    });

    expect(plan.duplicates).toEqual([]);
    expect(plan.records).toHaveLength(1);
    const migrated = plan.records[0];
    expect(migrated.id).toBe('mem_legacy');
    expect(migrated.scope).toBe('user');
    expect(migrated.subjectId).toBe('local');
    expect(migrated.facet).toBe('preference');
    expect(migrated.title).toBe(legacy.title);
    expect(migrated.content).toBe(legacy.content);
    expect(migrated.confidence).toBe(legacy.confidence);
    expect(migrated.createdAt).toBe(legacy.createdAt);
    expect(migrated.key).toBe(legacy.key);
    expect(migrated.updatedAt).toBe(NOW);
  });

  it('leaves every row alone that is not a live pre-scope preference', () => {
    const plan = planLegacyPreferenceReclassification({
      records: [
        record('mem_decision', { kind: 'decision' }),
        record('mem_faceted', { facet: 'preference' }),
        record('mem_owned', { scope: 'user', subjectId: 'local', facet: 'preference' }),
        record('mem_project_owner', { scope: 'project' }),
        record('mem_archived', { status: 'archived' }),
        record('mem_superseded', { status: 'superseded' }),
      ],
      subjectId: 'local',
      now: NOW,
    });

    expect(plan.records).toEqual([]);
    expect(plan.duplicates).toEqual([]);
  });

  it('reports a row as duplicate when the subject already owns its key', () => {
    const legacy = record('mem_legacy');
    const twin = record('mem_twin', {
      scope: 'user',
      subjectId: 'local',
      facet: 'preference',
      key: legacy.key,
    });

    const plan = planLegacyPreferenceReclassification({
      records: [legacy, twin],
      subjectId: 'local',
      now: NOW,
    });

    expect(plan.records).toEqual([]);
    expect(plan.duplicates.map((item) => item.id)).toEqual(['mem_legacy']);
  });

  it('does not count another subject or a retired row as the owner', () => {
    const legacy = record('mem_legacy');
    const otherSubject = record('mem_other', {
      scope: 'user',
      subjectId: 'someone-else',
      key: legacy.key,
    });
    const retired = record('mem_retired', {
      scope: 'user',
      subjectId: 'local',
      status: 'superseded',
      key: legacy.key,
    });

    const plan = planLegacyPreferenceReclassification({
      records: [legacy, otherSubject, retired],
      subjectId: 'local',
      now: NOW,
    });

    expect(plan.records.map((item) => item.id)).toEqual(['mem_legacy']);
    expect(plan.duplicates).toEqual([]);
  });

  it('is idempotent: a second plan over its own output finds nothing', () => {
    const first = planLegacyPreferenceReclassification({
      records: [record('mem_legacy')],
      subjectId: 'local',
      now: NOW,
    });

    const second = planLegacyPreferenceReclassification({
      records: first.records,
      subjectId: 'local',
      now: '2026-11-08T00:00:00.000Z',
    });

    expect(second.records).toEqual([]);
  });

  it('requires a subject', () => {
    expect(
      planLegacyPreferenceReclassification({
        records: [record('mem_legacy')],
        subjectId: '   ',
        now: NOW,
      }),
    ).toEqual({ records: [], duplicates: [] });
  });
});

describe('MemoryService.reclassifyLegacyPreferences', () => {
  function candidate(title: string, extra: Record<string, unknown> = {}) {
    return {
      projectId: 'proj_test',
      kind: 'preference' as const,
      title,
      content: `${title} 的完整内容`,
      confidence: 0.9,
      origin: {
        source: 'agent' as const,
        sessionId: null,
        runId: null,
        stepId: null,
        toolCallId: null,
      },
      ...extra,
    };
  }

  it('makes the legacy preference render in the user profile', () => {
    const service = new MemoryService({ rootDir: root() });
    service.open();
    const written = service.write(candidate('回复先给结论'));
    expect(written.status).toBe('created');
    if (written.status === 'rejected') throw new Error(written.reason);
    const id = written.record.id;

    expect(service.profile('user', 'local')).toBeNull();

    const result = service.reclassifyLegacyPreferences('local');
    expect(result).toMatchObject({ reclassified: 1, duplicates: 0, readOnly: false });
    expect(result.ids).toEqual([id]);

    const migrated = service.get(id)!;
    expect(migrated.scope).toBe('user');
    expect(migrated.subjectId).toBe('local');
    expect(migrated.facet).toBe('preference');

    const section = service.profile('user', 'local')!;
    expect(section.id).toBe('user-profile');
    expect(section.content.startsWith('用户画像\n')).toBe(true);
    expect(section.content).toContain('[preference] 回复先给结论');
    expect(section.ids).toContain(id);
    service.close();
  });

  it('applies only the reviewed ids', () => {
    const service = new MemoryService({ rootDir: root() });
    service.open();
    const first = service.write(candidate('回复先给结论'));
    const second = service.write(candidate('默认用 pnpm'));
    if (first.status === 'rejected' || second.status === 'rejected') {
      throw new Error('seed failed');
    }

    const result = service.reclassifyLegacyPreferences('local', {
      only: [first.record.id],
    });

    expect(result).toMatchObject({ reclassified: 1, duplicates: 0, readOnly: false });
    expect(result.ids).toEqual([first.record.id]);
    expect(service.get(first.record.id)!.scope).toBe('user');
    expect(service.get(second.record.id)!.scope).toBeUndefined();
    service.close();
  });

  it('is a no-op on the second run', () => {
    const service = new MemoryService({ rootDir: root() });
    service.open();
    service.write(candidate('默认用 pnpm'));
    expect(service.reclassifyLegacyPreferences('local').reclassified).toBe(1);
    expect(service.reclassifyLegacyPreferences('local')).toMatchObject({
      reclassified: 0,
      duplicates: 0,
    });
    service.close();
  });

  it('does not own rows the classification already placed elsewhere', () => {
    const service = new MemoryService({ rootDir: root() });
    service.open();
    service.write(candidate('项目内约定', { kind: 'convention' }));
    service.write(candidate('已分类偏好', { scope: 'user', subjectId: 'local', facet: 'preference' }));

    expect(service.reclassifyLegacyPreferences('local').reclassified).toBe(0);
    service.close();
  });

  it('refuses to write through a read-only store', () => {
    const dir = root();
    const writer = new MemoryService({ rootDir: dir });
    writer.open();
    writer.write(candidate('回复先给结论'));
    writer.close();

    const reader = new MemoryService({ rootDir: dir, readOnly: true });
    reader.open();
    expect(reader.reclassifyLegacyPreferences('local')).toMatchObject({
      reclassified: 0,
      readOnly: true,
    });
    reader.close();
  });
});
