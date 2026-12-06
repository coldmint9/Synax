import { describe, expect, it } from 'vitest';
import { decodeEnvelope, encodeEnvelope, type SidecarBody, type SidecarEnvelope } from './wire.js';





const FLOW_COMMAND_TAG = 56;
const FLOW_STATE_TAG = 57;

function envelope(body: SidecarBody): SidecarEnvelope {
  return { requestId: '', sessionId: '', epoch: 0, revision: 0, body };
}


function bodyKey(bytes: Uint8Array): number {
  let value = 0;
  let shift = 0;
  for (const byte of bytes) {
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return value;
    shift += 7;
  }
  throw new Error('truncated protobuf key');
}

describe('flow ledger wire codec', () => {
  it('round trips a flow command with binary-safe payload bytes', () => {
    const message = envelope({
      type: 'flow_command',
      operation: 'append',
      payload: new Uint8Array([0, 1, 128, 255]),
    });
    const decoded = decodeEnvelope(encodeEnvelope(message));
    expect(decoded).toEqual(message);
    expect(decoded.body.type).toBe('flow_command');
    if (decoded.body.type === 'flow_command') {
      expect(decoded.body.operation).toBe('append');
      expect(Array.from(decoded.body.payload)).toEqual([0, 1, 128, 255]);
    }
  });

  it('round trips a flow reply with binary-safe state bytes', () => {
    const message = envelope({ type: 'flow_state', stateJson: new Uint8Array([123, 0, 125]) });
    const decoded = decodeEnvelope(encodeEnvelope(message));
    expect(decoded).toEqual(message);
  });

  it('keeps the operation name intact, including non-ASCII text', () => {
    const message = envelope({
      type: 'flow_command',
      operation: 'putMeta:线程',
      payload: new TextEncoder().encode('{"channelId":"ch_1"}'),
    });
    const decoded = decodeEnvelope(encodeEnvelope(message));
    expect(decoded.body).toMatchObject({ type: 'flow_command', operation: 'putMeta:线程' });
    if (decoded.body.type === 'flow_command')
      expect(new TextDecoder().decode(decoded.body.payload)).toBe('{"channelId":"ch_1"}');
  });

  it('numbers the flow bodies 56 and 57', () => {
    const command = encodeEnvelope(envelope({ type: 'flow_command', operation: 'read', payload: new Uint8Array() }));
    const state = encodeEnvelope(envelope({ type: 'flow_state', stateJson: new Uint8Array() }));
    expect(bodyKey(command)).toBe((FLOW_COMMAND_TAG << 3) | 2);
    expect(bodyKey(state)).toBe((FLOW_STATE_TAG << 3) | 2);
  });
});
