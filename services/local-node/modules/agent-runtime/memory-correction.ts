import type {
  CorrectionInput,
  CorrectionRootCause,
  CorrectionEvidence,
  MemoryFacet,
  MemoryRecord,
  MemoryScope,
  MemoryWriteCandidate,
  MemoryWriteResult,
} from '../../../../packages/memory/src/contracts.js';
import { isGeneralGuidanceText } from '../../../../packages/memory/src/quality.js';
import { requestParentMemoryWrite } from '../../infrastructure/runtime/ipc/memory-write-request.js';
import { logger } from '../../infrastructure/runtime/logger.js';
import {
  analyzeCorrectionWithModel,
  type CorrectionAnalysis,
  type CorrectionMessage,
  type CorrectionModelDeps,
  type CorrectionModelInput,
} from './memory-correction-model.js';
import { enforcementForOccurrences } from './memory-guard-policy.js';
import { sessionHooks } from './session-hooks.js';


















export type CorrectionDetectionVerdict = 'explicit' | 'ambiguous' | 'none';

export interface CorrectionDetectionResult {
  verdict: CorrectionDetectionVerdict;
  
  signals: string[];
  
  quote: string;
  
  bottomLine: boolean;
}


const EXPLICIT_MARKERS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'negation', pattern: /不对|不是这样|不是这个|不是让你|搞错|理解错|弄错/u },
  { label: 'repeat', pattern: /我说过|说过多少|又(?:来|犯|错|是)|第[一二三四五六七八九十\d]{1,2}次|再犯/u },
  { label: 'wrong-doing', pattern: /你(?:不该|不应该|怎么又)|不该|不应该|why did you|what did you do/iu },
  { label: 'english-pushback', pattern: /\bi said\b|\bagain\b|\bwrong\b|not what i asked|stop (?:doing|using)/iu },
  
  { label: 'redo', pattern: /重做|重新做|返工|推翻重来|从头再来|\bredo\b|start over/iu },
  
  { label: 'challenge', pattern: /凭什么|谁让你|我没让|我没说|别这样|这不对吧|why (?:did|would) you/iu },
];





const PROHIBITION_MARKERS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'prohibition', pattern: /不要|不准|不许|禁止|不能这样|don't|do not/iu },
];

const PRIOR_WORK_REFERENCE =
  /之前|刚才|刚刚|上次|我说过|又|不是让你|别再|不要再|再犯|这样/iu;


const AMBIGUOUS_MARKERS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'vague-complaint', pattern: /感觉不对|不太对|有点问题|不太行|不太满意|不太好|不对劲|不行|不好/u },
  { label: 'english-vague', pattern: /\bhmm+\b|not great|i'?m not (?:sure|happy)|maybe wrong|something off/iu },
];


const BOTTOM_LINE =
  /底线|绝对|永远不要|不要再|别再|禁止|不准|never|must not|do not ever/iu;

const QUOTE_MAX_CHARS = 160;
const TITLE_MAX_CHARS = 80;
const CONTENT_MAX_CHARS = 1_200;

export const DEFAULT_SUBJECT_ID = 'local';


const CROSS_PROJECT_CAUSES = new Set<CorrectionRootCause>([
  'expression',
  'overgeneralized',
  'memory-stale',
]);

const FACET_BY_CAUSE: Record<CorrectionRootCause, MemoryFacet> = {
  'rule-not-read': 'constraint',
  'rule-ignored': 'constraint',
  'memory-stale': 'convention',
  overgeneralized: 'convention',
  unverified: 'workflow',
  'tool-misuse': 'workflow',
  'scope-creep': 'constraint',
  expression: 'preference',
};

function sentencesOf(text: string): string[] {
  return text
    .split(/[\n。！？!?；;]+/u)
    .map((part) => part.trim())
    .filter(Boolean);
}

