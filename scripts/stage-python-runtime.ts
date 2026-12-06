import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createReadStream, type Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { githubDownloadUrls } from './github-download.js';















export const PYTHON_RELEASE = '20261021';
const RELEASE = PYTHON_RELEASE;
export const PYTHON_VERSION = '3.12.15';
const BASE_URL = `https://github.com/astral-sh/python-build-standalone/releases/download/${RELEASE}/`;

interface Artifact { name: string; sha256: string }

export const pythonArchives: Record<string, Artifact> = {
  'darwin-arm64': {
    name: `cpython-${PYTHON_VERSION}+${RELEASE}-aarch64-apple-darwin-install_only.tar.gz`,
    sha256: 'a18cc33862b53bd54a148c710def5375c1b47470cccedf817a19c2d211764584',
  },
  'darwin-x64': {
    name: `cpython-${PYTHON_VERSION}+${RELEASE}-x86_64-apple-darwin-install_only.tar.gz`,
    sha256: '869e0b30959beccc616ce14907439f4d0b3170c5830a2362dade07f07b0ed3b8',
  },
  'linux-x64': {
    name: `cpython-${PYTHON_VERSION}+${RELEASE}-x86_64-unknown-linux-gnu-install_only.tar.gz`,
    sha256: '5ff9f0602ce964a529ed1e8555d3abab6341926d724402ba9a15e9e877191124',
  },
  'linux-arm64': {
    name: `cpython-${PYTHON_VERSION}+${RELEASE}-aarch64-unknown-linux-gnu-install_only.tar.gz`,
    sha256: 'f53cca8fcd20805bddaa8bff1ef722a6918f8225d37561bd36ad901d13d580af',
  },
  'win32-x64': {
    name: `cpython-${PYTHON_VERSION}+${RELEASE}-x86_64-pc-windows-msvc-install_only.tar.gz`,
    sha256: 'be7f14464d1d66f84429ad27e01f6d1482963afff64a2fb5256b2a51c7b5d398',
  },
  'win32-arm64': {
    name: `cpython-${PYTHON_VERSION}+${RELEASE}-aarch64-pc-windows-msvc-install_only.tar.gz`,
    sha256: 'c0660992e1907a8dc31e9069676b1415d585b53f17d0aa7e9075f4b06f38fd65',
  },
};

export const PYTHON_RUNTIME_DIR = 'python-runtime';

export function pythonExecutableName(platform: NodeJS.Platform | string): string {
  return platform === 'win32' ? 'python.exe' : 'python3';
}

