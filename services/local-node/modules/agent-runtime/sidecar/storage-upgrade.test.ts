import { afterEach, describe, expect, it, vi } from 'vitest';
import { RuntimeSidecarError, type RuntimeSidecarClient } from './sidecar-client.js';
import {
  crossStorageUpgradeBarrier,
  isStorageUpgrading,
  readStorageUpgradeStatus,
} from './storage-upgrade.js';
import type { StorageUpgradeStatus } from './sidecar-protocol.js';

const socket = vi.hoisted(() => ({
  historyCommandGlobal: vi.fn(),
  storageUpgradeStatus: vi.fn(),
}));


vi.mock('../../../infrastructure/runtime/ipc/sidecar-connection.js', () => ({
  runtimeClient: () => socket,
  decodeSidecarJson: (bytes: Uint8Array) => JSON.parse(Buffer.from(bytes).toString('utf8')),
}));

const status = (overrides: Partial<StorageUpgradeStatus> = {}): StorageUpgradeStatus => ({
  phase: 'importing',
  done: 0,
  total: 10,
  failed: 0,
  ...overrides,
});

const fake = (storageUpgradeStatus: () => Promise<StorageUpgradeStatus>) =>
  ({ storageUpgradeStatus }) as unknown as RuntimeSidecarClient;

const upgrading = () => new RuntimeSidecarError({ type: 'error', code: 'upgrading', message: 'importing v2 sessions' });

describe('storage upgrade status', () => {
  it('recognises only the upgrading code as a wait', () => {
    expect(isStorageUpgrading(upgrading())).toBe(true);
    expect(isStorageUpgrading(new RuntimeSidecarError({ type: 'error', code: 'NOT_FOUND', message: 'gone' }))).toBe(false);
    expect(isStorageUpgrading(new Error('upgrading'))).toBe(false);
  });

  it('answers an unfinished import without waiting', async () => {
    await expect(readStorageUpgradeStatus(fake(async () => status({ done: 3 }))))
      .resolves.toEqual({ phase: 'importing', done: 3, total: 10, failed: 0 });
  });

  it('reads a refused status command as an unfinished import', async () => {
    await expect(readStorageUpgradeStatus(fake(async () => { throw upgrading(); })))
      .resolves.toEqual({ phase: 'importing', done: 0, total: 0, failed: 0 });
  });

  it('keeps a transport failure an error', async () => {
    await expect(readStorageUpgradeStatus(fake(async () => { throw new Error('sidecar is not listening'); })))
      .rejects.toThrow('sidecar is not listening');
  });
});

const page = () => new TextEncoder().encode(JSON.stringify({ items: [], revision: 1 }));


const clock = (): { now: () => number; sleep: (ms: number) => Promise<void> } => {
  let elapsed = 0;
  return { now: () => elapsed, sleep: async (ms: number) => { elapsed += ms; } };
};

