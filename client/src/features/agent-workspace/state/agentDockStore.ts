import { create } from "zustand";
import type { ReasoningEffort } from "../../../adapters/transport/agentRuntime";






export interface AgentComposerPreferenceState {
  composerProviderId: string | null;
  composerModelId: string | null;
  composerReasoningEffort: ReasoningEffort;
  setComposerProviderId: (id: string | null) => void;
  setComposerModelId: (id: string | null) => void;
  setComposerReasoningEffort: (effort: ReasoningEffort) => void;
  reset: () => void;
}

const initialState = {
  composerProviderId: null as string | null,
  composerModelId: null as string | null,
  composerReasoningEffort: "high" as ReasoningEffort,
};

export const useAgentDockStore = create<AgentComposerPreferenceState>((set) => ({
  ...initialState,
  setComposerProviderId: (id) => set({ composerProviderId: id }),
  setComposerModelId: (id) => set({ composerModelId: id }),
  setComposerReasoningEffort: (effort) =>
    set({ composerReasoningEffort: effort }),
  reset: () => set(initialState),
}));
