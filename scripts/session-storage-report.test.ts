import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertOutOutsideStore,
  classifyStoreFile,
  formatSummary,
  measureOpenSurface,
  perfSessionCopyPath,
  perfScratchDataRoot,
  scanFrameFile,
  scanStore,
  scanV3Sessions,
} from "./session-storage-report.js";


const frame = (record: unknown): Buffer => {
  const payload = Buffer.from(JSON.stringify(record), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  return Buffer.concat([header, payload]);
};
const frames = (...records: unknown[]): Buffer =>
  Buffer.concat(records.map(record => frame(record)));

let root: string | undefined;
afterEach(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = undefined;
});

interface Fixture {
  dataRoot: string;
  sessionsDir: string;
  bytes: Record<string, number>;
}

async function fixture(): Promise<Fixture> {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "synax-storage-report-"));
  root = dataRoot;
  const sessionsDir = path.join(dataRoot, "runtime-sidecar", "jsonl", "sessions");
  const write = async (relative: string, content: Buffer | string): Promise<number> => {
    const target = path.join(sessionsDir, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
    return fs.stat(target).then(info => info.size);
  };
  const alpha = "ab/ars_alpha";
  const beta = "cd/ars_beta";
  const delta = "x".repeat(4096);
  const bytes: Record<string, number> = {
    alphaLog: await write(
      `${alpha}/events-v2/000000/log.000000`,
      frames(
        { t: "delta_v2", c: 1, changes: [{ k: 1 }] },
        { t: "event", s: 1, r: "run-1", k: "step_started", p: { schema: 1 } },
        { t: "event", s: 2, r: "run-1", k: "message_delta", p: { schema: 1, chunk: { type: "message_delta", delta } } },
        { t: "commit_v2", c: 1, n: 4 },
        { t: "receipt_v2", sc: "step", id: "req-1", f: "fingerprint", at: 1, r: {} },
        { t: "event", s: 3, r: "run-1", k: "message_delta", p: { schema: 1 } },
        { t: "commit_v2", c: 2, n: 7 },
      ),
    ),
    alphaExtras: await write(`${alpha}/events-v2/000000/blocks.bin`, Buffer.alloc(48, 9)),
    alphaHistory: await write(
      `${alpha}/history/history-v2.000000`,
      frames(
        { t: "history_object", objectId: `sha256:${"a".repeat(64)}`, kind: "runtime.message", value: { id: "m1", sessionId: "ars_alpha" }, refs: [] },
        { t: "history_object", objectId: `sha256:${"b".repeat(64)}`, kind: "runtime.step", value: { id: "s1", sessionId: "ars_alpha" }, refs: [] },
        { t: "history_head", sessionId: "ars_alpha", objectId: null, revision: 1, updatedAt: "2026-10-31T00:00:00Z" },
      ),
    ),
    alphaIndex: await write(`${alpha}/history/history-index.bin`, Buffer.alloc(64, 7)),
    alphaBlob: await write(`${alpha}/history/blobs/aa/00000000.chunk`, Buffer.alloc(32, 3)),
    alphaCheckpoint: await write(`${alpha}/runtime-checkpoint.bin`, Buffer.alloc(128, 1)),
    alphaSnapshot: await write(`${alpha}/snapshots/000000000001.snap`, Buffer.alloc(16, 2)),
    alphaSummary: await write(`${alpha}/list-summary.json`, '{"schema":3}'),
    betaLog: await write(
      `${beta}/events-v2/000000/log.000000`,
      frames(
        { t: "event", s: 1, r: "run-9", k: "run_started", p: { schema: 1 } },
        { t: "commit_v2", c: 1, n: 2 },
      ),
    ),
  };
  return { dataRoot, sessionsDir, bytes };
}

async function treeSnapshot(directory: string): Promise<Array<[string, number, number]>> {
  const entries: Array<[string, number, number]> = [];
  const pending = [directory];
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) break;
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(full);
        continue;
      }
      const info = await fs.stat(full);
      entries.push([path.relative(directory, full), info.size, info.mtimeMs]);
    }
  }
  return entries.sort((left, right) => left[0].localeCompare(right[0]));
}

