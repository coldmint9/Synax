import { describe, expect, it } from 'vitest';
import {
  MemoryDistillPool,
  hasDurableIntent,
  resolveTurnTail,
  selectLastTurnTail,
  shouldDistillTurn,
  type DistillRequest,
} from './memory-distill.js';

function request(sessionId: string, runId: string): DistillRequest {
  return { sessionId, runId, projectId: 'proj_test' };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('distillation gate', () => {
  const reply =
    '结论：本地记忆写入链路已验证，索引在 1 ms 内重建，落盘为 memory/records/000001.jsonl。';

  it('runs for a short request once the reply carries the reusable result', () => {
    expect(
      shouldDistillTurn({ userText: '现在本地memory能正常工作了吗', assistantText: reply }),
    ).toBe(true);
  });

  it('accepts a short reply that states the result outright', () => {
    expect(shouldDistillTurn({ userText: '怎么验证', assistantText: '结论：只用定向测试。' })).toBe(
      true,
    );
  });

  it('skips turns with no substance on either side', () => {
    expect(shouldDistillTurn({ userText: '好' })).toBe(false);
    expect(shouldDistillTurn({ userText: '好', assistantText: '好的。' })).toBe(false);
    expect(shouldDistillTurn({ userText: '继续', assistantText: '   ' })).toBe(false);
    expect(shouldDistillTurn({ userText: '', assistantText: reply })).toBe(false);
  });

  it('runs for an explicit durable intent even when the reply is short', () => {
    expect(shouldDistillTurn({ userText: '以后不要用 ZIP 打包。', assistantText: '好。' })).toBe(
      true,
    );
    expect(hasDurableIntent('提交前必须跑定向测试。')).toBe(true);
    expect(hasDurableIntent('今天天气怎么样')).toBe(false);
  });
});

describe('distillation pool', () => {
  it('replaces a queued request for the same session instead of queueing twice', async () => {
    const started: DistillRequest[] = [];
    const gate = deferred();
    const pool = new MemoryDistillPool({
      concurrency: 1,
      run: async (incoming) => {
        started.push(incoming);
        await gate.promise;
        return 1;
      },
    });

    
    expect(pool.enqueue(request('s1', 'run_1'))).toBe('queued');
    await flush();
    expect(pool.stats.running).toBe(1);

    
    expect(pool.enqueue(request('s1', 'run_2'))).toBe('replaced');
    expect(pool.enqueue(request('s1', 'run_3'))).toBe('replaced');
    expect(pool.stats.queued).toBe(1);

    gate.resolve();
    await flush();
    await flush();

    
    expect(started.map((item) => item.runId)).toEqual(['run_1', 'run_3']);
  });

  it('serialises sessions under the concurrency cap', async () => {
    let active = 0;
    let peak = 0;
    const pool = new MemoryDistillPool({
      concurrency: 1,
      run: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await flush();
        active -= 1;
        return 1;
      },
    });
    pool.enqueue(request('s1', 'run_1'));
    pool.enqueue(request('s2', 'run_1'));
    pool.enqueue(request('s3', 'run_1'));
    await flush();
    await flush();
    await flush();
    expect(peak).toBe(1);
  });

  it('drops the oldest pending session when the queue is full', async () => {
    const gate = deferred();
    const started: string[] = [];
    const pool = new MemoryDistillPool({
      concurrency: 1,
      maxQueue: 2,
      run: async (incoming) => {
        started.push(incoming.sessionId);
        await gate.promise;
        return 1;
      },
    });
    pool.enqueue(request('s1', 'run'));
    await flush();
    pool.enqueue(request('s2', 'run'));
    pool.enqueue(request('s3', 'run'));
    expect(pool.enqueue(request('s4', 'run'))).toBe('dropped');
    gate.resolve();
    await flush();
    await flush();
    expect(started).toEqual(['s1', 's3', 's4']);
    expect(started).not.toContain('s2');
  });

  it('skips a request that became stale before it started', async () => {
    const ran: string[] = [];
    const pool = new MemoryDistillPool({
      concurrency: 1,
      run: async (incoming) => {
        ran.push(incoming.runId);
        return 1;
      },
      shouldRun: (incoming) => incoming.runId === 'run_current',
    });
    pool.enqueue(request('s1', 'run_old'));
    await flush();
    expect(ran).toEqual([]);

    pool.enqueue(request('s1', 'run_current'));
    await flush();
    expect(ran).toEqual(['run_current']);
  });

  it('never lets a failure escape', async () => {
    const pool = new MemoryDistillPool({
      concurrency: 1,
      run: async () => {
        throw new Error('boom');
      },
    });
    expect(() => pool.enqueue(request('s1', 'run_1'))).not.toThrow();
    await flush();
    await flush();
    expect(pool.stats.active).toBe(0);
  });

  it('can cancel a pending request', async () => {
    const gate = deferred();
    const pool = new MemoryDistillPool({
      concurrency: 1,
      run: async () => {
        await gate.promise;
        return 1;
      },
    });
    pool.enqueue(request('s1', 'run'));
    await flush();
    pool.enqueue(request('s2', 'run'));
    expect(pool.cancel('s2')).toBe(true);
    expect(pool.stats.queued).toBe(0);
    gate.resolve();
    await flush();
  });

  it('distills one run once even when two triggers report it', async () => {
    const ran: string[] = [];
    const pool = new MemoryDistillPool({
      concurrency: 1,
      run: async (request) => {
        ran.push(request.runId);
        return 1;
      },
    });
    expect(pool.enqueue(request('s1', 'run_settled'))).toBe('queued');
    await flush();
    await flush();
    expect(pool.enqueue(request('s1', 'run_settled'))).toBe('dropped');
    await flush();
    expect(ran).toEqual(['run_settled']);
  });
});

