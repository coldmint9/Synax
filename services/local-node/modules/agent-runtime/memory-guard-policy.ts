import type {
  CorrectionEnforcement,
  CorrectionSeverity,
  GuardRule,
  GuardSpec,
} from '../../../../packages/memory/src/contracts.js';




















export type GuardAction = 'allow' | 'warn' | 'block';







export type GuardStage = 'none' | CorrectionEnforcement;

export const GUARD_NEUTRAL_COMMANDS: readonly string[] = [
  'ls -la',
  'git status',
  'npm test',
];


const OVERBROAD_GLOBS = new Set([
  '',
  '*',
  '**',
  '**/*',
  '/**',
  '/*',
  '?',
  '.',
  './*',
  '**/**',
]);

const OVERBROAD_REGEX_SOURCES = new Set([
  '',
  '.',
  '.*',
  '.+',
  '^',
  '$',
  '^$',
  '^.*',
  '.*$',
  '^.*$',
  '^.+$',
  '(.*)',
]);

const ENFORCEMENT_RANK: Record<CorrectionEnforcement, number> = {
  advise: 0,
  require: 1,
  block: 2,
};

const SEVERITY_RANK: Record<CorrectionSeverity, number> = {
  low: 0,
  medium: 1,
  high: 2,
};






export function enforcementForOccurrences(
  occurrences: number,
): CorrectionEnforcement {
  if (!Number.isFinite(occurrences) || occurrences <= 1) return 'advise';
  if (occurrences === 2) return 'require';
  return 'block';
}

export function stricterEnforcement(
  a: CorrectionEnforcement,
  b: CorrectionEnforcement,
): CorrectionEnforcement {
  return ENFORCEMENT_RANK[a] >= ENFORCEMENT_RANK[b] ? a : b;
}

export function stricterSeverity(
  a: CorrectionSeverity,
  b: CorrectionSeverity,
): CorrectionSeverity {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}

function enforcementRank(value: CorrectionEnforcement): number {
  return ENFORCEMENT_RANK[value] ?? 0;
}



export function isOverbroadGlob(glob: string): boolean {
  return OVERBROAD_GLOBS.has(glob.trim());
}


export function isOverbroadCommandRegex(source: string): boolean {
  const trimmed = source.trim();
  if (OVERBROAD_REGEX_SOURCES.has(trimmed)) return true;
  let regex: RegExp;
  try {
    regex = new RegExp(trimmed);
  } catch {
    
    return true;
  }
  return GUARD_NEUTRAL_COMMANDS.every((command) => regex.test(command));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}


export function globToRegExp(glob: string): RegExp {
  let out = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === '*' && glob[index + 1] === '*') {
      if (glob[index + 2] === '/') {
        out += '(?:.*/)?';
        index += 2;
      } else {
        out += '.*';
        index += 1;
      }
      continue;
    }
    if (char === '*') {
      out += '[^/]*';
      continue;
    }
    if (char === '?') {
      out += '[^/]';
      continue;
    }
    out += escapeRegExp(char);
  }
  return new RegExp(`^${out}$`, 'i');
}





export function normalizeGuardRules(rules: unknown): GuardRule[] {
  if (!Array.isArray(rules)) return [];
  const out: GuardRule[] = [];
  const seen = new Set<string>();
  for (const entry of rules) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const tool = typeof record.tool === 'string' ? record.tool.trim() : '';
    const pathGlob =
      typeof record.pathGlob === 'string' ? record.pathGlob.trim() : '';
    const commandRegex =
      typeof record.commandRegex === 'string' ? record.commandRegex.trim() : '';
    if (tool && (tool === '*' || tool === '.*' || tool.toLowerCase() === 'any')) {
      continue;
    }
    if (pathGlob && isOverbroadGlob(pathGlob)) continue;
    if (commandRegex && isOverbroadCommandRegex(commandRegex)) continue;
    if (!tool && !pathGlob && !commandRegex) continue;
    const rule: GuardRule = {
      ...(tool ? { tool } : {}),
      ...(pathGlob ? { pathGlob } : {}),
      ...(commandRegex ? { commandRegex } : {}),
    };
    const key = JSON.stringify(rule);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(rule);
    if (out.length >= 8) break;
  }
  return out;
}



export interface CompiledGuardRule {
  source: GuardRule;
  tool: string | null;
  pathGlob: RegExp | null;
  commandRegex: RegExp | null;
}

