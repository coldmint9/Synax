import { existsSync, readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const script = readFileSync(new URL("./copy-native-modules.ts", import.meta.url), "utf8");
const require = createRequire(import.meta.url);

const currentPrebuild = `${process.platform}-${process.arch}`;
const foreignPrebuild = process.platform === 'darwin' ? 'linux-x64' : 'darwin-x64';
const foreignRipgrepBins = ['darwin-x64', 'linux-x64', 'win32-x64'].filter(bin => bin !== currentPrebuild);

function cuaPlatformPackage() {
  if (process.platform === 'darwin') return `@trycua/cua-driver-darwin-${process.arch}`;
  if (process.platform === 'win32') return `@trycua/cua-driver-win32-${process.arch}-msvc`;
  return `@trycua/cua-driver-linux-${process.arch}-gnu`;
}

function ubjsNativePackage() {
  if (process.platform === 'darwin') return `@ubjs/node-darwin-${process.arch}`;
  if (process.platform === 'win32') return `@ubjs/node-win32-${process.arch}-msvc`;
  return `@ubjs/node-linux-${process.arch}-gnu`;
}

function sourceMapsIn(directory: string): string[] {
  const found: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.map')) found.push(path);
    }
  };
  if (existsSync(directory)) walk(directory);
  return found;
}

function packagingFixture() {
  const root = mkdtempSync(join(os.tmpdir(), 'synax-native-copy-'));
  const write = (file: string, content = '') => {
    const target = join(root, file);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, content);
  };
  write('electron/resources/mcp/terminal-use/server.mjs', '// bundled server');
  write('electron/resources/mcp/terminal-use/manifest.json', '{}');
  write('electron/resources/mcp/terminal-use/server.test.ts');
  write('electron/resources/mcp/shared/stdio-tools.mjs');
  write('package.json', JSON.stringify({ type: 'module' }));
  write('scripts/copy-native-modules.ts', script);
  cpSync(new URL('./validate-cua-artifact.ts', import.meta.url), join(root, 'scripts/validate-cua-artifact.ts'));
  const native = ubjsNativePackage();
  const cuaPlatform = cuaPlatformPackage();
  for (const name of ['@vscode/ripgrep-universal', 'playwright-core', 'node-pty', 'trash', 'pdfjs-dist', '@napi-rs/canvas', '@trycua/cua-driver', '@ubjs/core', '@ubjs/node', native, cuaPlatform]) {
    write(`node_modules/${name}/package.json`, JSON.stringify({ name,
      version: name === '@trycua/cua-driver' ? '0.30.2' : '0.31.0-3', main: 'index.js' }));
    write(`node_modules/${name}/index.js`, '// fixture');
  }
  
  write('node_modules/@trycua/cua-driver/package.json', JSON.stringify({
    name: '@trycua/cua-driver', version: '0.30.2', main: 'index.js',
    dependencies: { '@ubjs/core': '0.31.0-3', '@ubjs/node': '0.31.0-3' },
    optionalDependencies: { [cuaPlatform]: '0.30.2' },
  }));
  write('node_modules/@ubjs/node/package.json', JSON.stringify({
    name: '@ubjs/node', version: '0.31.0-3', main: 'index.js',
    optionalDependencies: { [native]: '0.31.0-3' },
  }));
  
  for (const bin of [currentPrebuild, ...foreignRipgrepBins])
    write(`node_modules/@vscode/ripgrep-universal/bin/${bin}/${process.platform === 'win32' ? 'rg.exe' : 'rg'}`, 'binary');
  write('node_modules/node-pty/lib/index.js', '// fixture');
  write('node_modules/pdfjs-dist/build/pdf.mjs', '// fixture');
  
  write('node_modules/node-pty/lib/index.js.map', '{}');
  write('node_modules/pdfjs-dist/build/pdf.mjs.map', '{}');
  write(`node_modules/${native}/index.js.map`, '{}');
  write('synax-computer-use-dist/computer-use-helper.cjs');
  write(`node_modules/node-pty/prebuilds/${currentPrebuild}/pty.node`, 'current');
  write(`node_modules/node-pty/prebuilds/${foreignPrebuild}/pty.node`, 'foreign');
  write('services/local-node/modules/agent-runtime/file-generation/bootstrap.py');
  write('services/local-node/modules/agent-runtime/python-execution/guard.py');
  write('services/local-node/modules/agent-runtime/video-input/video-frames.py');
  write('services/local-node/modules/agent-runtime/image-input/heic-to-jpeg.py');
  write('services/local-node/skills/builtin/current/SKILL.md', 'current');
  write('services/local-node/modules/agent-runtime/synax/builtin/AGENTS.md', 'built-in rules');
  for (const name of ['owned-process-runner.cjs', 'process-guardian.cjs']) write(`services/worker/jobs/${name}`);
  write('server-dist/node_modules/obsolete/index.js');
  write('server-dist/skills/builtin/obsolete/SKILL.md');
  
  write('server-dist/flow-roles/builtin/obsolete/ROLE.md');
  write('server-dist/prototypes/tree-embedding-bench/old.js');
  write('server-dist/migrations/old.sql');
  
  write('late-directory-entry.cjs', `
const fs = require('node:fs');
const path = require('node:path');
const target = path.join(__dirname, 'server-dist', 'node_modules');
let injected = false;
function inject(directory) {
  if (String(directory) !== target || !fs.existsSync(target) || fs.readdirSync(target).length) return;
  if (injected && process.env.PACKAGING_RACE_MODE !== 'persistent') return;
  injected = true;
  fs.writeFileSync(path.join(target, '.DS_Store'), 'late directory entry');
  fs.appendFileSync(path.join(__dirname, 'race-observed'), '1');
}
for (const name of ['rmdir', 'rmdirSync']) {
  const original = fs[name];
  fs[name] = function(directory, ...args) { inject(directory); return original.call(fs, directory, ...args); };
}
`);
  return root;
}

