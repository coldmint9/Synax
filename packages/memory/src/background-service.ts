import { randomUUID } from 'node:crypto';
import {
  BackgroundError,
  type BackgroundChange,
  type BackgroundEntry,
  type BackgroundListItem,
  type BackgroundProposal,
  type BackgroundService,
  type BackgroundSource,
} from './background-contracts.js';
import {
  BACKGROUND_ENTRY_LIMIT,
  BACKGROUND_PENDING_LIMIT,
  validateBackgroundChange,
  validateBackgroundId,
  validateBackgroundSource,
} from './background-policy.js';
import type { BackgroundProject, BackgroundRepository, StoredBackgroundEntry } from './background-repository.js';

interface BackgroundServiceOptions {
  repository: BackgroundRepository;
  readOnly?: boolean;
  now?: () => Date;
  enabled?: () => Promise<boolean>;
  withWriter?: <T>(write: () => Promise<T>) => Promise<T>;
}

function byTimeAndId(a: { id: string }, b: { id: string }, timeA: string, timeB: string): number {
  return timeB.localeCompare(timeA) || a.id.localeCompare(b.id);
}

function toEntry(entry: StoredBackgroundEntry, today: string): BackgroundEntry {
  return { ...entry, needsReview: !!entry.reviewAfter && entry.reviewAfter <= today };
}

function toListItem(entry: StoredBackgroundEntry, today: string): BackgroundListItem {
  const { body, source, publishedBy, ...item } = toEntry(entry, today);
  return item;
}

function assertApplicable(state: BackgroundProject, change: BackgroundChange): StoredBackgroundEntry | null {
  if (change.kind === 'create') {
    if (state.entries.length >= BACKGROUND_ENTRY_LIMIT) {
      throw new BackgroundError('limit', 'Published background limit reached.');
    }
    return null;
  }
  const current = state.entries.find((entry) => entry.id === change.entryId);
  if (!current || current.revision !== change.expectedRevision) {
    throw new BackgroundError('conflict', 'Background entry has changed or been withdrawn. Reload the published entries.');
  }
  return current;
}

function publish(args: {
  state: BackgroundProject;
  change: BackgroundChange;
  actor: string;
  source: BackgroundSource;
  at: string;
  proposalId?: string;
}): StoredBackgroundEntry | null {
  const { state, change, actor, source, at, proposalId } = args;
  const current = assertApplicable(state, change);
  const entryId = current?.id ?? randomUUID();
  const revision = (current?.revision ?? 0) + 1;

  
  state.entries = state.entries.filter((entry) => entry.id !== entryId);
  state.publications.push({
    action: change.kind,
    entryId,
    revision,
    actor,
    source,
    at,
    ...(proposalId === undefined ? {} : { proposalId }),
  });

  if (change.kind === 'remove') return null;
  const entry = {
    ...change.content,
    id: entryId,
    projectId: state.projectId,
    revision,
    updatedAt: at,
    source,
    publishedBy: actor,
  };
  state.entries.push(entry);
  return entry;
}

