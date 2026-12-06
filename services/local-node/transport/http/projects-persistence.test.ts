import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectRecord } from './projects.js';

const isolation = vi.hoisted(() => ({
  dataRoot: '',
  listSessions: vi.fn(),
  failWrites: false,
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../infrastructure/runtime/env.js', () => ({
  get DATA_ROOT() {
    if (!isolation.dataRoot) throw new Error('Temporary DATA_ROOT must be set before importing projects');
    return isolation.dataRoot;
  },
}));
vi.mock('../../infrastructure/runtime/logger.js', () => ({ logger: isolation.logger }));
vi.mock('../../modules/agent-runtime/session-store.js', () => ({ agentRuntimeStore: { listSessions: isolation.listSessions, getRun: vi.fn() } }));
vi.mock('../../modules/workspace-index-service.js', () => ({
  workspaceIndexService: { listChildren: vi.fn(), indexProject: vi.fn(), start: vi.fn() },
}));
vi.mock('../../infrastructure/persistence/atomic-json-file.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../infrastructure/persistence/atomic-json-file.js')>();
  return {
    ...actual,
    writeJsonFileAtomic: (...args: Parameters<typeof actual.writeJsonFileAtomic>) => {
      if (isolation.failWrites && path.basename(args[0]) === 'projects.json') throw new Error('disk full');
      return actual.writeJsonFileAtomic(...args);
    },
  };
});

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
const diskIds = (file = projectsFile) =>
  (JSON.parse(fs.readFileSync(file, 'utf8')) as { items: ProjectRecord[] }).items.map(item => item.id);

async function loadRoutes() {
  vi.resetModules();
  return (await import('./projects.js')).projectRoutes;
}
async function listIds(routes: Awaited<ReturnType<typeof loadRoutes>>) {
  const response = await routes.request('/');
  const body = await response.json() as { items?: ProjectRecord[] } | ProjectRecord[];
  return (Array.isArray(body) ? body : body.items ?? []).map(item => item.id);
}

beforeEach(() => {
  vi.clearAllMocks();
  isolation.failWrites = false;
  isolation.listSessions.mockReturnValue([]);
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-projects-persistence-'));
  isolation.dataRoot = path.join(tempDir, 'data');
  fs.mkdirSync(isolation.dataRoot);
  workspacePath = path.join(tempDir, 'workspace');
  fs.mkdirSync(workspacePath);
  workspacePath = fs.realpathSync(workspacePath);
  projectsFile = path.join(isolation.dataRoot, 'projects.json');
});