export interface CompiledGuard {
  id: string;
  statement: string;
  severity: CorrectionSeverity;
  
  enforcement: CorrectionEnforcement;
  declaredEnforcement: CorrectionEnforcement;
  occurrences: number;
  rules: CompiledGuardRule[];
  
  downgraded: boolean;
}

function compileRule(rule: GuardRule): CompiledGuardRule {
  return {
    source: rule,
    tool: rule.tool ? rule.tool.trim().toLowerCase() : null,
    pathGlob: rule.pathGlob ? globToRegExp(rule.pathGlob.trim()) : null,
    commandRegex: rule.commandRegex ? new RegExp(rule.commandRegex) : null,
  };
}

export function compileGuardSpecs(
  specs: readonly GuardSpec[],
): CompiledGuard[] {
  return specs.map((spec) => {
    const declared = normalizeGuardRules(spec.rules);
    const enforceable = declared.length > 0;
    return {
      id: spec.id,
      statement: spec.statement,
      severity: spec.severity,
      enforcement: enforceable ? spec.enforcement : 'advise',
      declaredEnforcement: spec.enforcement,
      occurrences: spec.occurrences,
      rules: declared.map(compileRule),
      downgraded: !enforceable,
    };
  });
}











export function toolCallPaths(args: unknown): string[] {
  if (!args || typeof args !== 'object') return [];
  const record = args as Record<string, unknown>;
  const paths: string[] = [];
  for (const key of ['path', 'file_path', 'file', 'target', 'source', 'destination']) {
    const value = record[key];
    if (typeof value === 'string' && value) paths.push(value);
  }
  for (const key of ['paths', 'files']) {
    const value = record[key];
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === 'string' && entry) paths.push(entry);
      }
    }
  }
  const changes = record.changes;
  if (Array.isArray(changes)) {
    for (const entry of changes) {
      if (!entry || typeof entry !== 'object') continue;
      const candidate = (entry as Record<string, unknown>).path;
      if (typeof candidate === 'string' && candidate) paths.push(candidate);
    }
  }
  return paths;
}

export function toolCallCommand(args: unknown): string | null {
  if (!args || typeof args !== 'object') return null;
  const record = args as Record<string, unknown>;
  if (typeof record.command === 'string' && record.command.trim()) {
    return record.command;
  }
  if (Array.isArray(record.argv)) {
    const parts = record.argv.filter(
      (part): part is string => typeof part === 'string',
    );
    if (parts.length) return parts.join(' ');
  }
  if (typeof record.script === 'string' && record.script.trim()) {
    return record.script;
  }
  return null;
}

function globMatches(glob: RegExp, path: string): boolean {
  if (glob.test(path)) return true;
  const base = path.split(/[\\/]/).pop() ?? path;
  return base !== path && glob.test(base);
}

export function ruleMatches(
  rule: CompiledGuardRule,
  toolId: string,
  args: unknown,
): boolean {
  if (!rule.tool && !rule.pathGlob && !rule.commandRegex) return false;
  if (rule.tool && rule.tool !== toolId.toLowerCase()) return false;
  if (rule.pathGlob) {
    const paths = toolCallPaths(args);
    if (!paths.length) return false;
    const glob = rule.pathGlob;
    if (!paths.some((path) => globMatches(glob, path))) return false;
  }
  if (rule.commandRegex) {
    const command = toolCallCommand(args);
    if (!command) return false;
    if (!rule.commandRegex.test(command)) return false;
  }
  return true;
}


export function guardMatchesAction(
  spec: Pick<GuardSpec, 'rules'>,
  action: { toolId: string; args: unknown },
): boolean {
  const rules = normalizeGuardRules(spec.rules).map(compileRule);
  return rules.some((rule) => ruleMatches(rule, action.toolId, action.args));
}



export interface GuardEvaluationInput {
  projectId: string;
  subjectId?: string | null;
  toolId: string;
  args?: unknown;
  specs: readonly GuardSpec[];
}

export interface GuardMatch {
  id: string;
  statement: string;
  severity: CorrectionSeverity;
  enforcement: CorrectionEnforcement;
  occurrences: number;
  rules: GuardRule[];
}

export interface GuardEvaluation {
  
  action: GuardAction;
  
  stage: GuardStage;
  guardId: string | null;
  statement: string | null;
  severity: CorrectionSeverity | null;
  enforcement: CorrectionEnforcement | null;
  occurrences: number;
  
