import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDirectory, fsRoutes, listDirectories } from '../fs.js';


let root = '';

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-fs-'));
  fs.mkdirSync(path.join(root, 'alpha'));
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.mkdirSync(path.join(root, '.hidden'));
  fs.writeFileSync(path.join(root, 'afile.txt'), 'not a directory');
  fs.symlinkSync(path.join(root, 'alpha'), path.join(root, 'asymlink'));
  fs.symlinkSync(path.join(root, 'missing-target'), path.join(root, 'abroken'));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const names = async (dir: string, options?: { showHidden?: boolean; showIgnored?: boolean }) =>
  (await listDirectories(dir, options)).entries.map(entry => entry.name);

describe('listDirectories', () => {
  it('returns only navigable child directories, hiding dotfiles and ignored build dirs', async () => {
    expect(await names(root)).toEqual(['alpha', 'asymlink']);
  });

  it('includes hidden and ignored directories when explicitly requested', async () => {
    expect(await names(root, { showHidden: true, showIgnored: true })).toEqual([
      '.hidden',
      'alpha',
      'asymlink',
      'node_modules',
    ]);
  });

  it('reports canonical path, parent and shortcuts so the client can navigate upward', async () => {
    const listing = await listDirectories(path.join(root, 'alpha'));
    expect(listing.path).toBe(fs.realpathSync(path.join(root, 'alpha')));
    expect(listing.name).toBe('alpha');
    expect(listing.parent).toBe(fs.realpathSync(root));
    expect(listing.home).toBe(os.homedir());
    expect(listing.truncated).toBe(false);
    expect(listing.shortcuts.every(shortcut => path.isAbsolute(shortcut))).toBe(true);
    expect(listing.shortcuts).not.toContain(listing.path);
  });

  it('defaults to the home directory when no path is given', async () => {
    const listing = await listDirectories();
    expect(listing.path).toBe(fs.realpathSync(os.homedir()));
  });

  it('rejects relative paths, files and missing directories', async () => {
    await expect(listDirectories('relative/path')).rejects.toThrow(/absolute/i);
    await expect(listDirectories(path.join(root, 'afile.txt'))).rejects.toThrow(/not a directory/i);
    await expect(listDirectories(path.join(root, 'does-not-exist'))).rejects.toThrow(/not found/i);
  });
});

describe('createDirectory', () => {
  it('creates the whole missing tree and returns its canonical path', async () => {
    const target = path.join(root, 'Synax', 'workspaces');
    const created = await createDirectory(target);

    expect(created.created).toBe(true);
    expect(created.path).toBe(fs.realpathSync(target));
    expect(fs.statSync(created.path).isDirectory()).toBe(true);
  });

  it('is idempotent for a directory that already exists', async () => {
    const existing = path.join(root, 'alpha');
    await expect(createDirectory(existing)).resolves.toEqual({
      path: fs.realpathSync(existing),
      created: false,
    });
  });

  it('refuses relative paths, existing files and the filesystem root', async () => {
    await expect(createDirectory('relative/path')).rejects.toThrow(/absolute/i);
    await expect(createDirectory(path.join(root, 'afile.txt'))).rejects.toThrow(/not a directory/i);
    await expect(createDirectory(path.parse(root).root)).rejects.toThrow(/filesystem root/i);
  });

  it('reports a missing unwritable parent instead of creating anything', async () => {
    const readOnly = path.join(root, 'read-only');
    fs.mkdirSync(readOnly);
    fs.chmodSync(readOnly, 0o500);
    try {
      await expect(createDirectory(path.join(readOnly, 'child'))).rejects.toThrow(/not writable|unavailable/i);
      expect(fs.existsSync(path.join(readOnly, 'child'))).toBe(false);
    } finally {
      fs.chmodSync(readOnly, 0o700);
    }
  });
});

describe('POST /mkdir', () => {
  const post = (body: unknown) =>
    fsRoutes.request('/mkdir', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('answers with the canonical path of the directory it created', async () => {
    const target = path.join(root, 'route', 'created');
    const response = await post({ path: target });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ path: fs.realpathSync(target), created: true });
  });

  it('rejects a body that is not an absolute path', async () => {
    expect((await post({ path: 'relative/path' })).status).toBe(400);
    expect((await post({})).status).toBe(400);
  });
});
