import {
  mkdtemp,
  mkdir,
  readdir,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runSessionHomeGc, SESSION_CACHE_ROOTS } from "./session-home-gc.js";
import { SANDBOX_DIRECTORY } from "./python-execution/limits.js";
import { PROCESS_SCRATCH_DIRECTORY } from "./process-scratch.js";

const DAY_MS = 86_400_000;






async function scene() {
  const root = await mkdtemp(path.join(os.tmpdir(), "session-home-gc-"));
  const homes = path.join(root, "agent-home");
  const sandboxes = path.join(root, SANDBOX_DIRECTORY);
  await mkdir(homes, { recursive: true });

  const ageOf = async (target: string, days: number): Promise<void> => {
    const when = new Date(Date.now() - days * DAY_MS);
    await utimes(target, when, when);
  };
  const makeDirectory = async (
    rootName: string,
    name: string,
    days: number,
    content = "x",
  ): Promise<string> => {
    const directory = path.join(root, rootName, name);
    await mkdir(directory, { recursive: true });
    
    if (content) await writeFile(path.join(directory, "cache.bin"), content);
    await ageOf(directory, days);
    return directory;
  };

  return {
    root,
    homes,
    sandboxes,
    makeDirectory,
    ageOf,
    async names(rootName: string): Promise<string[]> {
      return (await readdir(path.join(root, rootName)).catch(() => [])).sort();
    },
    async dispose(): Promise<void> {
      await rm(root, { recursive: true, force: true });
    },
  };
}

describe("runSessionHomeGc", () => {
  it("collects empty and expired directories but keeps live and recent ones", async () => {
    const world = await scene();
    try {
      await world.makeDirectory("agent-home", "live-old", 30);
      await world.makeDirectory("agent-home", "recent-orphan", 2);
      await world.makeDirectory("agent-home", "expired-orphan", 30);
      await world.makeDirectory("agent-home", "empty-orphan", 30, "");

      const report = await runSessionHomeGc({
        dataRoot: world.root,
        liveNames: new Set(["live-old"]),
        keepDays: 7,
        maxDeletions: Number.POSITIVE_INFINITY,
      });

      expect(await world.names("agent-home")).toEqual([
        "live-old",
        "recent-orphan",
      ]);
      expect(report.deleted.map((entry) => [entry.name, entry.reason])).toEqual([
        ["empty-orphan", "empty"],
        ["expired-orphan", "expired"],
      ]);
      expect(report.kept).toBe(2);
      expect(report.dryRun).toBe(false);
    } finally {
      await world.dispose();
    }
  });

  it("reports the same plan without touching the filesystem in a dry run", async () => {
    const world = await scene();
    try {
      await world.makeDirectory("agent-home", "expired-orphan", 30);

      const report = await runSessionHomeGc({
        dataRoot: world.root,
        liveNames: new Set(),
        keepDays: 7,
        dryRun: true,
        maxDeletions: Number.POSITIVE_INFINITY,
      });

      expect(report.dryRun).toBe(true);
      expect(report.deleted).toHaveLength(1);
      expect(await world.names("agent-home")).toEqual(["expired-orphan"]);
    } finally {
      await world.dispose();
    }
  });

  it("measures freed bytes only when asked", async () => {
    const world = await scene();
    try {
      await world.makeDirectory("agent-home", "expired-orphan", 30, "0123456789");

      const sized = await runSessionHomeGc({
        dataRoot: world.root,
        liveNames: new Set(),
        keepDays: 7,
        dryRun: true,
        measureBytes: true,
      });

      expect(sized.deleted[0].bytes).toBe(10);
      expect(sized.freedBytes).toBe(10);
      expect(await world.names("agent-home")).toEqual(["expired-orphan"]);
    } finally {
      await world.dispose();
    }
  });

  it("is fully disabled by a null retention", async () => {
    const world = await scene();
    try {
      await world.makeDirectory("agent-home", "expired-orphan", 30);

      const report = await runSessionHomeGc({
        dataRoot: world.root,
        liveNames: new Set(),
        keepDays: null,
      });

      expect(report.deleted).toEqual([]);
      expect(await world.names("agent-home")).toEqual(["expired-orphan"]);
    } finally {
      await world.dispose();
    }
  });

  it("bounds one pass so a backlog cannot stall the runtime", async () => {
    const world = await scene();
    try {
      for (let index = 0; index < 5; index += 1) {
        await world.makeDirectory("agent-home", `orphan-${index}`, 30);
      }

      const report = await runSessionHomeGc({
        dataRoot: world.root,
        liveNames: new Set(),
        keepDays: 7,
        maxDeletions: 2,
      });

      expect(report.deleted).toHaveLength(2);
      expect(await world.names("agent-home")).toEqual([
        "orphan-2",
        "orphan-3",
        "orphan-4",
      ]);
    } finally {
      await world.dispose();
    }
  });

  it("covers the python sandbox root and never follows links or files", async () => {
    const world = await scene();
    try {
      await mkdir(world.sandboxes, { recursive: true });
      await world.makeDirectory(SANDBOX_DIRECTORY, "expired-sandbox", 30);
      await writeFile(path.join(world.homes, "stray-file.txt"), "x");
      await symlink(world.sandboxes, path.join(world.homes, "linked-root"));

      const report = await runSessionHomeGc({
        dataRoot: world.root,
        liveNames: new Set(),
        keepDays: 7,
        maxDeletions: Number.POSITIVE_INFINITY,
      });

      expect(report.deleted.map((entry) => entry.name)).toEqual(["expired-sandbox"]);
      expect(SESSION_CACHE_ROOTS).toEqual(["agent-home", SANDBOX_DIRECTORY, PROCESS_SCRATCH_DIRECTORY]);
      
      expect(await world.names("agent-home")).toEqual(["linked-root", "stray-file.txt"]);
      expect(await world.names(SANDBOX_DIRECTORY)).toEqual([]);
    } finally {
      await world.dispose();
    }
  });

  it("treats a missing root as an ordinary no-op", async () => {
    const world = await scene();
    try {
      await rm(world.homes, { recursive: true, force: true });
      const report = await runSessionHomeGc({
        dataRoot: world.root,
        liveNames: new Set(),
        keepDays: 7,
      });
      expect(report).toEqual({
        dryRun: false,
        scanned: 0,
        kept: 0,
        deleted: [],
        freedBytes: 0,
      });
    } finally {
      await world.dispose();
    }
  });

  it("never collects the HOME the current process is using", async () => {
    const world = await scene();
    const previousHome = process.env.HOME;
    try {
      const current = await world.makeDirectory("agent-home", "current-home", 30);
      process.env.HOME = current;
      const report = await runSessionHomeGc({
        dataRoot: world.root,
        liveNames: new Set(),
        keepDays: 7,
      });
      expect(report.deleted).toEqual([]);
      expect(await world.names("agent-home")).toEqual(["current-home"]);
    } finally {
      process.env.HOME = previousHome;
      await world.dispose();
    }
  });
});
