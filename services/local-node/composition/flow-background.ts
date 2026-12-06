import { BackgroundError, type BackgroundService } from '../../../packages/memory/src/background-contracts.js';
import { DATA_ROOT } from '../infrastructure/runtime/env.js';
import { memorySwitchConfigPath, readMemoryEnabledAsync } from './memory-switch.js';

let host: Promise<BackgroundService> | undefined;
let worker: Promise<BackgroundService> | undefined;

const configPath = memorySwitchConfigPath(DATA_ROOT);
const enabled = () => readMemoryEnabledAsync(configPath);

async function openService(readOnly: boolean): Promise<BackgroundService> {
  const { createBackgroundService, createBackgroundFileStore } = await import('../../../packages/memory/src/index.js');
  return createBackgroundService({
    repository: createBackgroundFileStore(DATA_ROOT),
    readOnly,
    enabled,
    withWriter: async (write) => {
      const { withMemoryHostWriter } = await import('./memory.js');
      return withMemoryHostWriter(write, () => new BackgroundError('read_only', 'Another process owns the project memory writer.'));
    },
  });
}

export async function getFlowBackground(): Promise<BackgroundService | null> {
  if (!(await enabled())) return null;
  if (process.env.SYNAX_AGENT_SESSION_CHILD === '1') {
    worker ??= openService(true).catch((error: unknown) => {
      worker = undefined;
      throw error;
    });
    return worker;
  }

  host ??= openService(false).catch((error: unknown) => {
    host = undefined;
    throw error;
  });
  return host;
}
