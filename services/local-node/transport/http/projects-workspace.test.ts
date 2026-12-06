import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectRecord } from './projects.js';
import type { ProjectWorkspaceRoot } from '../../modules/project-workspace.js';

const isolation = vi.hoisted(() => ({
  dataRoot: '', listSessions: vi.fn(), listGitWorkspaces: vi.fn(),
  createGitWorktree: vi.fn(), removeGitWorktree: vi.fn(), pruneGitWorktrees: vi.fn(),
  previewGitWorktreePath: vi.fn(), previewGitWorktreeCleanup: vi.fn(), cleanupGitWorktrees: vi.fn(), previewGitWorktreePrune: vi.fn(), listWorktreeChanges: vi.fn(), getRun: vi.fn(),
  gitCommitPreview: vi.fn(), commitGitWorktree: vi.fn(), reviewGitPush: vi.fn(), pushGitWorktree: vi.fn(),
  workspaceList: vi.fn(), workspaceIndexProject: vi.fn(),
}));

vi.mock('../../infrastructure/runtime/env.js', () => ({
  get DATA_ROOT() {
    if (!isolation.dataRoot) throw new Error('Temporary DATA_ROOT must be set before importing projects');
    return isolation.dataRoot;
  },
}));
vi.mock('../../infrastructure/runtime/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../../modules/agent-runtime/session-store.js', () => ({ agentRuntimeStore: { listSessions: isolation.listSessions, getRun: isolation.getRun } }));
vi.mock('../../modules/git-session-index.js', () => ({ listGitSessions: () =>
  isolation.listSessions({ limit: Number.MAX_SAFE_INTEGER }).map((session: {
    status: string; activeRunId?: string; pendingResumeToken?: string;
    sessionMetadata?: { backend?: { workDir?: string; workspaceRoots?: ProjectWorkspaceRoot[] } };
  }) => {
    let runStatus: string | null = null;
    if (session.activeRunId) {
      try { runStatus = isolation.getRun(session.activeRunId)?.status ?? null; } catch {  }
    }
    return { ...session, backend: session.sessionMetadata?.backend, runStatus };
  }),
}));
vi.mock('../../modules/git-workspaces.js', () => ({
  GitWorkspaceError: class extends Error { constructor(message: string, public status: number) { super(message); } },
  createGitWorktree: isolation.createGitWorktree,
  listGitWorkspaces: isolation.listGitWorkspaces,
  pruneGitWorktrees: isolation.pruneGitWorktrees,
  removeGitWorktree: isolation.removeGitWorktree,
  previewGitWorktreePath: isolation.previewGitWorktreePath,
  previewGitWorktreeCleanup: isolation.previewGitWorktreeCleanup,
  cleanupGitWorktrees: isolation.cleanupGitWorktrees,
  previewGitWorktreePrune: isolation.previewGitWorktreePrune,
  listWorktreeChanges: isolation.listWorktreeChanges,
  gitCommitPreview: isolation.gitCommitPreview,
  commitGitWorktree: isolation.commitGitWorktree,
  reviewGitPush: isolation.reviewGitPush,
  pushGitWorktree: isolation.pushGitWorktree,
}));
vi.mock('trash', () => ({
  default: async (target: string) => {
    const nodeFs = await import('node:fs');
    nodeFs.rmSync(target, { force: true });
  },
}));
vi.mock('../../modules/workspace-index-service.js', () => ({
  workspaceIndexService: {
    listChildren: isolation.workspaceList,
    indexProject: isolation.workspaceIndexProject,
    start: vi.fn(),
  },
}));

let tempDir = '';
let projectsFile: string;
let mainPath: string;
let localPath: string;
let secondPath: string;
let existingPath: string;
let indirectPath: string;
let routes: typeof import('./projects.js')['projectRoutes'];

function directory(name: string): string {
  const target = path.join(tempDir, 'workspaces', name);
  fs.mkdirSync(target, { recursive: true });
  return fs.realpathSync(target);
}

function project(id: string, localWorkspace?: string): ProjectRecord {
  return {
    id, name: `Project ${id}`, status: 'healthy', environment: 'development',
    healthScore: 100, activeAgents: 0, activeHumans: 0, openRisks: 0,
    updatedAt: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z',
    createdBy: 'test',
    ...(localWorkspace ? { source: { kind: 'localPath' as const, localPath: localWorkspace } } : {}),
  };
}

function diskProjects(): ProjectRecord[] {
  return (JSON.parse(fs.readFileSync(projectsFile, 'utf8')) as { items: ProjectRecord[] }).items;
}

function diskProject(id = 'main'): ProjectRecord {
  const record = diskProjects().find(item => item.id === id);
  expect(record).toBeDefined();
  return record!;
}

async function workspace(id = 'main'): Promise<ProjectWorkspaceRoot[]> {
  const response = await routes.request(`/${id}/workspace`);
  expect(response.status).toBe(200);
  return (await response.json() as { roots: ProjectWorkspaceRoot[] }).roots;
}