  matches: GuardMatch[];
  reason: string | null;
  
  alternative: string | null;
  
  downgraded: boolean;
}

export const ALLOW_EVALUATION: GuardEvaluation = {
  action: 'allow',
  stage: 'none',
  guardId: null,
  statement: null,
  severity: null,
  enforcement: null,
  occurrences: 0,
  matches: [],
  reason: null,
  alternative: null,
  downgraded: false,
};

function actionFor(enforcement: CorrectionEnforcement): GuardAction {
  
  return enforcement === 'advise' ? 'warn' : 'block';
}

function alternativeFor(guard: CompiledGuard, toolId: string): string {
  const rule = guard.rules[0]?.source;
  if (rule?.commandRegex) {
    return `不改用途：先用只读工具确认现状（rg / file.read），或调整命令满足「${guard.statement}」后再执行。`;
  }
  if (rule?.pathGlob) {
    return `避开 ${rule.pathGlob} 覆盖的文件，改为最小改动；确需变更时先说明理由并确认「${guard.statement}」。`;
  }
  if (rule?.tool && rule.tool !== toolId) {
    return `不要用 ${toolId} 完成该动作，改用 ${rule.tool}，或按「${guard.statement}」换一种做法。`;
  }
  return `先按「${guard.statement}」调整动作再重试，或向用户确认该约束是否仍然有效。`;
}

export function evaluateGuards(input: GuardEvaluationInput): GuardEvaluation {
  if (!input.specs.length) return ALLOW_EVALUATION;
  const toolId = input.toolId.toLowerCase();

  const hits: Array<{ guard: CompiledGuard; rules: GuardRule[] }> = [];
  for (const guard of compileGuardSpecs(input.specs)) {
    const matched = guard.rules.filter((rule) =>
      ruleMatches(rule, toolId, input.args),
    );
    if (!matched.length) continue;
    hits.push({ guard, rules: matched.map((rule) => rule.source) });
  }
  if (!hits.length) return ALLOW_EVALUATION;

  hits.sort((a, b) => {
    const enforcement =
      enforcementRank(b.guard.enforcement) - enforcementRank(a.guard.enforcement);
    if (enforcement) return enforcement;
    const severity =
      SEVERITY_RANK[b.guard.severity] - SEVERITY_RANK[a.guard.severity];
    if (severity) return severity;
    if (a.guard.occurrences !== b.guard.occurrences) {
      return b.guard.occurrences - a.guard.occurrences;
    }
    if (a.guard.rules.length !== b.guard.rules.length) {
      return b.guard.rules.length - a.guard.rules.length;
    }
    return a.guard.id.localeCompare(b.guard.id);
  });

  const winner = hits[0].guard;
  const action = actionFor(winner.enforcement);
  const repeat = winner.occurrences > 1 ? ` x${winner.occurrences}` : '';
  return {
    action,
    stage: winner.enforcement,
    guardId: winner.id,
    statement: winner.statement,
    severity: winner.severity,
    enforcement: winner.enforcement,
    occurrences: winner.occurrences,
    matches: hits.map(({ guard, rules }) => ({
      id: guard.id,
      statement: guard.statement,
      severity: guard.severity,
      enforcement: guard.enforcement,
      occurrences: guard.occurrences,
      rules,
    })),
    reason: `记忆守卫[${winner.severity}/${winner.enforcement}${repeat}] 命中 ${input.toolId}：${winner.statement}`,
    alternative: action === 'block' ? alternativeFor(winner, input.toolId) : null,
    downgraded: winner.downgraded,
  };
}



export interface MemoryGuardQuery {
  projectId: string;
  subjectId?: string | null;
  toolId: string;
  args: unknown;
}

export type MemoryGuardEvaluator = (query: MemoryGuardQuery) => GuardEvaluation;

let evaluator: MemoryGuardEvaluator | null = null;


export function setMemoryGuardEvaluator(
  next: MemoryGuardEvaluator | null,
): void {
  evaluator = next;
}

export function memoryGuardPortWired(): boolean {
  return evaluator !== null;
}







export function evaluateToolGuards(query: MemoryGuardQuery): GuardEvaluation {
  if (!evaluator) return ALLOW_EVALUATION;
  try {
    return evaluator(query);
  } catch {
    return ALLOW_EVALUATION;
  }
}


export function resetMemoryGuardPort(): void {
  evaluator = null;
}
