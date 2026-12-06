import type { BackgroundEntry, BackgroundProposal, BackgroundSource } from './background-contracts.js';

export type StoredBackgroundEntry = Omit<BackgroundEntry, 'needsReview'>;

export interface BackgroundPublication {
  action: 'create' | 'update' | 'remove';
  entryId: string;
  revision: number;
  actor: string;
  at: string;
  source: BackgroundSource;
  proposalId?: string;
}

export interface BackgroundProject {
  schema: 1;
  projectId: string;
  entries: StoredBackgroundEntry[];
  proposals: BackgroundProposal[];
  publications: BackgroundPublication[];
}

export interface BackgroundRepository {
  readEntries(projectId: string): Promise<StoredBackgroundEntry[]>;
  read(projectId: string): Promise<BackgroundProject>;
  write(state: BackgroundProject): Promise<void>;
}
