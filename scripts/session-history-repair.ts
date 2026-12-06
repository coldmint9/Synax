















import { open, readdir, stat } from "node:fs/promises";
import path from "node:path";


const FRAME_HEADER_BYTES = 4;

const MAX_FRAME_BYTES = 4 * 1024 * 1024;

const HISTORY_OBJECT_BUDGET = 4 * 1024 * 1024;

const HISTORY_BATCH_BUDGET = 8 * 1024 * 1024;

interface EntityRow {
  objectId: string;
  kind: string;
  id?: string;
  bytes: number;
}

export interface SessionHistoryAudit {
  sessionDirectory: string;
  logFiles: Array<{ file: string; bytes: number; frames: number }>;
  totalFrames: number;
  totalBytes: number;
  objectFrames: number;
  uniqueObjects: number;
  duplicateFrames: number;
  duplicateBytes: number;
  inlineMediaObjects: number;
  inlineMediaBytes: number;
  overBudget: EntityRow[];
  largest: EntityRow[];
  byKind: Array<{ kind: string; frames: number; bytes: number; maxBytes: number }>;
  verdict: "ok" | "duplicate-only" | "oversize";
  advice: string;
}

function idOf(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const id = (value as { id?: unknown }).id;
  return typeof id === "string" ? id : undefined;
}


function inlineMediaBytes(value: unknown): number {
  const text = JSON.stringify(value ?? null);
  let bytes = 0;
  for (const match of text.matchAll(/data:[\w.+-]+\/[\w.+-]+;base64,([A-Za-z0-9+/=]{512,})/g)) {
    bytes += match[1].length;
  }
  for (const match of text.matchAll(/"data"\s*:\s*"([A-Za-z0-9+/=]{512,})"/g)) {
    bytes += match[1].length;
  }
  return bytes;
}

async function logFiles(sessionDirectory: string): Promise<string[]> {
  const history = path.join(sessionDirectory, "history");
  const entries = await readdir(history).catch(() => [] as string[]);
  return entries
    .filter((name) => /^history-v2\.\d+$/.test(name))
    .sort()
    .map((name) => path.join(history, name));
}


export async function* readHistoryFrames(file: string): AsyncGenerator<{ bytes: number; payload: Buffer }> {
  const handle = await open(file, "r");
  try {
    const header = Buffer.alloc(FRAME_HEADER_BYTES);
    for (;;) {
      const { bytesRead } = await handle.read(header, 0, FRAME_HEADER_BYTES, null);
      if (bytesRead < FRAME_HEADER_BYTES) return;
      const length = header.readUInt32LE(0);
      if (length === 0 || length > MAX_FRAME_BYTES) return;
      const payload = Buffer.alloc(length);
      const read = await handle.read(payload, 0, length, null);
      if (read.bytesRead < length) return;
      yield { bytes: FRAME_HEADER_BYTES + length, payload };
    }
  } finally {
    await handle.close();
  }
}