describe('startup across the one-time import', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('opens the API while importing, then hydrates the store exactly once', async () => {
    const { BUSINESS_COLLECTIONS, BusinessStore } = await import(
      '../../../infrastructure/persistence/business-store.js'
    );
    const store = new BusinessStore();
    const order: string[] = [];
    let acceptsReads = false;
    socket.historyCommandGlobal.mockImplementation(async () => {
      if (!acceptsReads) throw upgrading();
      return page();
    });

    const reads = [
      status({ done: 1 }),
      status({ done: 5 }),
      status({ phase: 'ready', done: 10 }),
    ];
    let index = 0;
    const readStatus = vi.fn(async () => {
      order.push('status');
      const next = reads[Math.min(index++, reads.length - 1)];
      if (next.phase === 'ready') acceptsReads = true;
      return next;
    });
    let refreshes = 0;

    const outcome = await crossStorageUpgradeBarrier({
      startServer: async () => { order.push('server'); },
      readStatus,
      refreshBusinessStore: async () => {
        order.push('refresh');
        refreshes++;
        await store.refresh();
      },
      intervalMs: 1_000,
      timeoutMs: 60_000,
      ...clock(),
    });

    expect(outcome).toEqual({ phase: 'imported', status: status({ phase: 'ready', done: 10 }) });
    
    expect(order).toEqual(['status', 'server', 'status', 'status', 'refresh']);
    expect(refreshes).toBe(1);
    
    expect(socket.historyCommandGlobal).toHaveBeenCalledTimes(BUSINESS_COLLECTIONS.length);
    expect(socket.historyCommandGlobal.mock.calls
      .every(([request]) => (request as { operation: string }).operation === 'metadata_page')).toBe(true);
    expect(store.list('skill-sources')).toEqual([]);
  });

  it('stops waiting at its ceiling instead of holding the launch open', async () => {
    const startServer = vi.fn(async () => {});
    const refreshBusinessStore = vi.fn(async () => {});
    const readStatus = vi.fn(async () => status());

    const outcome = await crossStorageUpgradeBarrier({
      startServer, readStatus, refreshBusinessStore,
      intervalMs: 1_000, timeoutMs: 5_000, ...clock(),
    });

    expect(outcome).toMatchObject({ phase: 'stalled', reason: 'timeout' });
    expect(startServer).toHaveBeenCalledTimes(1);
    
    expect(refreshBusinessStore).not.toHaveBeenCalled();
    expect(socket.historyCommandGlobal).not.toHaveBeenCalled();
    
    expect(readStatus).toHaveBeenCalledTimes(6);
  });

  it('keeps polling through a socket that drops mid-import, then reports it', async () => {
    let calls = 0;
    const readStatus = vi.fn(async () => {
      calls++;
      if (calls === 1) return status();
      throw new Error('sidecar socket closed');
    });
    const refreshBusinessStore = vi.fn(async () => {});

    const outcome = await crossStorageUpgradeBarrier({
      startServer: async () => {}, readStatus, refreshBusinessStore,
      intervalMs: 1_000, timeoutMs: 3_000, ...clock(),
    });

    expect(outcome).toMatchObject({ phase: 'stalled', reason: 'unavailable' });
    expect((outcome as { error?: unknown }).error).toBeInstanceOf(Error);
    expect(refreshBusinessStore).not.toHaveBeenCalled();
    expect(readStatus).toHaveBeenCalledTimes(4);
  });

  it('lets a shutdown end the wait', async () => {
    const controller = new AbortController();
    const refreshBusinessStore = vi.fn(async () => {});

    const outcome = await crossStorageUpgradeBarrier({
      startServer: async () => {},
      readStatus: async () => status(),
      refreshBusinessStore,
      intervalMs: 1_000,
      timeoutMs: 60_000,
      signal: controller.signal,
      now: () => 0,
      sleep: async () => { controller.abort(); },
    });

    expect(outcome).toEqual({ phase: 'cancelled' });
    expect(refreshBusinessStore).not.toHaveBeenCalled();
  });

  it('waits out a root build with no conversion the same way, then hydrates once', async () => {
    const startServer = vi.fn(async () => {});
    const refreshBusinessStore = vi.fn(async () => {});
    const reads = [
      status({ phase: 'starting', done: 0, total: 0 }),
      status({ phase: 'starting', done: 0, total: 0 }),
      status({ phase: 'ready', done: 10 }),
    ];
    let index = 0;

    const outcome = await crossStorageUpgradeBarrier({
      startServer,
      readStatus: async () => reads[Math.min(index++, reads.length - 1)],
      refreshBusinessStore,
      intervalMs: 1_000, timeoutMs: 60_000, ...clock(),
    });

    expect(outcome).toMatchObject({ phase: 'imported', status: { phase: 'ready' } });
    expect(startServer).toHaveBeenCalledTimes(1);
    expect(refreshBusinessStore).toHaveBeenCalledTimes(1);
  });

  it('stops at a failed start instead of waiting out the ceiling', async () => {
    const startServer = vi.fn(async () => {});
    const refreshBusinessStore = vi.fn(async () => {});

    const outcome = await crossStorageUpgradeBarrier({
      startServer,
      readStatus: async () => status({ phase: 'failed', done: 0, total: 0 }),
      refreshBusinessStore,
      intervalMs: 1_000, timeoutMs: 60_000, ...clock(),
    });

    expect(outcome).toMatchObject({ phase: 'stalled', reason: 'unavailable' });
    
    
    expect(startServer).toHaveBeenCalledTimes(1);
    expect(refreshBusinessStore).not.toHaveBeenCalled();
  });

  it('keeps an ordinary launch unchanged: hydrate, and let the caller open the API', async () => {
    const startServer = vi.fn(async () => {});
    const refreshBusinessStore = vi.fn(async () => {});

    const outcome = await crossStorageUpgradeBarrier({
      startServer,
      readStatus: async () => status({ phase: 'ready', done: 10 }),
      refreshBusinessStore,
    });

    expect(outcome).toEqual({ phase: 'ready' });
    expect(refreshBusinessStore).toHaveBeenCalledTimes(1);
    expect(startServer).not.toHaveBeenCalled();
  });

  it('surfaces the same failure as before when the store cannot describe itself', async () => {
    const failure = new Error('sidecar is not listening');
    await expect(crossStorageUpgradeBarrier({
      startServer: async () => {},
      readStatus: async () => { throw failure; },
      refreshBusinessStore: async () => { throw failure; },
    })).rejects.toThrow('sidecar is not listening');
  });
});
