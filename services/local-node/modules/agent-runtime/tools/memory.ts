import * as z from 'zod/v4';
import type { RegisteredTool, ToolExecutionInput, ToolExecutionResult } from '../contracts.js';
import { AgentValidationError } from '../runtime-errors.js';
import { agentRuntimeStore as store } from '../session-store.js';










export const MEMORY_WRITE_TOOL_ID = 'memory.write';
export const MEMORY_WRITES_PER_RUN = 3;

const KINDS = [
  'pattern',
  'decision',
  'preference',
  'convention',
  'insight',
  'risk',
  'correction',
] as const;


const writeCounters = new Map<string, number>();

export interface MemoryWritePortCandidate {
  projectId: string;
  kind: (typeof KINDS)[number];
  title: string;
  content: string;
  tags?: string[];
  confidence?: number;
  origin: {
    source: 'agent';
    sessionId: string | null;
    runId: string | null;
    stepId: string | null;
    toolCallId: string | null;
  };
}

export type MemoryWritePortResult =
  | { status: 'created' | 'merged' | 'replaced'; record: { id: string; title: string } }
  | { status: 'rejected'; reason: string };

export interface MemoryWritePort {
  



  write(
    candidate: MemoryWritePortCandidate,
  ): MemoryWritePortResult | Promise<MemoryWritePortResult>;
}

export interface MemoryWriteToolOptions {
  
  resolveProjectId?: (sessionId: string) => string;
}

export function createMemoryWriteTool(
  port: MemoryWritePort,
  options: MemoryWriteToolOptions = {},
): RegisteredTool {
  return {
    id: MEMORY_WRITE_TOOL_ID,
    label: 'Memory write',
    category: 'task',
    internalGate: 'none',
    mutability: 'task',
    resumeBehavior: 'auto',
    description:
      'Persist one durable fact for future sessions: a rule of this project, or a user-level preference that stays true across projects (answer length, language, tools, commit or confirmation policy). Use only when the fact is certain and would otherwise be re-derived; never as a per-step progress log. Same-topic writes merge instead of duplicating.',
    progressiveDetails:
      'kind classifies the fact: preference = a user-level habit that stays true across projects; convention and decision = rules of this project; pattern = reusable technique; risk = pitfall to avoid; insight = one-off observation. title is a stable topic (same title merges); content must stay under 2000 characters and must not contain secrets or long code blocks. At most 3 calls per run.',
    inputSchema: z.object({
      kind: z.enum(KINDS),
      title: z.string().trim().min(1).max(120),
      content: z.string().trim().min(1).max(2000),
      tags: z.array(z.string().trim().min(1).max(32)).max(8).optional(),
      confidence: z.number().min(0).max(1).optional(),
    }),
    async execute(input: ToolExecutionInput): Promise<ToolExecutionResult> {
      const runKey = input.runId ?? `session:${input.sessionId}`;
      const count = writeCounters.get(runKey) ?? 0;
      if (count >= MEMORY_WRITES_PER_RUN) {
        throw new AgentValidationError(
          `${MEMORY_WRITE_TOOL_ID} is limited to ${MEMORY_WRITES_PER_RUN} calls per run.`,
        );
      }

      const args = input.args as {
        kind: (typeof KINDS)[number];
        title: string;
        content: string;
        tags?: string[];
        confidence?: number;
      };
      const projectId = options.resolveProjectId
        ? options.resolveProjectId(input.sessionId)
        : store.getSession(input.sessionId).projectId;
      writeCounters.set(runKey, count + 1);

      const result = await port.write({
        projectId,
        kind: args.kind,
        title: args.title,
        content: args.content,
        ...(args.tags ? { tags: args.tags } : {}),
        ...(args.confidence === undefined ? {} : { confidence: args.confidence }),
        origin: {
          source: 'agent',
          sessionId: input.sessionId,
          runId: input.runId,
          stepId: input.stepId,
          toolCallId: input.toolCallId,
        },
      });

      if (result.status === 'rejected') {
        return {
          outcome: 'blocked',
          result: { status: 'rejected', reason: result.reason },
          displaySummary: `Memory rejected: ${result.reason}`,
          artifacts: [],
        };
      }
      return {
        result: { status: result.status, id: result.record.id, title: result.record.title },
        displaySummary:
          result.status === 'created'
            ? `Remembered: ${result.record.title}`
            : `${result.status === 'merged' ? 'Updated' : 'Replaced'} memory: ${result.record.title}`,
        artifacts: [],
      };
    },
  };
}


export function resetMemoryWriteRateLimit(): void {
  writeCounters.clear();
}
