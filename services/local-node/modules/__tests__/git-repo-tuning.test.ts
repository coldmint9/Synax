import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { ensureNoSpotlightIndex } from '../git-repo-tuning.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'synax-repo-tuning-')));
const main = path.join(root, 'main');
const linked = path.join(root, 'linked');
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
const asPlatform = (value: string) => Object.defineProperty(process, 'platform', { ...platform, value });

beforeAll(() => {
  fs.mkdirSync(main);
  git(main, 'init', '-b', 'main');
  git(main, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'initial');
  git(main, 'worktree', 'add', '-b', 'feature/linked', linked);
});
afterEach(() => Object.defineProperty(process, 'platform', platform));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it('keeps the Spotlight marker out of git status in a linked worktree and the main checkout', async () => {
  asPlatform('darwin');
  await ensureNoSpotlightIndex(linked);
  expect(fs.existsSync(path.join(linked, '.metadata_never_index'))).toBe(true);
  expect(git(linked, 'status', '--porcelain', '--untracked-files=normal')).toBe('');
  await ensureNoSpotlightIndex(main);
  expect(git(main, 'status', '--porcelain', '--untracked-files=normal')).toBe('');
});

it('writes the ignore rule once however often the marker is ensured', async () => {
  asPlatform('darwin');
  await ensureNoSpotlightIndex(linked);
  await ensureNoSpotlightIndex(linked);
  const exclude = fs.readFileSync(path.join(main, '.git', 'info', 'exclude'), 'utf8');
  expect(exclude.split('\n').filter(line => line === '.metadata_never_index')).toHaveLength(1);
});

it('does nothing outside macOS', async () => {
  asPlatform('linux');
  const plain = path.join(root, 'plain');
  fs.mkdirSync(plain);
  await ensureNoSpotlightIndex(plain);
  expect(fs.readdirSync(plain)).toEqual([]);
});

it('still writes the marker for a directory that is not a git repository', async () => {
  asPlatform('darwin');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  await ensureNoSpotlightIndex(outside);
  expect(fs.existsSync(path.join(outside, '.metadata_never_index'))).toBe(true);
});
