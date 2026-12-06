import { describe, expect, it } from 'vitest';
import {
  LOG_ARRAY_MAX_ITEMS,
  LOG_CONTEXT_MAX_CHARS,
  LOG_TEXT_MAX_CHARS,
  shapeLogContext,
} from '../log-fields.js';

describe('log field shaping', () => {
  it('leaves a reference-only context untouched', () => {
    const context = { sessionId: 's1', step: 3, phase: 'model', ms: 12, ok: true };
    expect(shapeLogContext(context)).toEqual(context);
  });

  it('keeps a preview and fingerprint instead of the bulk text', () => {
    const body = 'tool output '.repeat(400);
    const chunk = String(shapeLogContext({ chunk: body }).chunk);
    expect(chunk.length).toBeLessThan(LOG_TEXT_MAX_CHARS + 80);
    expect(chunk.startsWith('tool output ')).toBe(true);
    expect(chunk).toContain('sha256:');
    expect(chunk).not.toBe(body);
  });

  it('collapses a span chain to its path instead of copying every span field', () => {
    const shaped = shapeLogContext({
      session_id: 's1',
      spans: [{ name: 'runtime', pid: 1 }, { name: 'agent_loop', session_id: 's1' }, { name: 'provider' }],
    });
    expect(shaped).toMatchObject({ session_id: 's1', span_count: 3, span_path: 'runtime/agent_loop/provider' });
    expect(shaped.spans).toBeUndefined();
  });

  it('keeps error identity and only the first frames of a stack', () => {
    const stack = ['Error: boom', ...Array.from({ length: 20 }, (_, index) => `    at frame${index} (file.ts:${index}:1)`)].join('\n');
    const error = shapeLogContext({
      error: { name: 'RuntimeSidecarError', message: 'projection cursor gap', code: 'GAP', stack },
    }).error as Record<string, unknown>;
    expect(error).toMatchObject({
      kind: 'error',
      name: 'RuntimeSidecarError',
      message: 'projection cursor gap',
      code: 'GAP',
    });
    expect(error.stack).toEqual(['at frame0 (file.ts:0:1)', 'at frame1 (file.ts:1:1)', 'at frame2 (file.ts:2:1)']);
  });

  it('replaces an oversized collection with a count and fingerprint', () => {
    const records = Array.from({ length: LOG_ARRAY_MAX_ITEMS + 5 }, (_, index) => ({ index }));
    const shaped = shapeLogContext({ records }).records as Record<string, unknown>;
    expect(shaped).toMatchObject({ kind: 'list', count: records.length });
    expect(String(shaped.sha256)).toHaveLength(8);
  });

  it('falls back to references when the line still exceeds its budget', () => {
    const context: Record<string, unknown> = { session_id: 's1', request_id: 'r1', ms: 5 };
    for (let index = 0; index < 20; index++) context[`detail${index}`] = 'x'.repeat(LOG_TEXT_MAX_CHARS);
    const shaped = shapeLogContext(context);
    expect(JSON.stringify(shaped).length).toBeLessThan(LOG_CONTEXT_MAX_CHARS);
    expect(shaped).toMatchObject({ session_id: 's1', request_id: 'r1', ms: 5 });
    expect(shaped.elided).toMatchObject({ keys: expect.any(Number), bytes: expect.any(Number) });
    expect(shaped.detail0).toBeUndefined();
  });

  it('applies the policy to the rows the log store keeps', async () => {
    const { logger } = await import('../logger.js');
    const { listApiLogs } = await import('../log-store.js');
    const marker = `shape-${crypto.randomUUID()}`;
    logger.warn({
      sessionId: 's1',
      chunk: 'y'.repeat(4000),
      spans: [{ name: 'runtime' }, { name: 'provider' }],
    }, marker);
    const row = (await listApiLogs({ limit: 50 })).find(entry => entry.message === marker)!;
    expect(row.context.sessionId).toBe('s1');
    expect(String(row.context.chunk)).toContain('sha256:');
    expect(row.context.spans).toBeUndefined();
    expect(row.context.span_path).toBe('runtime/provider');
  });
});
