import { afterEach, describe, expect, it } from 'vitest';
import { readClientVersion } from '../clientVersion';

function stubBridge(api: unknown): void {
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: api });
}

afterEach(() => {
  Reflect.deleteProperty(window, 'electronAPI');
});

describe('readClientVersion', () => {
  it('reports the installed desktop app version', async () => {
    stubBridge({ getAppVersion: async () => '0.13.12' });

    await expect(readClientVersion()).resolves.toBe('0.13.12');
  });

  it('trims and bounds whatever the bridge returns', async () => {
    stubBridge({ getAppVersion: async () => `  ${'9'.repeat(40)}  ` });

    await expect(readClientVersion()).resolves.toBe('9'.repeat(32));
  });

  it('returns nothing when the desktop bridge is absent (web build)', async () => {
    await expect(readClientVersion()).resolves.toBeNull();
  });

  it('returns nothing when the bridge fails, so feedback still submits', async () => {
    stubBridge({ getAppVersion: async () => { throw new Error('ipc closed'); } });

    await expect(readClientVersion()).resolves.toBeNull();
  });
});