function postReference(body: unknown, id = 'main') {
  return routes.request(`/${id}/references`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

async function addReference(body: { localPath: string; name?: string } | { projectId: string }, id = 'main') {
  const response = await postReference(body, id);
  expect(response.status).toBe(201);
  return (await response.json() as { roots: ProjectWorkspaceRoot[] }).roots;
}

function postReferences(body: unknown, id = 'main') {
  return routes.request(`/${id}/references/batch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

function expectPersistedReferences(roots: ProjectWorkspaceRoot[]) {
  const record = diskProject();
  const sourceId = record.sourceId ?? record.id;
  expect(record.references).toEqual(roots.filter(root => root.id !== sourceId).map(root => ({
    id: root.id, name: root.name, localPath: root.path,
  })));
}

async function expectRejected(body: unknown, status = 400, id = 'main') {
  const beforeDisk = fs.readFileSync(projectsFile, 'utf8');
  const beforeRoots = await workspace();
  const response = await postReference(body, id);
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: expect.any(String) });
  expect(fs.readFileSync(projectsFile, 'utf8')).toBe(beforeDisk);
  expect(await workspace()).toEqual(beforeRoots);
}

describe('commit and push HTTP contracts', () => {
  const headers = { 'Content-Type': 'application/json' };
  const head = 'a'.repeat(40);
  const nextHead = 'b'.repeat(40);

  it('forwards validated commit and push requests for the selected root', async () => {
    const roots = await addReference({ localPath });
    const rootId = roots[1].id;
    isolation.gitCommitPreview.mockResolvedValue({
      branch: 'main', head, upstream: 'origin/main', ahead: 1,
      files: [{ path: 'src/a.ts', code: 'M', staged: false }], truncated: false,
    });
    const preview = await routes.request(`/main/git/commit/preview?rootId=${rootId}`);
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ branch: 'main', ahead: 1 });
    expect(isolation.gitCommitPreview).toHaveBeenCalledWith(localPath);

    isolation.commitGitWorktree.mockResolvedValue({
      head: nextHead, branch: 'main', upstream: 'origin/main', files: 1, pushed: false, output: '',
    });
    const body = { rootId, message: 'feat: a', paths: ['src/a.ts'], expectedHead: head };
    const commit = await routes.request('/main/git/commit', {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    expect(commit.status).toBe(200);
    expect(isolation.commitGitWorktree).toHaveBeenCalledWith(localPath, expect.objectContaining({
      message: 'feat: a', paths: ['src/a.ts'], expectedHead: head,
    }));

    isolation.reviewGitPush.mockResolvedValue({
      branch: 'main', upstream: 'origin/main', head: nextHead, commits: [],
    });
    expect((await routes.request(`/main/git/push?rootId=${rootId}`)).status).toBe(200);
    isolation.pushGitWorktree.mockResolvedValue({
      head: nextHead, branch: 'main', upstream: 'origin/main', pushed: 1, output: '',
    });
    const push = await routes.request('/main/git/push', {
      method: 'POST', headers,
      body: JSON.stringify({ rootId, expectedHead: nextHead, expectedBranch: 'main', expectedUpstream: 'origin/main' }),
    });
    expect(push.status).toBe(200);
    expect(isolation.pushGitWorktree).toHaveBeenCalledWith(localPath, expect.objectContaining({
      expectedHead: nextHead, expectedBranch: 'main', expectedUpstream: 'origin/main',
    }));
  });

  it('rejects unconfirmed payloads and unscoped roots without touching Git', async () => {
    const roots = await addReference({ localPath });
    const rootId = roots[1].id;
    for (const body of [
      { rootId, message: '   ', expectedHead: head },
      { rootId, message: 'feat: a', paths: [], expectedHead: head },
      { rootId, message: 'feat: a', expectedHead: 'not-a-sha' },
      { rootId, message: 'feat: a', paths: Array(101).fill('src/a.ts'), expectedHead: head },
    ]) {
      expect((await routes.request('/main/git/commit', { method: 'POST', headers, body: JSON.stringify(body) })).status).toBe(400);
    }
    for (const body of [
      { rootId, expectedHead: nextHead, expectedBranch: 'main' },
      { rootId, expectedHead: 'abc', expectedBranch: 'main', expectedUpstream: 'origin/main' },
    ]) {
      expect((await routes.request('/main/git/push', { method: 'POST', headers, body: JSON.stringify(body) })).status).toBe(400);
    }
    expect((await routes.request('/main/git/commit/preview?rootId=missing')).status).toBe(404);
    expect((await routes.request('/main/git/push?rootId=missing')).status).toBe(404);
    expect(isolation.commitGitWorktree).not.toHaveBeenCalled();
    expect(isolation.pushGitWorktree).not.toHaveBeenCalled();
  });
});

describe('worktree management HTTP contracts', () => {
  it('scopes path and cleanup previews to the selected root', async () => {
    const roots = await addReference({ localPath });
    const rootId = roots[1].id;
    const preview = await routes.request(`/main/git/worktrees/preview?rootId=${rootId}&branch=feature%2Fpreview`);
    expect(preview.status).toBe(200);
    expect(await preview.json()).toEqual({ path: '/test/preview' });
    expect(isolation.previewGitWorktreePath).toHaveBeenCalledWith(localPath, `main/${rootId}`, 'feature/preview');
    const cleanup = await routes.request(`/main/git/worktrees/cleanup?rootId=${rootId}`);
    expect(cleanup.status).toBe(200);
    expect(await cleanup.json()).toEqual({ candidates: [], retained: [] });
    expect(isolation.previewGitWorktreeCleanup).toHaveBeenCalledWith(localPath, `main/${rootId}`, expect.any(Function));
    expect((await routes.request('/main/git/worktrees/cleanup')).status).toBe(400);
    expect((await routes.request('/main/git/worktrees/preview?branch=feature')).status).toBe(400);
    expect((await routes.request('/main/git/worktrees/cleanup?rootId=missing')).status).toBe(404);
    expect((await routes.request('/main/git/worktrees/preview')).status).toBe(400);
  });

  it('executes only validated, deduplicated confirmed paths and preserves partial results', async () => {
    const roots = await addReference({ localPath });
    const rootId = roots[1].id;
    const results = [
      { path: '/clean', branch: 'feature', status: 'removed' },
      { path: '/busy', branch: null, status: 'skipped', reason: 'busy' },
      { path: '/failed', branch: null, status: 'failed', reason: 'failed' },
    ];
    isolation.cleanupGitWorktrees.mockResolvedValue({ results });
    const request = (body: unknown) => routes.request('/main/git/worktrees/cleanup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const response = await request({ rootId, paths: ['/clean', '/busy', '/clean', '/failed'] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ results });
    expect(isolation.cleanupGitWorktrees).toHaveBeenCalledWith(localPath, `main/${rootId}`, ['/clean', '/busy', '/failed'], expect.any(Function));
    for (const body of [{ rootId }, { rootId, paths: [] }, { rootId, paths: [7] }, { rootId, paths: Array(101).fill('/clean') }, { paths: ['/clean'] }]) {
      expect((await request(body)).status).toBe(400);
    }
    expect(isolation.cleanupGitWorktrees).toHaveBeenCalledTimes(1);
    expect((await routes.request('/main/git/worktrees/cleanup', { method: 'POST', body: '{' })).status).toBe(400);
    expect((await routes.request('/missing/git/worktrees/cleanup')).status).toBe(404);
  });

  it('reads live session and run state when the deletion callback runs', async () => {
    isolation.listSessions.mockReturnValue([]);
    await routes.request('/main/git/worktrees/cleanup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths: [mainPath] }),
    });
    const readUsage = isolation.cleanupGitWorktrees.mock.calls[0][3];
    const statuses = ['completed', 'failed', 'cancelled', 'interrupted', 'queued', 'running', 'stopping', 'waiting_permission', 'waiting_input', 'paused', 'future-state'];
    const backend = { workDir: mainPath };
    isolation.listSessions.mockReturnValue([
      ...statuses.map(status => ({ status, sessionMetadata: { backend } })),
      { status: 'completed', pendingResumeToken: 'pending', sessionMetadata: { backend } },
      { status: 'completed', activeRunId: 'running', sessionMetadata: { backend } },
      { status: 'completed', activeRunId: 'missing', sessionMetadata: { backend } },
      { status: 'completed', activeRunId: 'finished', sessionMetadata: { backend } },
    ]);
    isolation.getRun.mockImplementation((id: string) => {
      if (id === 'missing') throw new Error('missing run');
      return { status: id === 'finished' ? 'completed' : 'running' };
    });
    const usage = await readUsage();
    expect(usage.sessionCounts.get(mainPath)).toBe(15);
    expect(usage.activeSessionCounts.get(mainPath)).toBe(10);
  });

  it('provides a prune path preview and rejects an unconfirmed repository-wide prune', async () => {
    const response = await routes.request('/main/git/worktrees/prune');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ paths: [] });
    expect(isolation.previewGitWorktreePrune).toHaveBeenCalledWith(mainPath);
    expect((await routes.request('/main/git/worktrees/prune', { method: 'POST' })).status).toBe(400);
    expect(isolation.pruneGitWorktrees).not.toHaveBeenCalled();
  });

  it('lists the discarded changes before a forced removal and forwards force to the service', async () => {
    isolation.listWorktreeChanges.mockResolvedValue({ path: '/wip', entries: [{ code: 'M', path: 'a.java' }], total: 1, truncated: false });
    const changes = await routes.request('/main/git/worktrees/changes?path=%2Fwip');
    expect(changes.status).toBe(200);
    expect(await changes.json()).toMatchObject({ path: '/wip', total: 1, entries: [{ code: 'M', path: 'a.java' }] });
    expect(isolation.listWorktreeChanges).toHaveBeenCalledWith(mainPath, '/wip');
    expect((await routes.request('/main/git/worktrees/changes')).status).toBe(400);
    expect((await routes.request('/main/git/worktrees/changes?path=')).status).toBe(400);
    expect((await routes.request('/missing/git/worktrees/changes?path=%2Fwip')).status).toBe(404);
    await routes.request('/main/git/worktrees', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: '/wip', force: true }),
    });
    expect(isolation.removeGitWorktree).toHaveBeenCalledWith(mainPath, 'main', '/wip', expect.objectContaining({ force: true }));
  });
});

beforeEach(async () => {
  vi.clearAllMocks();
  isolation.listSessions.mockReturnValue([]);
  isolation.listGitWorkspaces.mockResolvedValue({ branches: [], worktrees: [] });
  isolation.previewGitWorktreePath.mockResolvedValue({ path: '/test/preview' });
  isolation.previewGitWorktreeCleanup.mockResolvedValue({ candidates: [], retained: [] });
  isolation.cleanupGitWorktrees.mockResolvedValue({ results: [] });
  isolation.previewGitWorktreePrune.mockResolvedValue({ paths: [] });
  isolation.listWorktreeChanges.mockResolvedValue({ path: mainPath, entries: [], total: 0, truncated: false });
  isolation.getRun.mockReset();
  isolation.workspaceList.mockResolvedValue({
    projectId: 'main', rootId: 'main', rootName: 'Project main', rootPath: mainPath,
    path: '', entries: [], truncated: false, nextCursor: null, revision: 1, indexing: false,
  });
  isolation.createGitWorktree.mockResolvedValue({ path: '/test/worktree' });
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-projects-workspace-'));
  isolation.dataRoot = path.join(tempDir, 'data');
  fs.mkdirSync(isolation.dataRoot);
  vi.stubEnv('DATA_ROOT', isolation.dataRoot);
  mainPath = directory('main');
  localPath = directory('local');
  secondPath = directory('second');
  existingPath = directory('existing');
  indirectPath = directory('indirect');
  projectsFile = path.join(isolation.dataRoot, 'projects.json');
  fs.writeFileSync(projectsFile, JSON.stringify({ items: [
    project('main', mainPath),
    { ...project('existing', existingPath), references: [
      { id: 'indirect-reference', name: 'Indirect dependency', localPath: indirectPath },
    ] },
    project('without-workspace'),
  ] }));
  vi.resetModules();
  ({ projectRoutes: routes } = await import('./projects.js'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.unstubAllEnvs();
  isolation.dataRoot = '';
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  tempDir = '';
});

describe('workspace creation and repository selection API', () => {
  function createWorkspace(body: unknown) {
    return routes.request('/workspaces', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  }

  it('creates and reloads a named workspace from local and registered projects in selection order', async () => {
    const existingBefore = diskProject('existing');
    const response = await createWorkspace({ name: 'Team workspace', roots: [
      { localPath, name: 'API' }, { projectId: 'existing' }, { localPath: secondPath, name: 'Web' },
    ] });
    expect(response.status).toBe(201);
    const body = await response.json() as { project: ProjectRecord; roots: ProjectWorkspaceRoot[] };
    expect(body.project).toMatchObject({ name: 'Team workspace', primaryName: 'API', source: { localPath } });
    expect(body.roots.map(({ name, path: rootPath }) => ({ name, path: rootPath }))).toEqual([
      { name: 'API', path: localPath },
      { name: 'Project existing', path: existingPath },
      { name: 'Web', path: secondPath },
    ]);
    expect(new Set(body.roots.map(root => root.id)).size).toBe(3);
    expect(diskProject('existing')).toEqual(existingBefore);
    expect(diskProject(body.project.id)).toEqual(body.project);
    vi.resetModules();
    ({ projectRoutes: routes } = await import('./projects.js'));
    expect(await workspace(body.project.id)).toEqual(body.roots);
  });

  it.each(['duplicate', 'overlap', 'symlink', 'missing', 'unknown project', 'no directory', 'empty', 'mixed selector'])(
    'rejects %s selections without publishing a partial workspace', async kind => {
      const alias = path.join(tempDir, 'local-alias');
      fs.symlinkSync(localPath, alias, process.platform === 'win32' ? 'junction' : 'dir');
      const invalidRoots: Record<string, unknown[]> = {
        duplicate: [{ localPath }, { localPath }],
        overlap: [{ localPath }, { localPath: path.dirname(localPath) }],
        symlink: [{ localPath }, { localPath: alias }],
        missing: [{ localPath }, { localPath: path.join(tempDir, 'missing') }],
        'unknown project': [{ localPath }, { projectId: 'unknown' }],
        'no directory': [{ localPath }, { projectId: 'without-workspace' }],
        empty: [],
        'mixed selector': [{ localPath, projectId: 'existing' }],
      };
      const diskBefore = fs.readFileSync(projectsFile, 'utf8');
      const listBefore = await (await routes.request('/')).json();
      const response = await createWorkspace({ name: 'Invalid', roots: invalidRoots[kind] });
      expect(response.status).toBe(kind === 'unknown project' ? 404 : 400);
      expect(fs.readFileSync(projectsFile, 'utf8')).toBe(diskBefore);
      expect(await (await routes.request('/')).json()).toEqual(listBefore);
    },
  );

  it('routes worktree reads and mutations to the selected member and counts sessions from every workspace', async () => {
    const roots = await addReference({ localPath });
    const rootId = roots[1].id;
    const worktreePath = directory('linked-worktree');
    const binding = { id: rootId, name: 'Linked', status: 'available', path: worktreePath };
    isolation.listSessions.mockReturnValue([
      { projectId: 'another-workspace', sessionMetadata: { backend: { workDir: worktreePath, workspaceRoots: [binding] } } },
      { projectId: 'main', sessionMetadata: { backend: { workDir: mainPath, workspaceRoots: [binding] } } },
    ]);
    expect((await routes.request(`/main/git/workspaces?rootId=${rootId}`)).status).toBe(200);
    expect(isolation.listSessions).toHaveBeenCalledWith({ limit: Number.MAX_SAFE_INTEGER });
    expect(isolation.listGitWorkspaces).toHaveBeenLastCalledWith(localPath, `main/${rootId}`, new Map([[worktreePath, 2], [mainPath, 1]]), new Map([[worktreePath, 2], [mainPath, 1]]), { includeHistory: false, inspectStatus: true, includeRemoteBranches: true, signal: expect.any(AbortSignal) });

    const create = await routes.request('/main/git/worktrees', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootId, branch: 'feature', createBranch: true }),
    });
    expect(create.status).toBe(201);
    expect(isolation.createGitWorktree).toHaveBeenCalledWith(localPath, `main/${rootId}`, { rootId, branch: 'feature', createBranch: true });

    expect((await routes.request(`/main/git/worktrees/prune?rootId=${rootId}`, { method: 'POST' })).status).toBe(400);
    expect((await routes.request(`/main/git/worktrees/prune?rootId=${rootId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths: [] }),
    })).status).toBe(200);
    expect(isolation.pruneGitWorktrees).toHaveBeenCalledWith(localPath, [], expect.any(Function));
    const remove = await routes.request('/main/git/worktrees', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootId, path: worktreePath, force: true }),
    });
    expect(remove.status).toBe(200);
    expect(isolation.removeGitWorktree).toHaveBeenCalledWith(localPath, `main/${rootId}`, worktreePath, {
      force: true, readUsage: expect.any(Function),
    });
  });

  it.each(['omitted', 'unknown'])('rejects an %s member before any worktree mutation', async kind => {
    await addReference({ localPath });
    const selector = kind === 'unknown' ? { rootId: 'unknown' } : {};
    const status = kind === 'unknown' ? 404 : 400;
    for (const method of ['POST', 'DELETE']) {
      const response = await routes.request('/main/git/worktrees', {
        method, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...selector, ...(method === 'POST' ? { branch: 'feature' } : { path: secondPath }) }),
      });
      expect(response.status).toBe(status);
    }
    expect((await routes.request('/main/git/worktrees/prune', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...selector, paths: [] }) })).status).toBe(status);
    expect(isolation.createGitWorktree).not.toHaveBeenCalled();
    expect(isolation.removeGitWorktree).not.toHaveBeenCalled();
    expect(isolation.pruneGitWorktrees).not.toHaveBeenCalled();
  });

  it('keeps single-member creation and implicit Git selection compatible', async () => {
    const response = await createWorkspace({ name: 'Solo', roots: [{ localPath }] });
    expect(response.status).toBe(201);
    const body = await response.json() as { project: ProjectRecord; roots: ProjectWorkspaceRoot[] };
    expect(body.roots).toHaveLength(1);
    expect((await routes.request(`/${body.project.id}/git/worktrees/prune`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ paths: [] }),
    })).status).toBe(200);
    expect(isolation.pruneGitWorktrees).toHaveBeenCalledWith(localPath, [], expect.any(Function));
  });

  it('delegates scoped directory pages to Rust and translates index errors', async () => {
    isolation.workspaceList.mockResolvedValue({ entries: [{ name: 'app.ts', path: 'src/app.ts', kind: 'file' }],
      path: 'src', truncated: false, nextCursor: null, revision: 2, indexing: false });
    const response = await routes.request('/main/tree?path=src&limit=100&showHidden=1&showIgnored=1');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ path: 'src', revision: 2 });
    expect(isolation.workspaceList).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'main', root: expect.objectContaining({ id: 'main', path: mainPath }),
      relativePath: 'src', limit: 100, showHidden: true, showIgnored: true,
    }));
    isolation.workspaceList.mockClear();
    expect((await routes.request('/main/tree?rootId=outside')).status).toBe(404);
    expect((await routes.request('/main/tree?limit=1001')).status).toBe(400);
    expect(isolation.workspaceList).not.toHaveBeenCalled();
    for (const [code, status] of [['INVALID_PATH', 400], ['INDEX_CURSOR_STALE', 409], ['INDEX_NOT_FOUND', 404], ['INDEX_FORBIDDEN', 403]] as const) {
      isolation.workspaceList.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
      expect((await routes.request('/main/tree?path=src')).status).toBe(status);
    }
    isolation.workspaceList.mockRejectedValueOnce(new Error('sidecar stopped'));
    expect((await routes.request('/main/tree')).status).toBe(503);
  });
  it('uses the session worktree for both root discovery and directory reads', async () => {
    const { runtimeFacade } = await import('../../modules/agent-runtime/sidecar/runtime-facade.js');
    const worktree = directory('session-worktree');
    const snapshot = vi.spyOn(runtimeFacade, 'uiSnapshotAuthoritative').mockResolvedValue({
      session: { id: 'session', projectId: 'main', status: 'completed', sessionMetadata: { backend: { workDir: worktree } } },
    } as never);
    const response = await routes.request('/main/workspace?sessionId=session');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ roots: [expect.objectContaining({ path: worktree })] });
    expect((await routes.request('/main/tree?sessionId=session')).status).toBe(200);
    expect(isolation.workspaceList).toHaveBeenCalledWith(expect.objectContaining({ root: expect.objectContaining({ path: worktree }) }));
    snapshot.mockResolvedValue({ session: { id: 'foreign', projectId: 'existing', status: 'completed' } } as never);
    expect((await routes.request('/main/tree?sessionId=foreign')).status).toBe(404);
  });
  it('schedules new workspace roots without waiting for an index response', async () => {
    const response = await routes.request('/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Indexed', roots: [{ localPath }] }) });
    expect(response.status).toBe(201);
    const { project: created } = await response.json() as { project: ProjectRecord };
    expect(isolation.workspaceIndexProject).toHaveBeenCalledWith(created.id,
      [expect.objectContaining({ path: localPath })]);
  });

});