async function treeBytes(directory: string): Promise<number> {
  return (await treeSnapshot(directory)).reduce((sum, entry) => sum + entry[1], 0);
}

describe("session storage report", () => {
  it("accounts every byte into exactly one family", async () => {
    const { dataRoot, sessionsDir, bytes } = await fixture();
    const report = await scanStore({ dataRoot });
    expect(report.root.exists).toBe(true);
    expect(report.totals.sessions).toBe(2);
    expect(report.totals.bytes).toBe(await treeBytes(sessionsDir));
    expect(report.families.reduce((sum, family) => sum + family.bytes, 0)).toBe(report.totals.bytes);
    const family = (id: string): number =>
      report.families.find(entry => entry.family === id)?.bytes ?? -1;
    expect(family("events-v2/log")).toBe(bytes.alphaLog + bytes.betaLog);
    expect(family("events-v2/other")).toBe(bytes.alphaExtras);
    expect(family("history/history-v2.000000")).toBe(bytes.alphaHistory);
    expect(family("history/history-index.bin")).toBe(bytes.alphaIndex);
    expect(family("history/blobs")).toBe(bytes.alphaBlob);
    expect(family("runtime-checkpoint.bin")).toBe(bytes.alphaCheckpoint);
    expect(family("snapshots/*.snap")).toBe(bytes.alphaSnapshot);
    expect(family("list-summary.json")).toBe(bytes.alphaSummary);
    expect(family("other")).toBe(0);
    expect(report.families.find(entry => entry.family === "events-v2/log")?.files).toBe(2);
    expect(report.totals.files).toBe(9);
  });

  it("counts frames by tag, event kind and history object kind", async () => {
    const { dataRoot } = await fixture();
    const report = await scanStore({ dataRoot });
    expect(report.frames.byTag).toEqual({
      event: 4,
      commit_v2: 3,
      history_object: 2,
      delta_v2: 1,
      receipt_v2: 1,
      history_head: 1,
    });
    expect(report.frames.total).toBe(12);
    expect(report.frames.events.total).toBe(4);
    expect(report.frames.events.byKind).toEqual({ message_delta: 2, run_started: 1, step_started: 1 });
    expect(report.frames.historyObjects.total).toBe(2);
    expect(report.frames.historyObjects.byKind).toEqual({ "runtime.message": 1, "runtime.step": 1 });
    expect(report.frames.tornFiles).toBe(0);
    expect(report.frames.unparsedFrames).toBe(0);
    const framesOf = (id: string): number =>
      report.families.find(entry => entry.family === id)?.frames ?? -1;
    expect(framesOf("events-v2/log")).toBe(9);
    expect(framesOf("history/history-v2.000000")).toBe(3);
    expect(report.families.reduce((sum, family) => sum + family.frames, 0)).toBe(report.frames.total);
    expect(report.frames.scannedFiles).toBe(3);
  });

  it("ranks sessions by bytes and reports their share", async () => {
    const { dataRoot } = await fixture();
    const report = await scanStore({ dataRoot });
    expect(report.sessions.count).toBe(2);
    expect(report.sessions.top[0]?.id).toBe("ars_alpha");
    expect(report.sessions.top[1]?.id).toBe("ars_beta");
    expect(report.sessions.topShare).toBeCloseTo(1, 6);
    expect(report.sessions.top[0]?.share).toBeGreaterThan(report.sessions.top[1]?.share ?? 0);
    const limited = await scanStore({ dataRoot, top: 1 });
    expect(limited.sessions.top).toHaveLength(1);
    expect(limited.sessions.topShare).toBeLessThan(1);
  });

  it("stops at an uncommitted tail without losing the committed frames", async () => {
    const { dataRoot, sessionsDir, bytes } = await fixture();
    const events = path.join(sessionsDir, "ab/ars_alpha/events-v2/000000/log.000000");
    await fs.appendFile(events, Buffer.from([9, 0, 0, 0, 123]));
    const scan = await scanFrameFile(events);
    expect(scan.frames).toBe(7);
    expect(scan.torn).toBe(true);
    expect(scan.end).toBe(bytes.alphaLog);
    const report = await scanStore({ dataRoot });
    expect(report.frames.byTag.event).toBe(4);
    expect(report.frames.tornFiles).toBe(1);
    expect(report.frames.tornBytes).toBe(5);
    
    expect(report.totals.bytes).toBe(await treeBytes(sessionsDir));
  });

  it("reports an empty sessions directory without throwing", async () => {
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "synax-storage-report-empty-"));
    root = dataRoot;
    const sessionsDir = path.join(dataRoot, "runtime-sidecar", "jsonl", "sessions");
    await fs.mkdir(sessionsDir, { recursive: true });
    const report = await scanStore({ dataRoot });
    expect(report.root.exists).toBe(true);
    expect(report.totals).toEqual({ sessions: 0, files: 0, bytes: 0, allocatedBytes: 0, frames: 0 });
    expect(report.families).toHaveLength(9);
    expect(report.families.every(family => family.bytes === 0 && family.frames === 0)).toBe(true);
    expect(report.frames).toMatchObject({ total: 0, byTag: {}, scannedFiles: 0 });
    expect(report.sessions).toEqual({ count: 0, top: [], topShare: 0 });
    expect(report.warnings).toEqual([]);
  });

  it("reports a missing sessions directory as a structured empty result", async () => {
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "synax-storage-report-missing-"));
    root = dataRoot;
    const report = await scanStore({ dataRoot });
    expect(report.root.exists).toBe(false);
    expect(report.totals.bytes).toBe(0);
    expect(report.sessions.count).toBe(0);
    expect(report.warnings[0]).toContain("sessions directory not found");
    expect(formatSummary(report)).toContain("(missing)");
  });

  it("never writes to the counted tree", async () => {
    const { dataRoot, sessionsDir } = await fixture();
    const before = await treeSnapshot(sessionsDir);
    const first = await scanStore({ dataRoot });
    await scanStore({ dataRoot, top: 5 });
    const after = await treeSnapshot(sessionsDir);
    expect(after).toEqual(before);
    expect(first.root.sessionsDir).toBe(sessionsDir);
  });

  it("classifies one file family per path", () => {
    expect(classifyStoreFile(["events-v2", "000000", "log.000000"])).toEqual({ family: "events-v2/log", seglog: true });
    expect(classifyStoreFile(["events-v2", "000001", "log.000000"])).toEqual({ family: "events-v2/log", seglog: true });
    expect(classifyStoreFile(["events-v2", "000001", "blocks.bin"])).toEqual({ family: "events-v2/other", seglog: false });
    expect(classifyStoreFile(["history", "history-v2.000000"])).toEqual({ family: "history/history-v2.000000", seglog: true });
    expect(classifyStoreFile(["history", "history.000000"])).toEqual({ family: "other", seglog: true });
    expect(classifyStoreFile(["history", "history-index.bin"])).toEqual({ family: "history/history-index.bin", seglog: false });
    expect(classifyStoreFile(["history", "blobs", "ab", "00000000.chunk"])).toEqual({ family: "history/blobs", seglog: false });
    expect(classifyStoreFile(["runtime-checkpoint.bin"])).toEqual({ family: "runtime-checkpoint.bin", seglog: false });
    expect(classifyStoreFile(["snapshots", "000000000001.snap"])).toEqual({ family: "snapshots/*.snap", seglog: false });
    expect(classifyStoreFile(["list-summary.json"])).toEqual({ family: "list-summary.json", seglog: false });
    expect(classifyStoreFile([".DS_Store"])).toEqual({ family: "other", seglog: false });
  });

  it("refuses to write its report inside the store", async () => {
    const { dataRoot, sessionsDir } = await fixture();
    expect(() => assertOutOutsideStore(path.join(sessionsDir, "report.json"), sessionsDir)).toThrow(/counted store/);
    expect(assertOutOutsideStore(path.join(dataRoot, "report.json"), sessionsDir)).toBe(path.join(dataRoot, "report.json"));
  });
});