function firstMatchingSentence(
  sentences: readonly string[],
  markers: ReadonlyArray<{ label: string; pattern: RegExp }>,
): string {
  for (const sentence of sentences) {
    if (markers.some((marker) => marker.pattern.test(sentence))) {
      return sentence.slice(0, QUOTE_MAX_CHARS);
    }
  }
  return sentences[0]?.slice(0, QUOTE_MAX_CHARS) ?? '';
}










export function detectCorrectionCandidate(
  userText: string,
  recentMessages: readonly CorrectionMessage[] = [],
): CorrectionDetectionResult {
  const text = String(userText ?? '').trim();
  if (!text) {
    return { verdict: 'none', signals: [], quote: '', bottomLine: false };
  }
  const sentences = sentencesOf(text);
  const bottomLine = BOTTOM_LINE.test(text);

  const direct = EXPLICIT_MARKERS.filter((marker) => marker.pattern.test(text));
  const prohibition =
    direct.length || !PRIOR_WORK_REFERENCE.test(text)
      ? []
      : PROHIBITION_MARKERS.filter((marker) => marker.pattern.test(text));
  const explicit = [...direct, ...prohibition];
  if (explicit.length) {
    const hasReply = recentMessages.some(
      (message) => message.role === 'assistant' && message.content.trim(),
    );
    
    const isQuestion = /[？?]\s*$/u.test(text) && !bottomLine;
    if (isQuestion) {
      return {
        verdict: 'ambiguous',
        signals: [...explicit.map((marker) => marker.label), 'question'],
        quote: firstMatchingSentence(sentences, explicit),
        bottomLine,
      };
    }
    if (hasReply || recentMessages.length === 0) {
      return {
        verdict: 'explicit',
        signals: explicit.map((marker) => marker.label),
        quote: firstMatchingSentence(sentences, explicit),
        bottomLine,
      };
    }
  }

  const vague = AMBIGUOUS_MARKERS.filter((marker) => marker.pattern.test(text));
  if (vague.length) {
    return {
      verdict: 'ambiguous',
      signals: vague.map((marker) => marker.label),
      quote: firstMatchingSentence(sentences, vague),
      bottomLine,
    };
  }
  return { verdict: 'none', signals: [], quote: '', bottomLine };
}

function clipChars(value: string, limit: number): string {
  const trimmed = value.trim();
  return trimmed.length <= limit ? trimmed : `${trimmed.slice(0, limit - 1)}…`;
}









export function correctionTitleOf(analysis: CorrectionAnalysis): string {
  if (analysis.guardRules.length) {
    const signature = analysis.guardRules
      .map((rule) =>
        [rule.tool ?? '', rule.pathGlob ?? '', rule.commandRegex ?? ''].join(':'),
      )
      .sort()
      .join('|');
    return clipChars(`纠正·${signature}`, TITLE_MAX_CHARS);
  }
  const source = analysis.lesson || analysis.violated || analysis.expected;
  const normalized = source
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return clipChars(`纠正·${normalized || analysis.rootCause}`, TITLE_MAX_CHARS);
}

export interface CorrectionCandidateInput {
  projectId: string;
  sessionId: string;
  runId: string | null;
  stepId?: string | null;
  toolCallId?: string | null;
  messageId?: string | null;
  
  subjectId?: string | null;
  detection: CorrectionDetectionResult;
}

export function correctionScopeOf(analysis: CorrectionAnalysis): MemoryScope {
  return CROSS_PROJECT_CAUSES.has(analysis.rootCause) ? 'user' : 'project';
}

