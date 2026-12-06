import { describe, expect, it, vi } from 'vitest';
import { AcpClient, AcpRpcError, AcpTransportError, type AcpTransport } from './index.js';

function fixture(options: ConstructorParameters<typeof AcpClient>[1] = {}) {
  let receive = (_message: string) => {};
  let disconnect = (_error?: Error) => {};
  const messages: Record<string, unknown>[] = [];
  const close = vi.fn();
  const unsubscribe = vi.fn();
  const transport: AcpTransport = {
    send: message => messages.push(JSON.parse(message)),
    subscribe(listener, closed) {
      receive = listener;
      disconnect = closed;
      return unsubscribe;
    },
    close,
  };
  const client = new AcpClient(transport, options);
  const frame = (fields: object) => receive(JSON.stringify({ jsonrpc: '2.0', ...fields }));
  const initialize = () => {
    const handshake = client.initialize();
    frame({ id: 1, result: { protocolVersion: 1 } });
    return handshake;
  };
  return { client, messages, frame, initialize, receive, disconnect, close, unsubscribe };
}

describe('ACP client', () => {
  it('correlates simultaneous requests and allows reverse requests using the same ID', async () => {
    const onNotification = vi.fn();
    const onRequest = vi.fn().mockResolvedValue({ outcome: { outcome: 'selected', optionId: 'allow' } });
    const { client, frame, initialize, messages } = fixture({ onNotification, onRequest });
    await initialize();
    const prompt = client.request('session/prompt', { sessionId: 's' });
    const load = client.request('session/load', { sessionId: 'other' });
    await Promise.resolve();
    frame({ id: 2, method: 'session/request_permission', params: { sessionId: 's' } });
    frame({ id: 3, result: {} });
    frame({ method: 'session/update', params: { sessionId: 's', update: { content: '你好' } } });
    frame({ id: 2, result: { stopReason: 'end_turn' } });
    await expect(load).resolves.toEqual({});
    await expect(prompt).resolves.toEqual({ stopReason: 'end_turn' });
    expect(onNotification).toHaveBeenCalledWith('session/update', {
      sessionId: 's', update: { content: '你好' },
    });
    expect(onRequest).toHaveBeenCalledWith('session/request_permission', { sessionId: 's' }, expect.any(AbortSignal));
    expect(messages).toContainEqual({
      jsonrpc: '2.0', id: 2, result: { outcome: { outcome: 'selected', optionId: 'allow' } },
    });
  });

  it('rejects pending calls and aborts reverse work on disconnect without sending a late answer', async () => {
    let resolvePermission: (outcome: object) => void = () => {};
    const onRequest = vi.fn(() => new Promise(resolve => { resolvePermission = resolve; }));
    const { client, frame, initialize, disconnect, close, unsubscribe, messages } = fixture({ onRequest });
    await initialize();
    const prompt = client.request('session/prompt', {});
    await Promise.resolve();
    frame({ id: 'permission', method: 'session/request_permission' });
    disconnect();
    await expect(prompt).rejects.toBeInstanceOf(AcpTransportError);
    const signal = (onRequest.mock.calls[0] as unknown as [string, object, AbortSignal])[2];
    expect(signal.aborted).toBe(true);
    resolvePermission({ outcome: 'late' });
    await Promise.resolve();
    expect(messages.some(frame => frame.id === 'permission')).toBe(false);
    expect(close).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('closes on a malformed response instead of falsely resolving pending requests', async () => {
    const { client, receive, initialize, close } = fixture();
    await initialize();
    const request = client.request('session/new', {});
    await Promise.resolve();
    receive('{"jsonrpc":"2.0","id":2,"result":{},"error":{}}');
    await expect(request).rejects.toThrow('Invalid ACP message');
    expect(close).toHaveBeenCalledOnce();
  });

  it('preserves server errors, ignores late responses and keeps IDs monotonic', async () => {
    vi.useFakeTimers();
    try {
      const { client, initialize, frame, messages } = fixture();
      await initialize();
      const timed = expect(client.request('session/new', {}, 1)).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(1);
      await timed;
      const next = client.request('session/new', {});
      await Promise.resolve();
      frame({ id: 2, result: { sessionId: 'wrong' } });
      frame({ id: 3, error: { code: -32001, message: 'busy' } });
      await expect(next).rejects.toBeInstanceOf(AcpRpcError);
      expect(messages.map(message => message.id)).toEqual([1, 2, 3]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not send a prompt before a compatible handshake', async () => {
    const { client, frame, messages } = fixture();
    await expect(client.request('session/prompt', {})).rejects.toThrow('Initialize');
    const handshake = client.initialize();
    const prompt = client.request('session/prompt', {});
    frame({ id: 1, result: { protocolVersion: 99 } });
    await expect(handshake).rejects.toThrow('incompatible');
    await expect(prompt).rejects.toThrow('incompatible');
    expect(messages).toHaveLength(1);
  });
});
