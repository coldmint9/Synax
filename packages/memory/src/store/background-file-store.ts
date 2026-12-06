import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type {
  BackgroundChange,
  BackgroundContent,
  BackgroundMemberSource,
  BackgroundProposal,
  BackgroundSource,
} from '../background-contracts.js';
import type {
  BackgroundProject,
  BackgroundPublication,
  BackgroundRepository,
  StoredBackgroundEntry,
} from '../background-repository.js';

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isContent(value: unknown): value is BackgroundContent {
  return isRecord(value) && typeof value.title === 'string' && typeof value.gist === 'string'
    && typeof value.body === 'string' && (value.reviewAfter === undefined || typeof value.reviewAfter === 'string');
}

function isMember(value: unknown): value is BackgroundMemberSource {
  return isRecord(value) && value.kind === 'member' && typeof value.channelId === 'string'
    && typeof value.agentId === 'string' && typeof value.messageId === 'string' && isRevision(value.seq);
}

function isSource(value: unknown): value is BackgroundSource {
  return isMember(value) || (isRecord(value) && value.kind === 'user');
}

function isChange(value: unknown): value is BackgroundChange {
  if (!isRecord(value)) return false;
  if (value.kind === 'create') return isContent(value.content);
  if (typeof value.entryId !== 'string' || !isRevision(value.expectedRevision)) return false;
  return value.kind === 'remove' || (value.kind === 'update' && isContent(value.content));
}

function isEntry(value: unknown, projectId: string): value is StoredBackgroundEntry {
  return isRecord(value) && value.projectId === projectId && typeof value.id === 'string'
    && typeof value.updatedAt === 'string' && typeof value.publishedBy === 'string'
    && isRevision(value.revision) && isSource(value.source) && isContent(value);
}

function isProposal(value: unknown, projectId: string): value is BackgroundProposal {
  if (!isRecord(value) || value.projectId !== projectId || typeof value.id !== 'string'
    || typeof value.requestId !== 'string' || typeof value.createdAt !== 'string'
    || !isMember(value.source) || !isChange(value.change)) return false;
  return value.status === 'pending' || (
    (value.status === 'approved' || value.status === 'rejected')
    && typeof value.reviewedBy === 'string' && typeof value.reviewedAt === 'string'
  );
}

function isPublication(value: unknown): value is BackgroundPublication {
  return isRecord(value) && typeof value.entryId === 'string' && isRevision(value.revision)
    && typeof value.actor === 'string' && typeof value.at === 'string'
    && isSource(value.source)
    && (value.action === 'create' || value.action === 'update' || value.action === 'remove')
    && (value.proposalId === undefined || typeof value.proposalId === 'string');
}

function parseEntries(text: string, projectId: string): StoredBackgroundEntry[] {
  const data: unknown = JSON.parse(text);
  if (!isRecord(data) || data.schema !== 1 || data.projectId !== projectId
    || !Array.isArray(data.entries) || !data.entries.every((entry) => isEntry(entry, projectId))) {
    throw new Error('Invalid project background directory.');
  }
  return data.entries;
}

function parseProject(text: string, projectId: string): BackgroundProject {
  const separator = text.indexOf('\n');
  if (separator === -1) throw new Error('Invalid project background storage.');
  const entries = parseEntries(text.slice(0, separator), projectId);
  const data: unknown = JSON.parse(text.slice(separator + 1));
  if (!isRecord(data) || !Array.isArray(data.proposals)
    || !data.proposals.every((proposal) => isProposal(proposal, projectId))
    || !Array.isArray(data.publications) || !data.publications.every(isPublication)) {
    throw new Error('Invalid project background storage.');
  }
  return { schema: 1, projectId, entries, proposals: data.proposals, publications: data.publications };
}

async function readDirectory(filename: string): Promise<string> {
  const file = await open(filename, 'r');
  const buffer = Buffer.allocUnsafe(32 * 1024);
  const chunks: Buffer[] = [];
  const maxDirectoryBytes = 1024 * 1024;
  let size = 0;
  try {
    while (size < maxDirectoryBytes) {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (!bytesRead) throw new Error('Invalid project background directory.');
      const block = buffer.subarray(0, bytesRead);
      const end = block.indexOf(0x0a);
      if (end !== -1) {
        chunks.push(block.subarray(0, end));
        return Buffer.concat(chunks).toString('utf8');
      }
      chunks.push(Buffer.from(block));
      size += bytesRead;
    }
    throw new Error('Project background directory exceeds the storage limit.');
  } finally {
    await file.close();
  }
}

export function createBackgroundFileStore(rootDir: string): BackgroundRepository {
  const dir = path.join(rootDir, 'memory', 'flow-background');
  function filename(projectId: string): string {
    return path.join(dir, createHash('sha256').update(projectId).digest('hex') + '.jsonl');
  }

  return {
    async readEntries(projectId) {
      try {
        return parseEntries(await readDirectory(filename(projectId)), projectId);
      } catch (error) {
        if (!hasCode(error, 'ENOENT')) throw error;
        return [];
      }
    },
    async read(projectId) {
      try {
        return parseProject(await readFile(filename(projectId), 'utf8'), projectId);
      } catch (error) {
        if (!hasCode(error, 'ENOENT')) throw error;
        return { schema: 1, projectId, entries: [], proposals: [], publications: [] };
      }
    },
    async write(state) {
      
      
      const { schema, projectId, entries, proposals, publications } = state;
      const catalog = JSON.stringify({ schema, projectId, entries });
      const governance = JSON.stringify({ proposals, publications });
      const text = `${catalog}\n${governance}`;
      const target = filename(state.projectId);
      const temporary = `${target}.${randomUUID()}.tmp`;
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const file = await open(temporary, 'wx', 0o600);
      try {
        try {
          await file.writeFile(text, 'utf8');
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(temporary, target);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => {});
        throw error;
      }
      if (process.platform !== 'win32') {
        
        
        await open(dir, 'r').then(async (directory) => {
          try {
            await directory.sync();
          } finally {
            await directory.close();
          }
        }).catch(() => {});
      }
    },
  };
}
