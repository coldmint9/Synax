import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { AgentSessionMode } from "../../../adapters/transport/agentRuntime";







export const COMPOSER_MODE_PREFERENCE_KEY = "synax-composer-mode-v1";


export type DraftComposerMode = Extract<
  AgentSessionMode,
  "chat" | "goal" | "super"
>;

export const DEFAULT_COMPOSER_MODE: DraftComposerMode = "chat";

export function isDraftComposerMode(
  value: unknown,
): value is DraftComposerMode {
  return value === "chat" || value === "goal" || value === "super";
}

interface ComposerModePreferenceState {
  lastMode: DraftComposerMode;
  rememberMode: (mode: DraftComposerMode) => void;
  reset: () => void;
}

export const useComposerModePreference =
  create<ComposerModePreferenceState>()(
    persist(
      (set) => ({
        lastMode: DEFAULT_COMPOSER_MODE,
        rememberMode: (mode) => set({ lastMode: mode }),
        reset: () => set({ lastMode: DEFAULT_COMPOSER_MODE }),
      }),
      {
        name: COMPOSER_MODE_PREFERENCE_KEY,
        storage: createJSONStorage(() => localStorage),
        partialize: (state) => ({ lastMode: state.lastMode }),
        merge: (persisted, current) => {
          const lastMode = (persisted as { lastMode?: unknown } | undefined)
            ?.lastMode;
          return {
            ...current,
            lastMode: isDraftComposerMode(lastMode)
              ? lastMode
              : DEFAULT_COMPOSER_MODE,
          };
        },
      },
    ),
  );


export function readLastComposerMode(): DraftComposerMode {
  const mode = useComposerModePreference.getState().lastMode;
  return isDraftComposerMode(mode) ? mode : DEFAULT_COMPOSER_MODE;
}


export function rememberLastComposerMode(mode: AgentSessionMode): void {
  if (!isDraftComposerMode(mode)) return;
  useComposerModePreference.getState().rememberMode(mode);
}