export function createBackgroundService({
  repository,
  readOnly = false,
  now = () => new Date(),
  enabled = async () => true,
  withWriter = (write) => write(),
}: BackgroundServiceOptions): BackgroundService {
  const projectWriters = new Map<string, Promise<unknown>>();

  async function requireEnabled(): Promise<void> {
    if (!(await enabled())) throw new BackgroundError('read_only', 'Project memory is disabled.');
  }

  async function readProject(projectId: string): Promise<BackgroundProject> {
    validateBackgroundId(projectId, 'project ID');
    await requireEnabled();
    return repository.read(projectId);
  }

  async function readEntries(projectId: string): Promise<StoredBackgroundEntry[]> {
    validateBackgroundId(projectId, 'project ID');
    await requireEnabled();
    return repository.readEntries(projectId);
  }

  function requireHost(): void {
    if (readOnly) throw new BackgroundError('read_only', 'Project background management requires the local host.');
  }

  async function transact<T>(
    projectId: string,
    update: (state: BackgroundProject, at: string) => { value: T; changed: boolean },
  ): Promise<T> {
    requireHost();
    const previous = projectWriters.get(projectId);
    const operation = (previous ?? Promise.resolve()).catch(() => {}).then(() => withWriter(async () => {
      const state = await readProject(projectId);
      const { value, changed } = update(state, now().toISOString());
      if (changed) {
        await requireEnabled();
        await repository.write(state);
      }
      return value;
    }));
    projectWriters.set(projectId, operation);
    try {
      return await operation;
    } finally {
      if (projectWriters.get(projectId) === operation) projectWriters.delete(projectId);
    }
  }

  return {
    async list(projectId, { query = '', offset = 0, limit = 20 } = {}) {
      if (typeof query !== 'string' || !Number.isSafeInteger(offset) || offset < 0
        || !Number.isSafeInteger(limit) || limit < 1) {
        throw new BackgroundError('invalid', 'Invalid background list options.');
      }
      const entries = await readEntries(projectId);
      const needle = query.trim().normalize('NFKC').toLowerCase();
      const items = entries
        .filter((entry) => entry.title.normalize('NFKC').toLowerCase().includes(needle))
        .sort((a, b) => byTimeAndId(a, b, a.updatedAt, b.updatedAt));
      const today = now().toISOString().slice(0, 10);
      return {
        items: items.slice(offset, offset + Math.min(limit, BACKGROUND_ENTRY_LIMIT))
          .map((entry) => toListItem(entry, today)),
        total: items.length,
      };
    },
    async read(projectId, id) {
      validateBackgroundId(id, 'entry ID');
      const entries = await readEntries(projectId);
      const entry = entries.find((item) => item.id === id);
      return entry ? toEntry(entry, now().toISOString().slice(0, 10)) : null;
    },
    async pending(projectId) {
      requireHost();
      const state = await readProject(projectId);
      return state.proposals.filter((proposal) => proposal.status === 'pending')
        .sort((a, b) => byTimeAndId(a, b, a.createdAt, b.createdAt));
    },
    async apply(projectId, input, actor) {
      validateBackgroundId(actor, 'actor');
      const change = validateBackgroundChange(input);
      return transact(projectId, (state, at) => {
        const entry = publish({ state, change, at, actor, source: { kind: 'user' } });
        return { value: entry ? toEntry(entry, at.slice(0, 10)) : null, changed: true };
      });
    },
    async propose(projectId, input, member, requestId) {
      const change = validateBackgroundChange(input);
      const source = validateBackgroundSource(member);
      validateBackgroundId(requestId, 'request ID');
      return transact(projectId, (state, createdAt) => {
        const retry = state.proposals.find((proposal) =>
          proposal.requestId === requestId && proposal.source.agentId === source.agentId,
        );
        if (retry) {
          if (JSON.stringify(retry.change) !== JSON.stringify(change) || retry.source.seq !== source.seq
            || retry.source.channelId !== source.channelId || retry.source.messageId !== source.messageId) {
            throw new BackgroundError('conflict', 'This request ID already has a different proposal.');
          }
          return { value: retry, changed: false };
        }
        assertApplicable(state, change);
        if (state.proposals.filter((proposal) => proposal.status === 'pending').length >= BACKGROUND_PENDING_LIMIT) {
          throw new BackgroundError('limit', 'Pending background proposal limit reached.');
        }
        const value: BackgroundProposal = {
          id: randomUUID(), projectId, change, source, requestId, createdAt, status: 'pending',
        };
        state.proposals.push(value);
        return { value, changed: true };
      });
    },
    async review(projectId, id, decision, actor) {
      validateBackgroundId(id, 'proposal ID');
      validateBackgroundId(actor, 'actor');
      if (decision !== 'approve' && decision !== 'reject') {
        throw new BackgroundError('invalid', 'Invalid background review decision.');
      }
      return transact(projectId, (state, at) => {
        const index = state.proposals.findIndex((item) => item.id === id);
        const proposal = state.proposals[index];
        if (!proposal) throw new BackgroundError('not_found', 'Background proposal not found.');
        const status = decision === 'approve' ? 'approved' : 'rejected';
        if (proposal.status === status) return { value: proposal, changed: false };
        if (proposal.status !== 'pending') throw new BackgroundError('conflict', 'Background proposal already reviewed.');
        if (decision === 'approve') {
          publish({ state, change: proposal.change, source: proposal.source, actor, at, proposalId: proposal.id });
        }
        const value: BackgroundProposal = { ...proposal, status, reviewedBy: actor, reviewedAt: at };
        state.proposals[index] = value;
        return { value, changed: true };
      });
    },
  };
}