export async function auditSessionHistory(
  sessionDirectory: string,
  options: { top?: number } = {},
): Promise<SessionHistoryAudit> {
  const top = options.top ?? 10;
  const files = await logFiles(sessionDirectory);
  const seen = new Set<string>();
  const objects = new Map<string, EntityRow>();
  const kindStats = new Map<string, { frames: number; bytes: number; maxBytes: number }>();
  const logStats: SessionHistoryAudit["logFiles"] = [];
  let totalFrames = 0;
  let totalBytes = 0;
  let duplicateFrames = 0;
  let duplicateBytes = 0;
  let inlineMediaObjects = 0;
  let inlineMediaBytesTotal = 0;

  for (const file of files) {
    const size = (await stat(file)).size;
    let framesInFile = 0;
    for await (const frame of readHistoryFrames(file)) {
      framesInFile += 1;
      totalFrames += 1;
      totalBytes += frame.bytes;
      let record: Record<string, unknown>;
      try {
        record = JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (record.t !== "history_object") continue;
      const objectId = typeof record.objectId === "string" ? record.objectId : "";
      const kind = typeof record.kind === "string" ? record.kind : "unknown";
      if (seen.has(objectId)) {
        duplicateFrames += 1;
        duplicateBytes += frame.bytes;
        continue;
      }
      seen.add(objectId);
      const media = inlineMediaBytes(record.value);
      if (media > 0) {
        inlineMediaObjects += 1;
        inlineMediaBytesTotal += media;
      }
      const entityBytes = Buffer.byteLength(JSON.stringify([kind, record.value ?? null, []]));
      const row: EntityRow = { objectId, kind, id: idOf(record.value), bytes: entityBytes };
      objects.set(objectId, row);
      const stats = kindStats.get(kind) ?? { frames: 0, bytes: 0, maxBytes: 0 };
      stats.frames += 1;
      stats.bytes += frame.bytes;
      stats.maxBytes = Math.max(stats.maxBytes, entityBytes);
      kindStats.set(kind, stats);
    }
    logStats.push({ file: path.basename(file), bytes: size, frames: framesInFile });
  }

  const rows = [...objects.values()].sort((left, right) => right.bytes - left.bytes);
  const overBudget = rows.filter((row) => row.bytes > HISTORY_OBJECT_BUDGET);
  const verdict: SessionHistoryAudit["verdict"] = overBudget.length
    ? "oversize"
    : duplicateBytes > 0
      ? "duplicate-only"
      : "ok";
  const advice = overBudget.length
    ? "Some stored entities are above the 4 MiB object budget. New writes are downgraded automatically; the existing log cannot be rewritten in place, so fork the session and continue there."
    : duplicateBytes > 0
      ? "No entity is oversized, but the log stores the same objects more than once. New appends deduplicate by content id; the existing duplicate frames can only be reclaimed by sealing or re-forking the session."
      : duplicateFrames > 0
        ? "The log is within budget."
        : "No history objects were found in this directory.";

  return {
    sessionDirectory,
    logFiles: logStats,
    totalFrames,
    totalBytes,
    objectFrames: objects.size,
    uniqueObjects: objects.size,
    duplicateFrames,
    duplicateBytes,
    inlineMediaObjects,
    inlineMediaBytes: inlineMediaBytesTotal,
    overBudget,
    largest: rows.slice(0, top),
    byKind: [...kindStats.entries()]
      .map(([kind, stats]) => ({ kind, ...stats }))
      .sort((left, right) => right.bytes - left.bytes),
    verdict,
    advice,
  };
}

function mib(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function printReport(report: SessionHistoryAudit): void {
  console.log(`session: ${report.sessionDirectory}`);
  console.log(`frames:  ${report.totalFrames} (${mib(report.totalBytes)}), objects: ${report.uniqueObjects}`);
  console.log(
    `duplicate frames: ${report.duplicateFrames} (${mib(report.duplicateBytes)}), ` +
      `inline media objects: ${report.inlineMediaObjects} (${mib(report.inlineMediaBytes)} raw)`,
  );
  console.log("");
  console.log("kind                         frames     bytes   max/object");
  for (const row of report.byKind) {
    console.log(
      `${row.kind.padEnd(26)} ${String(row.frames).padStart(7)} ${mib(row.bytes).padStart(10)} ${mib(row.maxBytes).padStart(12)}`,
    );
  }
  console.log("");
  console.log(`largest ${report.largest.length} object(s):`);
  for (const row of report.largest) {
    console.log(`  ${row.kind.padEnd(24)} ${mib(row.bytes).padStart(10)}  ${row.id ?? row.objectId.slice(0, 18)}`);
  }
  if (report.overBudget.length) {
    console.log("");
    console.log(`OVER BUDGET (${report.overBudget.length}), the sidecar refuses these:`);
    for (const row of report.overBudget) {
      console.log(`  ${row.kind.padEnd(24)} ${mib(row.bytes).padStart(10)}  ${row.id ?? row.objectId.slice(0, 18)}`);
    }
  }
  console.log("");
  console.log(`verdict: ${report.verdict}`);
  console.log(report.advice);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const directory = args.find((arg) => !arg.startsWith("--"));
  if (!directory) {
    console.error("usage: tsx scripts/session-history-repair.ts <session-directory> [--json] [--top N]");
    process.exitCode = 2;
    return;
  }
  const topIndex = args.indexOf("--top");
  const top = topIndex >= 0 ? Number(args[topIndex + 1]) : undefined;
  const report = await auditSessionHistory(directory, Number.isFinite(top) ? { top } : {});
  if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
  else printReport(report);
  
  if (report.verdict !== "ok") process.exitCode = 1;
}

if (process.argv[1]?.endsWith("session-history-repair.ts")) {
  await main();
}

export { HISTORY_BATCH_BUDGET, HISTORY_OBJECT_BUDGET };
