import { beforeEach, describe, expect, it, vi } from 'vitest';

const { postParentMessage } = vi.hoisted(() => ({
  postParentMessage: vi.fn(() => true),
}));
vi.mock('../../runtime/parent-channel.js', () => ({ postParentMessage }));

import {
  CUA_CONNECTION_REQUEST_MESSAGE,
  requestCuaConnection,
  resetCuaConnectionRequest,
} from '../cua-connection-request.js';

describe('Cua connection request', () => {
  beforeEach(() => {
    postParentMessage.mockClear();
    postParentMessage.mockReturnValue(true);
    resetCuaConnectionRequest();
  });

  it('asks the desktop parent once per debounce window', () => {
    const start = 1_000_000;

    expect(requestCuaConnection(start)).toBe(true);
    expect(requestCuaConnection(start + 5_000)).toBe(false);
    expect(requestCuaConnection(start + 10_000)).toBe(true);

    expect(postParentMessage).toHaveBeenCalledTimes(2);
    expect(postParentMessage).toHaveBeenCalledWith({
      type: CUA_CONNECTION_REQUEST_MESSAGE,
    });
  });

  it('uses the message type the desktop supervisor listens for', () => {
    expect(CUA_CONNECTION_REQUEST_MESSAGE).toBe('synax:cua-connection-request');
  });
});
