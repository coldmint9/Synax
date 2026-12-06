import { logger } from '../../infrastructure/runtime/logger.js';
import type { FlowLedger } from './flow-ports.js';
import { MemoryFlowLedger } from './memory-ledger.js';
import {
  SidecarFlowLedger,
  closeFlowSidecar,
  flowSidecarClient,
  flowSidecarConfigured,
  flowSidecarSupportsFlow,
  type FlowCommandInvoker,
} from './sidecar-ledger.js';









export type FlowLedgerMode = 'auto' | 'sidecar' | 'memory';

export const FLOW_LEDGER_MODE_ENV = 'SYNAX_FLOW_LEDGER';

export function flowLedgerMode(env: NodeJS.ProcessEnv = process.env): FlowLedgerMode {
  const value = env[FLOW_LEDGER_MODE_ENV]?.trim().toLowerCase();
  if (value === 'sidecar' || value === 'memory') return value;
  return 'auto';
}

export interface FlowLedgerLogger {
  info(context: Record<string, unknown>, message: string): void;
  warn(context: Record<string, unknown>, message: string): void;
}

export interface FlowLedgerFactoryOptions {
  mode?: FlowLedgerMode;
  logger?: FlowLedgerLogger;
  
  command?: FlowCommandInvoker;
}






function isTestProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'test' || env.VITEST === 'true';
}










export async function createFlowLedger(options: FlowLedgerFactoryOptions = {}): Promise<FlowLedger> {
  const log = options.logger ?? logger;
  const mode = options.mode ?? flowLedgerMode();
  if (mode === 'memory') {
    log.info({ mode }, '[flow] ledger: in-memory (configured)');
    return new MemoryFlowLedger();
  }
  if (options.command) {
    log.info({ mode }, '[flow] ledger: rust sidecar');
    return new SidecarFlowLedger({ command: options.command });
  }
  if (!flowSidecarConfigured()) {
    if (mode === 'sidecar') {
      throw new Error('Flow ledger requires the runtime sidecar, but SYNAX_RUNTIME_SIDECAR_SOCKET/TOKEN are unset.');
    }
    log.info({ mode }, '[flow] ledger: in-memory (no runtime sidecar address)');
    return new MemoryFlowLedger();
  }
  if (isTestProcess() && mode !== 'sidecar') {
    log.info({ mode }, '[flow] ledger: in-memory (test process)');
    return new MemoryFlowLedger();
  }
  const client = flowSidecarClient();
  if (!client) {
    log.info({ mode }, '[flow] ledger: in-memory (no runtime sidecar client)');
    return new MemoryFlowLedger();
  }
  if (!(await flowSidecarSupportsFlow(client))) {
    if (mode === 'sidecar') throw new Error('Runtime sidecar does not advertise the flow capability; rebuild it.');
    log.warn({ mode }, '[flow] ledger: in-memory (sidecar lacks the flow capability)');
    return new MemoryFlowLedger();
  }
  log.info({ mode }, '[flow] ledger: rust sidecar');
  return new SidecarFlowLedger({ client });
}


export function closeFlowLedger(): void {
  closeFlowSidecar();
}
