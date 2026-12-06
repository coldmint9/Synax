import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';


const state = vi.hoisted(() => ({
  failure: null as null | { code: string | number; stderr?: string },
  commands: [] as string[][],
}));
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const run = promisify(actual.execFile);
  const execFile = Object.assign((...args: Parameters<typeof actual.execFile>) => actual.execFile(...args), {
    [promisify.custom]: async (command: string, args: string[], options: object) => {
      state.commands.push([command, ...args]);
      if (command === 'git' && state.failure)
        throw Object.assign(new Error(`Command failed: git ${args[0]}`), { ...state.failure });
      return run(command, args, options);
    },
  });
  return { ...actual, execFile };
});
import { resolveWorkspaceProjectLocation } from '../workspace-project-location.js';

let temp: string;
const resolve = (directory: string) =>
  resolveWorkspaceProjectLocation({ kind: 'host', path: directory });
beforeEach(() => {
  temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'synax-no-git-')));
  state.failure = null;
  state.commands = [];
});
afterEach(() => {
  state.failure = null;
  fs.rmSync(temp, { recursive: true, force: true });
});

it('accepts an ordinary folder when the git executable is missing', async () => {
  state.failure = { code: 'ENOENT' };
  const folder = path.join(temp, 'plain folder');
  fs.mkdirSync(folder);

  expect(await resolve(folder)).toMatchObject({
    redirected: false,
    name: 'plain folder',
    location: { kind: 'host', path: folder },
  });
  expect(state.commands.some(command => command[0] === 'git')).toBe(true);
});

it('keeps the chosen directory of a repository when git is missing inside WSL', async () => {
  const checkout = path.join(temp, 'checkout');
  fs.mkdirSync(checkout);
  execFileSync('git', ['init', '-b', 'main'], { cwd: checkout, stdio: 'pipe' });
  state.failure = { code: 127, stderr: '/bin/sh: git: command not found' };

  expect(await resolve(checkout)).toMatchObject({
    redirected: false,
    location: { kind: 'host', path: checkout },
  });
});

it('recognises a missing command reported without exit code 127', async () => {
  const folder = path.join(temp, 'shell reported');
  fs.mkdirSync(folder);
  state.failure = { code: 1, stderr: 'wsl.exe: /bin/sh: 1: git: not found' };

  expect(await resolve(folder)).toMatchObject({
    redirected: false,
    location: { path: folder },
  });
});

it('still reports a repository that git cannot inspect', async () => {
  const folder = path.join(temp, 'owned by another user');
  fs.mkdirSync(folder);
  state.failure = {
    code: 128,
    stderr: 'fatal: detected dubious ownership in repository',
  };

  await expect(resolve(folder)).rejects.toThrow('Command failed: git rev-parse');
});

it('treats a plain non-repository answer as an ordinary folder', async () => {
  const folder = path.join(temp, 'not a repo');
  fs.mkdirSync(folder);
  state.failure = {
    code: 128,
    stderr: 'fatal: not a git repository (or any of the parent directories): .git',
  };

  expect(await resolve(folder)).toMatchObject({
    redirected: false,
    location: { path: folder },
  });
});
