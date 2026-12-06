import type { CorrectionItem, MemoryRecord } from "../../adapters/transport/memory";


export type MemoryViewStatus =
  | "loading"
  | "disabled"
  | "error"
  | "no-project"
  | "ready";

export interface ProfileState {
  status: MemoryViewStatus;
  entries: MemoryRecord[];
  error: string | null;
}


export interface CorrectionRow {
  item: CorrectionItem;
  detail: MemoryRecord | null;
}

export interface CorrectionsState {
  status: MemoryViewStatus;
  rows: CorrectionRow[];
  error: string | null;
}

export const loadingProfile = (): ProfileState => ({
  status: "loading",
  entries: [],
  error: null,
});

export const loadingCorrections = (): CorrectionsState => ({
  status: "loading",
  rows: [],
  error: null,
});

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
