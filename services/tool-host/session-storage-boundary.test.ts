








import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const TOOL_HOST_ROOT = path.resolve(process.cwd(), "services", "tool-host");

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules") continue;
      files.push(...sourceFiles(full));
      continue;
    }
    if (!entry.endsWith(".ts")) continue;
    if (/\.test\.tsx?$|\.integration\.test\.ts$/.test(entry)) continue;
    files.push(full);
  }
  return files;
}


const FORBIDDEN = [
  /from\s+["'][^"']*session-store(?:\.js)?["']/,
  /\bagentRuntimeStore\b/,
  /\bbusinessStore\b/,
  /\bupdateSessionMetadata\b/,
  /\bwriteSession\b/,
];

describe("tool-layer storage boundary", () => {
  it("does not import the gateway's session store", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(TOOL_HOST_ROOT)) {
      const source = readFileSync(file, "utf8");
      if (FORBIDDEN.some((pattern) => pattern.test(source))) {
        offenders.push(path.relative(TOOL_HOST_ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});