export function correctionContentOf(analysis: CorrectionAnalysis): string {
  return clipChars(
    [
      analysis.violated ? `用户指出：${analysis.violated}` : '',
      analysis.expected ? `期望：${analysis.expected}` : '',
      analysis.did ? `实际：${analysis.did}` : '',
      analysis.lesson ? `教训：${analysis.lesson}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
    CONTENT_MAX_CHARS,
  );
}

export function buildCorrectionCandidate(
  input: CorrectionCandidateInput,
  analysis: CorrectionAnalysis,
): MemoryWriteCandidate {
  const scope = correctionScopeOf(analysis);
  const evidence: CorrectionEvidence = {
    sessionId: input.sessionId,
    runId: input.runId,
    stepId: input.stepId ?? null,
    toolCallId: input.toolCallId ?? null,
    ...(input.messageId ? { messageId: input.messageId } : {}),
  };
  
  const pinned =
    analysis.severity === 'high' || input.detection.bottomLine === true;
  const correction: CorrectionInput = {
    status: 'active',
    severity: analysis.severity,
    cause: 'user',
    enforcement: enforcementForOccurrences(1),
    remedy: analysis.lesson,
    trigger: 'user-pushback',
    rootCause: analysis.rootCause,
    violatedRule: analysis.violated,
    expected: analysis.expected,
    did: analysis.did,
    lesson: analysis.lesson,
    ...(analysis.guardRules.length ? { guardRules: analysis.guardRules } : {}),
    evidence,
  };
  return {
    projectId: input.projectId,
    kind: 'correction',
    title: correctionTitleOf(analysis),
    content: correctionContentOf(analysis),
    tags: ['correction', analysis.rootCause, analysis.severity],
    confidence: analysis.severity === 'high' ? 0.95 : 0.85,
    origin: {
      source: 'agent',
      sessionId: input.sessionId,
      runId: input.runId,
      stepId: input.stepId ?? null,
      toolCallId: input.toolCallId ?? null,
    },
    ...(scope === 'user'
      ? { scope: 'user' as const, subjectId: input.subjectId ?? DEFAULT_SUBJECT_ID }
      : {}),
    facet: FACET_BY_CAUSE[analysis.rootCause],
    ...(pinned ? { pinned: true } : {}),
    correction,
  };
}









export function buildSettledCandidate(
  record: MemoryRecord,
  status: 'exception' | 'resolved',
): MemoryWriteCandidate | null {
  const detail = record.correction;
  if (!detail || record.kind !== 'correction') return null;
  return {
    projectId: record.projectId,
    kind: 'correction',
    title: record.title,
    content: record.content,
    tags: record.tags,
    confidence: record.confidence,
    origin: {
      source: 'user',
      sessionId: detail.evidence?.sessionId ?? null,
      runId: detail.evidence?.runId ?? null,
      stepId: null,
      toolCallId: null,
    },
    ...(record.scope === 'user'
      ? { scope: 'user' as const, subjectId: record.subjectId ?? DEFAULT_SUBJECT_ID }
      : {}),
    ...(record.facet ? { facet: record.facet } : {}),
    ...(record.pinned ? { pinned: true } : {}),
    correction: {
      status,
      severity: detail.severity,
      cause: detail.cause,
      enforcement: detail.enforcement,
      ...(detail.remedy ? { remedy: detail.remedy } : {}),
      ...(detail.trigger ? { trigger: detail.trigger } : {}),
      ...(detail.rootCause ? { rootCause: detail.rootCause } : {}),
      ...(detail.violatedRule ? { violatedRule: detail.violatedRule } : {}),
      ...(detail.expected ? { expected: detail.expected } : {}),
      ...(detail.did ? { did: detail.did } : {}),
      ...(detail.lesson ? { lesson: detail.lesson } : {}),
      ...(detail.guardRules?.length ? { guardRules: detail.guardRules } : {}),
      ...(detail.evidence ? { evidence: detail.evidence } : {}),
    },
  };
}

export interface CorrectionRunRequest {
  sessionId: string;
  runId: string;
  projectId: string;
  
  userText: string;
  recentMessages?: readonly CorrectionMessage[];
  stepId?: string | null;
  toolCallId?: string | null;
  messageId?: string | null;
}

export type CorrectionRunStatus =
  | 'recorded'
  | 'none'
  | 'ambiguous'
  | 'failed'
  | 'disabled';

export interface CorrectionRecordedSummary {
  id: string;
  title: string;
  status: string;
  severity: string;
  enforcement: string;
  occurrences: number;
  scope: MemoryScope;
}

export interface CorrectionRunResult {
  status: CorrectionRunStatus;
  detection: CorrectionDetectionResult;
  analysis?: CorrectionAnalysis;
  record?: CorrectionRecordedSummary;
  reason?: string;
}

export type MemoryCorrectionWriter = (
  candidate: MemoryWriteCandidate,
) => MemoryWriteResult | Promise<MemoryWriteResult>;

export interface CorrectionRunDeps {
  
  enabled?: () => boolean;
  
  writer?: MemoryCorrectionWriter;
  
  analyze?: (
    input: CorrectionModelInput,
  ) => Promise<CorrectionAnalysis | null>;
  model?: CorrectionModelDeps['model'];
  
  subjectId?: string | null;
  logger?: { info: (message: string) => void; warn?: (message: string) => void };
}

type RejectedWrite = Extract<MemoryWriteResult, { status: 'rejected' }>;


const recordedRuns = new Map<string, CorrectionRunResult>();
const RECORDED_RUNS_LIMIT = 200;

function rememberRun(key: string, result: CorrectionRunResult): void {
  recordedRuns.set(key, result);
  if (recordedRuns.size <= RECORDED_RUNS_LIMIT) return;
  const oldest = recordedRuns.keys().next().value;
  if (oldest !== undefined) recordedRuns.delete(oldest);
}


export function resetCorrectionRunDedupe(): void {
  recordedRuns.clear();
}

function isRejection(result: MemoryWriteResult): result is RejectedWrite {
  return result.status === 'rejected';
}









export async function analyzeCorrectionForRun(
  request: CorrectionRunRequest,
  deps: CorrectionRunDeps = {},
): Promise<CorrectionRunResult> {
  const enabled = deps.enabled ? deps.enabled() : true;
  const detection = detectCorrectionCandidate(
    request.userText,
    request.recentMessages ?? [],
  );
  if (!enabled) return { status: 'disabled', detection };
  if (detection.verdict === 'none') return { status: 'none', detection };
  if (detection.verdict === 'ambiguous') {
    return { status: 'ambiguous', detection };
  }

  const runKey = `${request.sessionId}\u0000${request.runId}`;
  const already = recordedRuns.get(runKey);
  if (already) return already;

  const analyze =
    deps.analyze ??
    ((input: CorrectionModelInput) =>
      analyzeCorrectionWithModel(input, {
        ...(deps.model === undefined ? {} : { model: deps.model }),
      }));
  let analysis: CorrectionAnalysis | null = null;
  try {
    analysis = await analyze({
      sessionId: request.sessionId,
      projectId: request.projectId,
      userText: request.userText,
      recentMessages: request.recentMessages ?? [],
    });
  } catch (error) {
    deps.logger?.warn?.(
      `[memory-correction] attribution failed; nothing stored: ${String(error)}`,
    );
    analysis = null;
  }
  if (!analysis) {
    
    const failed: CorrectionRunResult = {
      status: 'failed',
      detection,
      reason: 'model',
    };
    rememberRun(runKey, failed);
    return failed;
  }

  
  if (!analysis.lesson || !isGeneralGuidanceText(analysis.lesson)) {
    const failed: CorrectionRunResult = {
      status: 'failed',
      detection,
      analysis,
      reason: 'not-general',
    };
    rememberRun(runKey, failed);
    return failed;
  }

  const candidate = buildCorrectionCandidate(
    {
      projectId: request.projectId,
      sessionId: request.sessionId,
      runId: request.runId,
      stepId: request.stepId ?? null,
      toolCallId: request.toolCallId ?? null,
      messageId: request.messageId ?? null,
      subjectId: deps.subjectId ?? DEFAULT_SUBJECT_ID,
      detection,
    },
    analysis,
  );

  const writer = deps.writer ?? requestParentMemoryWrite;
  let written: MemoryWriteResult;
  try {
    written = await writer(candidate);
  } catch (error) {
    deps.logger?.warn?.(
      `[memory-correction] memory store unavailable; nothing stored: ${String(error)}`,
    );
    written = { status: 'rejected', reason: 'unavailable' };
  }
  if (isRejection(written)) {
    const failed: CorrectionRunResult = {
      status: 'failed',
      detection,
      analysis,
      reason: written.reason,
    };
    
    rememberRun(runKey, failed);
    return failed;
  }

  const detail = written.record.correction;
  const summary: CorrectionRecordedSummary = {
    id: written.record.id,
    title: written.record.title,
    status: detail?.status ?? 'active',
    severity: detail?.severity ?? analysis.severity,
    enforcement: detail?.enforcement ?? 'advise',
    occurrences: detail?.occurrences ?? 1,
    scope: written.record.scope === 'user' ? 'user' : 'project',
  };
  const result: CorrectionRunResult = {
    status: 'recorded',
    detection,
    analysis,
    record: summary,
  };
  rememberRun(runKey, result);
  deps.logger?.info(
    `[memory-correction] recorded ${written.status} correction for ${request.sessionId}: ${summary.title} x${summary.occurrences}`,
  );
  return result;
}

export interface CorrectionTurnText {
  
  userText: string;
  assistantText: string;
  messageId?: string | null;
  
  injected?: boolean;
}

export interface CorrectionLoopDeps {
  
  enabled: () => boolean;
  projectId: (sessionId: string) => string;
  
  transcript: (
    sessionId: string,
    runId: string,
  ) => CorrectionTurnText | Promise<CorrectionTurnText>;
  
  analyze: (request: CorrectionRunRequest) => Promise<CorrectionRunResult>;
  logger?: { info: (message: string) => void };
}

export interface MemoryCorrectionLoop {
  register(): void;
  unregister(): void;
  analyzeRun(sessionId: string, runId: string): Promise<CorrectionRunResult>;
}

export const MEMORY_CORRECTION_HOOK_ID = 'memory-correction';









export function createMemoryCorrectionLoop(
  deps: CorrectionLoopDeps,
): MemoryCorrectionLoop {
  const run = async (sessionId: string, runId: string) => {
    const turn = await deps.transcript(sessionId, runId);
    
    if (turn.injected) {
      return {
        status: 'none' as const,
        detection: { verdict: 'none' as const, signals: [], quote: '', bottomLine: false },
      };
    }
    const userText = turn.userText.trim();
    const request: CorrectionRunRequest = {
      sessionId,
      runId,
      projectId: deps.projectId(sessionId),
      userText,
      recentMessages: [
        ...(userText ? [{ role: 'user' as const, content: userText }] : []),
        ...(turn.assistantText.trim()
          ? [{ role: 'assistant' as const, content: turn.assistantText }]
          : []),
      ],
      ...(turn.messageId ? { messageId: turn.messageId } : {}),
    };
    const result = await deps.analyze(request);
    deps.logger?.info(
      `[memory-correction] ${result.status} after ${runId}${result.record ? `: ${result.record.title}` : ''}`,
    );
    return result;
  };

  return {
    register() {
      sessionHooks.register({
        id: MEMORY_CORRECTION_HOOK_ID,
        filter: { eventTypes: ['run:completed'] },
        handler: (event) => {
          if (event.type !== 'run:completed') return;
          if (!deps.enabled()) return;
          void run(event.sessionId, event.runId).catch(() => {
          });
        },
      });
    },
    unregister() {
      sessionHooks.unregister(MEMORY_CORRECTION_HOOK_ID);
    },
    analyzeRun(sessionId, runId) {
      return run(sessionId, runId);
    },
  };
}


export const correctionLogger = {
  info: (message: string): void => logger.info(message),
  warn: (message: string): void => logger.warn(message),
};
