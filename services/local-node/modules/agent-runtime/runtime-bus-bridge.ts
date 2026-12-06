import { sendAgentSessionToParent } from '../../infrastructure/runtime/ipc/agent-session-protocol.js';
import { runtimeBus, type RuntimeBusEvent } from './runtime-bus.js';

let workerNotifier: ((event: RuntimeBusEvent) => void) | undefined;

export function setRuntimeWorkerNotifier(notify: (event: RuntimeBusEvent) => void): void {
  workerNotifier = notify;
}


export function emitRuntimeBusEvent(event: RuntimeBusEvent): void {
  
  runtimeBus.emit(event);
  if (process.env.SYNAX_AGENT_SESSION_CHILD === '1') {
    sendAgentSessionToParent({ type: 'runtime:event', event });
  } else if (event.type === 'subagent_state_changed' || event.type === 'merge_worker_progress') {
    workerNotifier?.(event);
  }
}
