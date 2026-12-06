import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  backupName,
  compactTerminalScopes,
  listTerminalScopes,
  selectOversized,
} from "./terminal-scope-compact.js";

let root: string | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = undefined;
});

const scope = async (sessionsDir: string, shard: string, name: string, bytes: number) => {
  const directory = path.join(sessionsDir, shard, name);
  await fs.mkdir(path.join(directory, "history"), { recursive: true });
  await fs.writeFile(path.join(directory, "history", "history-v2.000000"), "x".repeat(bytes));
  return directory;
};

it("measures only terminal scopes and ranks them by size", async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "synax-terminal-scope-"));
  const sessionsDir = path.join(root, "runtime-sidecar", "jsonl", "sessions");
  await scope(sessionsDir, "b7", "terminals:ws_small", 512);
  await scope(sessionsDir, "31", "terminals:ws_large", 4096);
  await scope(sessionsDir, "01", "ars_other", 8192);

  const scopes = listTerminalScopes(sessionsDir);
  expect(scopes.map((entry) => entry.name)).toEqual(["terminals:ws_large", "terminals:ws_small"]);
  expect(scopes[0].bytes).toBe(4096);
  expect(scopes[0].files).toBe(1);
  expect(selectOversized(scopes, 2048).map((entry) => entry.name)).toEqual(["terminals:ws_large"]);
});

it("reports a missing store as empty", () => {
  expect(listTerminalScopes("/nonexistent/synax/sessions")).toEqual([]);
});

it("refuses to retire anything without an explicit stopped confirmation", async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "synax-terminal-scope-"));
  const sessionsDir = path.join(root, "runtime-sidecar", "jsonl", "sessions");
  const directory = await scope(sessionsDir, "b7", "terminals:ws_large", 4096);
  vi.spyOn(console, "log").mockImplementation(() => {});

  expect(() => compactTerminalScopes({
    root: sessionsDir, limitBytes: 1024, apply: true, confirmedStopped: false, now: Date.now(),
  })).toThrow(/confirmed-stopped/);
  await expect(fs.stat(directory)).resolves.toBeTruthy();
});

it("renames an oversized scope instead of deleting it, keeping restore possible", async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "synax-terminal-scope-"));
  const sessionsDir = path.join(root, "runtime-sidecar", "jsonl", "sessions");
  const directory = await scope(sessionsDir, "b7", "terminals:ws_large", 4096);
  const kept = await scope(sessionsDir, "b7", "terminals:ws_small", 128);
  vi.spyOn(console, "log").mockImplementation(() => {});

  const now = Date.parse("2026-11-04T12:00:00.000Z");
  const result = compactTerminalScopes({
    root: sessionsDir, limitBytes: 1024, apply: true, confirmedStopped: true, now,
  });
  expect(result.retired).toHaveLength(1);
  expect(result.bytes).toBe(4096);
  await expect(fs.stat(directory)).rejects.toBeTruthy();
  await expect(fs.stat(path.join(directory, "history", "history-v2.000000"))).rejects.toBeTruthy();
  
  await expect(fs.stat(path.join(result.retired[0].backup, "history", "history-v2.000000"))).resolves.toBeTruthy();
  expect(result.retired[0].backup).toBe(backupName(
    { name: "terminals:ws_large", directory, bytes: 4096, files: 1 }, now,
  ));
  await expect(fs.stat(kept)).resolves.toBeTruthy();
});
