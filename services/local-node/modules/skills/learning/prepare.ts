import { createHash } from 'node:crypto';
import type { LearnedGuardRule, LearningDraft, PreparedLearnedSkill } from './contracts.js';

import { sanitizeFields, sanitizeText, type SanitizeOptions } from './sanitize.js';

type PreparedLearnedSkillResult =
  | { ok: true; skill: PreparedLearnedSkill }
  | { ok: false; reasons: string[] };






function cleanGuardRules(rules: readonly LearnedGuardRule[], options: SanitizeOptions): {
  rules: LearnedGuardRule[];
  blocked: string[];
} {
  const kept: LearnedGuardRule[] = [];
  const blocked: string[] = [];
  for (const rule of rules) {
    let intact = true;
    for (const value of [rule.tool, rule.pathGlob, rule.commandRegex]) {
      if (!value) continue;
      const result = sanitizeText(value, options);
      if (!result.ok) {
        blocked.push(...result.reasons);
        intact = false;
      } else if (result.text !== value) {
        intact = false;
      }
    }
    if (intact) kept.push(rule);
  }
  return { rules: kept, blocked };
}

function contentDigestOf(parts: {
  name: string;
  level: string;
  body: string;
  guardRules: readonly LearnedGuardRule[];
}): string {
  return createHash('sha256')
    .update(JSON.stringify([parts.name, parts.level, parts.body, parts.guardRules]))
    .digest('hex')
    .slice(0, 32);
}

export function prepareLearnedSkill(draft: LearningDraft, options: SanitizeOptions = {}): PreparedLearnedSkillResult {
  const fields = sanitizeFields(
    { name: draft.name, title: draft.title, description: draft.description, body: draft.body },
    options,
  );
  if (!fields.ok) return { ok: false, reasons: fields.reasons };
  const guards = cleanGuardRules(draft.guardRules, options);
  if (guards.blocked.length) return { ok: false, reasons: [...new Set(guards.blocked)] };
  const level = draft.level === 'guard' && guards.rules.length === 0 ? 'prose' : draft.level;
  const contentDigest = contentDigestOf({
    name: fields.fields.name,
    level,
    body: fields.fields.body,
    guardRules: guards.rules,
  });
  return { ok: true, skill: { ...draft, ...fields.fields, level, guardRules: guards.rules, contentDigest } };
}