describe('project workspace references API', () => {
  it('enforces the same 50-member limit when adding to an existing workspace', async () => {
    const items = JSON.parse(fs.readFileSync(projectsFile, 'utf8')).items as ProjectRecord[];
    items.find(item => item.id === 'main')!.references = Array.from({ length: 49 }, (_, index) => ({
      id: `ref-${index}`, name: `Member ${index}`, localPath: directory(`member-${index}`),
    }));
    fs.writeFileSync(projectsFile, JSON.stringify({ items }));
    vi.resetModules();
    ({ projectRoutes: routes } = await import('./projects.js'));
    await expectRejected({ localPath });
    expect(await workspace()).toHaveLength(50);
  });

  it('queues removal behind in-flight addition so the removed membership cannot reappear', async () => {
    const initial = await addReference({ localPath });
    const referenceId = initial[1].id;
    const module = await import('../../modules/project-workspace.js');
    const validate = module.validateProjectReferenceLocation;
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    vi.spyOn(module, 'validateProjectReferenceLocation').mockImplementationOnce(async (...args) => {
      entered();
      await gate;
      return validate(...args);
    });
    const addition = postReference({ localPath: secondPath });
    await waiting;
    const removal = routes.request(`/main/references/${referenceId}`, { method: 'DELETE' });
    release();
    expect((await addition).status).toBe(201);
    expect((await removal).status).toBe(200);
    expect((await workspace()).map(root => root.path)).toEqual([mainPath, secondPath]);
    expect(diskProject().references).toHaveLength(1);
    expect(fs.existsSync(localPath)).toBe(true);
  });

  it('returns only the source member for a legacy single-directory project without changing its JSON', async () => {
    const before = fs.readFileSync(projectsFile, 'utf8');
    expect(await workspace()).toEqual([
      { id: 'main', name: 'Project main', path: mainPath, status: 'available' },
    ]);
    expect(diskProject()).not.toHaveProperty('references');
    expect(fs.readFileSync(projectsFile, 'utf8')).toBe(before);
    expect(await workspace('without-workspace')).toEqual([]);
    expect((await routes.request('/unknown/workspace')).status).toBe(404);
  });

  it('persists several local and existing-project references without importing transitive references', async () => {
    const existingBefore = diskProject('existing');
    const first = await addReference({ localPath, name: 'Local library' });
    expect(first).toHaveLength(2);
    expectPersistedReferences(first);

    const second = await addReference({ projectId: 'existing' });
    expect(second).toHaveLength(3);
    expectPersistedReferences(second);

    const roots = await addReference({ localPath: secondPath });
    expect(roots).toEqual([
      { id: 'main', name: 'Project main', path: mainPath, status: 'available' },
      { id: expect.any(String), name: 'Local library', path: localPath, status: 'available' },
      { id: expect.any(String), name: 'Project existing', path: existingPath, status: 'available' },
      { id: expect.any(String), name: path.basename(secondPath), path: secondPath, status: 'available' },
    ]);
    expect(new Set(roots.map(root => root.id)).size).toBe(4);
    expect(roots.slice(0, 3)).toEqual(second);
    expect(roots.map(root => root.path)).not.toContain(indirectPath);
    expect(await workspace()).toEqual(roots);
    expectPersistedReferences(roots);
    expect(diskProject('existing')).toEqual(existingBefore);
  });

  it('reloads persisted memberships from JSON after the route module is reset', async () => {
    await addReference({ localPath });
    const roots = await addReference({ projectId: 'existing' });
    const previousRoutes = routes;
    const before = fs.readFileSync(projectsFile, 'utf8');
    vi.resetModules();
    ({ projectRoutes: routes } = await import('./projects.js'));
    expect(routes).not.toBe(previousRoutes);
    expect(await workspace()).toEqual(roots);
    expect(fs.readFileSync(projectsFile, 'utf8')).toBe(before);
    expectPersistedReferences(roots);
  });

  it('unbinds local and project references while preserving files, other memberships and the referenced project', async () => {
    const retainedFiles = [mainPath, localPath, existingPath, indirectPath].map((root, index) => {
      const file = path.join(root, 'keep.txt');
      const content = `keep workspace ${index}\n`;
      fs.writeFileSync(file, content);
      return { file, content };
    });
    const existingBefore = diskProject('existing');
    await addReference({ localPath });
    const roots = await addReference({ projectId: 'existing' });
    for (const reference of roots.slice(1)) {
      const response = await routes.request(`/main/references/${reference.id}`, { method: 'DELETE' });
      expect(response.status).toBe(200);
      const expected = (reference.path === localPath ? roots.filter(root => root.id !== reference.id) : roots.slice(0, 1));
      expect(await response.json()).toEqual({ roots: expected });
      expect(await workspace()).toEqual(expected);
      expectPersistedReferences(expected);
      expect(diskProject('existing')).toEqual(existingBefore);
      for (const { file, content } of retainedFiles) expect(fs.readFileSync(file, 'utf8')).toBe(content);
    }
    vi.resetModules();
    ({ projectRoutes: routes } = await import('./projects.js'));
    expect(await workspace()).toEqual(roots.slice(0, 1));
    expect(diskProject().references).toEqual([]);
  });

  it('rejects deleting an unknown workspace member', async () => {
    const roots = await addReference({ localPath });
    const before = fs.readFileSync(projectsFile, 'utf8');
    const response = await routes.request('/main/references/unknown-reference', { method: 'DELETE' });
    expect(response.status).toBe(404);
    expect(await workspace()).toEqual(roots);
    expect(fs.readFileSync(projectsFile, 'utf8')).toBe(before);
  });

  it('rejects repeated local paths, repeated project IDs and cross-form duplicates', async () => {
    await addReference({ localPath });
    await expectRejected({ localPath });
    await addReference({ projectId: 'existing' });
    await expectRejected({ projectId: 'existing' });
    await expectRejected({ localPath: existingPath });
  });

  it.each(['primary child', 'primary parent', 'reference child', 'reference parent'])(
    'rejects overlapping directories: %s', async kind => {
      const nestedReference = directory('reference-parent/child');
      await addReference({ localPath: nestedReference });
      const candidates: Record<string, string> = {
        'primary child': directory('main/child'),
        'primary parent': path.dirname(mainPath),
        'reference child': directory('reference-parent/child/nested'),
        'reference parent': path.dirname(nestedReference),
      };
      await expectRejected({ localPath: candidates[kind] });
    },
  );

  it.each(['primary', 'reference'])('rejects a symlink alias of the %s directory', async kind => {
    await addReference({ localPath });
    const alias = path.join(tempDir, `alias-${kind}`);
    fs.symlinkSync(kind === 'primary' ? mainPath : localPath, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await expectRejected({ localPath: alias });
  });

  it.each(['missing', 'file', 'relative', 'empty', 'nul'])(
    'rejects an invalid directory: %s', async kind => {
      const file = path.join(tempDir, 'ordinary-file');
      fs.writeFileSync(file, 'not a directory');
      const candidates: Record<string, string> = {
        missing: path.join(tempDir, 'does-not-exist'), file, relative: 'relative/directory',
        empty: '   ', nul: `${localPath}\0invalid`,
      };
      await expectRejected({ localPath: candidates[kind] });
    },
  );

  it('rejects main-project self references by project ID and directory', async () => {
    await expectRejected({ projectId: 'main' });
    await expectRejected({ localPath: mainPath });
  });

  it('rejects missing projects and projects without a local workspace', async () => {
    await expectRejected({ projectId: 'unknown' }, 404);
    await expectRejected({ localPath }, 404, 'unknown');
    await expectRejected({ projectId: 'without-workspace' });
    await expectRejected({ localPath }, 400, 'without-workspace');
  });

  it('keeps every concurrent addition in both the current workspace and the reloaded JSON store', async () => {
    const bodies = [{ localPath }, { projectId: 'existing' }, { localPath: secondPath },
      { localPath: directory('concurrent-a') }, { localPath: directory('concurrent-b') }];
    const responses = await Promise.all(bodies.map(body => postReference(body)));
    expect(responses.map(response => response.status)).toEqual(bodies.map(() => 201));
    const roots = await workspace();
    const expectedPaths = [mainPath, localPath, existingPath, secondPath,
      path.join(tempDir, 'workspaces', 'concurrent-a'), path.join(tempDir, 'workspaces', 'concurrent-b')].map(p => fs.realpathSync(p));
    expect(roots.map(root => root.path).sort()).toEqual(expectedPaths.sort());
    expect(new Set(roots.map(root => root.id)).size).toBe(expectedPaths.length);
    expectPersistedReferences(roots);
    vi.resetModules();
    ({ projectRoutes: routes } = await import('./projects.js'));
    expect(await workspace()).toEqual(roots);
  });
});

describe('workspace multi-selection and default project API', () => {
  it('adds a whole selection in one persisted change and skips existing members', async () => {
    const initial = await addReference({ localPath });
    const response = await postReferences({
      roots: [
        { localPath: secondPath, name: 'Web' },
        { localPath },
        { localPath: existingPath },
        { localPath: secondPath },
      ],
    });
    expect(response.status).toBe(201);
    const body = await response.json() as {
      roots: ProjectWorkspaceRoot[];
      normalizations: { duplicate?: boolean; location: { path: string } }[];
    };
    expect(body.roots.map(root => root.path)).toEqual([
      mainPath,
      localPath,
      secondPath,
      existingPath,
    ]);
    expect(body.roots).toHaveLength(initial.length + 2);
    expect(body.normalizations.map(item => [item.duplicate === true, item.location.path]))
      .toEqual([[true, localPath], [true, secondPath]]);
    expect(diskProject().references).toHaveLength(3);
    expectPersistedReferences(body.roots);
    vi.resetModules();
    ({ projectRoutes: routes } = await import('./projects.js'));
    expect(await workspace()).toEqual(body.roots);
  });

  it('rejects an oversized selection without writing any member', async () => {
    const items = JSON.parse(fs.readFileSync(projectsFile, 'utf8')).items as ProjectRecord[];
    items.find(item => item.id === 'main')!.references = Array.from({ length: 48 }, (_, index) => ({
      id: `ref-${index}`, name: `Member ${index}`, localPath: directory(`batch-member-${index}`),
    }));
    fs.writeFileSync(projectsFile, JSON.stringify({ items }));
    vi.resetModules();
    ({ projectRoutes: routes } = await import('./projects.js'));
    const before = fs.readFileSync(projectsFile, 'utf8');
    const response = await postReferences({
      roots: [{ localPath }, { localPath: secondPath }, { localPath: existingPath }],
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'A workspace supports up to 50 projects.' });
    expect(fs.readFileSync(projectsFile, 'utf8')).toBe(before);
    expect(await workspace()).toHaveLength(49);
  });

  it('validates the batch payload and reports unknown workspaces', async () => {
    const bodies = [
      {},
      { roots: [] },
      { roots: [{ localPath }, ...Array.from({ length: 50 }, () => ({ localPath }))] },
      { roots: [{ localPath }, { unknown: true }] },
    ];
    for (const body of bodies) expect((await postReferences(body)).status).toBe(400);
    expect((await routes.request('/main/references/batch', { method: 'POST', body: '{' })).status).toBe(400);
    expect((await postReferences({ roots: [{ localPath }] }, 'unknown')).status).toBe(404);
    expect(diskProject().references).toBeUndefined();
  });

  it('removes the member stored in the source slot and keeps the next member id stable', async () => {
    const roots = await addReference({ localPath, name: 'Local library' });
    const next = roots[1];
    const response = await routes.request(`/main/references/${roots[0].id}`, { method: 'DELETE' });
    expect(response.status).toBe(200);
    const body = await response.json() as { roots: ProjectWorkspaceRoot[] };
    expect(body.roots).toEqual([
      { id: next.id, name: 'Local library', path: localPath, status: 'available' },
    ]);
    const record = diskProject();
    expect(record.source?.localPath).toBe(localPath);
    expect(record.sourceId).toBe(next.id);
    expect(record.primaryName).toBe('Local library');
    expect(record.references).toEqual([]);
    expect(isolation.workspaceIndexProject).toHaveBeenCalledWith('main', expect.any(Array));
  });

  it('removes any other member without changing the source slot', async () => {
    const roots = await addReference({ localPath });
    const added = await addReference({ localPath: secondPath, name: 'Web' });
    const web = added.find(root => root.name === 'Web')!;
    const response = await routes.request(`/main/references/${web.id}`, { method: 'DELETE' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ roots });
    expect(diskProject().sourceId).toBeUndefined();
  });

  it('refuses to remove the last workspace directory', async () => {
    const response = await routes.request('/main/references/main', { method: 'DELETE' });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'A workspace needs at least one directory.' });
    expect((await workspace()).map(root => root.path)).toEqual([mainPath]);
  });
});

