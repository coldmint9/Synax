







export type MigrationState =
  | "not-needed"
  | "pending"
  | "running"
  | "done"
  | "failed";


export type MigrationStage =
  | "idle"
  | "scan"
  | "prepare"
  | "copy"
  | "verify"
  | "done";

export interface MigrationCounts {
  total: number;
  copied: number;
  skipped: number;
  failed: number;
}





export interface MigrationSnapshot {
  state: MigrationState;
  stage: MigrationStage;
  
  version: string | null;
  from: string;
  to: string;
  entries: MigrationCounts;
  files: { total: number; copied: number };
  bytes: { total: number; copied: number };
  
  current: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  
  resumed: boolean;
  



  fresh: boolean;
}


export interface MigrationStateFile {
  state: Exclude<MigrationState, "not-needed">;
  stage: MigrationStage;
  version: string | null;
  from: string;
  to: string;
  pid: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  bytes: { total: number; copied: number };
  files: { total: number; copied: number };
  entries: MigrationCounts;
  
  fresh?: boolean;
}
