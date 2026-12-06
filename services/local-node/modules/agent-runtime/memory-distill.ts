import type { MemoryKind } from '../../../../packages/memory/src/contracts.js';
























export const MAX_CANDIDATES = 1;
export const MAX_QUEUE = 32;
export const DEFAULT_CONCURRENCY = 1;
export const TEXT_TAIL_CHARS = 2000;

export interface DistillRequest {
  sessionId: string;
  runId: string;
  projectId: string;
}

export interface DistillCandidate {
  kind: MemoryKind;
  title: string;
  content: string;
  confidence: number;
}

export type EnqueueResult = 'queued' | 'replaced' | 'dropped';

export interface DistillPoolOptions {
  run: (request: DistillRequest) => Promise<number>;
  
  shouldRun?: (request: DistillRequest) => boolean;
  concurrency?: number;
  maxQueue?: number;
  logger?: { warn: (message: string) => void };
}








const INTENT_CUES =
  /(以后|下次|默认|始终|一直|永远|不要再|别再|不要用|别用|禁止|务必|必须|统一|一律|都要|每次|约定|决定|改用|采用|敲定|结论|风险|注意|小心|坑|always|never|must|instead|decided)/i;


export const DISTILL_MIN_REPLY_CHARS = 80;


const RESULT_CUE =
  /(结论|因此|所以|最终|建议|最佳实践|经验|做法|踩坑|注意|只能|必须|不要|默认|recommend|therefore|conclusion|best practice)/i;


export function hasDurableIntent(text: string): boolean {
  return INTENT_CUES.test(text);
}












export function shouldDistillTurn(input: { userText: string; assistantText?: string }): boolean {
  const user = input.userText.trim();
  const reply = (input.assistantText ?? '').trim();
  if (!user) return false;
  
  if (hasDurableIntent(user)) return true;
  
  return reply.length >= DISTILL_MIN_REPLY_CHARS || RESULT_CUE.test(reply);
}


export interface DistillTranscriptMessage {
  role: string;
  content?: string;
  metadata?: Record<string, unknown>;
}


const TOOL_PART_TYPES = new Set([
  'tool-call',
  'tool_use',
  'toolcall',
  'tool-result',
  'tool_result',
]);









function carriesToolWork(message: DistillTranscriptMessage): boolean {
  const metadata = message.metadata ?? {};
  if (metadata.source === 'tool') return true;
  const canonical = metadata.rustMessage as { content?: unknown } | undefined;
  const parts = Array.isArray(canonical?.content)
    ? (canonical.content as Array<{ type?: unknown }>)
    : [];
  return parts.some((part) => TOOL_PART_TYPES.has(String(part?.type ?? '')));
}

function isFinishedReply(message: DistillTranscriptMessage): boolean {
  if (message.role !== 'assistant') return false;
  if (carriesToolWork(message)) return false;
  const metadata = message.metadata ?? {};
  return (
    metadata.partial !== true &&
    metadata.type !== 'thinking' &&
    metadata.kind !== 'thought' &&
    !['artifact_publisher', 'artifact_request', 'artifact_job'].includes(String(metadata.source))
  );
}

function isUserTurn(message: DistillTranscriptMessage): boolean {
  if (message.role !== 'user') return false;
  if (carriesToolWork(message)) return false;
  return (message.metadata ?? {}).source !== 'system_injection';
}










export function selectLastTurnTail(
  messages: readonly DistillTranscriptMessage[],
): { userText: string; assistantText: string } {
  let replyIndex = -1;
  let userIndex = -1;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (!String(message.content ?? '').trim()) continue;
    if (replyIndex < 0 && isFinishedReply(message)) replyIndex = index;
    if (userIndex < 0 && isUserTurn(message)) userIndex = index;
    if (replyIndex >= 0 && userIndex >= 0) break;
  }
  const userText = userIndex < 0 ? '' : String(messages[userIndex].content ?? '').trim();
  
  const replied = replyIndex >= 0 && (userIndex < 0 || userIndex > replyIndex);
  return {
    userText,
    assistantText: replied ? String(messages[replyIndex].content ?? '').trim() : '',
  };
}











export function resolveTurnTail(input: {
  requestText?: string | null;
  messages: readonly DistillTranscriptMessage[];
}): { userText: string; assistantText: string } {
  const tail = selectLastTurnTail(input.messages);
  if (tail.userText) return tail;
  return {
    userText: (input.requestText ?? '').trim(),
    assistantText: tail.assistantText,
  };
}

export class MemoryDistillPool {
  private readonly queue = new Map<string, DistillRequest>();
  private readonly running = new Map<string, DistillRequest>();
  
  private readonly settled = new Map<string, string>();
  private readonly run: DistillPoolOptions['run'];
  private readonly shouldRun?: DistillPoolOptions['shouldRun'];
  private readonly concurrency: number;
  private readonly maxQueue: number;
  private readonly logger?: DistillPoolOptions['logger'];
  private active = 0;

  constructor(options: DistillPoolOptions) {
    this.run = options.run;
    this.shouldRun = options.shouldRun;
    this.concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
    this.maxQueue = Math.max(1, options.maxQueue ?? MAX_QUEUE);
    this.logger = options.logger;
  }

  



  enqueue(request: DistillRequest): EnqueueResult {
    
    if (this.settled.get(request.sessionId) === request.runId) return 'dropped';
    const pending = this.queue.has(request.sessionId);
    if (pending) {
      this.queue.set(request.sessionId, request);
      return 'replaced';
    }
    if (this.running.has(request.sessionId)) {
      this.queue.set(request.sessionId, request);
      return 'replaced';
    }
    if (this.queue.size >= this.maxQueue) {
      const oldest = this.queue.keys().next();
      if (!oldest.done) this.queue.delete(oldest.value);
      this.queue.set(request.sessionId, request);
      this.drain();
      return 'dropped';
    }
    this.queue.set(request.sessionId, request);
    this.drain();
    return 'queued';
  }

  
  cancel(sessionId: string): boolean {
    return this.queue.delete(sessionId);
  }

  get stats(): { queued: number; running: number; active: number } {
    return { queued: this.queue.size, running: this.running.size, active: this.active };
  }

  private drain(): void {
    while (this.active < this.concurrency && this.queue.size) {
      const next = this.queue.entries().next();
      if (next.done) return;
      const [sessionId, request] = next.value;
      this.queue.delete(sessionId);
      this.active += 1;
      this.running.set(sessionId, request);
      void Promise.resolve()
        .then(() => {
          if (this.shouldRun && !this.shouldRun(request)) return 0;
          return this.run(request);
        })
        .then((written) => {
          this.settled.set(sessionId, request.runId);
          return written;
        })
        .catch((error: unknown) => {
          
          this.logger?.warn(`memory distill failed for ${sessionId}: ${String(error)}`);
          return 0;
        })
        .finally(() => {
          this.active -= 1;
          this.running.delete(sessionId);
          this.drain();
        });
    }
  }
}
