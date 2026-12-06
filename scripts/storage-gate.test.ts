import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertSamplingRoot,
  exitCodeFor,
  main as idleMain,
  markRuntimeLogs,
  parseFootprintOutput,
  readStorageEngine,
  sampleDataRoot,
  sampleIdleCpu,
} from "./idle-cpu-sample.js";
import {
  classifyV3File,
  measureOpenSurface,
  perfScratchDataRoot,
  perfSessionCopyPath,
  readBlockIndexHeader,
  readRevisionIndexHeader,
  scanV3Sessions,
} from "./session-storage-report.js";
import { parseAppLog, parseIdleEvidence, parsePerfEvidence, parseSidecarLog, runGate } from "./storage-gate.js";

let root: string | undefined;
afterEach(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = undefined;
});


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

interface Fixture {
  dataRoot: string;
  sessionsDir: string;
  session: string;
}

async function fixture(options: {
  checkpoint?: boolean;
  row?: boolean;
  frames?: number;
  rev?: number;
  imported?: boolean;
  jsonlSessions?: number;
  writeMeta?: boolean;
  metaText?: string;
  staged?: boolean;
} = {}): Promise<Fixture> {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "synax-storage-gate-"));
  root = parent;
  
  const dataRoot = path.join(parent, "v3");
  await fs.mkdir(dataRoot);
  const sessionsDir = path.join(dataRoot, "runtime-sidecar", "sessions");
  const session = path.join(sessionsDir, "ab", "ars_v3");
  await fs.mkdir(path.join(session, "log"), { recursive: true });
  const frames = options.frames ?? 2500;
  await fs.writeFile(path.join(session, "log", "000000"), Buffer.alloc(8192, 7));
  await fs.writeFile(path.join(session, "log", "000000.idx"), blockIndex(3, 65536));
  await fs.writeFile(path.join(session, "index.bin"), revisionIndex(frames));
  if (options.writeMeta !== false) {
    if (options.metaText !== undefined) {
      await fs.writeFile(path.join(session, "meta.json"), options.metaText);
    } else {
      const meta: Record<string, unknown> = { id: "ars_v3", rev: options.rev ?? frames, root: "v3" };
      if (options.row !== false) meta.row = { id: "ars_v3", status: "completed" };
      await fs.writeFile(path.join(session, "meta.json"), JSON.stringify(meta));
    }
  }
  if (options.checkpoint !== false) {
    await fs.writeFile(path.join(session, "runtime.ckpt"), Buffer.from("runtime"));
    await fs.writeFile(path.join(session, "history.ckpt"), Buffer.from("history"));
  }
  if (options.imported !== false) {
    await fs.writeFile(path.join(dataRoot, "runtime-sidecar", "imported.json"), "{}");
  }
  if (options.staged === true) {
    
    const staged = path.join(sessionsDir, "ab", ".import-ars_half");
    await fs.mkdir(path.join(staged, "log"), { recursive: true });
    await fs.writeFile(path.join(staged, "log", "000000"), Buffer.alloc(4096, 1));
  }
  const jsonl = options.jsonlSessions ?? 0;
  for (let index = 0; index < jsonl; index += 1) {
    await fs.mkdir(path.join(dataRoot, "runtime-sidecar", "jsonl", "sessions", "ab", `left-${index}`), { recursive: true });
  }
  return { dataRoot, sessionsDir, session };
}

async function evidenceFile(name: string, content: unknown): Promise<string> {
  const file = path.join(root!, name);
  await fs.writeFile(file, typeof content === "string" ? content : `${JSON.stringify(content)}\n`);
  return file;
}





const engineLine = (dataRoot: string, engine: string): string => `${JSON.stringify({
  timestamp: new Date().toISOString(),
  level: "INFO",
  fields: {
    message: "Session engine selected",
    event: "storage.engine",
    engine,
    root: path.join(dataRoot, "runtime-sidecar"),
  },
  target: "synax_runtime_sidecar",
})}\n`;


async function writeEngineLog(
  dataRoot: string,
  engine: string,
  options: { append?: boolean } = {},
): Promise<void> {
  const directory = path.join(dataRoot, "logs");
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, "runtime.2026-11-17.jsonl");
  await fs.writeFile(file, engineLine(dataRoot, engine), { flag: options.append === true ? "a" : "w" });
}

