import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'synax-checkout-recovery-')));
const main = path.join(root, 'main');
const worktree = path.join(root, 'worktree');
let workspace: typeof import('../tools/workspace.js');
let runtime: typeof import('../session-runtime.js').agentSessionRuntime;
let store: typeof import('../session-store.js').agentRuntimeStore;
let recovery: typeof import('../session-checkout-recovery.js');

beforeAll(async () => {
  vi.stubEnv('DATA_ROOT', root);
  vi.resetModules();
  workspace = await import('../tools/workspace.js');
  runtime = (await import('../session-runtime.js')).agentSessionRuntime;
  store = (await import('../session-store.js')).agentRuntimeStore;
  recovery = await import('../session-checkout-recovery.js');
});
beforeEach(() => {
  for (const directory of [main, worktree]) fs.mkdirSync(directory, { recursive: true });
  registry();
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  fs.rmSync(root, { recursive: true, force: true });
});
function registry() {
  fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ items: [{
    id: 'recovery-project', name: 'Main', source: { localPath: main },
  }] }));
}

function registerWorktree(id = 'session-a') {
  const gitDir = path.join(main, '.git', 'worktrees', id);
  fs.mkdirSync(gitDir, { recursive: true });
  fs.writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/feature\n');
  fs.writeFileSync(path.join(gitDir, 'gitdir'), `${path.join(worktree, '.git')}\n`);
  fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${gitDir}\n`);
  return gitDir;
}
function session() {
  return runtime.create({ projectId: 'recovery-project', profileId: 'planner', prompt: 'Checkout test', workDir: worktree });
}

it('keeps a session on its worktree while the Git registration exists', () => {
  registerWorktree();
  const s = session();
  expect(recovery.isOrphanedWorktreeCheckout({ kind: 'host', path: worktree })).toBe(false);
  expect(workspace.resolveSessionWorkspaceRoots(s.id, s.projectId)[0].path).toBe(worktree);
  expect(workspace.bindSessionWorkDir(s.id)).toBe(worktree);
});

it('falls back to the registered directory once the worktree registration is deleted', () => {
  const gitDir = registerWorktree();
  const s = session();
  fs.rmSync(path.dirname(gitDir), { recursive: true, force: true });
  expect(recovery.isOrphanedWorktreeCheckout({ kind: 'host', path: worktree })).toBe(true);
  expect(workspace.resolveSessionWorkspaceRoots(s.id, s.projectId)[0].path).toBe(main);
  expect(workspace.workspaceRoot(s.id)).toBe(main);
  expect(workspace.resolveSessionWorkDir(s.id, s.projectId)).toBe(main);
});

it('persists the recovered checkout the next time the session binds its work directory', () => {
  const gitDir = registerWorktree();
  const s = session();
  fs.rmSync(path.dirname(gitDir), { recursive: true, force: true });
  expect(workspace.bindSessionWorkDir(s.id)).toBe(main);
  const binding = store.getSession(s.id).sessionMetadata?.backend as { workDir?: string };
  expect(binding.workDir).toBe(main);
  workspace.clearSessionWorkspaceRoot(s.id);
  expect(workspace.workspaceRoot(s.id)).toBe(main);
});

it('falls back when the registration belongs to a different worktree', () => {
  const gitDir = registerWorktree();
  const s = session();
  fs.writeFileSync(path.join(gitDir, 'gitdir'), `${path.join(root, 'elsewhere', '.git')}\n`);
  expect(workspace.resolveSessionWorkspaceRoots(s.id, s.projectId)[0].path).toBe(main);
});

it('falls back to the registered directory when the worktree directory itself was removed', () => {
  registerWorktree();
  const s = session();
  fs.rmSync(worktree, { recursive: true, force: true });
  expect(recovery.isMissingCheckout({ kind: 'host', path: worktree })).toBe(true);
  expect(workspace.resolveSessionWorkspaceRoots(s.id, s.projectId)[0].path).toBe(main);
  expect(workspace.bindSessionWorkDir(s.id)).toBe(main);
  const binding = store.getSession(s.id).sessionMetadata?.backend as { workDir?: string };
  expect(binding.workDir).toBe(main);
});

it('keeps a missing checkout when the registered directory is missing too', () => {
  const missing = path.join(root, 'gone');
  const registered = path.join(root, 'also-gone');
  expect(recovery.recoverSessionCheckout({ kind: 'host', path: missing }, { kind: 'host', path: registered }))
    .toEqual({ kind: 'host', path: missing });
});

it('leaves a plain directory untouched and falls back from a missing checkout', () => {
  const plain = path.join(root, 'plain');
  fs.mkdirSync(plain, { recursive: true });
  expect(recovery.recoverSessionCheckout({ kind: 'host', path: plain }, { kind: 'host', path: main }))
    .toEqual({ kind: 'host', path: plain });
  const missing = path.join(root, 'gone');
  expect(recovery.recoverSessionCheckout({ kind: 'host', path: missing }, { kind: 'host', path: main }))
    .toEqual({ kind: 'host', path: main });
  expect(recovery.isOrphanedWorktreeCheckout({ kind: 'wsl', distribution: 'Ubuntu', path: '/home/me/repo' })).toBe(false);
});