describe("project store initialization", () => {
  async function reload() {
    vi.resetModules();
    ({ projectRoutes: routes } = await import("./projects.js"));
    const response = await routes.request("/");
    return (await response.json()) as { items: ProjectRecord[]; total: number };
  }

  it("starts empty without a data file and remains empty after restart", async () => {
    fs.unlinkSync(projectsFile);
    expect((await reload()).items).toEqual([]);
    expect(diskProjects()).toEqual([]);
    expect((await reload()).items).toEqual([]);
  });

  it("removes persisted default examples without removing real projects", async () => {
    const examples: ProjectRecord[] = [
      {
        ...project("rumbling-core"),
        name: "Rumbling Core",
        status: "at_risk",
        environment: "staging",
        healthScore: 72,
        activeAgents: 4,
        activeHumans: 2,
        openRisks: 2,
        updatedAt: "just now",
        createdBy: "alice",
      },
      {
        ...project("growth-ops"),
        name: "Growth Ops",
        environment: "production",
        healthScore: 89,
        activeAgents: 3,
        activeHumans: 1,
        updatedAt: "12m ago",
        createdBy: "alice",
      },
      {
        ...project("mobile-revamp"),
        name: "Mobile Revamp",
        status: "blocked",
        healthScore: 54,
        activeAgents: 2,
        activeHumans: 2,
        openRisks: 3,
        updatedAt: "8m ago",
        createdBy: "alice",
      },
    ];
    const desktop = { ...project("desktop", mainPath), name: "Desktop" };
    fs.writeFileSync(
      projectsFile,
      JSON.stringify({ items: [...examples, desktop] }),
    );
    expect((await reload()).items).toEqual([desktop]);
    expect(diskProjects()).toEqual([desktop]);
    expect((await reload()).items).toEqual([desktop]);

    
    const realProjects = [
      {
        ...examples[0],
        source: { kind: "localPath" as const, localPath: mainPath },
      },
      { ...examples[1], name: "My growth project" },
      { ...examples[2], references: [{ id: "ref", name: "Code", localPath }] },
    ];
    fs.writeFileSync(projectsFile, JSON.stringify({ items: realProjects }));
    expect((await reload()).items).toHaveLength(3);
    expect(diskProjects()).toEqual(realProjects);
  });
});