describe("v3 headers", () => {
  it("reads the two headers the report relies on", async () => {
    const { sessionsDir } = await fixture();
    const session = path.join(sessionsDir, "ab", "ars_v3");
    await expect(readBlockIndexHeader(path.join(session, "log", "000000.idx"))).resolves.toEqual({
      blocks: 3,
      coveredBytes: 65536,
      tailStartBytes: 65536,
    });
    await expect(readRevisionIndexHeader(path.join(session, "index.bin"))).resolves.toEqual({ revisions: 2500 });
    await expect(readBlockIndexHeader(path.join(session, "meta.json"))).resolves.toBeNull();
    await expect(readRevisionIndexHeader(path.join(session, "missing.bin"))).resolves.toBeNull();
  });

  it("classifies v3 paths without guessing frames from block indexes", () => {
    expect(classifyV3File(["log", "000000"])).toBe("log/blocks");
    expect(classifyV3File(["log", "000000.idx"])).toBe("log/index");
    expect(classifyV3File(["log", "000000.idx.next"])).toBe("log/index");
    expect(classifyV3File(["log", "blocks.bin"])).toBe("other");
    expect(classifyV3File(["meta.json"])).toBe("meta.json");
    expect(classifyV3File(["index.bin"])).toBe("index.bin");
    expect(classifyV3File(["runtime.ckpt"])).toBe("runtime.ckpt");
    expect(classifyV3File(["history.ckpt"])).toBe("history.ckpt");
    expect(classifyV3File(["blobs.ref"])).toBe("other");
  });

  it("scans a session from names, sizes and headers only", async () => {
    const { sessionsDir } = await fixture();
    const scan = await scanV3Sessions(sessionsDir);
    expect(scan.sessions).toHaveLength(1);
    const session = scan.sessions[0];
    expect(session.id).toBe("ars_v3");
    expect(session.shard).toBe("ab");
    expect(session.logBytes).toBe(8192);
    expect(session.blocks).toBe(3);
    expect(session.logicalBytes).toBe(65536);
    expect(session.frames).toBe(2500);
    expect(session.rev).toBe(2500);
    expect(session.hasRow).toBe(true);
    expect(session.runtimeCheckpoint).toBe(true);
    expect(session.historyCheckpoint).toBe(true);
    expect(session.metaState).toBe("ok");
    expect(scan.warnings).toEqual([]);
  });

  it("measures the v3 open surface without decoding a block", async () => {
    const { session } = await fixture();
    const surface = await measureOpenSurface(session, "ars_v3", 9000);
    expect(surface.sessionId).toBe("ars_v3");
    expect(surface.metaBytes).toBeGreaterThan(0);
    expect(surface.logIndexHeaderBytes).toBe(32);
    expect(surface.indexHeaderBytes).toBe(16);
    expect(surface.missing).toEqual([]);
    expect(surface.error).toBeNull();
    expect(surface.ms).not.toBeNull();
  });

  it("keeps the v3 perf scratch copy in the v3 layout", () => {
    expect(perfScratchDataRoot("/tmp/scratch", "v2")).toBe("/tmp/scratch");
    expect(perfScratchDataRoot("/tmp/scratch", "v3")).toBe(path.join("/tmp/scratch", "v3"));
    expect(perfSessionCopyPath("/tmp/scratch", "v2", "ab", "ars_v3"))
      .toBe(path.join("/tmp/scratch", "runtime-sidecar", "jsonl", "sessions", "ab", "ars_v3"));
    expect(perfSessionCopyPath(path.join("/tmp/scratch", "v3"), "v3", "ab", "ars_v3"))
      .toBe(path.join("/tmp/scratch", "v3", "runtime-sidecar", "sessions", "ab", "ars_v3"));
  });
});

