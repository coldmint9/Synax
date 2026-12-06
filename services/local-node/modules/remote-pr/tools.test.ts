import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemotePrSnapshot } from './contracts.js';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('./service.js', () => ({ remotePrService: { get } }));

import { remotePrTools } from './tools.js';

function snapshotOf(): RemotePrSnapshot {
  return {
    reference: { objectId: 'obj-1' },
    task: { repository: { provider: 'gitlab' } },
    pr: { number: 9, state: 'open', body: 'body' },
    local: {},
  } as unknown as RemotePrSnapshot;
}

const call = () =>
  remotePrTools[0].execute({
    sessionId: 'session-1',
    args: { objectId: 'obj-1' },
  } as never);

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue(snapshotOf());
});

describe('git.pr.read agent tool', () => {

  it('keeps the stored login path without alternate credentials', async () => {
    await call();

    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]).toEqual(['session-1', 'obj-1']);
  });
});
