import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';










const packageRoot = path.resolve(import.meta.dirname, '..');
const srcRoot = path.join(packageRoot, 'src');
const benchRoot = path.join(packageRoot, '__bench__');
const testsRoot = path.join(packageRoot, '__tests__');


const ALLOWED_BARE = new Set(['vitest']);


const FORBIDDEN_FROM_SRC = ['__bench__', '__tests__'];

const SPECIFIER_PATTERNS = [
  /\bfrom\s*['"]([^'"]+)['"]/g,
  
  /\bimport\s+['"]([^'"]+)['"]/g,
  
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

export function specifiersOf(source: string): string[] {
  const found = new Set<string>();
  for (const pattern of SPECIFIER_PATTERNS) {
    for (const match of source.matchAll(pattern)) found.add(match[1]);
  }
  return [...found];
}

export function violation(
  fromFile: string,
  specifier: string,
  root = packageRoot,
): string | null {
  if (specifier.startsWith('node:')) return null;
  if (specifier.startsWith('.')) {
    const resolved = path.resolve(path.dirname(fromFile), specifier);
    const inside = resolved === root || resolved.startsWith(`${root}${path.sep}`);
    if (!inside) {
      return `${path.relative(packageRoot, fromFile)} escapes the package: ${specifier}`;
    }
    const relativeFile = path.relative(packageRoot, fromFile);
    const relativeResolved = path.relative(root, resolved);
    if (
      relativeFile.startsWith(`src${path.sep}`) &&
      FORBIDDEN_FROM_SRC.some((dir) => relativeResolved.startsWith(`${dir}${path.sep}`))
    ) {
      return `${relativeFile} imports test-only code: ${specifier}`;
    }
    return null;
  }
  return `${path.relative(packageRoot, fromFile)} imports outside the package: ${specifier}`;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [full] : [];
  });
}

describe('package boundaries', () => {
  it('imports nothing from the kernel or from third-party modules', () => {
    for (const [root, allowBare] of [
      [srcRoot, false],
      [benchRoot, false],
      [testsRoot, true],
    ] as const) {
      const files = sourceFiles(root);
      expect(files.length, root).toBeGreaterThan(0);
      const violations = files.flatMap((file) =>
        specifiersOf(readFileSync(file, 'utf8'))
          .filter((specifier) => !(allowBare && ALLOWED_BARE.has(specifier)))
          .map((specifier) => violation(file, specifier))
          .filter((found): found is string => found !== null),
      );
      expect(violations, violations.join('\n')).toEqual([]);
    }
  });

  it('detects a relative import that escapes src/', () => {
    const from = path.join(srcRoot, 'ranking.ts');
    expect(
      violation(from, '../../services/local-node/modules/context/context-service.js'),
    ).not.toBeNull();
    expect(violation(from, './contracts.js')).toBeNull();
    expect(violation(from, '../__bench__/memory-fixtures.js')).not.toBeNull();
  });

  it('detects kernel aliases and bare packages', () => {
    const from = path.join(srcRoot, 'ranking.ts');
    expect(violation(from, '@/modules/context/context-service.js')).not.toBeNull();
    expect(violation(from, 'zod/v4')).not.toBeNull();
  });

  it('declares no runtime dependencies', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(packageRoot, 'package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> };
    expect(Object.keys(manifest.dependencies ?? {})).toEqual([]);
  });

  it('extracts specifiers from import, export and dynamic import forms', () => {
    const source = [
      "import { a } from './a.js';",
      "import './side-effect.js';",
      "export type { B } from '../contracts.js';",
      "const c = await import('node:fs');",
      "import path from 'node:path';",
    ].join('\n');
    expect(specifiersOf(source).sort()).toEqual(
      ['../contracts.js', './a.js', './side-effect.js', 'node:fs', 'node:path'].sort(),
    );
  });
});
