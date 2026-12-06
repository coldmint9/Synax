import type {
  ContextContributor,
  ContextSection,
  MemoryHit,
  MemoryKind,
  MemoryQuery,
  MemoryRecord,
  MemoryScope,
  MemoryStatus,
  MemoryWriteCandidate,
  MemoryWriteResult,
  GuardSpec,
} from './contracts.js';
import type { MemoryLogger } from './ports.js';
import { silentLogger } from './ports.js';
import { MemoryService, type CorrectionListFilter, type MemoryServiceOptions } from './service.js';









export interface MemoryContributorOptions extends MemoryServiceOptions {
  mode: 'read' | 'full';
}

export interface MemoryListFilter {
  kind?: MemoryKind;
  status?: MemoryStatus;
  limit?: number;
  offset?: number;
}

export interface MemoryContributorHandle extends ContextContributor {
  close(): void;
  readonly mode: 'read' | 'full';
  readonly readOnly: boolean;
  list(projectId: string, filter?: MemoryListFilter): { items: MemoryRecord[]; total: number };
  get(id: string): MemoryRecord | null;
  search(query: MemoryQuery): MemoryHit[];
  
  profile(scope: MemoryScope, subjectId?: string, projectId?: string): ContextSection | null;
  
  guards(projectId: string, subjectId?: string): ContextSection | null;
  guardSpecs(projectId: string, subjectId?: string): GuardSpec[];
  listCorrections(filter?: CorrectionListFilter): MemoryRecord[];
  



  reclassifyLegacyPreferences?(subjectId: string): {
    reclassified: number;
    duplicates: number;
    readOnly: boolean;
    ids: string[];
  };
  stats(projectId: string): {
    total: number;
    byKind: Record<string, number>;
    active: number;
    archived: number;
    superseded: number;
    indexed: number;
  };
  write?(candidate: MemoryWriteCandidate): MemoryWriteResult;
  update?(
    id: string,
    patch: Partial<
      Pick<
        MemoryRecord,
        'title' | 'content' | 'tags' | 'confidence' | 'status' | 'expiresAt' | 'facet' | 'pinned'
      >
    >,
  ): MemoryRecord | null;
  feedback?(id: string, accepted: boolean): MemoryRecord | null;
  remove?(id: string): boolean;
  consolidate?(projectId?: string): {
    before: number;
    after: number;
    segments: number;
  };
}

export async function createMemoryContributor(
  options: MemoryContributorOptions,
): Promise<MemoryContributorHandle> {
  const logger: MemoryLogger = options.logger ?? silentLogger;
  const service = new MemoryService({ ...options, logger });
  const opened = service.open();
  
  if (opened.readOnly && options.readOnly !== true) {
    logger.warn('memory store opened read-only; injection continues with last committed data');
  }

  const handle: MemoryContributorHandle = {
    id: 'project-memory',
    mode: options.mode,
    readOnly: opened.readOnly,
    async contribute(input) {
      try {
        return service.contribute(input);
      } catch (error) {
        
        logger.error(`memory contribute failed: ${String(error)}`);
        return null;
      }
    },
    list: (projectId, filter) => service.list(projectId, filter),
    get: (id) => service.get(id),
    search: (query) => service.search(query),
    profile: (scope, subjectId, projectId) => service.profile(scope, subjectId, projectId),
    guards: (projectId, subjectId) => service.guards(projectId, subjectId),
    guardSpecs: (projectId, subjectId) => service.guardSpecs(projectId, subjectId),
    listCorrections: (filter) => service.listCorrections(filter),
    reclassifyLegacyPreferences: (subjectId) =>
      service.reclassifyLegacyPreferences(subjectId),
    stats: (projectId) => service.stats(projectId),
    close() {
      service.close();
    },
  };

  if (options.mode === 'full') {
    handle.write = (candidate) => service.write(candidate);
    handle.update = (id, patch) => service.update(id, patch);
    handle.feedback = (id, accepted) => service.feedback(id, accepted);
    handle.remove = (id) => service.remove(id);
    handle.consolidate = (projectId) => service.consolidate(projectId);
  }

  return handle;
}
