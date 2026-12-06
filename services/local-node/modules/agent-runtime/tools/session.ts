import type { ZodType } from 'zod/v4';
import type { RegisteredTool } from '../contracts.js';
import {
  createRuntimeSessionReader,
  SessionQueryError,
  SessionQueryService,
  sessionListQuerySchema,
  sessionReadQuerySchema,
  sessionSearchQuerySchema,
  sessionStatusQuerySchema,
} from '../session-query/index.js';

function sessionQueryTool<T, R>(
  definition: Pick<RegisteredTool, 'id' | 'label' | 'description' | 'progressiveDetails'>,
  inputSchema: ZodType<T>,
  query: (args: T, sessionId: string) => Promise<R>,
  summary: (result: R) => string,
): RegisteredTool {
  return {
    id: definition.id,
    label: definition.label,
    category: 'read',
    internalGate: 'none',
    mutability: 'read',
    resumeBehavior: 'auto',
    description: definition.description,
    progressiveDetails: definition.progressiveDetails,
    inputSchema,
    async execute(input) {
      const args = inputSchema.parse(input.args ?? {});
      try {
        const result = await query(args, input.sessionId);
        return { result, displaySummary: summary(result), artifacts: [] };
      } catch (error) {
        if (!(error instanceof SessionQueryError)) throw error;
        return {
          outcome: 'failed',
          result: { code: error.code, error: error.message },
          displaySummary: error.message,
          artifacts: [],
        };
      }
    },
  };
}

export function createSessionListTool(
  service: Pick<SessionQueryService, 'list'>,
): RegisteredTool {
  return sessionQueryTool({
    id: 'session.list',
    label: 'List conversations',
    description:
      'List conversations in the current workspace (or every workspace with scope all): id, title, runtime status, timestamps and a prompt preview. Read-only and newest first. Subagent and side-chat sessions are hidden unless includeChildren; archived sessions require includeArchived.',
    progressiveDetails:
      'Use the returned id with session.status for one conversation, session.search for transcript text, or session.read for a bounded transcript page. Paginate with offset; countByStatus covers the whole filtered set, not only this page. Pinned sessions lead the order. scope all needs no projectId and is rejected together with one.',
  }, sessionListQuerySchema, (args, id) => service.list(args, id),
    result => `会话 ${result.items.length}/${result.totalCount}${result.hasMore ? ' · 还有更多' : ''}`);
}

export function createSessionStatusTool(
  service: Pick<SessionQueryService, 'status'>,
): RegisteredTool {
  return sessionQueryTool({
    id: 'session.status',
    label: 'Read conversation status',
    description:
      'Report runtime state for one or more sessions: status, active run, waiting or blocked reason, pending resume token, recovery flag, run/step/tool totals and direct child sessions. Defaults to the current session.',
    progressiveDetails:
      'Statuses follow the UI projection: queued, running, stopping, waiting_permission, waiting_input, paused, completed, failed, cancelled, interrupted. Unknown ids are returned in missing; when every id is unknown the call fails with SESSION_NOT_FOUND. Analytics come from the persisted session projection and never read a transcript.',
  }, sessionStatusQuerySchema, (args, id) => service.status(args, id),
    result => `会话状态 ${result.items.length}${result.missing.length ? ` · 缺失 ${result.missing.length}` : ''}`);
}

export function createSessionSearchTool(
  service: Pick<SessionQueryService, 'search'>,
): RegisteredTool {
  return sessionQueryTool({
    id: 'session.search',
    label: 'Search conversations',
    description:
      'Search session titles, first prompts and message text across conversations. Case-insensitive literal match; returns session id, message id, role, snippet and match count so a later read can cite the exact record.',
    progressiveDetails:
      'Defaults to the current workspace, root sessions, user and assistant messages, the newest 20 transcripts and 20 hits. Transcript reads are the expensive part: lower maxSessions or pass sessionIds to bound them. truncated means older transcripts or extra hits were not returned. Title and prompt hits are reported without reading a transcript.',
  }, sessionSearchQuerySchema, (args, id) => service.search(args, id),
    result => `检索 ${result.items.length}${result.truncated ? ' · 已截断' : ''} · 扫描 ${result.scannedSessions}/${result.candidateSessions}`);
}

export function createSessionReadTool(
  service: Pick<SessionQueryService, 'read'>,
): RegisteredTool {
  return sessionQueryTool({
    id: 'session.read',
    label: 'Read conversation',
    description:
      'Read a bounded transcript page from one conversation. Returns message ids, roles, timestamps and text so a session.search hit can be cited exactly instead of remaining a snippet.',
    progressiveDetails:
      'Defaults to the newest 20 user and assistant messages of the given session. offset skips older matching messages from the newest end and hasMore reports that they exist; truncated means a message or the page budget clipped text. Use session.search first when the session id is unknown.',
  }, sessionReadQuerySchema, (args, id) => service.read(args, id),
    result => `读取 ${result.items.length}/${result.totalCount} 条${result.hasMore ? ' · 还有更早' : ''}`);
}

const sessionQueryService = new SessionQueryService(
  createRuntimeSessionReader(),
);

export const sessionTools: RegisteredTool[] = [
  createSessionListTool(sessionQueryService),
  createSessionStatusTool(sessionQueryService),
  createSessionSearchTool(sessionQueryService),
  createSessionReadTool(sessionQueryService),
];
