






import { useSyncExternalStore } from "react";
import { create } from "zustand";
import { configApi } from "../../adapters/transport/config";
import {
  flowEntryEnabled,
  type FlowConfig,
} from "../../../../packages/contracts/flow";

interface FlowEntryState {
  enabled: boolean;
  
  loaded: boolean;
  apply: (flow: FlowConfig | undefined) => void;
  setEnabled: (enabled: boolean) => void;
}

export const useFlowEntryStore = create<FlowEntryState>((set) => ({
  enabled: false,
  loaded: false,
  apply: (flow) => set({ enabled: flowEntryEnabled(flow), loaded: true }),
  setEnabled: (enabled) => set({ enabled, loaded: true }),
}));

let reading: Promise<void> | null = null;


export function refreshFlowEntry(): Promise<void> {
  if (reading) return reading;
  reading = configApi
    .getGlobal()
    .then(({ config }) => useFlowEntryStore.getState().apply(config.flow))
    
    .catch(() => undefined)
    .finally(() => {
      reading = null;
    });
  return reading;
}

export const useFlowEntryEnabled = () => useFlowEntryStore((s) => s.enabled);
export const useFlowEntryLoaded = () => useFlowEntryStore((s) => s.loaded);


const READ_SNAPSHOT = true;
const readSnapshot = () => READ_SNAPSHOT;

function subscribeFlowEntryRead(): () => void {
  
  
  if (!useFlowEntryStore.getState().loaded) void refreshFlowEntry();
  return () => {};
}










export function useFlowEntryRead(): void {
  useSyncExternalStore(subscribeFlowEntryRead, readSnapshot);
}


export const setFlowEntryEnabled = (enabled: boolean) =>
  useFlowEntryStore.getState().setEnabled(enabled);
