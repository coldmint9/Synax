import { beforeEach, describe, expect, it } from 'vitest';
import type { ToolExecutionInput } from '../contracts.js';
import {
  MEMORY_READ_TOOL_ID,
  createMemoryReadTool,
  type MemoryReadQuery,
} from './memory-read.js';

const input = (args: unknown): ToolExecutionInput => ({
  sessionId: 'sess_1',
  runId: 'run_1',
  stepId: 'step_1',
  toolCallId: 'call_1',
  toolId: MEMORY_READ_TOOL_ID,
  category: 'read',
  mutability: 'read',
  args,
});

beforeEach(() => undefined);

describe('memory.read tool', () => {
  it('is a read-only resident tool and scopes the query to the session project', async () => {
    const queries: MemoryReadQuery[] = [];
    const tool = createMemoryReadTool(
      {
        search: (query) => {
          queries.push(query);
          return [{
            record: {
              schema: 1,
              id: 'mem_1',
              projectId: query.projectId,
              kind: 'decision',
              title: 'JSONL storage',
              content: 'Use JSONL for durable local history.',
              tags: [],
              confidence: 0.9,
              key: 'key',
              origin: { source: 'agent', sessionId: null, runId: null, stepId: null, toolCallId: null },
              supersedes: [],
              stats: { retrievals: 0, lastRetrievedAt: null, accepted: 0, rejected: 0 },
              status: 'active',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
              expiresAt: null,
            },
            score: 1,
          }];
        },
      },
      { resolveProjectId: () => 'proj_test', now: () => Date.parse('2026-01-11T00:00:00.000Z') },
    );

    const result = await tool.execute(input({ text: '本地存储', limit: 5 }));
    expect(tool.id).toBe(MEMORY_READ_TOOL_ID);
    expect(tool.category).toBe('read');
    expect(tool.mutability).toBe('read');
    expect(queries).toEqual([{ projectId: 'proj_test', text: '本地存储', limit: 5, focusText: '本地存储' }]);
    expect(result.result).toMatchObject({
      memories: [{
        id: 'mem_1',
        title: 'JSONL storage',
        updatedAt: '2026-01-01T00:00:00.000Z',
        ageDays: 10,
      }],
    });
  });

  it('bounds an oversize limit to the cap instead of rejecting the call', async () => {
    const queries: MemoryReadQuery[] = [];
    const tool = createMemoryReadTool(
      {
        search: (query) => {
          queries.push(query);
          return [];
        },
      },
      { resolveProjectId: () => 'proj_test' },
    );

    expect(tool.inputSchema!.safeParse({ text: 'history', limit: 40 }).success).toBe(true);
    await tool.execute(input({ text: 'history', limit: 40 }));
    expect(queries).toEqual([{ projectId: 'proj_test', text: 'history', limit: 20, focusText: 'history' }]);
  });

  it('returns a blocked result when the memory port is unavailable', async () => {
    const tool = createMemoryReadTool({
      search: () => {
        throw new Error('store unavailable');
      },
    }, { resolveProjectId: () => 'proj_test' });
    const result = await tool.execute(input({ text: 'history' }));
    expect(result.outcome).toBe('blocked');
    expect(result.displaySummary).toContain('unavailable');
  });
});
