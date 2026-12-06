import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { resolveProject } from './main.js';
import { SynaxRuntimeError } from '../services/local-node/modules/agent-runtime/runtime-client.js';
import type { RuntimeClient } from '../services/local-node/modules/agent-runtime/runtime-protocol.js';

type StubProject = { id: string; name: string; source: { kind: string; localPath: string } };

function stubClient(options: {
  projects?: StubProject[][];
  create?: (body: Record<string, unknown>) => { project: { id: string } };
}) {
  const pages = [...(options.projects ?? [[]])];
  const listProjects = vi.fn(async () => ({ items: pages.length > 1 ? pages.shift()! : pages[0] }));
  const createProject = vi.fn(async (body: Record<string, unknown>) =>
    options.create ? options.create(body) : { project: { id: 'proj-new' } },
  );
  return {
    client: { listProjects, createProject } as unknown as RuntimeClient,
    listProjects,
    createProject,
  };
}

const workDir = path.resolve('/tmp/synax-cli-project-resolution');

describe('CLI project resolution', () => {
  it('registers an unknown directory as a headless session workspace', async () => {
    const { client, listProjects, createProject } = stubClient({});

    expect(await resolveProject(client, { workDir } as never)).toBe('proj-new');
    
    
    expect(listProjects).toHaveBeenCalledWith({ includeSession: 1 });
    expect(createProject).toHaveBeenCalledWith({
      name: path.basename(workDir),
      environment: 'development',
      source: { kind: 'localPath', localPath: workDir },
      origin: 'session',
    });
  });

  it('reuses the record a previous session registered', async () => {
    const { client, createProject } = stubClient({
      projects: [[{ id: 'proj-existing', name: 'project', source: { kind: 'localPath', localPath: workDir } }]],
    });

    expect(await resolveProject(client, { workDir } as never)).toBe('proj-existing');
    expect(createProject).not.toHaveBeenCalled();
  });

  it('reuses the winner when another caller registered the directory first', async () => {
    const { client, listProjects, createProject } = stubClient({
      projects: [
        [],
        [{ id: 'proj-racy', name: 'project', source: { kind: 'localPath', localPath: workDir } }],
      ],
      create: () => {
        throw new SynaxRuntimeError('Duplicate project source detected', { status: 409, code: 'DUPLICATE_SOURCE' });
      },
    });

    expect(await resolveProject(client, { workDir } as never)).toBe('proj-racy');
    expect(listProjects).toHaveBeenCalledTimes(2);
    expect(createProject).toHaveBeenCalledTimes(1);
  });

  it('keeps an explicit project selection without touching the registry', async () => {
    const { client, listProjects, createProject } = stubClient({});

    expect(await resolveProject(client, { workDir, project: 'selected' } as never)).toBe('selected');
    expect(listProjects).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();
  });
});
