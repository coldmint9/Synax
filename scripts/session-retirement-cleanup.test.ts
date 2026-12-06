import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { listStoredSessions, planRetirements } from "./session-retirement-cleanup.js";

const NOW = Date.parse("2026-11-04T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

let root: string | undefined;
afterEach(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = undefined;
});





const session = async (
  sessionsDir: string,
  shard: string,
  id: string,
  summary: { u: string; h: Record<string, unknown>; del?: boolean },
  payload = "",
): Promise<string> => {
  const directory = path.join(sessionsDir, shard, id);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(
    path.join(directory, "list-summary.json"),
    JSON.stringify({
      schema: 4,
      segment: 1,
      files: { bytes: payload.length, modified_seconds: 0, modified_nanos: 0 },
      row: { s: id, u: summary.u, h: summary.h, del: summary.del ?? false },
    }),
  );
  if (payload) {
    await fs.mkdir(path.join(directory, "history"), { recursive: true });
    await fs.writeFile(path.join(directory, "history", "history-v2.000000"), payload);
  }
  return directory;
};

it("reports a missing store as empty instead of throwing", async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "synax-retirement-cleanup-"));
  expect(listStoredSessions(path.join(root, "runtime-sidecar", "jsonl", "sessions"))).toEqual([]);
  expect(planRetirements([])).toEqual([]);
});

it("reads the rows the runtime keeps and sizes each session directory", async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "synax-retirement-cleanup-"));
  const sessionsDir = path.join(root, "runtime-sidecar", "jsonl", "sessions");
  await session(sessionsDir, "ab", "ars_old", {
    u: daysAgo(40),
    h: { status: "completed", sessionMetadata: { archivedAt: daysAgo(30) } },
  }, "x".repeat(2048));
  await session(sessionsDir, "cd", "ars_live", {
    u: daysAgo(400),
    h: { status: "running", sessionMetadata: {} },
  }, "y".repeat(1024));

  const sessions = listStoredSessions(sessionsDir);
  expect(sessions.map((entry) => entry.id).sort()).toEqual(["ars_live", "ars_old"]);
  const old = sessions.find((entry) => entry.id === "ars_old")!;
  expect(old.bytes).toBeGreaterThanOrEqual(2048);
  expect(old.archivedAt).toBe(daysAgo(30));

  expect(planRetirements(sessions, { now: NOW }).map((row) => [row.session.id, row.decision.reason]))
    .toEqual([["ars_old", "archived"]]);
});

it("ignores directories without a readable session row", async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "synax-retirement-cleanup-"));
  const sessionsDir = path.join(root, "runtime-sidecar", "jsonl", "sessions");
  await fs.mkdir(path.join(sessionsDir, "ef", "ars_partial"), { recursive: true });
  await fs.writeFile(path.join(sessionsDir, "ef", "ars_partial", "list-summary.json"), "{ not json");
  await fs.writeFile(path.join(sessionsDir, "top-level.txt"), "");
  expect(listStoredSessions(sessionsDir)).toEqual([]);
});

it("treats a row the user deleted as reclaimable whatever its status", async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "synax-retirement-cleanup-"));
  const sessionsDir = path.join(root, "runtime-sidecar", "jsonl", "sessions");
  await session(sessionsDir, "gh", "ars_deleted", {
    u: daysAgo(0),
    h: { status: "completed", sessionMetadata: { deletedAt: daysAgo(0) } },
    del: true,
  });
  expect(planRetirements(listStoredSessions(sessionsDir), { now: NOW }).map((row) => row.decision.reason))
    .toEqual(["deleted"]);
});