describe('authoritative turn tail', () => {
  it('pairs the newest finished reply with the request before it', () => {
    const tail = selectLastTurnTail([
      { role: 'assistant', content: '本轮回复：以后统一用 DMG。' },
      { role: 'user', content: '以后统一用 DMG。' },
      { role: 'assistant', content: '上一轮回复' },
      { role: 'user', content: '上一轮请求' },
    ]);
    expect(tail).toEqual({
      userText: '以后统一用 DMG。',
      assistantText: '本轮回复：以后统一用 DMG。',
    });
  });

  it('ignores streaming partials and thinking rows', () => {
    const tail = selectLastTurnTail([
      { role: 'assistant', content: '未完成的流式片段', metadata: { partial: true } },
      { role: 'assistant', content: '思考中', metadata: { type: 'thinking' } },
      { role: 'assistant', content: '最终结论：只用 DMG 打包。' },
      { role: 'user', content: '打包怎么做' },
    ]);
    expect(tail.assistantText).toBe('最终结论：只用 DMG 打包。');
    expect(tail.userText).toBe('打包怎么做');
  });

  it('keeps the request of a run that ended without a reply', () => {
    const tail = selectLastTurnTail([
      { role: 'user', content: '以后不要用 ZIP 打包。' },
      { role: 'assistant', content: '上一轮回复' },
    ]);
    expect(tail).toEqual({ userText: '以后不要用 ZIP 打包。', assistantText: '' });
  });

  it('fills a truncated window with the request that started the run', () => {
    
    const tail = resolveTurnTail({
      requestText: '以后统一用 DMG 打包。',
      messages: [
        { role: 'assistant', content: '结论：已改为只产出 DMG。' },
        { role: 'assistant', content: '工具输出 1', metadata: { source: 'tool' } },
        { role: 'assistant', content: '工具输出 2', metadata: { source: 'tool' } },
      ],
    });
    expect(tail).toEqual({
      userText: '以后统一用 DMG 打包。',
      assistantText: '结论：已改为只产出 DMG。',
    });
  });

  it('keeps the window pair when the request is still inside it', () => {
    const tail = resolveTurnTail({
      
      requestText: '上一轮请求',
      messages: [
        { role: 'assistant', content: '本轮回复' },
        { role: 'user', content: '本轮请求' },
      ],
    });
    expect(tail).toEqual({ userText: '本轮请求', assistantText: '本轮回复' });
  });

  it('ignores tool results when pairing request and reply', () => {
    const tail = selectLastTurnTail([
      { role: 'tool', content: '文件内容：export const a = 1;' },
      { role: 'tool', content: '命令输出：ok', metadata: { source: 'tool' } },
      { role: 'assistant', content: '结论：应改用 DMG 打包。' },
      { role: 'user', content: '打包怎么做' },
    ]);
    expect(tail).toEqual({
      userText: '打包怎么做',
      assistantText: '结论：应改用 DMG 打包。',
    });
  });

  it('ignores an assistant step that only announced tool calls', () => {
    const tail = selectLastTurnTail([
      {
        role: 'assistant',
        content: '我先把文件读一下。',
        metadata: {
          rustMessage: { role: 'assistant', content: [{ type: 'text', text: '我先把文件读一下。' }, { type: 'tool-call' }] },
        },
      },
      { role: 'assistant', content: '结论：仅 DMG 发布。' },
      { role: 'user', content: '发布怎么做' },
    ]);
    expect(tail.assistantText).toBe('结论：仅 DMG 发布。');
  });

  it('leaves the reply empty when the turn produced only tool work', () => {
    const tail = selectLastTurnTail([
      { role: 'tool', content: '命令输出：ok' },
      { role: 'user', content: '跑一下构建' },
    ]);
    expect(tail).toEqual({ userText: '跑一下构建', assistantText: '' });
  });

  it('skips injected system prompts', () => {
    const tail = selectLastTurnTail([
      { role: 'assistant', content: '完成。' },
      { role: 'user', content: '<system>上下文</system>', metadata: { source: 'system_injection' } },
      { role: 'user', content: '修复打包' },
    ]);
    expect(tail.userText).toBe('修复打包');
  });
});