afterEach(() => {
  vi.resetModules();
  isolation.dataRoot = '';
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('project registry recovery', () => {
  it('keeps the previous registry as .bak on every save', async () => {
    fs.writeFileSync(projectsFile, JSON.stringify({ items: [project('alpha')] }));
    const routes = await loadRoutes();
    const response = await routes.request('/alpha', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Renamed' }),
    });
    expect(response.status).toBe(200);
    expect(diskIds()).toEqual(['alpha']);
    expect(diskIds(`${projectsFile}.bak`)).toEqual(['alpha']);
    expect(fs.readdirSync(isolation.dataRoot).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('restores a damaged registry from the backup and preserves the damaged file', async () => {
    fs.writeFileSync(`${projectsFile}.bak`, JSON.stringify({ items: [project('alpha'), project('beta')] }));
    fs.writeFileSync(projectsFile, '{"items": [ truncated');
    const routes = await loadRoutes();
    expect(await listIds(routes)).toEqual(['alpha', 'beta']);
    expect(diskIds()).toEqual(['alpha', 'beta']);
    const quarantined = fs.readdirSync(isolation.dataRoot).filter(name => name.startsWith('projects.json.corrupt-'));
    expect(quarantined).toHaveLength(1);
    expect(fs.readFileSync(path.join(isolation.dataRoot, quarantined[0]), 'utf8')).toBe('{"items": [ truncated');
    expect(isolation.logger.error).toHaveBeenCalledWith(expect.objectContaining({ file: projectsFile }), expect.stringContaining('backup'));
  });

  it('shows workspaces the v2→v3 migration carried in, without a restart', async () => {
    fs.writeFileSync(projectsFile, JSON.stringify({ items: [project('alpha')] }));
    const routes = await loadRoutes();
    expect(await listIds(routes)).toEqual(['alpha']);
    
    fs.writeFileSync(projectsFile, JSON.stringify({ items: [project('alpha'), project('carried')] }));
    expect(await listIds(routes)).toEqual(['alpha']);

    const { reloadProjectsFromDisk } = await import('./projects.js');
    expect(reloadProjectsFromDisk()).toBe(2);

    expect(await listIds(routes)).toEqual(['alpha', 'carried']);
    expect(isolation.logger.warn).not.toHaveBeenCalled();
    expect(fs.readdirSync(isolation.dataRoot).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('never overwrites a damaged registry that has no usable backup', async () => {
    fs.writeFileSync(projectsFile, 'not json');
    const routes = await loadRoutes();
    expect(await listIds(routes)).toEqual([]);
    const quarantined = fs.readdirSync(isolation.dataRoot).filter(name => name.startsWith('projects.json.corrupt-'));
    expect(quarantined).toHaveLength(1);
    expect(fs.readFileSync(path.join(isolation.dataRoot, quarantined[0]), 'utf8')).toBe('not json');
    expect(isolation.logger.error).toHaveBeenCalled();
  });
});

describe('memory and disk stay consistent when a save fails', () => {
  it('rolls back create, patch and delete', async () => {
    fs.writeFileSync(projectsFile, JSON.stringify({ items: [project('alpha')] }));
    const routes = await loadRoutes();
    isolation.failWrites = true;

    const created = await routes.request('/', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Scratch', source: { kind: 'scratch' } }),
    });
    expect(created.status).toBe(500);
    const patched = await routes.request('/alpha', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Changed' }),
    });
    expect(patched.status).toBe(500);
    const deleted = await routes.request('/alpha', { method: 'DELETE' });
    expect(deleted.status).toBe(500);

    expect(await listIds(routes)).toEqual(['alpha']);
    const alpha = await (await routes.request('/alpha')).json() as ProjectRecord;
    expect(alpha.name).toBe('Project alpha');
    expect(diskIds()).toEqual(['alpha']);
  });
});

describe('overwriting an existing import', () => {
  const overwrite = (routes: Awaited<ReturnType<typeof loadRoutes>>) => routes.request('/', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Again', overwriteExisting: true, source: { kind: 'localPath', localPath: workspacePath } }),
  });

  it('refuses while the old project has a running or queued session', async () => {
    fs.writeFileSync(projectsFile, JSON.stringify({ items: [project('old', { source: { kind: 'localPath', localPath: workspacePath } })] }));
    const repos = path.join(isolation.dataRoot, 'repos', 'old');
    fs.mkdirSync(repos, { recursive: true });
    isolation.listSessions.mockImplementation((filter: { projectId?: string; status?: string }) =>
      filter.projectId === 'old' && (!filter.status || filter.status === 'queued')
        ? [{ id: 's1', projectId: 'old', status: 'queued' }] : []);
    const routes = await loadRoutes();
    const response = await overwrite(routes);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'WORKSPACE_BUSY' });
    expect(diskIds()).toEqual(['old']);
    expect(fs.existsSync(repos)).toBe(true);
    
    expect(isolation.listSessions).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'old', limit: 1 }));
  });

  it('replaces the old project and removes its checkout when idle', async () => {
    fs.writeFileSync(projectsFile, JSON.stringify({ items: [project('old', { source: { kind: 'localPath', localPath: workspacePath } })] }));
    const repos = path.join(isolation.dataRoot, 'repos', 'old');
    fs.mkdirSync(repos, { recursive: true });
    const routes = await loadRoutes();
    const response = await overwrite(routes);
    expect(response.status).toBe(201);
    const ids = diskIds();
    expect(ids).not.toContain('old');
    expect(ids).toHaveLength(1);
    expect(fs.existsSync(repos)).toBe(false);
  });
});
