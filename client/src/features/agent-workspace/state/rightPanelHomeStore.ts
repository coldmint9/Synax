import { create } from "zustand";

export type RightHomeTab = "widgets" | "workflows";

const STORAGE_KEY = "synax-sessions-right-home-tab";

function readTab(): RightHomeTab {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === "widgets" || value === "workflows") return value;
  } catch {
    
  }
  return "widgets";
}

function writeTab(tab: RightHomeTab): void {
  try {
    localStorage.setItem(STORAGE_KEY, tab);
  } catch {
    
  }
}

interface RightPanelHomeState {
  tab: RightHomeTab;
  focusRunId: string | null;
  expandToken: number;
  setTab: (tab: RightHomeTab) => void;
  openWorkflows: (runId?: string) => void;
  consumeFocusRun: () => string | null;
}

export const useRightPanelHomeStore = create<RightPanelHomeState>(
  (set, get) => ({
    tab: readTab(),
    focusRunId: null,
    expandToken: 0,
    setTab: (tab) => {
      writeTab(tab);
      set({ tab });
    },
    openWorkflows: (runId) => {
      writeTab("workflows");
      set((state) => ({
        tab: "workflows",
        focusRunId: runId ?? null,
        expandToken: state.expandToken + 1,
      }));
    },
    consumeFocusRun: () => {
      const id = get().focusRunId;
      if (id) set({ focusRunId: null });
      return id;
    },
  }),
);