function runPackaging(root: string, mode = 'once') {
  return execFileSync(process.execPath, [
    '--require', join(root, 'late-directory-entry.cjs'),
    '--import', pathToFileURL(require.resolve('tsx/esm')).href,
    'scripts/copy-native-modules.ts',
  ], { cwd: root, env: { ...process.env, PACKAGING_RACE_MODE: mode }, encoding: 'utf8', stdio: 'pipe', timeout: 15000 });
}

describe('native module cleanup under concurrent directory writes', () => {
  it('recovers from a late .DS_Store and removes obsolete output before copying', () => {
    const root = packagingFixture();
    try {
      expect(runPackaging(root)).toContain('native modules ready.');
      expect(readFileSync(join(root, 'race-observed'), 'utf8')).toBe('1');
      expect(existsSync(join(root, 'server-dist/node_modules/.DS_Store'))).toBe(false);
      expect(existsSync(join(root, 'server-dist/node_modules/obsolete'))).toBe(false);
      expect(existsSync(join(root, 'server-dist/node_modules/node-pty/package.json'))).toBe(true);
      expect(existsSync(join(root, 'server-dist/node_modules/node-pty/prebuilds', currentPrebuild, 'pty.node'))).toBe(true);
      expect(existsSync(join(root, 'server-dist/node_modules/node-pty/prebuilds', foreignPrebuild))).toBe(false);
      expect(existsSync(join(root, 'server-dist/skills/builtin/obsolete'))).toBe(false);
      expect(existsSync(join(root, 'server-dist/skills/builtin/current/SKILL.md'))).toBe(true);
      expect(readFileSync(join(root, 'server-dist/instructions/AGENTS.md'), 'utf8')).toBe('built-in rules');
      expect(existsSync(join(root, 'server-dist/flow-roles/builtin'))).toBe(false);
      expect(existsSync(join(root, 'server-dist/prototypes/tree-embedding-bench'))).toBe(false);
      expect(existsSync(join(root, 'server-dist/migrations'))).toBe(false);
      expect(existsSync(join(root, 'server-dist/image-input/heic-to-jpeg.py'))).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('fails after bounded retries instead of copying into an unclean directory', () => {
    const root = packagingFixture();
    try {
      expect(() => runPackaging(root, 'persistent')).toThrow(/ENOTEMPTY/);
      expect(readFileSync(join(root, 'race-observed'), 'utf8').length).toBeGreaterThan(1);
      expect(existsSync(join(root, 'server-dist/node_modules/node-pty'))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("native module packaging payload", () => {
  it("keeps hoisted dependencies beside their package and trims platform payloads", () => {
    const root = packagingFixture();
    try {
      expect(runPackaging(root)).toContain('native modules ready.');
      const assets = join(root, 'server-dist/mcp');
      expect(existsSync(join(assets, 'terminal-use/server.mjs'))).toBe(true);
      expect(existsSync(join(assets, 'terminal-use/manifest.json'))).toBe(true);
      expect(existsSync(join(assets, 'shared/stdio-tools.mjs'))).toBe(true);
      expect(existsSync(join(assets, 'terminal-use/server.test.ts'))).toBe(false);
      const serverModules = join(root, 'server-dist/node_modules');
      const helperModules = join(root, 'synax-computer-use-dist/node_modules');
      
      
      expect(existsSync(join(serverModules, '@trycua'))).toBe(false);
      expect(existsSync(join(serverModules, '@ubjs'))).toBe(false);
      for (const name of ['@trycua/cua-driver', cuaPlatformPackage(), '@ubjs/core', '@ubjs/node', ubjsNativePackage()])
        expect(existsSync(join(helperModules, name, 'package.json'))).toBe(true);
      
      expect(readdirSync(join(serverModules, '@vscode/ripgrep-universal/bin'))).toEqual([currentPrebuild]);
      expect(existsSync(join(serverModules, '@vscode/ripgrep-universal/bin', currentPrebuild, process.platform === 'win32' ? 'rg.exe' : 'rg'))).toBe(true);
      
      expect(sourceMapsIn(join(root, 'server-dist'))).toEqual([]);
      expect(sourceMapsIn(join(root, 'synax-computer-use-dist'))).toEqual([]);
      for (const path of [
        'node-pty/package.json',
        'node-pty/lib/index.js',
        'trash/package.json',
        'pdfjs-dist/package.json',
        'pdfjs-dist/build/pdf.mjs',
        '@napi-rs/canvas/package.json',
      ]) expect(existsSync(join(serverModules, path))).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("native module packaging manifest", () => {
  it("does not copy retired parser or native build-only packages", () => {
    expect(script).not.toContain('"tree-sitter"');
    expect(script).not.toContain('startsWith("tree-sitter-")');
    expect(script).not.toContain('"node-gyp-build"');
    expect(script).not.toContain('"node-addon-api"');
  });

  it("keeps the runtime packages that are still externalized by the server bundle", () => {
    expect(script).toContain('"playwright-core"');
    expect(script).toContain('"node-pty"');
  });

  it("resolves hoisted dependencies into the destination being copied", () => {
    
    
    expect(script).toContain('copyRuntimePackage(dependency, src, destParent)');
    expect(script).not.toMatch(/copyRuntimePackage\(dependency\);\n/);
  });

  it("excludes source maps and foreign ripgrep binaries", () => {
    expect(script).toContain('isSourceMap');
    expect(script).toContain('ripgrepPlatformBin');
  });

  it("ships installed platform-native optional dependencies", () => {
    
    expect(script).toContain("optionalDependencies");
    const manifest = JSON.parse(
      readFileSync(
        new URL("../node_modules/@napi-rs/canvas/package.json", import.meta.url),
        "utf8",
      ),
    ) as { optionalDependencies?: Record<string, string> };
    const installed = Object.keys(manifest.optionalDependencies ?? {}).filter(
      (name) =>
        existsSync(
          join(
            fileURLToPath(new URL("../node_modules", import.meta.url)),
            name,
            "package.json",
          ),
        ),
    );
    
    expect(installed.length).toBeGreaterThan(0);
  });
});
