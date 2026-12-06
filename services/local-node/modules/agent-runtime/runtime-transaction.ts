import { agentRuntimeStore } from './session-store.js';



export function runtimeTransaction<T>(action: () => T): T {
  return agentRuntimeStore.transaction(action);
}
