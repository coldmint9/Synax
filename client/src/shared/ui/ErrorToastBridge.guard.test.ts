import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";








const ALLOWED_TOAST_SOURCES: string[] = [];

const OPT_IN_ATTRIBUTE = 'data-error-toast="toast"';
const OPT_IN_SELECTOR = `[${OPT_IN_ATTRIBUTE}]`;
const TSX_FILE = /\.tsx$/;
const TEST_FILE = /(?:\.test\.tsx$|\/__tests__\/)/;


const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

it("only allowlisted sources opt into the global toast", () => {
  const offenders: string[] = [];

  for (const file of listTsxFiles(srcRoot)) {
    if (TEST_FILE.test(file)) continue;
    const relativePath = file.slice(srcRoot.length + 1);
    
    if (relativePath === "shared/ui/ErrorToastBridge.tsx") continue;
    if (ALLOWED_TOAST_SOURCES.includes(relativePath)) continue;
    const source = readFileSync(file, "utf8");
    if (source.includes(OPT_IN_ATTRIBUTE)) offenders.push(relativePath);
  }

  expect(offenders).toEqual([]);
});

it("keeps the bridge promotion selector opt-in only", () => {
  const source = readFileSync(resolve(srcRoot, "shared/ui/ErrorToastBridge.tsx"), "utf8");

  
  expect(source).toContain(`const TOAST_SELECTOR = '${OPT_IN_SELECTOR}';`);
  expect(source).not.toMatch(/const TOAST_SELECTOR = [^;]*role=/);
  expect(source).not.toMatch(/const TOAST_SELECTOR = [^;]*class\*=/);
});

function listTsxFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    const full = resolve(directory, entry);
    if (statSync(full).isDirectory()) files.push(...listTsxFiles(full));
    else if (TSX_FILE.test(full)) files.push(full);
  }
  return files;
}