it('returns inventory without querying any session usage or scanning worktree status', async () => {
  const response = await routes.request('/main/git/workspaces?mode=inventory');
  expect(response.status).toBe(200);
  expect(isolation.listSessions).not.toHaveBeenCalled();
  expect(isolation.listGitWorkspaces).toHaveBeenCalledWith(mainPath, 'main', undefined, undefined, { includeHistory: false, inspectStatus: false, includeRemoteBranches: false, signal: expect.any(AbortSignal) });
});

function linkedFixture() {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: mainPath, stdio: 'pipe' });
  git('init', '-b', 'main');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'initial');
  const linked = path.join(tempDir, 'external-worktree');
  git('worktree', 'add', '-b', 'feature/task', linked);
  return linked;
}
it('normalizes a worktree before registration and avoids adding the existing primary twice', async () => {
  const linked = linkedFixture();
  const response = await postReference({ localPath: linked });
  expect(response.status).toBe(201);
  const result = await response.json() as { roots: ProjectWorkspaceRoot[]; normalization: { redirected: boolean; duplicate: boolean; location: { path: string } } };
  expect(result.roots).toHaveLength(1);
  expect(result.normalization).toMatchObject({ redirected: true, duplicate: true, location: { path: mainPath } });
  expect(diskProject().source?.localPath).toBe(mainPath);
});
it('creates one main project when a worktree and its main directory are both selected', async () => {
  const linked = linkedFixture();
  const response = await routes.request('/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Shadow workspace', roots: [{ localPath: linked }, { localPath: mainPath }] }) });
  expect(response.status).toBe(201);
  const result = await response.json() as { roots: ProjectWorkspaceRoot[]; project: ProjectRecord };
  expect(result.roots).toHaveLength(1);
  expect(result.project.source?.localPath).toBe(mainPath);
});


