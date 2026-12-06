import { describe, expect, it } from 'vitest';
import { decodeEnvelope, encodeEnvelope } from './wire.js';







const ERROR_BODY_TAG = 23;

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

function fieldString(field: number, value: string): number[] {
  const encoded = Array.from(new TextEncoder().encode(value));
  return [...varint((field << 3) | 2), ...varint(encoded.length), ...encoded];
}


function errorEnvelope(fields: Array<[number, string]>): Uint8Array {
  const body = fields.flatMap(([field, value]) => fieldString(field, value));
  return Uint8Array.from([...varint((ERROR_BODY_TAG << 3) | 2), ...varint(body.length), ...body]);
}

describe('wire error kind', () => {
  it('decodes field 5 when the sidecar reports why a session is unavailable', () => {
    const decoded = decodeEnvelope(
      errorEnvelope([
        [1, 'session_unavailable'],
        [2, 'history is corrupt'],
        [5, 'corrupt_history'],
      ]),
    );
    expect(decoded.body).toEqual({
      type: 'error',
      code: 'session_unavailable',
      message: 'history is corrupt',
      kind: 'corrupt_history',
    });
  });

  it('leaves kind unset for an older sidecar that only writes fields 1-4', () => {
    const decoded = decodeEnvelope(
      errorEnvelope([
        [1, 'session_unavailable'],
        [2, 'history is corrupt'],
      ]),
    );
    expect(decoded.body).toMatchObject({ type: 'error', code: 'session_unavailable' });
    expect(decoded.body).not.toHaveProperty('kind');
  });

  it('treats an empty field 5 as no reason at all', () => {
    const decoded = decodeEnvelope(
      errorEnvelope([
        [1, 'session_unavailable'],
        [2, 'history is corrupt'],
        [5, ''],
      ]),
    );
    expect(decoded.body).not.toHaveProperty('kind');
  });

  it('never writes field 5 on the client side', () => {
    const frame = encodeEnvelope({
      requestId: '',
      sessionId: '',
      epoch: 0,
      revision: 0,
      
      body: { type: 'error', code: 'session_unavailable', message: 'gone', kind: 'corrupt' },
    });
    const decoded = decodeEnvelope(frame);
    expect(decoded.body).toMatchObject({ type: 'error', code: 'session_unavailable' });
    expect(decoded.body).not.toHaveProperty('kind');
  });
});