async function checksum(filename: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

export async function verifyPythonArchive(filename: string, expected: string): Promise<void> {
  if (await checksum(filename) !== expected) throw new Error('Python runtime archive SHA-256 mismatch');
}

export function validatePythonArchiveLayout(listing: string): void {
  const names = listing.trim().split(/\r?\n/);
  if (!names.length || names.some(name => !name.startsWith('python/') || name.includes('\\') || name.split('/').includes('..')))
    throw new Error('Unexpected Python archive layout');
}

async function downloadArchive(artifact: Artifact): Promise<string> {
  const cache = path.join(os.tmpdir(), 'synax-python-runtime-cache');
  await fs.mkdir(cache, { recursive: true });
  const filename = path.join(cache, artifact.name);
  try {
    if ((await checksum(filename)) === artifact.sha256) return filename;
  } catch {
  }
  const temp = `${filename}.${process.pid}.tmp`;
  const failures: string[] = [];
  try {
    for (const url of githubDownloadUrls(`${BASE_URL}${encodeURIComponent(artifact.name)}`)) {
      try {
        let response: Response;
        try {
          response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
        } catch (error) {
          const detail = error instanceof Error
            ? error.cause instanceof Error
              ? `${error.message} (${error.cause.message})`
              : error.message
            : String(error);
          throw new Error(`Python runtime download failed from ${url}: ${detail}`, { cause: error });
        }
        if (!response.ok || !response.body) {
          throw new Error(`Python runtime download failed from ${url}: HTTP ${response.status}`);
        }
        await fs.writeFile(temp, Buffer.from(await response.arrayBuffer()));
        if ((await checksum(temp)) !== artifact.sha256) {
          throw new Error(`Python runtime archive SHA-256 mismatch: ${artifact.name}`);
        }
        await fs.rename(temp, filename);
        return filename;
      } catch (error) {
        await fs.rm(temp, { force: true }).catch(() => {});
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {});
  }
  throw new Error(failures.join('; '));
}

const TRANSIENT_RENAME = new Set(["EACCES", "EBUSY", "ENOTEMPTY", "EPERM"]);

async function renameWithRetry(source: string, destination: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(source, destination);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!TRANSIENT_RENAME.has(code) || attempt >= 9) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
}







export async function copyDirectory(source: string, destination: string): Promise<void> {
  await fs.cp(source, destination, { recursive: true, force: true, verbatimSymlinks: true });
}







async function moveIntoPlace(source: string, destination: string): Promise<void> {
  try {
    await renameWithRetry(source, destination);
    return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (code !== "EXDEV" && code !== "EACCES" && code !== "EPERM" && code !== "EBUSY") throw error;
  }
  await copyDirectory(source, destination);
}

export async function installDirectory(source: string, destination: string): Promise<void> {
  const backup = `${destination}.${process.pid}.${Date.now()}.bak`;
  let previous: boolean;
  try {
    await renameWithRetry(destination, backup);
    previous = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    previous = false;
  }
  try {
    await moveIntoPlace(source, destination);
  } catch (error) {
    await fs.rm(destination, { recursive: true, force: true });
    if (previous) {
      try { await renameWithRetry(backup, destination); } catch {  }
    }
    throw error;
  }
  if (previous) await fs.rm(backup, { recursive: true, force: true });
}

async function extractArchive(archive: string, destination: string): Promise<void> {
  const { stdout } = await promisify(execFile)('tar', ['-tzf', archive], { maxBuffer: 16 * 1024 * 1024 });
  validatePythonArchiveLayout(stdout);
  await fs.mkdir(destination, { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const child = spawn('tar', ['-xzf', archive, '-C', destination], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(0, 4_000);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Could not extract Python runtime archive (exit ${code}): ${stderr}`));
    });
  });
}

async function signMacBinaries(root: string): Promise<void> {
  if (process.platform !== 'darwin') return;
  const pending = [root];
  const binaries: string[] = [];
  while (pending.length) {
    const current = pending.pop()!;
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(target);
        continue;
      }
      if (!entry.isFile()) continue;
      if (
        entry.name.endsWith('.dylib') ||
        entry.name.endsWith('.so') ||
        entry.name.startsWith('ffmpeg-') ||
        (current === path.join(root, 'bin') && /^python3(?:\.\d+)?$/.test(entry.name))
      ) {
        binaries.push(target);
      }
    }
  }
  const codesign = promisify(execFile);
  for (const binary of binaries) {
    await fs.chmod(binary, 0o755);
    await codesign('codesign', ['--force', '--sign', '-', '--timestamp=none', binary], {
      timeout: 60_000,
    });
  }
}


const STDLIB_DIRECTORY = `python${PYTHON_VERSION.split('.').slice(0, 2).join('.')}`;


const PRUNED_TOOL_PREFIX = /^(?:pip|idle|2to3)/;

const PRUNED_TCL_DIRECTORY = /^(?:tcl|tk|itcl|thread)/i;

const PRUNED_TCL_LIBRARY = /^(?:lib)?(?:tcl|tk)/i;
const PRUNED_TK_MODULE = /^_tkinter\.pyd$/i;

export interface PythonRuntimeLayout {
  
  stdlib: string;
  
  sitePackages: string;
  
  scripts: string;
  
  libraries: string;
  
  tclRoots: string[];
  
  include: string;
}






export function pythonRuntimeLayout(platform: NodeJS.Platform | string): PythonRuntimeLayout {
  const windows = platform === 'win32';
  const stdlib = windows ? 'Lib' : `lib/${STDLIB_DIRECTORY}`;
  return {
    stdlib,
    sitePackages: `${stdlib}/site-packages`,
    scripts: windows ? 'Scripts' : 'bin',
    libraries: windows ? 'DLLs' : 'lib',
    tclRoots: windows ? ['.'] : ['lib'],
    include: 'include',
  };
}

async function listDirectory(directory: string): Promise<Dirent[] | undefined> {
  try {
    return await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
}


async function removeEntry(target: string): Promise<void> {
  await fs.rm(target, { recursive: true, force: true });
}

async function removeMatching(directory: string, match: (entry: Dirent) => boolean): Promise<void> {
  const entries = await listDirectory(directory);
  if (!entries) return;
  for (const entry of entries) {
    if (match(entry)) await removeEntry(path.join(directory, entry.name));
  }
}






async function removeBytecodeCaches(root: string): Promise<void> {
  const pending = [root];
  while (pending.length) {
    const current = pending.pop()!;
    for (const entry of (await listDirectory(current)) ?? []) {
      if (!entry.isDirectory()) continue;
      const target = path.join(current, entry.name);
      if (entry.name === '__pycache__') await removeEntry(target);
      else pending.push(target);
    }
  }
}










export async function prunePythonRuntime(root: string, platform: NodeJS.Platform | string = process.platform): Promise<void> {
  const layout = pythonRuntimeLayout(platform);
  for (const relative of [
    `${layout.stdlib}/ensurepip`,
    `${layout.stdlib}/idlelib`,
    `${layout.stdlib}/lib2to3`,
    `${layout.stdlib}/tkinter`,
    layout.include,
  ]) {
    await removeEntry(path.join(root, relative));
  }
  await removeMatching(path.join(root, layout.sitePackages), (entry) =>
    entry.name === 'pip' || /^pip-.*\.dist-info$/.test(entry.name));
  await removeMatching(path.join(root, layout.scripts), (entry) =>
    PRUNED_TOOL_PREFIX.test(entry.name.replace(/\.exe$/i, '')));
  for (const relative of layout.tclRoots) {
    await removeMatching(path.join(root, relative), (entry) =>
      entry.isDirectory() && PRUNED_TCL_DIRECTORY.test(entry.name));
  }
  await removeMatching(path.join(root, layout.libraries), (entry) =>
    entry.isFile() && (PRUNED_TK_MODULE.test(entry.name) || PRUNED_TCL_LIBRARY.test(entry.name)));
  await removeBytecodeCaches(root);
}








export const PYTHON_PACKAGES = ['imageio-ffmpeg==0.6.0'] as const;

const PACKAGE_TIMEOUT_MS = 900_000;

async function pythonPackagesReady(executable: string): Promise<boolean> {
  try {
    await promisify(execFile)(
      executable,
      ['-I', '-B', '-c', 'import imageio_ffmpeg, subprocess; subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-version"], check=True, capture_output=True)'],
      { timeout: 60_000, env: { PATH: process.env.PATH } },
    );
    return true;
  } catch {
    return false;
  }
}

async function installPythonPackages(executable: string): Promise<void> {
  await promisify(execFile)(
    executable,
    [
      '-I',
      '-m',
      'pip',
      'install',
      '--no-cache-dir',
      '--disable-pip-version-check',
      '--only-binary=:all:',
      ...PYTHON_PACKAGES,
    ],
    {
      timeout: PACKAGE_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
      env: { PATH: process.env.PATH, PIP_DISABLE_PIP_VERSION_CHECK: '1' },
    },
  );
  if (!(await pythonPackagesReady(executable))) {
    throw new Error('Bundled Python runtime cannot run the staged video decoder');
  }
}

async function smokeTest(executable: string): Promise<void> {
  const { stdout } = await promisify(execFile)(
    executable,
    ['-I', '-B', '-c', 'import sys, hashlib, json, pathlib; print(sys.version.split()[0])'],
    { timeout: 30_000, env: { ...process.env, PYTHONHOME: undefined, PYTHONPATH: undefined } },
  );
  if (stdout.trim() !== PYTHON_VERSION) {
    throw new Error(`Bundled Python reported unexpected version: ${stdout.trim()}`);
  }
}








export async function stagePythonRuntime(platform: string, arch: string): Promise<void> {
  const artifact = pythonArchives[`${platform}-${arch}`];
  if (!artifact) throw new Error(`No verified Python runtime artifact for ${platform}/${arch}`);
  const output = path.join(PYTHON_RUNTIME_DIR, `${platform}-${arch}`);
  const executable = path.join(output, ...(platform === 'win32' ? [] : ['bin']), pythonExecutableName(platform));
  const local = process.env.SYNAX_PYTHON_RUNTIME_PATH?.trim();
  const ready = async (): Promise<boolean> => {
    try {
      await smokeTest(executable);
      return true;
    } catch {
      return false;
    }
  };

  if (local) {
    if (!path.isAbsolute(local)) throw new Error('SYNAX_PYTHON_RUNTIME_PATH must be an absolute path');
    await fs.rm(output, { recursive: true, force: true });
    await copyDirectory(local, output);
  } else if (!(await ready())) {
    const archive = await downloadArchive(artifact);
    const staging = `${output}.${process.pid}.tmp`;
    await fs.rm(staging, { recursive: true, force: true });
    try {
      await extractArchive(archive, staging);
      
      const unpacked = path.join(staging, 'python');
      await fs.mkdir(path.dirname(output), { recursive: true });
      await installDirectory(unpacked, output);
    } finally { await fs.rm(staging, { recursive: true, force: true }); }
  }

  await fs.chmod(executable, 0o755);
  if (!(await pythonPackagesReady(executable))) {
    await installPythonPackages(executable);
  }
  
  
  
  await prunePythonRuntime(output, platform);
  await signMacBinaries(output);
  await smokeTest(executable);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  stagePythonRuntime(process.platform, process.arch).then(async () => {
    const binary = path.resolve(PYTHON_RUNTIME_DIR, `${process.platform}-${process.arch}`, ...(process.platform === 'win32' ? [] : ['bin']), pythonExecutableName(process.platform));
    console.log(`Staged Python: ${binary}`);
    if (process.env.GITHUB_ENV) await fs.appendFile(process.env.GITHUB_ENV, `SYNAX_PYTHON_RUNTIME=${binary}\n`);
  }).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