describe("v3 store report", () => {
  const blockIndex = (blocks: number, covered: number): Buffer => {
    const header = Buffer.alloc(32);
    header.write("ZIDX", 0, "latin1");
    header.writeUInt16LE(1, 4);
    header.writeUInt32LE(blocks, 8);
    header.writeBigUInt64LE(BigInt(covered), 16);
    header.writeBigUInt64LE(BigInt(covered), 24);
    return header;
  };
  const revisionIndex = (revisions: number): Buffer => {
    const header = Buffer.alloc(16);
    header.write("VIDX", 0, "latin1");
    header.writeUInt16LE(1, 4);
    header.writeUInt32LE(revisions, 8);
    return header;
  };

  async function v3Fixture(): Promise<{ dataRoot: string; session: string }> {
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "synax-storage-report-v3-"));
    root = dataRoot;
    const session = path.join(dataRoot, "runtime-sidecar", "sessions", "ab", "ars_v3");
    await fs.mkdir(path.join(session, "log"), { recursive: true });
    await fs.writeFile(path.join(session, "log", "000000"), Buffer.alloc(4096, 7));
    await fs.writeFile(path.join(session, "log", "000000.idx"), blockIndex(2, 65536));
    await fs.writeFile(path.join(session, "index.bin"), revisionIndex(2500));
    await fs.writeFile(path.join(session, "runtime.ckpt"), Buffer.from("runtime"));
    await fs.writeFile(path.join(session, "history.ckpt"), Buffer.from("history"));
    await fs.writeFile(path.join(session, "meta.json"), JSON.stringify({ id: "ars_v3", rev: 2500, row: { id: "ars_v3" } }));
    return { dataRoot, session };
  }

  it("detects the v3 layout and reports it from headers", async () => {
    const { dataRoot, session } = await v3Fixture();
    const report = await scanStore({ dataRoot });
    expect(report.layout).toBe("v3");
    expect(report.root.sessionsDir).toBe(path.join(dataRoot, "runtime-sidecar", "sessions"));
    expect(report.totals.sessions).toBe(1);
    expect(report.totals.frames).toBe(2500);
    expect(report.families.map((family) => family.family)).toEqual([
      "log/blocks",
      "log/index",
      "index.bin",
      "runtime.ckpt",
      "history.ckpt",
      "meta.json",
      "other",
    ]);
    expect(report.v3).toMatchObject({
      sessions: 1,
      framesKnown: 1,
      checkpoints: { runtime: 1, history: 1, both: 1, missing: 0 },
      rows: { present: 1, missing: 0 },
    });
    expect(formatSummary(report)).toContain("v3 (sessions/<shard>/<id>");
    const surface = await measureOpenSurface(session, "ars_v3", report.sessions.top[0]?.bytes ?? 0);
    expect(surface.logIndexHeaderBytes).toBe(32);
    expect(surface.indexHeaderBytes).toBe(16);
    expect(surface.ms).not.toBeNull();
  });

  it("separates a missing meta.json from an unparseable one", async () => {
    const { dataRoot, session } = await v3Fixture();
    const sessionsDir = path.join(dataRoot, "runtime-sidecar", "sessions");
    expect((await scanV3Sessions(sessionsDir)).sessions[0]?.metaState).toBe("ok");

    await fs.writeFile(path.join(session, "meta.json"), "{");
    const invalid = await scanV3Sessions(sessionsDir);
    expect(invalid.sessions[0]?.metaState).toBe("invalid");
    expect(invalid.sessions[0]?.rev).toBeNull();

    await fs.rm(path.join(session, "meta.json"));
    const missing = await scanV3Sessions(sessionsDir);
    expect(missing.sessions[0]?.metaState).toBe("missing");
    expect(missing.sessions[0]?.hasRow).toBe(false);
  });

  it("copies a v3 session into a v3-shaped scratch root", () => {
    const scratch = path.join(os.tmpdir(), "scratch");
    expect(perfScratchDataRoot(scratch, "v3")).toBe(path.join(scratch, "v3"));
    expect(perfSessionCopyPath(path.join(scratch, "v3"), "v3", "ab", "ars_v3"))
      .toBe(path.join(scratch, "v3", "runtime-sidecar", "sessions", "ab", "ars_v3"));
  });

  it("never writes to a v3 store while scanning it", async () => {
    const { dataRoot, session } = await v3Fixture();
    const before = await treeSnapshot(session);
    await scanStore({ dataRoot });
    await scanStore({ dataRoot, top: 1 });
    expect(await treeSnapshot(session)).toEqual(before);
  });
});

