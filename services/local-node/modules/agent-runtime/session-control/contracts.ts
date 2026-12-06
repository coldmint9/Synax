








import { z } from 'zod/v4';
import {
  sessionStatusSchema,
  type AgentRunStatus,
  type AgentSessionStatus,
  type ToolCallStatus,
} from '../contracts.js';

const sessionIdSchema = z.string().trim().min(1).max(256);
const projectIdSchema = z.string().trim().min(1).max(128);


export const SESSION_CONTROL_MAX_MESSAGE_CHARS = 20_000;
export const SESSION_WAIT_DEFAULT_TIMEOUT_MS = 30_000;
export const SESSION_WAIT_MAX_TIMEOUT_MS = 120_000;
export const SESSION_WAIT_POLL_MS = 500;
const SESSION_TAIL_LIMIT_MAX = 50;
const SESSION_WAIT_IDS_MAX = 10;


export const SESSION_CONTROL_TOOL_IDS = ['session.tail', 'session.wait', 'session.send', 'session.control'] as const;

export const SESSION_CONTROL_ACTUATOR_TOOL_IDS: ReadonlySet<string> = new Set(['session.send', 'session.control']);



export const sessionTailQuerySchema = z
  .object({
    sessionId: sessionIdSchema.describe('Conversation to observe.'),
    runId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .optional()
      .describe('Run to read. Omit for the active run, else the newest run.'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(SESSION_TAIL_LIMIT_MAX)
      .default(20)
      .describe('Most recent tool calls returned, oldest first.'),
    after: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .optional()
      .describe(
        'Return only tool calls newer than this tool call id (nextAfter of the previous page). An unknown cursor is ignored.',
      ),
  })
  .strict();
export type SessionTailQuery = z.infer<typeof sessionTailQuerySchema>;

export interface SessionTailToolCall {
  id: string;
  toolId: string;
  category: string;
  status: ToolCallStatus;
  startedAt: string;
  endedAt: string | null;
  inputSummary: string;
  outputSummary: string | null;
  error: string | null;
}

export interface SessionTailRun {
  id: string;
  status: AgentRunStatus;
  startedAt: string;
  completedAt: string | null;
  currentStep: number;
  model: string | null;
}

export interface SessionTailResult {
  sessionId: string;
  title: string | null;
  projectId: string;
  status: AgentSessionStatus;
  activeRunId: string | null;
  run: SessionTailRun | null;
  toolCalls: SessionTailToolCall[];
  
  totalCount: number;
  
  truncated: boolean;
  
  nextAfter: string | null;
}

export const sessionWaitQuerySchema = z
  .object({
    sessionIds: z
      .array(sessionIdSchema)
      .min(1)
      .max(SESSION_WAIT_IDS_MAX)
      .describe('Other conversations to wait for. Duplicate ids are collapsed.'),
    timeoutMs: z
      .number()
      .int()
      .min(0)
      .max(SESSION_WAIT_MAX_TIMEOUT_MS)
      .default(SESSION_WAIT_DEFAULT_TIMEOUT_MS)
      .describe('Total wait budget. 0 checks once and returns.'),
    settled: z
      .array(sessionStatusSchema)
      .min(1)
      .max(10)
      .optional()
      .describe(
        'States that count as settled. Defaults to every state except queued, running, stopping, waiting_permission and waiting_input.',
      ),
  })
  .strict();
export type SessionWaitQuery = z.infer<typeof sessionWaitQuerySchema>;

export interface SessionWaitItem {
  id: string;
  title: string | null;
  status: AgentSessionStatus;
  activeRunId: string | null;
  settled: boolean;
}

export interface SessionWaitResult {
  items: SessionWaitItem[];
  missing: string[];
  timedOut: boolean;
  waitedMs: number;
}



export const sessionSendDeliverySchema = z.enum(['auto', 'inject', 'queue']);
export type SessionSendDelivery = z.infer<typeof sessionSendDeliverySchema>;

export const sessionSendArgsSchema = z
  .object({
    sessionId: sessionIdSchema.describe('Target conversation: a root session other than this one.'),
    text: z
      .string()
      .trim()
      .min(1)
      .max(SESSION_CONTROL_MAX_MESSAGE_CHARS)
      .describe('Message for the target agent. It arrives with a provenance header naming this conversation.'),
    delivery: sessionSendDeliverySchema
      .default('auto')
      .describe(
        'auto: inject into a live run, else queue a new turn. inject: a live run only, at its next model step, never written to the transcript. queue: a durable new turn that starts once the target is idle.',
      ),
  })
  .strict();
export type SessionSendArgs = z.infer<typeof sessionSendArgsSchema>;

export type SessionSendDeliveryOutcome = 'injected' | 'dispatched' | 'queued';

export interface SessionSendResult {
  sessionId: string;
  title: string | null;
  status: AgentSessionStatus;
  delivery: SessionSendDeliveryOutcome;
  activeRunId: string | null;
  
  queueSize: number;
  
  duplicate: boolean;
  messageChars: number;
}



export const sessionControlActions = [
  'stop',
  'archive',
  'unarchive',
  'rename',
  'pin',
  'unpin',
  'create',
] as const;
export type SessionControlAction = (typeof sessionControlActions)[number];

const titleSchema = z.string().trim().min(1).max(200);
const promptSchema = z.string().trim().min(1).max(SESSION_CONTROL_MAX_MESSAGE_CHARS);
const reasonSchema = z.string().trim().min(1).max(500);

const createOnlyFields = ['projectId', 'prompt', 'model'] as const;
const targetOnlyFields = ['sessionId', 'reason'] as const;

export const sessionControlArgsSchema = z
  .object({
    action: z.enum(sessionControlActions).describe('Management action.'),
    sessionId: sessionIdSchema
      .optional()
      .describe(
        'Target conversation: required for every action except create, and it must be a root session other than this one.',
      ),
    reason: reasonSchema
      .optional()
      .describe('stop and archive only: why, recorded on the stopped run.'),
    title: titleSchema
      .optional()
      .describe('rename: the new title. create: optional title; the prompt seeds one otherwise.'),
    projectId: projectIdSchema
      .optional()
      .describe("create only: workspace for the new conversation. Defaults to this conversation's workspace."),
    prompt: promptSchema
      .optional()
      .describe('create only, required there: the first request of the new conversation. It becomes its first turn and runs at once.'),
    model: z
      .string()
      .trim()
      .min(1)
      .max(256)
      .optional()
      .describe('create only: model ref for the new conversation; omit for the workspace default.'),
  })
  .strict()
  .superRefine((value, context) => {
    const issue = (path: string, message: string) =>
      context.addIssue({ code: 'custom', path: [path], message });
    const reject = (fields: readonly string[], action: string) => {
      for (const field of fields)
        if (value[field as keyof typeof value] !== undefined)
          issue(field, `${field} is not accepted for action ${action}.`);
    };
    if (value.action === 'create') {
      if (!value.prompt) issue('prompt', 'prompt is required for action create.');
      reject(targetOnlyFields, 'create');
      return;
    }
    if (!value.sessionId) issue('sessionId', `sessionId is required for action ${value.action}.`);
    reject(createOnlyFields, value.action);
    if (value.action === 'rename' && !value.title) issue('title', 'title is required for action rename.');
    if (value.action !== 'rename' && value.title !== undefined)
      issue('title', `title is not accepted for action ${value.action}.`);
    if (!['stop', 'archive'].includes(value.action) && value.reason !== undefined)
      issue('reason', `reason is not accepted for action ${value.action}.`);
  });
export type SessionControlArgs = z.infer<typeof sessionControlArgsSchema>;

export type SessionControlResult =
  | {
      action: 'stop';
      sessionId: string;
      status: AgentSessionStatus;
      activeRunId: string | null;
      reason: string;
    }
  | { action: 'archive'; sessionId: string; archivedSessionIds: string[]; archivedAt: string }
  | { action: 'unarchive'; sessionId: string; restoredSessionIds: string[] }
  | { action: 'rename'; sessionId: string; title: string }
  | { action: 'pin' | 'unpin'; sessionId: string; pinned: boolean }
  | {
      action: 'create';
      sessionId: string;
      title: string | null;
      projectId: string;
      status: AgentSessionStatus;
      activeRunId: string | null;
    };
