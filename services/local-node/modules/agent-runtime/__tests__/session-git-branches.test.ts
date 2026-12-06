import { terminalManager } from "../../../infrastructure/terminals/terminal-manager.js";
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { agentSessionRuntime } from '../session-runtime.js';
import { agentRuntimeStore } from '../session-store.js';
import { ensureSynaxAgentRegistered } from '../synax/index.js';
import { resetAgentRuntimeFixtures } from './agent-runtime-fixtures.js';
import { prepareOwnedProcess, releaseOwnedProcess } from '../process-ownership.js';
import { agentRuntimeRoutes } from '../../../transport/http/agent-runtime/index.js';
import { getWorkspaceGitChanges, invalidateAllWorkspaceGit } from '../workspace-git-changes.js';

let dir: string;
let one: string;
let two: string;
const git = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
beforeEach(async () => {
  await resetAgentRuntimeFixtures(); ensureSynaxAgentRegistered();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-branch-routes-'));
  one = path.join(dir, 'one'); two = path.join(dir, 'two');
  for (const root of [one, two]) {
    fs.mkdirSync(root); git(root, 'init', '-b', 'main'); git(root, 'config', 'user.email', 'test@example.test'); git(root, 'config', 'user.name', 'Test');
    git(root, 'config', 'commit.gpgsign', 'false'); fs.writeFileSync(path.join(root, 'file.txt'), 'initial');
    git(root, 'add', '.'); git(root, 'commit', '-m', 'initial'); git(root, 'branch', 'feature');
  }
});
afterEach(() => { invalidateAllWorkspaceGit(); fs.rmSync(dir, { recursive: true, force: true }); });
function session(root = one, includeReference = true) {
  const created = agentSessionRuntime.create({ projectId: 'branches-test', profileId: 'synax', prompt: 'test' });
  agentRuntimeStore.updateSession(created.id, { status: 'completed' });
  agentRuntimeStore.updateSessionMetadata(created.id, { backend: { workDir: root, workspaceRoots: [
    { id: 'primary', name: 'Primary', role: 'primary', status: 'available', path: root },
    ...(includeReference ? [{ id: 'reference', name: 'Reference', role: 'reference', status: 'available', path: two }] : []),
  ] } });
  return created;
}
function switchBranch(
  id: string,
  rootId?: string,
  transferChanges = false,
  branch = 'feature',
) {
  return agentRuntimeRoutes.request(`/sessions/${id}/git/branches/switch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ branch, rootId, transferChanges }),
  });
}
it('requires an explicit member and switches only the selected checkout', async () => {
  const owner = session();
  expect((await switchBranch(owner.id)).status).toBe(400);
  expect((await switchBranch(owner.id, 'outside')).status).toBe(400);
  const listed = await agentRuntimeRoutes.request(`/sessions/${owner.id}/git/branches?rootId=reference`);
  expect((await listed.json()).branches.map((b: any) => b.name)).toEqual(['feature', 'main']);
  const result = await switchBranch(owner.id, 'reference');
  expect(result.status).toBe(200); expect((await result.json()).current).toBe('feature');
  expect(git(one, 'branch', '--show-current')).toBe('main');
  expect(git(two, 'branch', '--show-current')).toBe('feature');
});
it('hot-switches while another session runs in the same checkout', async () => {
  const owner = session(one, false); const other = session(one, false);
  agentRuntimeStore.updateSession(other.id, { status: 'running' });
  expect((await switchBranch(owner.id, 'primary')).status).toBe(200);
  agentRuntimeStore.updateSession(other.id, { status: 'stopping' });
  expect((await switchBranch(owner.id, 'primary', false, 'main')).status).toBe(200);
  agentRuntimeStore.updateSession(other.id, { status: 'completed' });
  agentRuntimeStore.updateSessionMetadata(other.id, { runtimeControl: { state: 'unconfirmed' } });
  expect((await switchBranch(owner.id, 'primary', false, 'feature')).status).toBe(200);
  agentRuntimeStore.updateSessionMetadata(other.id, { runtimeControl: null });
  const process = prepareOwnedProcess('test background', true, { sessionId: other.id, background: true });
  try {
    expect((await switchBranch(owner.id, 'primary', false, 'main')).status).toBe(200);
    expect(git(one, 'branch', '--show-current')).toBe('main');
  } finally {
    releaseOwnedProcess(process.id);
  }
});
it('keeps uncommitted files when a hot switch is not confirmed', async () => {
  const owner = session(one, false); const other = session(two, false);
  agentRuntimeStore.updateSession(other.id, { status: 'running' });
  fs.writeFileSync(path.join(one, 'file.txt'), 'do not discard');
  expect((await switchBranch(owner.id, 'primary')).status).toBe(409);
  expect(fs.readFileSync(path.join(one, 'file.txt'), 'utf8')).toBe('do not discard');
  git(one, 'restore', 'file.txt');
  expect((await switchBranch(owner.id, 'primary')).status).toBe(200);
});

it('hot-switches a checkout that has a manually opened terminal', async () => {
  const owner = session(one, false);
  const terminal = await terminalManager.create({ projectId: 'same-checkout', rootId: 'primary', cwd: one, kind: 'terminal', title: 'open shell', shell: process.platform === 'win32' ? 'cmd.exe' : '/bin/sh', shellArgs: process.platform === 'win32' ? [] : ['-i'] });
  try {
    expect((await switchBranch(owner.id, 'primary')).status).toBe(200);
    expect(git(one, 'branch', '--show-current')).toBe('feature');
  } finally { await terminalManager.stop(terminal.id); }
});

function createBranch(
  id: string,
  branch: string,
  rootId = 'primary',
  transferChanges = false,
  startPoint?: string,
) {
  return agentRuntimeRoutes.request(`/sessions/${id}/git/branches/create`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ branch, rootId, transferChanges, startPoint }),
  });
}
it('reports the active checkout dirty-file count, including untracked files', async () => {
  const owner = session(one, false);
  fs.writeFileSync(path.join(one, 'file.txt'), 'modified');
  fs.writeFileSync(path.join(one, 'new file.txt'), 'new');
  const result = await agentRuntimeRoutes.request(`/sessions/${owner.id}/git/branches?rootId=primary`);
  expect(result.status).toBe(200);
  expect((await result.json()).dirtyFileCount).toBe(2);
});
it('creates and checks out a feature branch from production even when another feature is checked out', async () => {
  const owner = session(one, false);
  git(one, 'branch', '-m', 'feature', 'feature/existing');
  git(one, 'switch', 'feature/existing');
  fs.writeFileSync(path.join(one, 'file.txt'), 'feature content');
  git(one, 'add', '.'); git(one, 'commit', '-m', 'feature-only');
  const result = await createBranch(owner.id, 'feature/new-ui');
  expect(result.status).toBe(200);
  expect((await result.json()).current).toBe('feature/new-ui');
  expect(git(one, 'rev-parse', 'HEAD')).toBe(git(one, 'rev-parse', 'main'));
  expect(git(one, 'rev-parse', 'HEAD')).not.toBe(git(one, 'rev-parse', 'feature/existing'));
  expect(fs.readFileSync(path.join(one, 'file.txt'), 'utf8')).toBe('initial');
  expect(git(one, 'branch', '--show-current')).toBe('feature/new-ui');
});
it('creates and checks out a branch from a running session with uncommitted changes', async () => {
  const owner = session(one, false);
  agentRuntimeStore.updateSession(owner.id, { status: 'running', activeRunId: 'run-1' });
  fs.writeFileSync(path.join(one, 'untracked.txt'), 'keep');
  const result = await createBranch(owner.id, 'hotfix/keep');
  expect(result.status, await result.clone().text()).toBe(200);
  expect((await result.json()).current).toBe('hotfix/keep');
  expect(git(one, 'branch', '--show-current')).toBe('hotfix/keep');
  expect(fs.readFileSync(path.join(one, 'untracked.txt'), 'utf8')).toBe('keep');
});
it('still rejects invalid or duplicate branch names', async () => {
  const owner = session(one, false);
  expect((await createBranch(owner.id, 'invalid name')).status).toBe(400);
  expect((await createBranch(owner.id, 'feature')).status).toBe(409);
  
  const other = session(one, false);
  agentRuntimeStore.updateSession(other.id, { status: 'running' });
  const fresh = session(two, false);
  expect((await createBranch(fresh.id, 'hotfix/sibling', 'primary')).status).toBe(200);
  expect(git(two, 'branch', '--show-current')).toBe('hotfix/sibling');
});

it('counts a staged rename as one changed file', async () => {
  const owner = session(one, false);
  git(one, 'mv', 'file.txt', 'renamed file.txt');
  const result = await agentRuntimeRoutes.request(`/sessions/${owner.id}/git/branches?rootId=primary`);
  expect((await result.json()).dirtyFileCount).toBe(1);
});
it('transfers tracked and untracked changes when explicitly requested', async () => {
  const owner = session(one, false);
  fs.writeFileSync(path.join(one, 'file.txt'), 'transferred');
  fs.writeFileSync(path.join(one, 'untracked.txt'), 'also transferred');
  const result = await switchBranch(owner.id, 'primary', true);
  expect(result.status, await result.clone().text()).toBe(200);
  expect(git(one, 'branch', '--show-current')).toBe('feature');
  expect(fs.readFileSync(path.join(one, 'file.txt'), 'utf8')).toBe('transferred');
  expect(fs.readFileSync(path.join(one, 'untracked.txt'), 'utf8')).toBe('also transferred');
  expect(git(one, 'stash', 'list')).toBe('');
});
it('keeps dirty changes in place when transfer was not confirmed', async () => {
  const owner = session(one, false);
  fs.writeFileSync(path.join(one, 'file.txt'), 'keep here');
  const result = await switchBranch(owner.id, 'primary');
  expect(result.status).toBe(409);
  expect(git(one, 'branch', '--show-current')).toBe('main');
  expect(fs.readFileSync(path.join(one, 'file.txt'), 'utf8')).toBe('keep here');
  expect(git(one, 'stash', 'list')).toBe('');
});
it('does not require a local main branch to create a branch', async () => {
  const owner = session(one, false);
  git(one, 'branch', '-m', 'main', 'master');
  const result = await createBranch(owner.id, 'codex/from-master');
  expect(result.status).toBe(200);
  expect(git(one, 'rev-parse', 'HEAD')).toBe(git(one, 'rev-parse', 'master'));
});

it('links a local branch to a remote branch it does not track yet', async () => {
  const remote = path.join(dir, 'remote.git');
  git(dir, 'init', '--bare', '-b', 'main', remote);
  git(one, 'remote', 'add', 'origin', remote);
  git(one, 'push', 'origin', 'main:refs/heads/release/0.14');
  git(one, 'fetch', 'origin');
  const owner = session(one, false);
  const refs = await agentRuntimeRoutes.request(
    `/sessions/${owner.id}/git/branches/remotes?rootId=primary`,
  );
  expect(refs.status).toBe(200);
  expect(((await refs.json()) as any).refs).toEqual([
    { name: 'origin/release/0.14', remote: 'origin', branch: 'release/0.14' },
  ]);
  const linked = await agentRuntimeRoutes.request(
    `/sessions/${owner.id}/git/branches/upstream`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        branch: 'main',
        upstream: 'origin/release/0.14',
        rootId: 'primary',
      }),
    },
  );
  expect(linked.status, await linked.clone().text()).toBe(200);
  const payload = (await linked.json()) as any;
  expect(
    payload.branches.find((branch: any) => branch.name === 'main').upstream,
  ).toBe('origin/release/0.14');
  expect(git(one, 'rev-parse', '--abbrev-ref', 'main@{upstream}')).toBe(
    'origin/release/0.14',
  );
});
it('rejects linking a branch to a remote ref this clone does not have', async () => {
  const owner = session(one, false);
  const result = await agentRuntimeRoutes.request(
    `/sessions/${owner.id}/git/branches/upstream`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        branch: 'main',
        upstream: 'origin/missing',
        rootId: 'primary',
      }),
    },
  );
  expect(result.status).toBe(404);
});

it('starts a new branch from the named local branch and checks it out', async () => {
  const owner = session(one, false);
  git(one, 'checkout', 'feature');
  fs.writeFileSync(path.join(one, 'feature-only.txt'), 'feature');
  git(one, 'add', '.');
  git(one, 'commit', '-m', 'feature only');
  const featureHead = git(one, 'rev-parse', 'HEAD');
  git(one, 'checkout', 'main');
  const result = await createBranch(owner.id, 'codex/from-feature', 'primary', false, 'feature');
  expect(result.status, await result.clone().text()).toBe(200);
  expect((await result.json()).current).toBe('codex/from-feature');
  expect(git(one, 'branch', '--show-current')).toBe('codex/from-feature');
  expect(git(one, 'rev-parse', 'HEAD')).toBe(featureHead);
  expect(git(one, 'rev-parse', 'main')).not.toBe(featureHead);
});
it('rejects a start point that is not a local branch', async () => {
  const owner = session(one, false);
  expect((await createBranch(owner.id, 'feature/missing', 'primary', false, 'nowhere')).status).toBe(400);
  expect(git(one, 'branch', '--show-current')).toBe('main');
});

it('refreshes the workspace Git data of sessions sharing the switched checkout', async () => {
  const other = session(one, false);
  const scope = { projectId: other.projectId, sessionId: other.id };
  const before = await getWorkspaceGitChanges(scope);
  expect(before.repositories[0]?.branch).toBe('main');
  const owner = session(one, false);
  expect((await switchBranch(owner.id, 'primary')).status).toBe(200);
  
  const after = await getWorkspaceGitChanges({
    ...scope,
    clientRevision: before.revision,
  });
  expect(after.unchanged).toBe(false);
  expect(after.repositories[0]?.branch).toBe('feature');
});

it('keeps the Git facts of checkouts the branch switch did not touch', async () => {
  const elsewhere = session(two, false);
  const scope = { projectId: elsewhere.projectId, sessionId: elsewhere.id };
  const before = await getWorkspaceGitChanges(scope);
  const owner = session(one, false);
  expect((await switchBranch(owner.id, 'primary')).status).toBe(200);
  
  const after = await getWorkspaceGitChanges({
    ...scope,
    clientRevision: before.revision,
  });
  expect(after.unchanged).toBe(true);
  expect(after.repositories).toEqual([]);
  expect(before.repositories[0]?.branch).toBe('main');
});

it('lists remote-only refs and checks one out as a local tracking branch', async () => {
  const remote = path.join(dir, 'remote.git');
  git(dir, 'init', '--bare', '-b', 'main', remote);
  git(one, 'remote', 'add', 'origin', remote);
  git(one, 'push', 'origin', 'main');
  git(one, 'push', 'origin', 'main:refs/heads/topic/remote-only');
  const owner = session(one, false);
  const listed = await agentRuntimeRoutes.request(
    `/sessions/${owner.id}/git/branches?rootId=primary`,
  );
  const payload = (await listed.json()) as any;
  
  expect(payload.remoteBranches).toEqual([
    {
      name: 'origin/topic/remote-only',
      remote: 'origin',
      branch: 'topic/remote-only',
    },
  ]);
  const result = await agentRuntimeRoutes.request(
    `/sessions/${owner.id}/git/branches/switch`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        branch: 'origin/topic/remote-only',
        rootId: 'primary',
        remote: true,
      }),
    },
  );
  expect(result.status).toBe(200);
  const body = (await result.json()) as any;
  expect(body.current).toBe('topic/remote-only');
  expect(
    body.branches.find((branch: any) => branch.name === 'topic/remote-only'),
  ).toMatchObject({ current: true });
  expect(body.remoteBranches).toEqual([]);
  expect(
    git(one, 'rev-parse', '--abbrev-ref', 'topic/remote-only@{upstream}'),
  ).toBe('origin/topic/remote-only');
  expect(git(one, 'branch', '--show-current')).toBe('topic/remote-only');
});

it('reports the remote branch each local branch tracks', async () => {
  const remote = path.join(dir, 'remote.git');
  git(dir, 'init', '--bare', '-b', 'main', remote);
  git(one, 'remote', 'add', 'origin', remote);
  git(one, 'push', '--set-upstream', 'origin', 'main');
  git(one, 'push', '--set-upstream', 'origin', 'feature');
  const owner = session(one, false);
  const listed = await agentRuntimeRoutes.request(
    `/sessions/${owner.id}/git/branches?rootId=primary`,
  );
  const payload = (await listed.json()) as any;
  expect(
    payload.branches.map((branch: any) => [branch.name, branch.upstream]),
  ).toEqual([
    ['feature', 'origin/feature'],
    ['main', 'origin/main'],
  ]);
});
