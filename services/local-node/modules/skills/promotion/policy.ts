import type { PromotionPlanEntry, RunDigest } from './contracts.js';
import { fingerprintOf } from './digest.js';








export const MIN_SESSIONS = 3;
export const MAX_AUTO_SKILLS_PER_PROJECT = 3;

const SLUG_MAX_CHARS = 40;

function slugOf(tools: readonly string[]): string {
  const slug = tools.join('-').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase();
  return slug.slice(0, SLUG_MAX_CHARS) || 'workflow';
}





export function autoSkillNameOf(tools: readonly string[]): string {
  return `auto-${slugOf(tools)}-${fingerprintOf(tools).slice(0, 6)}`;
}

export function clusterDigests(
  digests: readonly RunDigest[],
): Map<string, RunDigest[]> {
  const clusters = new Map<string, RunDigest[]>();
  for (const digest of digests) {
    const bucket = clusters.get(digest.fingerprint) ?? [];
    bucket.push(digest);
    clusters.set(digest.fingerprint, bucket);
  }
  return clusters;
}

export interface PromotionPolicyInput {
  digests: readonly RunDigest[];
  
  existingNames: ReadonlySet<string>;
  
  installedAuto: number;
  maxSkills?: number;
}

export function planPromotions(input: PromotionPolicyInput): PromotionPlanEntry[] {
  const maxSkills = input.maxSkills ?? MAX_AUTO_SKILLS_PER_PROJECT;
  const clusters = clusterDigests(input.digests);
  const entries: PromotionPlanEntry[] = [];
  let budget = Math.max(0, maxSkills - input.installedAuto);

  const ordered = [...clusters.values()].sort((a, b) =>
    b[b.length - 1]!.createdAt.localeCompare(a[a.length - 1]!.createdAt),
  );

  for (const cluster of ordered) {
    const latest = [...cluster].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]!;
    const sessions = [...new Set(cluster.map((digest) => digest.sessionId))];
    const name = autoSkillNameOf(latest.tools);
    const base: PromotionPlanEntry = {
      fingerprint: latest.fingerprint,
      name,
      tools: latest.tools,
      sessions,
      action: 'skip',
    };

    if (sessions.length < MIN_SESSIONS) {
      entries.push({ ...base, reason: `sessions ${sessions.length} < ${MIN_SESSIONS}` });
      continue;
    }
    if (latest.tools.every(tool => tool === 'rg' || tool === 'file.read')) {
      entries.push({ ...base, reason: 'generic search and read sequence' });
      continue;
    }
    if (cluster.some((digest) => !digest.clean)) {
      entries.push({ ...base, reason: 'cluster contains a corrected run' });
      continue;
    }
    if (input.existingNames.has(name)) {
      entries.push({ ...base, reason: 'name already taken' });
      continue;
    }
    if (budget <= 0) {
      entries.push({ ...base, reason: `project already holds ${maxSkills} auto skills` });
      continue;
    }
    budget -= 1;
    entries.push({ ...base, action: 'promote' });
  }

  return entries;
}