describe('project explorer file mutations', () => {
  const headers = { 'Content-Type': 'application/json' };
  const post = (route: string, body: unknown) =>
    routes.request(`/main/${route}`, { method: 'POST', headers, body: JSON.stringify(body) });

  beforeEach(() => { isolation.listSessions.mockReturnValue([]); });

  it('renames and trashes a workspace file without a selected session', async () => {
    fs.writeFileSync(path.join(mainPath, 'a.ts'), 'export const a = 1;');
    const renamed = await post('file/rename', { path: 'a.ts', newName: 'b.ts' });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({ projectId: 'main', path: 'b.ts', previousPath: 'a.ts' });
    expect(fs.existsSync(path.join(mainPath, 'a.ts'))).toBe(false);
    expect(fs.readFileSync(path.join(mainPath, 'b.ts'), 'utf8')).toBe('export const a = 1;');

    const trashed = await post('file/trash', { path: 'b.ts' });
    expect(trashed.status).toBe(200);
    expect(await trashed.json()).toEqual({ projectId: 'main', path: 'b.ts', trashed: true });
    expect(fs.existsSync(path.join(mainPath, 'b.ts'))).toBe(false);
  });

  it('rejects traversal, symlinks, existing targets and active agents', async () => {
    fs.writeFileSync(path.join(mainPath, 'a.ts'), 'a');
    fs.writeFileSync(path.join(mainPath, 'b.ts'), 'b');
    expect((await post('file/rename', { path: '../outside.ts', newName: 'x.ts' })).status).toBe(400);
    expect((await post('file/rename', { path: 'a.ts', newName: 'b.ts' })).status).toBe(400);
    expect(fs.readFileSync(path.join(mainPath, 'a.ts'), 'utf8')).toBe('a');
    expect(fs.readFileSync(path.join(mainPath, 'b.ts'), 'utf8')).toBe('b');

    const link = path.join(mainPath, 'link.ts');
    fs.symlinkSync(path.join(mainPath, 'a.ts'), link);
    expect((await post('file/rename', { path: 'link.ts', newName: 'linked.ts' })).status).toBe(400);
    fs.unlinkSync(link);

    isolation.listSessions.mockReturnValue([{ id: 'session', projectId: 'main', status: 'running' }]);
    expect((await post('file/trash', { path: 'a.ts' })).status).toBe(409);
    expect(fs.existsSync(path.join(mainPath, 'a.ts'))).toBe(true);
  });
});

