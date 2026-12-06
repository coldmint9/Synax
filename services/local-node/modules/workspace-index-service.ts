import {
  workspaceRootHostPath,
  projectWorkspaceRoots,
  listWorkspaceProjects,
  type ProjectWorkspaceRoot,
} from './project-workspace.js';
import { runtimeDataClient } from '../infrastructure/runtime/ipc/sidecar-connection.js';
import { decodeSidecarJson } from '../infrastructure/runtime/ipc/sidecar-json.js';
import { logger } from '../infrastructure/runtime/logger.js';

async function workspaceIndexCommand<T>(operation: 'register' | 'list' | 'status', payload: unknown): Promise<T> {
  const client = runtimeDataClient();
  if (!client) throw new Error('Rust workspace indexer is unavailable.');
  return decodeSidecarJson<T>(await client.workspaceIndexCommand(operation, payload));
}

export interface IndexedTreeEntry {
  name: string;
  path: string;
  kind: 'directory' | 'file';
  hasChildren: boolean;
  ignored: boolean;
}
export interface IndexedTreeListing {
  projectId: string;
  rootId: string;
  rootName: string;
  rootPath: string;
  path: string;
  entries: IndexedTreeEntry[];
  truncated: boolean;
  nextCursor: string | null;
  revision: number;
  indexing: boolean;
}
type DirectoryPage = Omit<IndexedTreeListing, 'projectId' | 'rootId' | 'rootName' | 'rootPath'>;



export class WorkspaceIndexService {
  private scheduled = false;
  private readonly pending = new Set<string>();
  private readonly queue: string[] = [];
  private active = 0;

  start(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      for (const project of listWorkspaceProjects()) {
        this.indexProject(project.id, projectWorkspaceRoots(project));
      }
    });
  }

  indexProject(_projectId: string, roots: ProjectWorkspaceRoot[]): void {
    for (const root of roots) {
      if (root.status !== 'available') continue;
      const hostPath = workspaceRootHostPath(root);
      if (this.pending.has(hostPath)) continue;
      this.pending.add(hostPath);
      this.queue.push(hostPath);
    }
    this.pump();
  }

  private pump(): void {
    while (this.active < 2 && this.queue.length) {
      const hostPath = this.queue.shift()!;
      this.active++;
      void workspaceIndexCommand('register', { hostPath })
        .catch(error => logger.warn({ err: String(error) }, '[workspace-index] Rust registration failed'))
        .finally(() => {
          this.active--;
          this.pending.delete(hostPath);
          this.pump();
        });
    }
  }

  async listChildren(input: {
    projectId: string;
    root: ProjectWorkspaceRoot;
    relativePath?: string;
    showHidden?: boolean;
    showIgnored?: boolean;
    cursor?: string;
    limit?: number;
  }): Promise<IndexedTreeListing> {
    const request = {
      hostPath: workspaceRootHostPath(input.root),
      path: input.relativePath ?? '',
      showHidden: input.showHidden === true,
      showIgnored: input.showIgnored === true,
      cursor: input.cursor,
      limit: input.limit ?? 100,
    };
    let page: DirectoryPage;
    try { page = await workspaceIndexCommand<DirectoryPage>('list', request); }
    catch (error) {
      if (input.cursor || (error as { code?: string }).code !== 'INDEX_CURSOR_STALE') throw error;
      page = await workspaceIndexCommand<DirectoryPage>('list', request);
    }
    return {
      ...page,
      projectId: input.projectId,
      rootId: input.root.id,
      rootName: input.root.name,
      rootPath: input.root.path,
    };
  }

  status(root: ProjectWorkspaceRoot): Promise<{ revision: number; indexing: boolean }> {
    return workspaceIndexCommand('status', { hostPath: workspaceRootHostPath(root) });
  }
}
export const workspaceIndexService = new WorkspaceIndexService();