describe("storage gate", () => {
  it("passes a store with sizes, checkpoints and list rows in place", async () => {
    const { dataRoot } = await fixture();
    const report = await runGate({ dataRoot });
    expect(report.exitCode).toBe(0);
    expect(report.failed).toEqual([]);
    expect(report.root.layout).toBe("v3");
    expect(report.items.map((item) => item.id)).toEqual([
      "layout",
      "sessions",
      "session-size",
      "meta-read",
      "checkpoints",
      "list-rows",
      "list-page",
      "jsonl-sessions",
      "perf-evidence",
      "list-start",
      "cold-open",
      "hot-open",
      "history-page",
      "append-stream",
      "fold",
      "idle-cpu",
      "idle-footprint",
      "peak-footprint",
      "import-throughput",
      "list-warm",
      "replay",
      "rebuild-replay",
      "resident-per-session",
      "corrupt-new",
    ]);
    expect(report.items.find((item) => item.id === "session-size")?.status).toBe("info");
    expect(report.items.find((item) => item.id === "list-page")?.status).toBe("info");
    expect(report.items.find((item) => item.id === "meta-read")?.status).toBe("pass");
    expect(report.notMeasured).toContain("fold");
    
    expect(report.items.find((item) => item.id === "fold")?.run).toBeUndefined();
    expect(report.items.find((item) => item.id === "fold")?.note).toContain("fold benchmark");
    expect(report.items.find((item) => item.id === "hot-open")?.run).toBeUndefined();
    expect(report.items.find((item) => item.id === "cold-open")?.run).toBeUndefined();
  });

  it("fails on missing checkpoints and list rows, citing completion §2", async () => {
    const { dataRoot } = await fixture({ checkpoint: false, row: false });
    const report = await runGate({ dataRoot });
    expect(report.exitCode).toBe(1);
    expect(report.failed).toEqual(["checkpoints", "list-rows"]);
    const checkpoints = report.items.find((item) => item.id === "checkpoints");
    const rows = report.items.find((item) => item.id === "list-rows");
    expect(checkpoints?.source).toContain("completion §2");
    expect(rows?.source).toContain("completion §2");
    expect(checkpoints?.threshold).toContain("95");
    expect(rows?.threshold).toContain("99");
  });

  it("does not read a zero denominator as 100%", async () => {
    
    const { dataRoot } = await fixture({ frames: 0, checkpoint: false, row: false });
    const report = await runGate({ dataRoot });
    expect(report.exitCode).toBe(0);
    const checkpoints = report.items.find((item) => item.id === "checkpoints");
    const rows = report.items.find((item) => item.id === "list-rows");
    expect(checkpoints?.status).toBe("not-measured");
    expect(rows?.status).toBe("not-measured");
    expect(checkpoints?.measured.coverage).toBeNull();
    expect(rows?.measured.coverage).toBeNull();
    expect(checkpoints?.note).toContain("completion §2.1");
  });

  it("fails on a meta.json that cannot be parsed and counts a missing one", async () => {
    const corrupt = await fixture({ metaText: "{" });
    const corruptReport = await runGate({ dataRoot: corrupt.dataRoot });
    expect(corruptReport.exitCode).toBe(1);
    expect(corruptReport.failed).toContain("meta-read");
    const item = corruptReport.items.find((entry) => entry.id === "meta-read");
    expect(item?.status).toBe("fail");
    expect(item?.measured.invalid).toBe(1);
    expect(item?.measured.missing).toBe(0);
    await fs.rm(corrupt.dataRoot, { recursive: true, force: true });

    const missing = await fixture({ writeMeta: false });
    const missingReport = await runGate({ dataRoot: missing.dataRoot });
    expect(missingReport.exitCode).toBe(1);
    const missingItem = missingReport.items.find((entry) => entry.id === "meta-read");
    expect(missingItem?.status).toBe("fail");
    expect(missingItem?.measured.missing).toBe(1);
    expect(missingItem?.measured.invalid).toBe(0);
  });

  it("skips the importer's staged directories", async () => {
    const { dataRoot, sessionsDir } = await fixture({ staged: true });
    const scan = await scanV3Sessions(sessionsDir);
    expect(scan.sessions.map((session) => session.id)).toEqual(["ars_v3"]);
    const report = await runGate({ dataRoot });
    expect(report.items.find((item) => item.id === "layout")?.measured.sessions).toBe(1);
  });

  it("keeps session size informational even when a session is far above 4 MiB", async () => {
    const { dataRoot, session } = await fixture();
    await fs.writeFile(path.join(session, "oversized.bin"), Buffer.alloc(5 * 1024 * 1024, 1));
    const report = await runGate({ dataRoot });
    expect(report.exitCode).toBe(0);
    expect(report.items.find((item) => item.id === "session-size")?.status).toBe("info");
  });

  it("fails when jsonl sessions remain after conversion", async () => {
    const { dataRoot } = await fixture({ jsonlSessions: 2 });
    const report = await runGate({ dataRoot });
    expect(report.exitCode).toBe(1);
    expect(report.failed).toEqual(["jsonl-sessions"]);
    expect(report.items.find((item) => item.id === "jsonl-sessions")?.measured.jsonlSessions).toBe(2);
  });

  it("does not judge jsonl residue before imported.json exists", async () => {
    const { dataRoot } = await fixture({ imported: false, jsonlSessions: 2 });
    const report = await runGate({ dataRoot });
    expect(report.exitCode).toBe(0);
    const item = report.items.find((entry) => entry.id === "jsonl-sessions");
    expect(item?.status).toBe("not-measured");
    expect(item?.run).toContain("find");
    
    expect(item?.run).toContain("-mindepth 2 -maxdepth 2");
  });

  it("fails on a data root with no v3 sessions", async () => {
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "synax-storage-gate-empty-"));
    root = dataRoot;
    const report = await runGate({ dataRoot });
    expect(report.exitCode).toBe(1);
    expect(report.root.layout).toBe("missing");
    expect(report.failed).toEqual(["layout"]);
    expect(report.items.find((item) => item.id === "layout")?.source).toContain("completion §2.1");
  });

  it("judges warm list latency from the app log", async () => {
    const { dataRoot } = await fixture();
    const fast = await evidenceFile("api-fast.log", [
      '2026-11-17T10:00:00.000+08:00 INFO Session list served {"event":"sessions.list","durationMs":10}',
      '2026-11-17T10:00:01.000+08:00 INFO Session list served {"event":"sessions.list","durationMs":30}',
    ].join("\n"));
    const passed = await runGate({ dataRoot, appLog: fast });
    expect(passed.items.find((item) => item.id === "list-warm")?.status).toBe("pass");

    const slow = await evidenceFile("api-slow.log", [
      '2026-11-17T10:00:00.000+08:00 INFO Session list served {"event":"sessions.list","durationMs":90}',
      '2026-11-17T10:00:01.000+08:00 INFO Session list served {"event":"sessions.list","durationMs":120}',
    ].join("\n"));
    const failed = await runGate({ dataRoot, appLog: slow, strict: false });
    expect(failed.items.find((item) => item.id === "list-warm")?.status).toBe("fail");
    expect(failed.exitCode).toBe(1);
  });

  it("judges startup and append latency from evidence bound to the root", async () => {
    const { dataRoot } = await fixture();
    const root = { dataRoot, sessionsDir: path.join(dataRoot, "runtime-sidecar", "sessions"), exists: true };
    const perf = await evidenceFile("perf.json", {
      layout: "v3",
      root,
      scan: { elapsedMs: 700 },
      perf: { layout: "v3", supervisorStartMs: 600, openSurface: { ms: 4 }, appendStream: { operations: 10, p95Ms: 12 }, errors: [] },
    });
    const baseline = await evidenceFile("baseline.json", {
      layout: "v2",
      root: { dataRoot: "/tmp/v2-baseline", sessionsDir: "/tmp/v2-baseline/runtime-sidecar/jsonl/sessions", exists: true },
      perf: { layout: "v2", coldOpen: { ms: 50 }, appendStream: { operations: 10, p95Ms: 11 }, errors: [] },
    });
    const report = await runGate({ dataRoot, perfReport: perf, baselineReport: baseline });
    expect(report.items.find((item) => item.id === "perf-evidence")?.status).toBe("pass");
    expect(report.items.find((item) => item.id === "list-start")?.status).toBe("pass");
    expect(report.items.find((item) => item.id === "append-stream")?.status).toBe("pass");
    expect(report.items.find((item) => item.id === "cold-open")?.status).toBe("not-measured");
    expect(report.items.find((item) => item.id === "cold-open")?.note).toContain("openSurfaceMs");
  });

  it("voids a perf report produced from another root", async () => {
    const { dataRoot } = await fixture();
    const perf = await evidenceFile("perf-elsewhere.json", {
      layout: "v3",
      root: { dataRoot: "/tmp/other-root/v3", sessionsDir: "/tmp/other-root/v3/runtime-sidecar/sessions", exists: true },
      scan: { elapsedMs: 700 },
      perf: { layout: "v3", supervisorStartMs: 600, appendStream: { operations: 10, p95Ms: 12 }, errors: [] },
    });
    const report = await runGate({ dataRoot, perfReport: perf });
    const evidence = report.items.find((item) => item.id === "perf-evidence");
    expect(evidence?.status).toBe("not-measured");
    expect(evidence?.summary).toContain("/tmp/other-root/v3");
    expect(report.items.find((item) => item.id === "list-start")?.status).toBe("not-measured");
    expect(report.exitCode).toBe(0);
  });

  it("fails when the perf report carries errors", async () => {
    const { dataRoot } = await fixture();
    const perf = await evidenceFile("perf-errors.json", {
      layout: "v3",
      root: { dataRoot, sessionsDir: path.join(dataRoot, "runtime-sidecar", "sessions"), exists: true },
      scan: { elapsedMs: 700 },
      perf: { layout: "v3", supervisorStartMs: 600, errors: ["scratch cleanup failed"] },
    });
    const report = await runGate({ dataRoot, perfReport: perf });
    expect(report.items.find((item) => item.id === "perf-evidence")?.status).toBe("fail");
    expect(report.exitCode).toBe(1);
    expect(report.failed).toContain("perf-evidence");
  });

  it("judges idle cpu and footprint from a sample bound to the root", async () => {
    const { dataRoot } = await fixture();
    const idle = (overrides: Record<string, unknown> = {}): Promise<string> => evidenceFile("idle.json", {
      schema: 1,
      mode: "data-root",
      dataRoot,
      sessions: 1,
      engine: "V3",
      engineRoot: path.join(dataRoot, "runtime-sidecar"),
      warmupMs: 10_000,
      durationMs: 600_000,
      memorySource: "footprint",
      terminatedEarly: false,
      errors: [],
      summary: { sampleCount: 60, cpuAvg: 0.4, footprintAvgBytes: 200_000_000, footprintLastBytes: 210_000_000, footprintPeakBytes: 250_000_000 },
      ...overrides,
    });

    const passing = await runGate({ dataRoot, idleReport: await idle() });
    expect(passing.items.find((item) => item.id === "idle-cpu")?.status).toBe("pass");
    expect(passing.items.find((item) => item.id === "idle-footprint")?.status).toBe("pass");
    expect(passing.items.find((item) => item.id === "idle-cpu")?.measured).toMatchObject({ engine: "V3" });
    expect(passing.items.find((item) => item.id === "peak-footprint")?.status).toBe("not-measured");
    expect(passing.exitCode).toBe(0);

    const overBudget = await runGate({
      dataRoot,
      idleReport: await idle({
        summary: { sampleCount: 60, cpuAvg: 3, footprintAvgBytes: 500_000_000, footprintLastBytes: 520_000_000, footprintPeakBytes: 600_000_000 },
      }),
    });
    expect(overBudget.items.find((item) => item.id === "idle-cpu")?.status).toBe("fail");
    expect(overBudget.items.find((item) => item.id === "idle-footprint")?.status).toBe("fail");
    expect(overBudget.failed).toEqual(["idle-cpu", "idle-footprint"]);
  });

  it("voids idle evidence that does not belong to this root or window", async () => {
    const { dataRoot } = await fixture();
    const elsewhere = await evidenceFile("idle-elsewhere.json", {
      mode: "data-root",
      dataRoot: "/tmp/other-root/v3",
      sessions: 1,
      engine: "V3",
      engineRoot: "/tmp/other-root/v3/runtime-sidecar",
      durationMs: 600_000,
      summary: { sampleCount: 60, cpuAvg: 0.1, footprintAvgBytes: 1 },
    });
    const voided = await runGate({ dataRoot, idleReport: elsewhere });
    expect(voided.items.find((item) => item.id === "idle-cpu")?.status).toBe("not-measured");
    expect(voided.items.find((item) => item.id === "idle-cpu")?.summary).toContain("/tmp/other-root/v3");
    expect(voided.warnings.some((warning) => warning.includes("--idle-report ignored"))).toBe(true);
    expect(voided.exitCode).toBe(0);

    const pidMode = await evidenceFile("idle-pid.json", {
      mode: "pid",
      dataRoot: null,
      sessions: null,
      engine: null,
      engineRoot: null,
      durationMs: 600_000,
      summary: { sampleCount: 60, cpuAvg: 0.1, footprintAvgBytes: 1 },
    });
    const unbound = await runGate({ dataRoot, idleReport: pidMode });
    expect(unbound.items.find((item) => item.id === "idle-cpu")?.status).toBe("not-measured");
    expect(unbound.items.find((item) => item.id === "idle-cpu")?.summary).toContain("no dataRoot");

    const shortWindow = await evidenceFile("idle-short.json", {
      mode: "data-root",
      dataRoot,
      sessions: 1,
      engine: "V3",
      engineRoot: path.join(dataRoot, "runtime-sidecar"),
      durationMs: 60_000,
      summary: { sampleCount: 6, cpuAvg: 0.1, footprintAvgBytes: 1 },
    });
    const short = await runGate({ dataRoot, idleReport: shortWindow });
    expect(short.items.find((item) => item.id === "idle-cpu")?.status).toBe("not-measured");
    expect(short.items.find((item) => item.id === "idle-cpu")?.summary).toContain("600,000");
  });

  it("fails idle evidence sampled on the jsonl engine", async () => {
    const { dataRoot } = await fixture();
    const jsonlEngine = await evidenceFile("idle-jsonl.json", {
      mode: "data-root",
      dataRoot,
      sessions: 1,
      engine: "Jsonl",
      engineRoot: path.join(dataRoot, "runtime-sidecar", "jsonl"),
      durationMs: 600_000,
      terminatedEarly: false,
      errors: [],
      summary: { sampleCount: 60, cpuAvg: 0, footprintAvgBytes: 5_000_000 },
    });
    const report = await runGate({ dataRoot, idleReport: jsonlEngine });
    expect(report.items.find((item) => item.id === "idle-cpu")?.status).toBe("fail");
    expect(report.items.find((item) => item.id === "idle-footprint")?.status).toBe("fail");
    expect(report.items.find((item) => item.id === "idle-cpu")?.summary).toContain("Jsonl engine, not V3");
    expect(report.items.find((item) => item.id === "idle-cpu")?.measured).toMatchObject({ engine: "Jsonl" });
    expect(report.failed).toEqual(["idle-cpu", "idle-footprint"]);
    expect(report.exitCode).toBe(1);
    expect(report.warnings.some((warning) => warning.includes("--idle-report rejected"))).toBe(true);
  });

  it("voids idle evidence without an engine, or with a changed session count", async () => {
    const { dataRoot } = await fixture();
    const legacy = await evidenceFile("idle-legacy.json", {
      mode: "data-root",
      dataRoot,
      sessions: 1,
      durationMs: 600_000,
      summary: { sampleCount: 60, cpuAvg: 0.1, footprintAvgBytes: 1 },
    });
    const noEngine = await runGate({ dataRoot, idleReport: legacy });
    expect(noEngine.items.find((item) => item.id === "idle-cpu")?.status).toBe("not-measured");
    expect(noEngine.items.find((item) => item.id === "idle-cpu")?.summary).toContain("no engine");

    
    const stale = await evidenceFile("idle-stale.json", {
      mode: "data-root",
      dataRoot,
      sessions: 2,
      engine: "V3",
      engineRoot: path.join(dataRoot, "runtime-sidecar"),
      durationMs: 600_000,
      summary: { sampleCount: 60, cpuAvg: 0.1, footprintAvgBytes: 1 },
    });
    const changed = await runGate({ dataRoot, idleReport: stale });
    expect(changed.items.find((item) => item.id === "idle-cpu")?.status).toBe("not-measured");
    expect(changed.items.find((item) => item.id === "idle-cpu")?.summary).toContain("counted 2 sessions");

    
    const wrongRoot = await evidenceFile("idle-wrong-engine-root.json", {
      mode: "data-root",
      dataRoot,
      sessions: 1,
      engine: "V3",
      engineRoot: "/tmp/other-root/v3/runtime-sidecar",
      durationMs: 600_000,
      summary: { sampleCount: 60, cpuAvg: 0.1, footprintAvgBytes: 1 },
    });
    const otherRoot = await runGate({ dataRoot, idleReport: wrongRoot });
    expect(otherRoot.items.find((item) => item.id === "idle-cpu")?.status).toBe("not-measured");
    expect(otherRoot.items.find((item) => item.id === "idle-cpu")?.summary).toContain("/tmp/other-root/v3/runtime-sidecar");
  });

  it("fails idle evidence whose sampled process disappeared", async () => {
    const { dataRoot } = await fixture();
    const broken = await evidenceFile("idle-broken.json", {
      mode: "data-root",
      dataRoot,
      sessions: 1,
      engine: "V3",
      engineRoot: path.join(dataRoot, "runtime-sidecar"),
      durationMs: 600_000,
      terminatedEarly: true,
      errors: ["ps -o pcpu=,rss= -p 42 failed: no such process"],
      summary: { sampleCount: 3, cpuAvg: 0.1, footprintAvgBytes: 1 },
    });
    const report = await runGate({ dataRoot, idleReport: broken });
    expect(report.items.find((item) => item.id === "idle-cpu")?.status).toBe("fail");
    expect(report.items.find((item) => item.id === "idle-footprint")?.status).toBe("fail");
    expect(report.failed).toEqual(["idle-cpu", "idle-footprint"]);
  });

  it("refuses to lower the documented coverage minimums", async () => {
    const { dataRoot } = await fixture();
    await expect(runGate({ dataRoot, minCheckpointCoverage: 0.5 })).rejects.toThrow(/only raise/);
    await expect(runGate({ dataRoot, minRowCoverage: 0 })).rejects.toThrow(/only raise/);
    const raised = await runGate({ dataRoot, minCheckpointCoverage: 1, minRowCoverage: 1 });
    expect(raised.items.find((item) => item.id === "checkpoints")?.status).toBe("pass");
  });

  it("reports the list-path replay counter as its own row", async () => {
    const { dataRoot } = await fixture();
    const absent = await runGate({ dataRoot });
    const missing = absent.items.find((item) => item.id === "replay");
    expect(missing?.status).toBe("not-measured");
    expect(missing?.note).toContain("storage.list_replays");

    const zero = await evidenceFile("runtime-zero.jsonl", [
      JSON.stringify({ fields: { event: "storage.list_replays", lists: 12, replays: 0 } }),
    ].join("\n"));
    const passed = await runGate({ dataRoot, sidecarLog: zero });
    expect(passed.items.find((item) => item.id === "replay")?.status).toBe("pass");

    const replayed = await evidenceFile("runtime-replay.jsonl", [
      JSON.stringify({ fields: { event: "storage.list_replays", lists: 12, replays: 3 } }),
    ].join("\n"));
    const failed = await runGate({ dataRoot, sidecarLog: replayed });
    expect(failed.items.find((item) => item.id === "replay")?.status).toBe("fail");
    expect(failed.exitCode).toBe(1);
  });

  it("sums the documented replay row across sampling windows", async () => {
    const { dataRoot } = await fixture();
    
    const win = (lists: number, replays: number): string =>
      JSON.stringify({ fields: { message: `storage.list_replays lists=${lists} replays=${replays}` } });
    const resident = JSON.stringify({
      fields: { message: "storage.resident_bytes total=4096 history=0 bodies=0 snapshots=0 list=4096 hot=0 blobs=0" },
    });
    const clean = await evidenceFile("runtime-replay-windows.jsonl", [win(4, 0), resident, win(5, 0)].join("\n"));
    const passed = await runGate({ dataRoot, sidecarLog: clean });
    const passedItem = passed.items.find((entry) => entry.id === "replay");
    expect(passedItem?.status).toBe("pass");
    expect(passedItem?.measured).toEqual({ lists: 9, replays: 0, samples: 2, incompleteRows: 0 });

    const dirty = await evidenceFile("runtime-replay-windows-bad.jsonl", [win(4, 0), win(5, 2)].join("\n"));
    const failed = await runGate({ dataRoot, sidecarLog: dirty });
    const failedItem = failed.items.find((entry) => entry.id === "replay");
    expect(failedItem?.status).toBe("fail");
    expect(failedItem?.measured).toEqual({ lists: 9, replays: 2, samples: 2, incompleteRows: 0 });
    expect(failed.exitCode).toBe(1);
  });

  it("does not read a half-written replay row as replays=0", async () => {
    const { dataRoot } = await fixture();
    
    const rows: Record<string, string> = {
      "lists without replays": JSON.stringify({ fields: { event: "storage.list_replays", lists: 7 } }),
      "misspelled replays": JSON.stringify({ fields: { event: "storage.list_replays", lists: 7, replay: 4 } }),
      "text without replays": JSON.stringify({ fields: { message: "storage.list_replays lists=7" } }),
      "name only": JSON.stringify({ fields: { event: "storage.list_replays" } }),
    };
    for (const [name, line] of Object.entries(rows)) {
      const log = await evidenceFile(`runtime-half-${name.replaceAll(" ", "-")}.jsonl`, line);
      const report = await runGate({ dataRoot, sidecarLog: log });
      const item = report.items.find((entry) => entry.id === "replay");
      expect(item?.status, name).toBe("not-measured");
      expect(item?.measured, name).toEqual({ incompleteRows: 1, samples: 0 });
      expect(item?.note, name).toContain("没有一行同时带 lists 与 replays");
      expect(report.exitCode, name).toBe(0);
    }
  });

  it("sums only the complete replay rows of a mixed log", async () => {
    const { dataRoot } = await fixture();
    const log = await evidenceFile("runtime-replay-mixed.jsonl", [
      JSON.stringify({ fields: { event: "storage.list_replays", lists: 7 } }),
      JSON.stringify({ fields: { event: "storage.list_replays", lists: 3, replays: 0 } }),
      JSON.stringify({ fields: { event: "storage.list_replays", lists: 4, replay: 4 } }),
    ].join("\n"));
    const report = await runGate({ dataRoot, sidecarLog: log });
    const item = report.items.find((entry) => entry.id === "replay");
    expect(item?.status).toBe("pass");
    expect(item?.measured).toEqual({ lists: 3, replays: 0, samples: 1, incompleteRows: 2 });
    expect(item?.note).toContain("2 行");
  });

  it("derives import throughput from the per-pass bytes and ms", async () => {
    const { dataRoot } = await fixture();
    const log = await evidenceFile("runtime-import.jsonl", [
      JSON.stringify({ fields: { event: "storage.import_pass", imported: 2, bytes: 40_000_000, ms: 1000 } }),
      JSON.stringify({ fields: { event: "storage.import_pass", imported: 1, bytes: 10_000_000, ms: 1000 } }),
    ].join("\n"));
    const report = await runGate({ dataRoot, sidecarLog: log });
    const item = report.items.find((entry) => entry.id === "import-throughput");
    expect(item?.status).toBe("pass");
    expect(item?.measured.mbps).toBe(25);
    expect(item?.measured.passes).toBe(2);

    const empty = await runGate({ dataRoot });
    const pending = empty.items.find((entry) => entry.id === "import-throughput");
    expect(pending?.status).toBe("not-measured");
    expect(pending?.run).toContain("storage.import_pass");
  });

  it("points the resident and corrupt rows at the sidecar's daily log name", async () => {
    const { dataRoot } = await fixture();
    const report = await runGate({ dataRoot });
    expect(report.items.find((item) => item.id === "resident-per-session")?.run).toContain("runtime.YYYY-MM-DD.jsonl");
    expect(report.items.find((item) => item.id === "corrupt-new")?.run).toContain("runtime.YYYY-MM-DD.jsonl");
    expect(report.items.find((item) => item.id === "idle-cpu")?.run).toContain("--data-root");
    expect(report.items.find((item) => item.id === "idle-footprint")?.run).toContain("--idle-report");
  });

  it("counts storage.corrupt from the sidecar log", async () => {
    const { dataRoot } = await fixture();
    const clean = await evidenceFile("runtime-clean.jsonl", [
      JSON.stringify({ fields: { message: "storage.resident_bytes total=4096 history=0 bodies=0 snapshots=0 list=4096 hot=0 blobs=0" } }),
    ].join("\n"));
    const cleanReport = await runGate({ dataRoot, sidecarLog: clean });
    expect(cleanReport.items.find((item) => item.id === "corrupt-new")?.status).toBe("pass");

    const corrupt = await evidenceFile("runtime-corrupt.jsonl", [
      JSON.stringify({ fields: { event: "storage.corrupt", message: "Corrupt storage record" } }),
      JSON.stringify({ fields: { message: "storage.resident_bytes total=4096 history=0 bodies=0 snapshots=0 list=4096 hot=0 blobs=0" } }),
    ].join("\n"));
    const corruptReport = await runGate({ dataRoot, sidecarLog: corrupt });
    expect(corruptReport.items.find((item) => item.id === "corrupt-new")?.status).toBe("fail");
    expect(corruptReport.exitCode).toBe(1);
  });

  it("fails on missing measurements only under --strict", async () => {
    const { dataRoot } = await fixture();
    const loose = await runGate({ dataRoot });
    expect(loose.exitCode).toBe(0);
    const strict = await runGate({ dataRoot, strict: true });
    expect(strict.exitCode).toBe(1);
    expect(strict.failed).toContain("list-start");
    expect(strict.failed).toContain("fold");
    expect(strict.failed).toContain("replay");
  });

  it("parses the evidence formats it documents", () => {
    expect(parseAppLog('x INFO Session list served {"durationMs":7}').samples).toEqual([7]);
    const logged = parseSidecarLog([
      JSON.stringify({ fields: { event: "storage.corrupt" } }),
      JSON.stringify({ fields: { message: "storage.resident_bytes total=99 list=3" } }),
      JSON.stringify({ fields: { event: "storage.import_pass", bytes: 5, ms: 2 } }),
      JSON.stringify({ fields: { key: "storage.import_pass", bytes: 7, ms: 3 } }),
      JSON.stringify({ fields: { event: "storage.list_replays", lists: 4, replays: 1 } }),
      
      JSON.stringify({ fields: { message: "storage.list_replays lists=5 replays=2" } }),
      
      JSON.stringify({
        fields: { event: "storage.list_replays", lists: 1, replays: 0, message: "storage.list_replays lists=9 replays=9" },
      }),
      
      JSON.stringify({ fields: { message: "storage.list_replays", lists: 2, replays: 0 } }),
      
      JSON.stringify({ fields: { event: "storage.list_replays", lists: 6 } }),
      JSON.stringify({ fields: { event: "storage.list_replays", lists: 6, replay: 1 } }),
    ].join("\n"));
    expect(logged.corrupt).toBe(1);
    expect(logged.residentTotals).toEqual([99]);
    expect(logged.importPasses).toEqual([{ bytes: 5, ms: 2 }, { bytes: 7, ms: 3 }]);
    expect(logged.listReplays).toEqual({ lists: 12, replays: 3, samples: 4 });
    expect(logged.incompleteReplayRows).toBe(2);
    const perf = parsePerfEvidence({
      layout: "v3",
      root: { dataRoot: "/r", sessionsDir: "/r/runtime-sidecar/sessions" },
      scan: { elapsedMs: 1 },
      perf: { supervisorStartMs: 2, appendStream: { operations: 3, p95Ms: 4 }, errors: [] },
    });
    expect(perf).toMatchObject({
      layout: "v3",
      dataRoot: "/r",
      sessionsDir: "/r/runtime-sidecar/sessions",
      errors: [],
      scanElapsedMs: 1,
      supervisorStartMs: 2,
      appendOperations: 3,
      appendP95Ms: 4,
    });
    const idle = parseIdleEvidence({
      mode: "data-root",
      dataRoot: "/r",
      sessions: 7,
      engine: "V3",
      engineRoot: "/r/runtime-sidecar",
      durationMs: 600_000,
      terminatedEarly: false,
      errors: [],
      summary: { sampleCount: 60, cpuAvg: 0.5, footprintAvgBytes: 100, footprintLastBytes: 110, footprintPeakBytes: 120 },
    });
    expect(idle).toMatchObject({
      dataRoot: "/r",
      sessions: 7,
      engine: "V3",
      engineRoot: "/r/runtime-sidecar",
      durationMs: 600_000,
      samples: 60,
      cpuAvg: 0.5,
      footprintAvgBytes: 100,
      footprintLastBytes: 110,
      footprintPeakBytes: 120,
      terminatedEarly: false,
      errors: [],
    });
  });
});

