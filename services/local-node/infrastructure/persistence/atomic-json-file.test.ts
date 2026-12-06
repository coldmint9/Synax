import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  backupPathOf,
  writeJsonFileAtomic,
  writeJsonFilesAtomic,
} from "./atomic-json-file.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "synax-atomic-json-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
const leftovers = () => fs.readdirSync(dir).filter((name) => name.endsWith(".tmp"));

it("fsyncs before renaming and keeps the previous valid file as .bak", () => {
  const file = path.join(dir, "nested", "state.json");
  const fsync = vi.spyOn(fs, "fsyncSync");
  writeJsonFileAtomic(file, { v: 1 });
  expect(fs.existsSync(backupPathOf(file))).toBe(false);
  writeJsonFileAtomic(file, { v: 2 });
  expect(read(file)).toEqual({ v: 2 });
  expect(read(backupPathOf(file))).toEqual({ v: 1 });
  expect(fsync).toHaveBeenCalled();
  expect(fs.readdirSync(path.dirname(file)).some((name) => name.endsWith(".tmp"))).toBe(false);
});

it("never replaces a good backup with a corrupt primary file", () => {
  const file = path.join(dir, "state.json");
  writeJsonFileAtomic(file, { v: 1 });
  writeJsonFileAtomic(file, { v: 2 });
  expect(read(backupPathOf(file))).toEqual({ v: 1 });
  fs.writeFileSync(file, "{broken");
  writeJsonFileAtomic(file, { v: 3 });
  expect(read(file)).toEqual({ v: 3 });
  
  expect(read(backupPathOf(file))).toEqual({ v: 1 });
});

it("skips the backup when asked to", () => {
  const file = path.join(dir, "state.json");
  writeJsonFileAtomic(file, { v: 1 });
  writeJsonFileAtomic(file, { v: 2 }, { preserveBackup: false });
  expect(fs.existsSync(backupPathOf(file))).toBe(false);
});

it("uses a unique temporary file per write", () => {
  const file = path.join(dir, "state.json");
  const opened: string[] = [];
  const open = fs.openSync;
  vi.spyOn(fs, "openSync").mockImplementation(((target: fs.PathLike, ...rest: unknown[]) => {
    if (String(target).endsWith(".tmp")) opened.push(String(target));
    return (open as (...args: unknown[]) => number)(target, ...rest);
  }) as typeof fs.openSync);
  writeJsonFileAtomic(file, { v: 1 });
  writeJsonFileAtomic(file, { v: 2 });
  expect(opened).toHaveLength(2);
  expect(new Set(opened).size).toBe(2);
});

it("leaves every target untouched when a multi-file write fails before renaming", () => {
  const a = path.join(dir, "a.json");
  const b = path.join(dir, "b.json");
  writeJsonFileAtomic(a, { v: "a1" });
  writeJsonFileAtomic(b, { v: "b1" });
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  expect(() =>
    writeJsonFilesAtomic([
      { filePath: a, data: { v: "a2" } },
      { filePath: b, data: circular },
    ]),
  ).toThrow();
  expect(read(a)).toEqual({ v: "a1" });
  expect(read(b)).toEqual({ v: "b1" });
  expect(leftovers()).toEqual([]);
});
