import { describe, expect, it } from 'vitest';
import {
  decodeEnvelope,
  encodeEnvelope,
  STORAGE_UPGRADE_STATUS_OPERATION,
  STORAGE_UPGRADING,
  type SidecarEnvelope,
} from './wire.js';












const envelope = (body: SidecarEnvelope['body'], sessionId = ''): SidecarEnvelope => ({
  requestId: 'req',
  sessionId,
  epoch: 0,
  revision: 0,
  body,
});


const bare = (body: SidecarEnvelope['body']): SidecarEnvelope => ({
  requestId: '',
  sessionId: '',
  epoch: 0,
  revision: 0,
  body,
});

function varint(value: number): number[] {
  const bytes: number[] = [];
  let current = value;
  do {
    let byte = current & 0x7f;
    current >>>= 7;
    if (current) byte |= 0x80;
    bytes.push(byte);
  } while (current);
  return bytes;
}


function bodyFrame(tag: number, fields: number[]): Uint8Array {
  return Uint8Array.from([...varint((tag << 3) | 2), ...varint(fields.length), ...fields]);
}


function historyStateFrame(stateJson: string): Uint8Array {
  const json = Array.from(new TextEncoder().encode(stateJson));
  return bodyFrame(41, [...varint((1 << 3) | 2), ...varint(json.length), ...json]);
}

describe('storage upgrade protocol', () => {
  it('asks for the status as the history operation the merged sidecar answers', () => {
    const frame = encodeEnvelope(bare({ type: 'history_command', operation: STORAGE_UPGRADE_STATUS_OPERATION, payload: new Uint8Array() }));
    const operation = Array.from(new TextEncoder().encode(STORAGE_UPGRADE_STATUS_OPERATION));
    expect(Array.from(frame)).toEqual([
      0xc2, 0x02, 4 + operation.length, 0x0a, operation.length, ...operation, 0x12, 0x00,
    ]);
  });

  it('reads the progress out of a history_state body', () => {
    const decoded = decodeEnvelope(historyStateFrame('{"phase":"importing","done":12,"total":40,"failed":1}'));
    expect(decoded.body.type).toBe('history_state');
    if (decoded.body.type !== 'history_state') return;
    expect(JSON.parse(new TextDecoder().decode(decoded.body.stateJson))).toEqual({
      phase: 'importing', done: 12, total: 40, failed: 1,
    });
  });

  it('does not decode tags 58 and 59 as an upgrade pair', () => {
    
    expect(() => decodeEnvelope(bodyFrame(58, []))).toThrow('Unsupported sidecar response body field 58');
    expect(() => decodeEnvelope(bodyFrame(59, []))).toThrow('Unsupported sidecar response body field 59');
  });

  it('keeps the upgrading error code as the sidecar sends it', () => {
    const code = Array.from(new TextEncoder().encode(STORAGE_UPGRADING));
    const decoded = decodeEnvelope(bodyFrame(23, [...varint((1 << 3) | 2), ...varint(code.length), ...code]));
    expect(decoded.body).toMatchObject({ type: 'error', code: 'upgrading' });
  });
});

describe('session repair protocol', () => {
  it('writes an apply request as tag 60 with an explicit false flag', () => {
    
    const frame = encodeEnvelope(envelope({ type: 'session_repair', dryRun: false }, 'ars_1'));
    expect(Array.from(frame.slice(-5))).toEqual([0xe2, 0x03, 0x02, 0x08, 0x00]);
  });

  it('writes a dry-run request as an explicit true flag', () => {
    expect(Array.from(encodeEnvelope(bare({ type: 'session_repair', dryRun: true }))))
      .toEqual([0xe2, 0x03, 0x02, 0x08, 0x01]);
  });

  it('reads a request that omits the flag as dry-run', () => {
    
    const decoded = decodeEnvelope(bodyFrame(60, []));
    expect(decoded.body).toEqual({ type: 'session_repair', dryRun: true });
  });

  it('reads the truncation plan from a hand-built tag 61 body', () => {
    const result = { mode: 'truncate', keepFrames: 900, dropFrames: 37, keepCommit: 900, missingPayloads: 2 };
    const json = Array.from(new TextEncoder().encode(JSON.stringify(result)));
    const decoded = decodeEnvelope(bodyFrame(61, [...varint((1 << 3) | 2), ...varint(json.length), ...json]));
    expect(decoded.body.type).toBe('session_repair_state');
    if (decoded.body.type !== 'session_repair_state') return;
    expect(JSON.parse(new TextDecoder().decode(decoded.body.resultJson))).toEqual(result);
  });

  it('writes the report as tag 61 with the JSON in field 1', () => {
    const resultJson = new TextEncoder().encode('{"mode":"truncate"}');
    const expected = [0xea, 0x03, resultJson.length + 2, 0x0a, resultJson.length, ...Array.from(resultJson)];
    expect(Array.from(encodeEnvelope(bare({ type: 'session_repair_state', resultJson })))).toEqual(expected);
  });
});