describe("idle cpu sampler", () => {
  it("summarises the cpu and rss series from an injected reader", async () => {
    const readings = [
      { cpuPercent: 0, rssBytes: 100 },
      { cpuPercent: 4, rssBytes: 300 },
      { cpuPercent: 2, rssBytes: 200 },
    ];
    let next = 0;
    const report = await sampleIdleCpu({
      pid: 42,
      durationMs: 15,
      intervalMs: 2,
      readProcess: async () => readings[next++] ?? readings[readings.length - 1]!,
    });
    expect(report.pid).toBe(42);
    expect(report.samples.length).toBeGreaterThanOrEqual(2);
    expect(report.summary.cpuMin).toBe(0);
    expect(report.summary.cpuPeak).toBe(4);
    expect(report.summary.rssPeakBytes).toBe(300);
    expect(report.memorySource).toBe("ps-rss");
    expect(report.terminatedEarly).toBe(false);
    expect(exitCodeFor(report)).toBe(0);
  });

  it("reports an early exit as an invalid sample", async () => {
    const report = await sampleIdleCpu({
      pid: 43,
      durationMs: 0,
      intervalMs: 1,
      readProcess: async () => {
        throw new Error("ps: no such process");
      },
    });
    expect(report.samples).toHaveLength(0);
    expect(report.terminatedEarly).toBe(true);
    expect(report.errors[0]).toContain("no such process");
    expect(exitCodeFor(report)).toBe(1);
  });

  it("reads the physical footprint line and falls back to RSS", async () => {
    expect(parseFootprintOutput("Auxiliary data:\n    phys_footprint: 2272 KB\n    phys_footprint_peak: 3000 KB")).toBe(2272 * 1024);
    expect(parseFootprintOutput("no footprint here")).toBeNull();
    const report = await sampleIdleCpu({
      pid: 44,
      durationMs: 0,
      intervalMs: 1,
      readProcess: async () => ({ cpuPercent: 1, rssBytes: 4096, footprintBytes: 8192, footprintSource: "footprint" }),
    });
    expect(report.memorySource).toBe("footprint");
    expect(report.footprintCommand).toBe("footprint -p 44");
    expect(report.summary.footprintPeakBytes).toBe(8192);
    expect(report.mode).toBe("pid");
    expect(report.dataRoot).toBeNull();
  });

  it("starts a sidecar on a copy, samples it, and stops it again", async () => {
    const { dataRoot } = await fixture();
    const calls: string[] = [];
    const report = await sampleDataRoot({
      dataRoot,
      durationMs: 15,
      intervalMs: 2,
      warmupMs: 0,
      startSidecar: async (root) => {
        calls.push(`start ${root}`);
        await writeEngineLog(root, "V3");
        return { pid: 4711, stop: async () => { calls.push("stop"); } };
      },
      readProcess: async () => ({ cpuPercent: 0.5, rssBytes: 2048 }),
    });
    expect(calls).toEqual([`start ${path.resolve(dataRoot)}`, "stop"]);
    expect(report.mode).toBe("data-root");
    expect(report.dataRoot).toBe(path.resolve(dataRoot));
    expect(report.sessions).toBe(1);
    expect(report.engine).toBe("V3");
    expect(report.engineRoot).toBe(path.join(path.resolve(dataRoot), "runtime-sidecar"));
    expect(report.pid).toBe(4711);
    expect(report.samples.length).toBeGreaterThan(0);
    expect(exitCodeFor(report)).toBe(0);
  });

  it("stops the sidecar when the sample ends early", async () => {
    const { dataRoot } = await fixture();
    let stopped = 0;
    const report = await sampleDataRoot({
      dataRoot,
      durationMs: 0,
      intervalMs: 1,
      warmupMs: 0,
      startSidecar: async () => {
        await writeEngineLog(dataRoot, "V3");
        return { pid: 4712, stop: async () => { stopped += 1; } };
      },
      readProcess: async () => {
        throw new Error("ps: no such process");
      },
    });
    expect(stopped).toBe(1);
    expect(report.terminatedEarly).toBe(true);
    expect(exitCodeFor(report)).toBe(1);
  });

  it("refuses to sample a sidecar that is not on the v3 engine", async () => {
    const { dataRoot } = await fixture();
    let stopped = 0;
    await expect(sampleDataRoot({
      dataRoot,
      durationMs: 15,
      intervalMs: 2,
      warmupMs: 0,
      startSidecar: async () => {
        await writeEngineLog(dataRoot, "Jsonl");
        return { pid: 4713, stop: async () => { stopped += 1; } };
      },
      readProcess: async () => ({ cpuPercent: 0, rssBytes: 1024 }),
    })).rejects.toThrow(/started the Jsonl engine, not V3/);
    expect(stopped).toBe(1);
  });

  it("stops the sidecar when it never logs an engine", async () => {
    const { dataRoot } = await fixture();
    let stopped = 0;
    await expect(sampleDataRoot({
      dataRoot,
      durationMs: 15,
      intervalMs: 2,
      warmupMs: 0,
      engineTimeoutMs: 60,
      startSidecar: async () => ({ pid: 4714, stop: async () => { stopped += 1; } }),
      readProcess: async () => ({ cpuPercent: 0, rssBytes: 1024 }),
    })).rejects.toThrow(/no storage\.engine event/);
    expect(stopped).toBe(1);
  });

  it("only counts the engine event written after the log mark", async () => {
    const { dataRoot } = await fixture();
    
    await writeEngineLog(dataRoot, "V3");
    const marks = await markRuntimeLogs(dataRoot);
    await writeEngineLog(dataRoot, "Jsonl", { append: true });
    const observed = await readStorageEngine(dataRoot, marks, 100);
    expect(observed.engine).toBe("Jsonl");
    expect(observed.root).toBe(path.join(path.resolve(dataRoot), "runtime-sidecar"));

    
    await expect(readStorageEngine(dataRoot, await markRuntimeLogs(dataRoot), 50))
      .rejects.toThrow(/no storage\.engine event/);
  });

  it("refuses a filled copy whose root is not named v3", async () => {
    const { dataRoot } = await fixture();
    const copy = path.join(path.dirname(dataRoot), "probe-root");
    await fs.cp(dataRoot, copy, { recursive: true });
    await expect(assertSamplingRoot(copy)).rejects.toThrow(/must be named v3/);
  });

  it("refuses an empty root and the live root", async () => {
    const empty = await fs.mkdtemp(path.join(os.tmpdir(), "synax-storage-gate-idle-"));
    root = empty;
    await expect(assertSamplingRoot(empty)).rejects.toThrow(/no runtime-sidecar\/sessions/);

    
    await expect(assertSamplingRoot(path.join(os.homedir(), ".synax", "v3"))).rejects.toThrow(/live data root/);
    await expect(assertSamplingRoot(path.join(os.homedir(), ".synax"))).rejects.toThrow(/live data root/);
  });

  it("rejects conflicting idle arguments before touching a process", async () => {
    await expect(idleMain([])).rejects.toThrow(/--data-root or --pid is required/);
    await expect(idleMain(["--pid", "1", "--data-root", "/tmp/copy"])).rejects.toThrow(/not both/);
    await expect(idleMain(["--pid", "1", "--warmup", "5"])).rejects.toThrow(/--warmup only applies/);
  });
});
