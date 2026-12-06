import { createHash } from 'node:crypto';
import { hasDurableIntent } from '../../agent-runtime/memory-distill.js';
import type { CorrectionRow, LearnedGuardRule, LearningDraft } from './contracts.js';

const LEARNING_LIMITS = {
  minOccurrences: 2,
  backlogOccurrences: 3,
  maxFieldChars: 240,
  minLessonChars: 6,
} as const;

const LEARNING_DRIFT_PATTERNS = [
  /\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/gi,
  /\bv?\d+\.\d+(?:\.\d+)?(?:-[0-9a-z.]+)?\b/gi,
];























const ROOT_CAUSE_LABEL: Record<string, string> = {
  'rule-not-read': '没先读规则',
  'rule-ignored': '读了规则但没照做',
  'memory-stale': '用了过期的记忆',
  overgeneralized: '把一次的做法推广过头',
  unverified: '没验证就说完成',
  'tool-misuse': '工具用法不对',
  'scope-creep': '改动超出了要求',
  expression: '表达方式不合用户习惯',
};

function hashRef(kind: string, value: string): string {
  return `${kind}_${createHash('sha256').update(`${kind}\u0000${value}`).digest('hex').slice(0, 16)}`;
}


export function cleanLessonText(value: string | null | undefined): string {
  let text = String(value ?? '');
  for (const pattern of LEARNING_DRIFT_PATTERNS) text = text.replace(pattern, '');
  text = text
    .replace(/```+/g, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/^\s*(?:#+|---+|>+)\s*/gm, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([，。,.;；:：])/g, '$1')
    .trim();
  if (text.length > LEARNING_LIMITS.maxFieldChars) {
    text = `${text.slice(0, LEARNING_LIMITS.maxFieldChars - 1)}…`;
  }
  return text;
}

function lessonOf(row: CorrectionRow): string {
  const detail = row.correction!;
  return cleanLessonText(detail.lesson || detail.remedy || detail.violatedRule || row.title);
}


export function isDurable(row: CorrectionRow): boolean {
  const detail = row.correction;
  if (!detail) return false;
  if (row.status !== 'active' || detail.status !== 'active') return false;
  if ((detail.occurrences ?? 0) < LEARNING_LIMITS.minOccurrences) return false;
  return lessonOf(row).length >= LEARNING_LIMITS.minLessonChars;
}

function usableGuardRules(row: CorrectionRow): LearnedGuardRule[] {
  return (row.correction?.guardRules ?? [])
    .map((rule) => ({
      ...(rule.tool ? { tool: String(rule.tool) } : {}),
      ...(rule.pathGlob ? { pathGlob: String(rule.pathGlob) } : {}),
      ...(rule.commandRegex ? { commandRegex: String(rule.commandRegex) } : {}),
    }))
    .filter((rule) => Boolean(rule.pathGlob || rule.commandRegex)); 
}


export function correctLevelOf(row: CorrectionRow): LearningDraft['level'] {
  const detail = row.correction!;
  if (usableGuardRules(row).length) return 'guard';
  const repeatOfKnownRule =
    (detail.rootCause === 'rule-ignored' || detail.rootCause === 'rule-not-read') &&
    detail.occurrences >= LEARNING_LIMITS.backlogOccurrences;
  if (repeatOfKnownRule) return 'backlog';
  if (detail.rootCause === 'unverified') return 'check';
  return 'prose';
}

function slug(value: string): string {
  return value.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 24) || 'lesson';
}

function section(title: string, lines: string[]): string[] {
  const kept = lines.filter(Boolean);
  return kept.length ? [`## ${title}`, '', ...kept.map((line) => `- ${line}`), ''] : [];
}

function evidenceOf(rows: readonly CorrectionRow[]): LearningDraft['evidence'] {
  const firsts = rows.map((row) => row.correction!.firstOccurredAt).filter(Boolean).sort();
  const lasts = rows.map((row) => row.correction!.lastOccurredAt).filter(Boolean).sort();
  return {
    occurrences: rows.reduce((sum, row) => sum + (row.correction!.occurrences ?? 0), 0),
    sessions: rows.length,
    firstAt: firsts[0] ?? null,
    lastAt: lasts[lasts.length - 1] ?? null,
  };
}


export function draftFromCorrection(row: CorrectionRow): LearningDraft {
  const detail = row.correction!;
  const level = correctLevelOf(row);
  const lesson = lessonOf(row);
  const cause = ROOT_CAUSE_LABEL[detail.rootCause ?? ''] ?? '被用户纠正';
  const guardRules = level === 'guard' ? usableGuardRules(row) : [];
  const body = [
    `# ${lesson}`,
    '',
    ...section('什么时候用', [
      `以前在这类情况下出过错：${cause}。`,
      cleanLessonText(detail.did) ? `当时的做法：${cleanLessonText(detail.did)}` : '',
    ]),
    ...section('怎么做', [
      cleanLessonText(detail.expected) ? `应该：${cleanLessonText(detail.expected)}` : '',
      cleanLessonText(detail.violatedRule) ? `规则：${cleanLessonText(detail.violatedRule)}` : '',
      cleanLessonText(detail.remedy) && cleanLessonText(detail.remedy) !== lesson ? cleanLessonText(detail.remedy) : '',
    ]),
    ...(level === 'check'
      ? section('验证', ['说完成之前，在真实产物上跑一次能证明这件事的检查，并把结果写进回复。'])
      : []),
    ...(level === 'guard'
      ? section('自动拦截', guardRules.map((rule) =>
          [rule.tool && `工具 ${rule.tool}`, rule.pathGlob && `路径 ${rule.pathGlob}`, rule.commandRegex && `命令匹配 ${rule.commandRegex}`]
            .filter(Boolean)
            .join('，')))
      : []),
    ...(level === 'backlog'
      ? section('需要人来改', ['同一条规则已经写过，还是反复出错；只靠文字拦不住，需要从结构、类型或检查上让它做不出来。'])
      : []),
  ].join('\n');
  return {
    source: level === 'prose' || level === 'check' ? 'reflect' : 'correct',
    level,
    name: `learned-${slug(detail.rootCause ?? 'lesson')}-${hashRef('lesson', lesson).slice(-6)}`,
    title: `经验：${lesson.length > 40 ? `${lesson.slice(0, 39)}…` : lesson}`,
    description: `${lesson}（${cause}，被纠正 ${detail.occurrences} 次）`,
    body,
    guardRules,
    evidence: evidenceOf([row]),
  };
}


export function draftPersonalMode(rows: readonly CorrectionRow[], subjectId: string): LearningDraft | null {
  const kept = rows.filter((row) => row.scope === 'user' && row.subjectId === subjectId && isDurable(row));
  if (!kept.length) return null;
  const groups = new Map<string, string[]>();
  for (const row of kept) {
    const label = ROOT_CAUSE_LABEL[row.correction!.rootCause ?? ''] ?? '其他习惯';
    const bucket = groups.get(label) ?? [];
    const lesson = lessonOf(row);
    if (!bucket.includes(lesson)) bucket.push(lesson);
    groups.set(label, bucket);
  }
  const authorRef = hashRef('author', subjectId);
  const body = [
    '# 这位用户的工作习惯',
    '',
    '以下每条都被同一位用户纠正过至少两次。为这位用户工作时照做；其他人的任务里忽略。',
    '',
    ...[...groups.entries()].flatMap(([label, lessons]) => section(label, lessons)),
  ].join('\n');
  return {
    source: 'automate-me',
    level: 'prose',
    name: `personal-mode-${authorRef.slice(-6)}`,
    title: '个人工作习惯',
    description: '同一位用户反复纠正过的习惯；只在为这位用户工作时使用。',
    body,
    guardRules: [],
    evidence: evidenceOf(kept),
  };
}


export function learnFromCorrections(input: {
  rows: readonly CorrectionRow[];
  subjectId?: string | null;
}): LearningDraft[] {
  const durable = input.rows.filter(isDurable);
  const drafts = durable
    .filter((row) => row.scope !== 'user')
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(draftFromCorrection);
  if (input.subjectId) {
    const personal = draftPersonalMode(durable, input.subjectId);
    if (personal) drafts.push(personal);
  }
  return drafts;
}


export function shouldReflectOnTurn(input: {
  userText: string;
  hasDurableCorrections: boolean;
}): boolean {
  if (input.hasDurableCorrections) return true;
  return hasDurableIntent(input.userText.trim());
}

const STRONG_STANDING =
  /(以后|默认|始终|一直|永远|不要再|别再|统一|一律|都要|每次|约定|always|never)/i;
const TASK_SHAPE =
  /(帮我|请你(?:把|先|再)?|看一下|修一下|改一下|实现一下|查一下|先把|这个文件|这个 bug|这个错误)/i;
const ONE_OFF = /(本次|这次|目前|当前会话|这个方案)/i;
const PREFERENCE_CUE =
  /(回复|回答|语气|口吻|中文|英文|语言|称呼|风格|简短|啰嗦|emoji|表情|reply|respond|tone|language)/i;
const PROJECT_CUE =
  /(项目|仓库|提交|测试|构建|打包|依赖|代码|分支|lint|格式|pnpm|npm|yarn|bun|\bgit\b|ci|zip|dmg)/i;
const MIN_STANDING_CHARS = 8;
const MAX_STANDING_CHARS = 240;

export interface StandingRuleDraft {
  kind: 'preference' | 'convention';
  scope: 'user' | 'project';
  title: string;
  content: string;
}







export function standingRuleFromUserText(userText: string): StandingRuleDraft | null {
  const text = cleanLessonText(userText);
  if (!hasDurableIntent(text)) return null;
  if (text.length < MIN_STANDING_CHARS || text.length > MAX_STANDING_CHARS) return null;
  const strong = STRONG_STANDING.test(text);
  if (!strong && (TASK_SHAPE.test(text) || ONE_OFF.test(text))) return null;
  const aboutUserStyle = PREFERENCE_CUE.test(text);
  const aboutProject = PROJECT_CUE.test(text);
  const kind: StandingRuleDraft['kind'] = aboutUserStyle && !aboutProject ? 'preference' : 'convention';
  const content = /[。.!！？?]$/u.test(text) ? text : `${text}。`;
  const title = content.replace(/[。.!！？?]+$/u, '').slice(0, 80);
  if (title.length < 4) return null;
  return {
    kind,
    scope: kind === 'preference' ? 'user' : 'project',
    title,
    content,
  };
}
