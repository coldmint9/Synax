import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectRecord } from './projects.js';

const isolation = vi.hoisted(() => ({
  dataRoot: '',
  listSessions: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../infrastructure/runtime/env.js', () => ({
  get DATA_ROOT() {
    if (!isolation.dataRoot) throw new Error('Temporary DATA_ROOT must be set before importing projects');
    return isolation.dataRoot;
  },
}));
vi.mock('../../infrastructure/runtime/logger.js', () => ({ logger: isolation.logger }));
vi.mock('../../modules/agent-runtime/session-store.js', () => ({
  agentRuntimeStore: { listSessions: isolation.listSessions, getRun: vi.fn() },
}));
vi.mock('../../modules/workspace-index-service.js', () => ({
  workspaceIndexService: { listChildren: vi.fn(), indexProject: vi.fn(), start: vi.fn() },
}));

let tempDir = '';
let projectsFile = '';
let workspacePath = '';

function project(id: string, extra: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id, name: `Project ${id}`, status: 'healthy', environment: 'development',
    healthScore: 100, activeAgents: 0, activeHumans: 0, openRisks: 0,
    updatedAt: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z',
    createdBy: 'test', ...extra,
  };
}

const diskItems = (): ProjectRecord[] =>
  (JSON.parse(fs.readFileSync(projectsFile, 'utf8')) as { items: ProjectRecord[] }).items;

async function loadRoutes() {
  vi.resetModules();
  return (await import('./projects.js')).projectRoutes;
}

type Routes = Awaited<ReturnType<typeof loadRoutes>>;

async function listIds(routes: Routes, query = '') {
  const response = await routes.request(`/${query}`);
  const body = await response.json() as { items: ProjectRecord[] };
  return body.items.map(item => item.id).sort();
}

function create(routes: Routes, body: Record<string, unknown>) {
  return routes.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const localSource = (localPath: string) => ({ kind: 'localPath' as const, localPath });

beforeEach(() => {
  vi.clearAllMocks();
  isolation.listSessions.mockReturnValue([]);
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-projects-origin-'));
  isolation.dataRoot = path.join(tempDir, 'data');
  fs.mkdirSync(isolation.dataRoot);
  workspacePath = fs.realpathSync(fs.mkdtempSync(path.join(tempDir, 'workspace-')));
  projectsFile = path.join(isolation.dataRoot, 'projects.json');
});

afterEach(() => {
  vi.resetModules();
  isolation.dataRoot = '';
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('headless session registrations stay out of the workbench', () => {
  it('hides session-origin records from the default list only', async () => {
    fs.writeFileSync(projectsFile, JSON.stringify({ items: [
      project('ws-made-by-user', { source: localSource(workspacePath) }),
      project('proj-headless', {
        origin: 'session',
        importState: 'syncing',
        source: localSource(path.join(tempDir, 'session-dir')),
      }),
    ] }));
    const routes = await loadRoutes();

    expect(await listIds(routes)).toEqual(['ws-made-by-user']);
    expect(await listIds(routes, '?includeSession=1')).toEqual(['proj-headless', 'ws-made-by-user']);
  });

  it('registers a session directory once and keeps it out of the list', async () => {
    fs.writeFileSync(projectsFile, JSON.stringify({ items: [] }));
    const routes = await loadRoutes();
    const body = { name: path.basename(workspacePath), source: localSource(workspacePath), origin: 'session' };

    const created = await create(routes, body);
    expect(created.status).toBe(201);
    const projectId = ((await created.json()) as { project: ProjectRecord }).project.id;
    expect(diskItems()).toMatchObject([{ id: projectId, origin: 'session' }]);
    expect(await listIds(routes)).toEqual([]);
    expect(await listIds(routes, '?includeSession=1')).toEqual([projectId]);

    
    
    const again = await create(routes, body);
    expect(again.status).toBe(200);
    expect(((await again.json()) as { project: ProjectRecord }).project.id).toBe(projectId);
    expect(diskItems()).toHaveLength(1);
  });

  it('promotes the session record when the user adds the same directory', async () => {
    fs.writeFileSync(projectsFile, JSON.stringify({ items: [
      project('proj-headless', {
        name: path.basename(workspacePath),
        origin: 'session',
        importState: 'syncing',
        source: localSource(workspacePath),
      }),
    ] }));
    const routes = await loadRoutes();

    const response = await create(routes, { name: '我的仓库', source: localSource(workspacePath) });
    expect(response.status).toBe(200);
    const promoted = ((await response.json()) as { project: ProjectRecord }).project;
    expect(promoted).toMatchObject({ id: 'proj-headless', name: '我的仓库', origin: 'workbench' });
    expect(await listIds(routes)).toEqual(['proj-headless']);
    expect(diskItems()).toMatchObject([{ id: 'proj-headless', name: '我的仓库', origin: 'workbench' }]);
  });

  it('still rejects a directory that is already a visible workspace', async () => {
    fs.writeFileSync(projectsFile, JSON.stringify({ items: [
      project('ws-made-by-user', { source: localSource(workspacePath) }),
    ] }));
    const routes = await loadRoutes();

    const response = await create(routes, { name: 'Again', source: localSource(workspacePath) });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'DUPLICATE_SOURCE',
      duplicate: { existingId: 'ws-made-by-user' },
    });
    expect(diskItems()).toHaveLength(1);
  });
});

describe('legacy headless registrations written without an origin', () => {
  it('demotes only the auto-registered shape and keeps real workspaces visible', async () => {
    const sessionDir = path.join(tempDir, 'workspaces', '6868ab4c-0a20-45b2-ab00-f282f5e48fbc');
    const tempSessionDir = path.join(tempDir, 'tmp.4TtHEtnuXU', 'project');
    fs.writeFileSync(projectsFile, JSON.stringify({ items: [
      project('proj-demo', { name: '6868ab4c-0a20-45b2-ab00-f282f5e48fbc', importState: 'syncing', source: localSource(sessionDir) }),
      project('proj-temp', { name: 'project', importState: 'syncing', source: localSource(tempSessionDir) }),
      project('ws-real', {
        name: '我的仓库', importState: 'ready', primaryName: 'my-repo',
        references: [{ id: 'ref-1', name: 'my-repo' }],
        source: localSource(workspacePath),
      }),
      project('proj-bound', {
        name: 'project', importState: 'ready',
        source: localSource(path.join(tempDir, 'bound')),
      }),
    ] }));
    const routes = await loadRoutes();

    expect(await listIds(routes)).toEqual(['proj-bound', 'ws-real']);
    
    expect(diskItems().map(item => [item.id, item.origin])).toEqual([
      ['proj-demo', 'session'],
      ['proj-temp', 'session'],
      ['ws-real', undefined],
      ['proj-bound', undefined],
    ]);
    expect(isolation.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ hiddenHeadlessSessions: 2 }),
      expect.stringContaining('loaded from disk'),
    );
  });

  it('leaves an already marked registry untouched', async () => {
    fs.writeFileSync(projectsFile, JSON.stringify({ items: [
      project('proj-demo', { name: 'project', importState: 'syncing', origin: 'session', source: localSource(path.join(tempDir, 'demo')) }),
    ] }));
    const before = fs.readFileSync(projectsFile, 'utf8');
    const routes = await loadRoutes();

    expect(await listIds(routes)).toEqual([]);
    expect(fs.readFileSync(projectsFile, 'utf8')).toBe(before);
    expect(isolation.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ hiddenHeadlessSessions: 0 }),
      expect.stringContaining('loaded from disk'),
    );
  });
});
