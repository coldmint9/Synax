



























import { positiveInteger, readStorageFlags } from './storage-diagnostic-cli.js';
import { formatBytes, formatCount, formatPercent } from './storage-report-format.js';
import type { Dirent } from 'node:fs';
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_ROOT } from '../services/local-node/infrastructure/runtime/env.js';
import { scanV3Sessions, assertOutOutsideStore, type V3SessionScan } from './session-storage-report.js';


const CHECKPOINT_FRAME_TRIGGER = 2000;
const CHECKPOINT_BYTE_TRIGGER = 8 * 1024 * 1024;

export const DOCUMENTED_MIN_CHECKPOINT_COVERAGE = 0.95;
export const DOCUMENTED_MIN_ROW_COVERAGE = 0.99;

const DEFAULT_PAGE_SIZE = 200;

const SIDECAR_LOG_NAME = 'runtime.YYYY-MM-DD.jsonl';


const LIST_START_MAX_MS = 2000;
const LIST_WARM_MAX_MS = 50;
const COLD_OPEN_MAX_MS = 60;
const COLD_OPEN_BASELINE_FACTOR = 0.8;
const HOT_OPEN_MAX_MS = 5;
const BASELINE_TOLERANCE_FACTOR = 1.1;
const FOLD_MIN_MBPS = 20;
const FOLD_MAX_ROUND_MS = 2000;
const IDLE_CPU_MAX_PERCENT = 1;

const IDLE_FOOTPRINT_MAX_BYTES = 400 * 1_000_000;
const PEAK_FOOTPRINT_MAX_BYTES = 800 * 1_000_000;

const IDLE_WINDOW_MS = 10 * 60 * 1000;
const IMPORT_MIN_MBPS = 20;
const IMPORT_MAX_MS = 4 * 60 * 1000;

const IMPORT_BUDGET_SOURCE_BYTES = 3.8 * 1000 * 1000 * 1000;

export type GateStatus = 'pass' | 'fail' | 'info' | 'not-measured';
export type GateValue = number | string | boolean | null;

export interface GateItem {
  id: string;
  label: string;
  status: GateStatus;
  
  summary: string;
  measured: Record<string, GateValue>;
  threshold: string;
  source: string;
  note?: string;
  
  run?: string;
}

export interface GateReport {
  schema: 1;
  generatedAt: string;
  root: { dataRoot: string; sessionsDir: string | null; layout: 'v3' | 'missing' };
  imported: boolean;
  strict: boolean;
  evidence: {
    perfReport: string | null;
    baselineReport: string | null;
    appLog: string | null;
    sidecarLog: string | null;
    idleReport: string | null;
  };
  items: GateItem[];
  failed: string[];
  notMeasured: string[];
  exitCode: number;
  warnings: string[];
}

export interface GateOptions {
  dataRoot?: string;
  pageSize?: number;
  expectSessions?: number;
  
  minCheckpointCoverage?: number;
  
  minRowCoverage?: number;
  
  perfReport?: string;
  
  baselineReport?: string;
  
  appLog?: string;
  
  sidecarLog?: string;
  
  idleReport?: string;
  
  strict?: boolean;
}

export interface Distribution {
  count: number;
  p50: number;
  p90: number;
  p95: number;
  max: number;
  mean: number;
}

function distribution(values: readonly number[]): Distribution {
  if (values.length === 0) return { count: 0, p50: 0, p90: 0, p95: 0, max: 0, mean: 0 };
  const sorted = [...values].sort((left, right) => left - right);
  const at = (value: number): number =>
    sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * value) - 1))] ?? 0;
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    count: sorted.length,
    p50: at(0.5),
    p90: at(0.9),
    p95: at(0.95),
    max: sorted[sorted.length - 1] ?? 0,
    mean: sum / sorted.length,
  };
}





function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}


export function defaultDataRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.SYNAX_DATA_ROOT?.trim();
  if (override) return path.resolve(override);
  return path.resolve(DATA_ROOT);
}

function notMeasuredItem(
  id: string,
  label: string,
  threshold: string,
  source: string,
  run: string | undefined,
  note?: string,
): GateItem {
  return {
    id,
    label,
    status: 'not-measured',
    summary: 'not measured by this command',
    measured: {},
    threshold,
    source,
    run,
    note,
  };
}

function infoItem(id: string, label: string, threshold: string, source: string, summary: string, measured: Record<string, GateValue>, note?: string): GateItem {
  return { id, label, status: 'info', summary, measured, threshold, source, note };
}

interface AppLogEvidence {
  samples: number[];
  lines: number;
}


export function parseAppLog(text: string): AppLogEvidence {
  const samples: number[] = [];
  let lines = 0;
  for (const line of text.split('\n')) {
    const at = line.indexOf('Session list served');
    if (at < 0) continue;
    lines += 1;
    const brace = line.indexOf('{', at);
    if (brace < 0) continue;
    try {
      const parsed: unknown = JSON.parse(line.slice(brace));
      const duration = finiteNumber((parsed as Record<string, unknown>).durationMs);
      if (duration !== null) samples.push(duration);
    } catch {
      
    }
  }
  return { samples, lines };
}

interface SidecarLogEvidence {
  lines: number;
  corrupt: number;
  




  corruptSessions: string[];
  residentTotals: number[];
  imports: Array<{ sessions: number | null; bytes: number | null }>;
  



  importPasses: Array<{ bytes: number | null; ms: number | null }>;
  




  listReplays: { lists: number; replays: number; samples: number } | null;
  





  rebuildReplays: { visits: number; replays: number; samples: number } | null;
  




  incompleteReplayRows: number;
}


export function parseSidecarLog(text: string): SidecarLogEvidence {
  const evidence: SidecarLogEvidence = {
    lines: 0,
    corrupt: 0,
    corruptSessions: [],
    residentTotals: [],
    imports: [],
    importPasses: [],
    listReplays: null,
    rebuildReplays: null,
    incompleteReplayRows: 0,
  };
  for (const line of text.split('\n')) {
    if (line.trim().length === 0) continue;
    let record: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== 'object' || parsed === null) continue;
      record = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
    evidence.lines += 1;
    const fields = typeof record.fields === 'object' && record.fields !== null
      ? record.fields as Record<string, unknown>
      : record;
    const event = typeof fields.event === 'string'
      ? fields.event
      : typeof fields.key === 'string' ? fields.key : '';
    const text = typeof fields.message === 'string' ? fields.message : '';
    if (event === 'storage.corrupt' || text.startsWith('Corrupt storage record')) {
      evidence.corrupt += 1;
      const sessionId = typeof fields.session_id === 'string'
        ? fields.session_id
        : typeof fields.sessionId === 'string' ? fields.sessionId : '';
      evidence.corruptSessions.push(sessionId);
    }
    const resident = /storage\.resident_bytes total=(\d+)/.exec(text);
    if (resident) evidence.residentTotals.push(Number(resident[1]));
    if (event === 'storage.import_done') {
      evidence.imports.push({
        sessions: finiteNumber(fields.sessions),
        bytes: finiteNumber(fields.bytes),
      });
    }
    if (event === 'storage.import_pass') {
      evidence.importPasses.push({ bytes: finiteNumber(fields.bytes), ms: finiteNumber(fields.ms) });
    }
    
    const replayRow = /storage\.list_replays lists=(\d+) replays=(\d+)/.exec(text);
    const namesReplayRow = event === 'storage.list_replays' || text.includes('storage.list_replays');
    if (namesReplayRow) {
      const structuredLists = finiteNumber(fields.lists);
      const structuredReplays = finiteNumber(fields.replays);
      const sample = structuredLists !== null && structuredReplays !== null
        ? { lists: structuredLists, replays: structuredReplays }
        : replayRow === null
          ? null
          : { lists: Number(replayRow[1]), replays: Number(replayRow[2]) };
      if (sample === null) {
        evidence.incompleteReplayRows += 1;
      } else {
        const totals = evidence.listReplays ?? { lists: 0, replays: 0, samples: 0 };
        totals.lists += sample.lists;
        totals.replays += sample.replays;
        totals.samples += 1;
        evidence.listReplays = totals;
      }
    }
    const rebuildRow = /storage\.rebuild_replays visits=(\d+) replays=(\d+)/.exec(text);
    if (rebuildRow !== null || event === 'storage.rebuild_replays') {
      const visits = rebuildRow !== null ? Number(rebuildRow[1]) : finiteNumber(fields.visits);
      const replays = rebuildRow !== null ? Number(rebuildRow[2]) : finiteNumber(fields.replays);
      if (visits !== null && replays !== null) {
        const totals = evidence.rebuildReplays ?? { visits: 0, replays: 0, samples: 0 };
        totals.visits += visits;
        totals.replays += replays;
        totals.samples += 1;
        evidence.rebuildReplays = totals;
      }
    }
  }
  return evidence;
}

export interface PerfEvidence {
  layout: 'v2' | 'v3' | null;
  
  dataRoot: string | null;
  sessionsDir: string | null;
  
  errors: string[];
  scanElapsedMs: number | null;
  supervisorStartMs: number | null;
  appendOperations: number | null;
  appendP95Ms: number | null;
  coldOpenMs: number | null;
  openSurfaceMs: number | null;
}

export function parsePerfEvidence(value: unknown): PerfEvidence {
  const top = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
  const perfRaw = typeof top.perf === 'object' && top.perf !== null ? top.perf as Record<string, unknown> : {};
  const scan = typeof top.scan === 'object' && top.scan !== null ? top.scan as Record<string, unknown> : {};
  const root = typeof top.root === 'object' && top.root !== null ? top.root as Record<string, unknown> : {};
  const append = typeof perfRaw.appendStream === 'object' && perfRaw.appendStream !== null
    ? perfRaw.appendStream as Record<string, unknown>
    : {};
  const cold = typeof perfRaw.coldOpen === 'object' && perfRaw.coldOpen !== null
    ? perfRaw.coldOpen as Record<string, unknown>
    : null;
  const surface = typeof perfRaw.openSurface === 'object' && perfRaw.openSurface !== null
    ? perfRaw.openSurface as Record<string, unknown>
    : null;
  const layout = top.layout === 'v2' || top.layout === 'v3'
    ? top.layout
    : perfRaw.layout === 'v2' || perfRaw.layout === 'v3'
      ? perfRaw.layout
      : null;
  return {
    layout,
    dataRoot: typeof root.dataRoot === 'string' ? root.dataRoot : null,
    sessionsDir: typeof root.sessionsDir === 'string' ? root.sessionsDir : null,
    errors: Array.isArray(perfRaw.errors)
      ? perfRaw.errors.filter((entry): entry is string => typeof entry === 'string')
      : [],
    scanElapsedMs: finiteNumber(scan.elapsedMs),
    supervisorStartMs: finiteNumber(perfRaw.supervisorStartMs),
    appendOperations: finiteNumber(append.operations),
    appendP95Ms: finiteNumber(append.p95Ms),
    coldOpenMs: cold === null ? null : finiteNumber(cold.ms),
    openSurfaceMs: surface === null ? null : finiteNumber(surface.ms),
  };
}





export function bindPerfToRoot(
  evidence: PerfEvidence,
  dataRoot: string,
): { ok: true } | { ok: false; reason: string } {
  if (evidence.dataRoot === null) return { ok: false, reason: 'report root.dataRoot is missing' };
  if (path.resolve(evidence.dataRoot) !== dataRoot) {
    return { ok: false, reason: `report was produced for ${evidence.dataRoot}, not ${dataRoot}` };
  }
  const expected = evidence.layout === 'v2'
    ? path.join(dataRoot, 'runtime-sidecar', 'jsonl', 'sessions')
    : path.join(dataRoot, 'runtime-sidecar', 'sessions');
  if (evidence.sessionsDir === null) return { ok: false, reason: 'report root.sessionsDir is missing' };
  if (path.resolve(evidence.sessionsDir) !== expected) {
    return { ok: false, reason: `report counted ${evidence.sessionsDir}, expected ${expected}` };
  }
  return { ok: true };
}


export interface IdleEvidence {
  
  dataRoot: string | null;
  sessions: number | null;
  
  engine: string | null;
  
  engineRoot: string | null;
  durationMs: number | null;
  samples: number | null;
  cpuAvg: number | null;
  footprintAvgBytes: number | null;
  footprintLastBytes: number | null;
  footprintPeakBytes: number | null;
  memorySource: string | null;
  terminatedEarly: boolean;
  errors: string[];
}

export function parseIdleEvidence(value: unknown): IdleEvidence {
  const top = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
  const summary = typeof top.summary === 'object' && top.summary !== null
    ? top.summary as Record<string, unknown>
    : {};
  return {
    dataRoot: typeof top.dataRoot === 'string' ? top.dataRoot : null,
    sessions: finiteNumber(top.sessions),
    engine: typeof top.engine === 'string' ? top.engine : null,
    engineRoot: typeof top.engineRoot === 'string' ? top.engineRoot : null,
    durationMs: finiteNumber(top.durationMs),
    samples: finiteNumber(summary.sampleCount),
    cpuAvg: finiteNumber(summary.cpuAvg),
    footprintAvgBytes: finiteNumber(summary.footprintAvgBytes),
    footprintLastBytes: finiteNumber(summary.footprintLastBytes),
    footprintPeakBytes: finiteNumber(summary.footprintPeakBytes),
    memorySource: typeof top.memorySource === 'string' ? top.memorySource : null,
    terminatedEarly: top.terminatedEarly === true,
    errors: Array.isArray(top.errors)
      ? top.errors.filter((entry): entry is string => typeof entry === 'string')
      : [],
  };
}

export type IdleBinding =
  | { ok: true }
  
  | { ok: false; reason: string; fatal?: boolean };
















export function bindIdleToRoot(
  evidence: IdleEvidence,
  dataRoot: string,
  scannedSessions?: number,
): IdleBinding {
  if (evidence.dataRoot === null) {
    return { ok: false, reason: 'idle sample carries no dataRoot (--pid mode cannot be bound to a root)' };
  }
  if (path.resolve(evidence.dataRoot) !== dataRoot) {
    return { ok: false, reason: `idle sample was taken on ${evidence.dataRoot}, not ${dataRoot}` };
  }
  if (evidence.engine === null) {
    return { ok: false, reason: 'idle sample carries no engine (it predates the storage.engine check); re-run it on this root' };
  }
  if (evidence.engine !== 'V3') {
    return {
      ok: false,
      fatal: true,
      reason: `idle sample ran the ${evidence.engine} engine, not V3; the v3 idle thresholds were not measured`,
    };
  }
  const expectedRoot = path.join(dataRoot, 'runtime-sidecar');
  if (evidence.engineRoot === null) {
    return { ok: false, reason: 'idle sample does not name the engine root; re-run it on this root' };
  }
  if (path.resolve(evidence.engineRoot) !== expectedRoot) {
    return { ok: false, reason: `idle sample logged engine root ${evidence.engineRoot}, expected ${expectedRoot}` };
  }
  if (scannedSessions !== undefined) {
    if (evidence.sessions === null) {
      return { ok: false, reason: 'idle sample carries no session count; the report cannot be tied to this root' };
    }
    if (evidence.sessions !== scannedSessions) {
      return {
        ok: false,
        reason: `idle sample counted ${evidence.sessions} sessions, this root now has ${scannedSessions}; the root changed since the sample`,
      };
    }
  }
  return { ok: true };
}

interface IdleContext {
  
  supplied: boolean;
  
  reason: string | null;
  
  fatal: string | null;
  evidence: IdleEvidence | null;
  
  run: string;
}

async function readText(filePath: string): Promise<string> {
  return readFile(filePath, 'utf8');
}

interface Measured {
  sessions: V3SessionScan[];
  imported: boolean;
  
  failedSessions: string[];
  jsonlSessions: number;
  jsonlShards: number;
  warnings: string[];
}

async function countJsonlSessions(dataRoot: string): Promise<{ sessions: number; shards: number }> {
  const sessionsDir = path.join(dataRoot, 'runtime-sidecar', 'jsonl', 'sessions');
  let shards: Dirent[];
  try {
    shards = await readdir(sessionsDir, { withFileTypes: true });
  } catch {
    return { sessions: 0, shards: 0 };
  }
  let sessions = 0;
  let shardCount = 0;
  for (const shard of shards) {
    if (!shard.isDirectory()) continue;
    shardCount += 1;
    try {
      const children = await readdir(path.join(sessionsDir, shard.name), { withFileTypes: true });
      sessions += children.filter(child => child.isDirectory()).length;
    } catch {
    }
  }
  return { sessions, shards: shardCount };
}

async function measure(dataRoot: string): Promise<Measured> {
  const sessionsDir = path.join(dataRoot, 'runtime-sidecar', 'sessions');
  let isDirectory = false;
  try {
    isDirectory = (await lstat(sessionsDir)).isDirectory();
  } catch {
    isDirectory = false;
  }
  let imported = false;
  let failedSessions: string[] = [];
  try {
    const text = await readFile(path.join(dataRoot, 'runtime-sidecar', 'imported.json'), 'utf8');
    imported = true;
    const record: unknown = JSON.parse(text);
    if (typeof record === 'object' && record !== null && Array.isArray((record as Record<string, unknown>).failed)) {
      failedSessions = ((record as Record<string, unknown>).failed as unknown[])
        .map(entry => (typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>).id : null))
        .filter((id): id is string => typeof id === 'string');
    }
  } catch {
    imported = false;
  }
  const jsonl = await countJsonlSessions(dataRoot);
  if (!isDirectory) {
    return { sessions: [], imported, failedSessions, jsonlSessions: jsonl.sessions, jsonlShards: jsonl.shards, warnings: [] };
  }
  const scan = await scanV3Sessions(sessionsDir);
  return { sessions: scan.sessions, imported, failedSessions, jsonlSessions: jsonl.sessions, jsonlShards: jsonl.shards, warnings: scan.warnings };
}


function sessionMetaBytes(session: V3SessionScan): number {
  return session.families['meta.json']?.bytes ?? 0;
}

interface PerfContext {
  
  supplied: boolean;
  
  reason: string | null;
}





function perfEvidenceItem(evidence: PerfEvidence, context: PerfContext): GateItem {
  const threshold = 'root.dataRoot / root.sessionsDir 与 --root 一致，且 perf.errors 为空';
  const source = 'completion §2.1';
  const run = 'npx tsx scripts/session-storage-report.ts --perf --out /tmp/storage-perf.json && npm run storage:gate -- --perf-report /tmp/storage-perf.json';
  if (!context.supplied) {
    return notMeasuredItem('perf-evidence', '--perf 证据', threshold, source, run);
  }
  if (context.reason !== null) {
    return {
      id: 'perf-evidence',
      label: '--perf 证据',
      status: 'not-measured',
      summary: `report void: ${context.reason}`,
      measured: {},
      threshold,
      source,
      note: 'perf 证据只对产生它的数据根有效；重新在 --root 指向的根上跑一次 --perf。',
      run,
    };
  }
  if (evidence.errors.length > 0) {
    return {
      id: 'perf-evidence',
      label: '--perf 证据',
      status: 'fail',
      summary: `${formatCount(evidence.errors.length)} perf error(s): ${evidence.errors[0] ?? ''}`,
      measured: { errors: evidence.errors.length, dataRoot: evidence.dataRoot, sessionsDir: evidence.sessionsDir },
      threshold,
      source,
      note: evidence.errors.join(' · '),
    };
  }
  return {
    id: 'perf-evidence',
    label: '--perf 证据',
    status: 'pass',
    summary: `bound to ${evidence.dataRoot ?? '(no root)'} · errors 0`,
    measured: { errors: 0, dataRoot: evidence.dataRoot, sessionsDir: evidence.sessionsDir },
    threshold,
    source,
  };
}






function idleItems(context: IdleContext): GateItem[] {
  const source = 'cutover §10.3 / completion §2';
  const cpuThreshold = `≤ ${IDLE_CPU_MAX_PERCENT}% 平均（10 min）`;
  const footprintThreshold = `≤ ${formatMegabytes(IDLE_FOOTPRINT_MAX_BYTES)}`;
  const peak = notMeasuredItem(
    'peak-footprint',
    '峰值 footprint',
    `≤ ${formatMegabytes(PEAK_FOOTPRINT_MAX_BYTES)}`,
    source,
    'footprint -p <sidecar-pid>  # 8 个并发会话 + 1 个大会话运行期间采样',
    '峰值出现在负载下，空闲窗口采不到；需要一边跑并发会话一边采样。',
  );
  if (!context.supplied) {
    return [
      notMeasuredItem('idle-cpu', '空闲 CPU（10 min 平均）', cpuThreshold, source, context.run),
      notMeasuredItem('idle-footprint', '空闲 footprint', footprintThreshold, source, context.run),
      peak,
    ];
  }
  const evidence = context.evidence;
  if (context.fatal !== null) {
    
    const failed = (id: string, label: string, threshold: string): GateItem => ({
      id,
      label,
      status: 'fail',
      summary: context.fatal as string,
      measured: { dataRoot: evidence?.dataRoot ?? null, engine: evidence?.engine ?? null },
      threshold,
      source,
      note: 'idle 门槛针对 v3 引擎；在 jsonl 引擎上采样得到的 CPU/footprint 不是 v3 证据。'
        + '把副本放在以 v3 结尾的目录下，并确认没有设置 SYNAX_HISTORY_ENGINE / SYNAX_SESSION_ENGINE，然后重跑。',
      run: context.run,
    });
    return [failed('idle-cpu', '空闲 CPU（10 min 平均）', cpuThreshold),
      failed('idle-footprint', '空闲 footprint', footprintThreshold),
      peak];
  }
  const reason = context.reason ?? (evidence === null ? 'the report could not be read' : null);
  if (reason !== null) {
    const voided = (id: string, label: string, threshold: string): GateItem => ({
      id,
      label,
      status: 'not-measured',
      summary: `report void: ${reason}`,
      measured: {},
      threshold,
      source,
      note: 'idle 证据只对产生它的数据根有效（completion §2.1）；在 --root 指向的副本上重跑。',
      run: context.run,
    });
    return [voided('idle-cpu', '空闲 CPU（10 min 平均）', cpuThreshold),
      voided('idle-footprint', '空闲 footprint', footprintThreshold),
      peak];
  }
  const sampled = evidence as IdleEvidence;
  const invalid = sampled.terminatedEarly || sampled.errors.length > 0 || (sampled.samples ?? 0) === 0;
  if (invalid) {
    const failed = (id: string, label: string, threshold: string): GateItem => ({
      id,
      label,
      status: 'fail',
      summary: sampled.errors[0] ?? 'the sampled process disappeared before the window ended',
      measured: {
        samples: sampled.samples,
        dataRoot: sampled.dataRoot,
        engine: sampled.engine,
        durationMs: sampled.durationMs,
        terminatedEarly: sampled.terminatedEarly,
        errors: sampled.errors.length,
      },
      threshold,
      source,
      note: sampled.errors.length > 0 ? sampled.errors.join(' · ') : undefined,
      run: context.run,
    });
    return [failed('idle-cpu', '空闲 CPU（10 min 平均）', cpuThreshold),
      failed('idle-footprint', '空闲 footprint', footprintThreshold),
      peak];
  }
  if (sampled.durationMs === null || sampled.durationMs < IDLE_WINDOW_MS) {
    const short = (id: string, label: string, threshold: string): GateItem => ({
      id,
      label,
      status: 'not-measured',
      summary: `window ${formatCount(sampled.durationMs ?? 0)} ms < ${formatCount(IDLE_WINDOW_MS)} ms`,
      measured: { durationMs: sampled.durationMs, samples: sampled.samples, dataRoot: sampled.dataRoot },
      threshold,
      source,
      note: '门槛说的是 10 min 的平均值；更短的窗口不能代表空闲水平，所以不判定。',
      run: context.run,
    });
    return [short('idle-cpu', '空闲 CPU（10 min 平均）', cpuThreshold),
      short('idle-footprint', '空闲 footprint', footprintThreshold),
      peak];
  }
  if (sampled.cpuAvg === null || sampled.footprintAvgBytes === null || sampled.samples === null) {
    const missing = 'idle 报告里缺少 summary.cpuAvg / summary.footprintAvgBytes / summary.sampleCount';
    return [
      notMeasuredItem('idle-cpu', '空闲 CPU（10 min 平均）', cpuThreshold, source, context.run, missing),
      notMeasuredItem('idle-footprint', '空闲 footprint', footprintThreshold, source, context.run, missing),
      peak,
    ];
  }
  const cpuAvg = sampled.cpuAvg;
  const footprintAvg = sampled.footprintAvgBytes;
  const durationMs = sampled.durationMs;
  const samples = sampled.samples;
  const memoryNote = sampled.memorySource === 'ps-rss'
    ? 'footprint 取自 `ps` RSS 回退（macOS 上没有 `footprint` 命令）；口径不同，需人工确认。'
    : undefined;
  return [
    {
      id: 'idle-cpu',
      label: '空闲 CPU（10 min 平均）',
      status: cpuAvg <= IDLE_CPU_MAX_PERCENT ? 'pass' : 'fail',
      summary: `avg ${cpuAvg}% over ${formatCount(durationMs)} ms · ${formatCount(samples)} samples · engine ${sampled.engine}`,
      measured: { cpuAvg, samples, durationMs, sessions: sampled.sessions, dataRoot: sampled.dataRoot, engine: sampled.engine, engineRoot: sampled.engineRoot },
      threshold: cpuThreshold,
      source,
      note: '来自 scripts/idle-cpu-sample.ts 的 summary.cpuAvg；启动工作已在 warmup 里跳过。',
    },
    {
      id: 'idle-footprint',
      label: '空闲 footprint',
      status: footprintAvg <= IDLE_FOOTPRINT_MAX_BYTES ? 'pass' : 'fail',
      summary: `avg ${formatMegabytes(footprintAvg)} · last ${formatMegabytes(sampled.footprintLastBytes ?? footprintAvg)} · peak ${formatMegabytes(sampled.footprintPeakBytes ?? footprintAvg)}`,
      measured: {
        footprintAvgBytes: footprintAvg,
        footprintLastBytes: sampled.footprintLastBytes,
        footprintPeakBytes: sampled.footprintPeakBytes,
        memorySource: sampled.memorySource,
      },
      threshold: footprintThreshold,
      source,
      note: memoryNote,
    },
    peak,
  ];
}









async function sourceDiskBytes(dataRoot: string): Promise<number | null> {
  const candidates = [
    path.join(path.dirname(dataRoot), 'v2', 'runtime-sidecar', 'jsonl', 'sessions'),
    path.join(dataRoot, 'runtime-sidecar', 'jsonl', 'sessions'),
  ];
  for (const directory of candidates) {
    try {
      return await treeBytes(directory);
    } catch {
    }
  }
  return null;
}

async function treeBytes(directory: string): Promise<number> {
  let total = 0;
  const pending = [directory];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) break;
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(full);
      } else {
        total += Number((await lstat(full)).size);
      }
    }
  }
  return total;
}

function efficiencyItem(
  context: PerfContext,
  evidence: PerfEvidence,
  baseline: PerfEvidence,
  layout: 'v3' | 'missing',
  importPasses: ReadonlyArray<{ bytes: number | null; ms: number | null }>,
  sidecarLogHint: string,
  idle: IdleContext,
  sourceBytes: number | null,
): GateItem[] {
  const items: GateItem[] = [perfEvidenceItem(evidence, context)];
  const perfRun = 'npx tsx scripts/session-storage-report.ts --perf --out /tmp/storage-perf.json && npm run storage:gate -- --perf-report /tmp/storage-perf.json';

  const startTotal = evidence.scanElapsedMs !== null && evidence.supervisorStartMs !== null
    ? evidence.scanElapsedMs + evidence.supervisorStartMs
    : null;
  if (startTotal !== null) {
    items.push({
      id: 'list-start',
      label: '启动到列表可用',
      status: startTotal <= LIST_START_MAX_MS ? 'pass' : 'fail',
      summary: `scan ${formatCount(evidence.scanElapsedMs ?? 0)} ms + supervisor ${formatCount(evidence.supervisorStartMs ?? 0)} ms = ${formatCount(startTotal)} ms`,
      measured: { scanElapsedMs: evidence.scanElapsedMs, supervisorStartMs: evidence.supervisorStartMs, totalMs: startTotal },
      threshold: `≤ ${formatCount(LIST_START_MAX_MS)} ms`,
      source: 'cutover §10.3 / completion §2',
    });
  } else {
    items.push(notMeasuredItem(
      'list-start', '启动到列表可用', `≤ ${formatCount(LIST_START_MAX_MS)} ms`, 'cutover §10.3 / completion §2', perfRun,
    ));
  }

  if (evidence.layout === 'v3' || layout === 'v3') {
    
    const cold = notMeasuredItem(
      'cold-open', '冷打开会话 p95', `≤ ${COLD_OPEN_MAX_MS} ms，且 ≤ v2 基线 × ${COLD_OPEN_BASELINE_FACTOR}`, 'cutover §10.3',
      undefined,
      'v3 --perf records openSurfaceMs (meta.json + index headers), not a decoded cold open, and no script produces one: it needs a fresh handle opened through the sidecar (Rust decode). The v3 load path does not emit `storage.session_loaded`; that event is where a cold-open `duration_ms` would come from.',
    );
    cold.summary = evidence.openSurfaceMs === null
      ? 'no decoded cold open is measured; --perf reports the open surface only'
      : `openSurface ${formatCount(evidence.openSurfaceMs)} ms is meta.json + index headers, not a decoded cold open`;
    cold.measured = { openSurfaceMs: evidence.openSurfaceMs };
    items.push(cold);
  } else if (evidence.coldOpenMs !== null) {
    const baselineOk = baseline.coldOpenMs === null
      ? null
      : evidence.coldOpenMs <= baseline.coldOpenMs * COLD_OPEN_BASELINE_FACTOR;
    const absoluteOk = evidence.coldOpenMs <= COLD_OPEN_MAX_MS;
    items.push({
      id: 'cold-open',
      label: '冷打开会话 p95',
      status: baselineOk === null ? 'not-measured' : absoluteOk && baselineOk ? 'pass' : 'fail',
      summary: `${formatCount(evidence.coldOpenMs)} ms${baseline.coldOpenMs === null ? ' · v2 baseline missing' : ` · baseline ${formatCount(baseline.coldOpenMs)} ms`}`,
      measured: { coldOpenMs: evidence.coldOpenMs, baselineMs: baseline.coldOpenMs },
      threshold: `≤ ${COLD_OPEN_MAX_MS} ms，且 ≤ v2 基线 × ${COLD_OPEN_BASELINE_FACTOR}`,
      source: 'cutover §10.3',
      note: baseline.coldOpenMs === null ? 'pass --baseline-report <v2 perf json> to judge the relative half' : undefined,
      run: baseline.coldOpenMs === null ? 'npx tsx scripts/session-storage-report.ts --perf --out /tmp/storage-baseline/v2.json' : undefined,
    });
  } else {
    items.push(notMeasuredItem(
      'cold-open', '冷打开会话 p95', `≤ ${COLD_OPEN_MAX_MS} ms，且 ≤ v2 基线 × ${COLD_OPEN_BASELINE_FACTOR}`, 'cutover §10.3',
      perfRun,
    ));
  }

  const hotOpen = notMeasuredItem(
    'hot-open', '热打开同会话 p95', `≤ ${HOT_OPEN_MAX_MS} ms`, 'cutover §10.3',
    undefined,
    'No script measures a second open of the same session: hotOpen needs the loaded-handle path (the second open must not replay) to report a duration. --perf cannot produce it.',
  );
  hotOpen.summary = 'no second-open measurement exists for the same session';
  items.push(hotOpen);

  items.push(notMeasuredItem(
    'history-page', '历史分页 1,000 行 p95', '不劣于 v2 基线 × 1.1', 'cutover §10.3',
    'SYNAX_HISTORY_BENCH_BATCHES=125 SYNAX_HISTORY_BENCH_ENTITIES=8 npm run runtime-sidecar:history-benchmark',
    'The benchmark starts the sidecar on a scratch data root named `v3`, so `query` is the v3 history path; 125 batches × 8 entities = 1,000 rows per session.',
  ));

  if (evidence.appendOperations !== null && evidence.appendOperations > 0 && evidence.appendP95Ms !== null) {
    if (baseline.appendP95Ms !== null) {
      const limit = baseline.appendP95Ms * BASELINE_TOLERANCE_FACTOR;
      items.push({
        id: 'append-stream',
        label: '流式追加 p95',
        status: evidence.appendP95Ms <= limit ? 'pass' : 'fail',
        summary: `${formatCount(evidence.appendP95Ms)} ms · baseline ${formatCount(baseline.appendP95Ms)} ms · limit ${formatCount(round(limit))} ms`,
        measured: { p95Ms: evidence.appendP95Ms, baselineMs: baseline.appendP95Ms, limitMs: round(limit), operations: evidence.appendOperations },
        threshold: '不劣于 v2 基线 × 1.1',
        source: 'cutover §10.3',
      });
    } else {
      items.push({
        id: 'append-stream',
        label: '流式追加 p95',
        status: 'not-measured',
        summary: `${formatCount(evidence.appendP95Ms)} ms measured · v2 baseline missing`,
        measured: { p95Ms: evidence.appendP95Ms, operations: evidence.appendOperations },
        threshold: '不劣于 v2 基线 × 1.1',
        source: 'cutover §10.3',
        note: 'pass --baseline-report <v2 perf json> to judge the relative half',
        run: 'npx tsx scripts/session-storage-report.ts --perf --out /tmp/storage-baseline/v2.json',
      });
    }
  } else {
    items.push(notMeasuredItem(
      'append-stream', '流式追加 p95', '不劣于 v2 基线 × 1.1', 'cutover §10.3', perfRun,
    ));
  }

  const fold = notMeasuredItem(
    'fold', '折叠吞吐', `≥ ${FOLD_MIN_MBPS} MB/s，单轮 ≤ ${FOLD_MAX_ROUND_MS} ms`, 'cutover §10.3',
    undefined,
    'No fold benchmark exists: the threshold needs a scenario that prints fold.throughputMBps and fold.roundMs. --perf does not fold anything, so it is not named here.',
  );
  fold.summary = 'no fold scenario is implemented; nothing here produces MB/s';
  items.push(fold);

  items.push(...idleItems(idle));

  const usable = importPasses.filter(pass => (pass.bytes ?? 0) > 0 && (pass.ms ?? 0) > 0);
  const importedBytes = usable.reduce((sum, pass) => sum + (pass.bytes ?? 0), 0);
  const importedMs = usable.reduce((sum, pass) => sum + (pass.ms ?? 0), 0);
  if (importedBytes > 0 && importedMs > 0) {
    
    const budgetBytes = sourceBytes !== null && sourceBytes > 0 ? sourceBytes : importedBytes;
    const mbps = budgetBytes / 1_000_000 / (importedMs / 1000);
    const overBudget = budgetBytes >= IMPORT_BUDGET_SOURCE_BYTES && importedMs > IMPORT_MAX_MS;
    items.push({
      id: 'import-throughput',
      label: '全量转换吞吐',
      status: mbps >= IMPORT_MIN_MBPS && !overBudget ? 'pass' : 'fail',
      summary: `source ${(budgetBytes / 1_000_000).toFixed(1)} MB on disk / ${formatCount(importedMs)} ms = ${mbps.toFixed(1)} MB/s · logical moved ${(importedBytes / 1_000_000).toFixed(1)} MB · ${formatCount(usable.length)} pass(es)`,
      measured: { bytes: budgetBytes, logicalBytes: importedBytes, ms: importedMs, passes: usable.length, mbps: round(mbps) },
      threshold: `≥ ${IMPORT_MIN_MBPS} MB/s；3.8 GB 源 ≤ ${formatCount(IMPORT_MAX_MS / 60000)} min`,
      source: 'cutover §10.3 / completion §2',
      note: sourceBytes === null
        ? 'v2 源目录不可读，退回用 storage.import_pass 的逻辑字节（与磁盘口径不同，仅供参照）。'
        : '分子的磁盘源字节来自 v2 会话目录；storage.import_pass 的 bytes 是逻辑内容，另列参照。',
    });
  } else {
    items.push(notMeasuredItem(
      'import-throughput', '全量转换吞吐', `≥ ${IMPORT_MIN_MBPS} MB/s；3.8 GB 源 ≤ ${formatCount(IMPORT_MAX_MS / 60000)} min`, 'cutover §10.3 / completion §2',
      `grep '"key":"storage.import_pass"' ${sidecarLogHint}  # then: npm run storage:gate -- --sidecar-log <runtime log>`,
      'storage.import_pass carries bytes and ms per pass; storage.import_done carries no duration, so it alone cannot produce MB/s.',
    ));
  }

  return items;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}






export function documentedMinimum(value: number | undefined, documented: number, flag: string): number {
  if (value === undefined) return documented;
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${flag} expects a ratio in [0, 1], received "${value}".`);
  }
  if (value < documented) {
    throw new Error(`${flag} may only raise the documented minimum (${documented}); received "${value}".`);
  }
  return value;
}


export async function runGate(options: GateOptions = {}): Promise<GateReport> {
  const dataRoot = path.resolve(options.dataRoot ?? defaultDataRoot());
  const pageSize = Math.max(1, Math.floor(options.pageSize ?? DEFAULT_PAGE_SIZE));
  const minCheckpointCoverage = documentedMinimum(
    options.minCheckpointCoverage,
    DOCUMENTED_MIN_CHECKPOINT_COVERAGE,
    'minCheckpointCoverage',
  );
  const minRowCoverage = documentedMinimum(options.minRowCoverage, DOCUMENTED_MIN_ROW_COVERAGE, 'minRowCoverage');
  const strict = options.strict ?? false;

  const measured = await measure(dataRoot);
  const sessionsDir = path.join(dataRoot, 'runtime-sidecar', 'sessions');
  const items: GateItem[] = [];
  const warnings = measured.warnings.slice();

  let evidence = parsePerfEvidence({});
  let baseline = parsePerfEvidence({});
  const perfContext: PerfContext = { supplied: options.perfReport !== undefined, reason: null };
  const readIfPresent = async (label: string, filePath: string | undefined): Promise<string | null> => {
    if (filePath === undefined) return null;
    try {
      return await readText(filePath);
    } catch (error) {
      warnings.push(`${label} unreadable: ${message(error)}`);
      return null;
    }
  };
  const perfText = await readIfPresent('--perf-report', options.perfReport);
  if (options.perfReport !== undefined && perfText === null) {
    perfContext.reason = 'the report could not be read';
  } else if (perfText !== null) {
    try {
      const parsed = parsePerfEvidence(JSON.parse(perfText));
      const binding = bindPerfToRoot(parsed, dataRoot);
      if (binding.ok) {
        evidence = parsed;
      } else {
        perfContext.reason = binding.reason;
        warnings.push(`--perf-report ignored: ${binding.reason}`);
      }
    } catch (error) {
      perfContext.reason = `--perf-report is not JSON: ${message(error)}`;
      warnings.push(perfContext.reason);
    }
  }
  const baselineText = await readIfPresent('--baseline-report', options.baselineReport);
  if (baselineText !== null) {
    try {
      const parsed = parsePerfEvidence(JSON.parse(baselineText));
      if (parsed.errors.length > 0) {
        warnings.push(`--baseline-report has ${parsed.errors.length} perf error(s); the relative half is not judged`);
      } else {
        baseline = parsed;
      }
    } catch (error) {
      warnings.push(`--baseline-report is not JSON: ${message(error)}`);
    }
  }
  const appText = await readIfPresent('--app-log', options.appLog);
  const appLog = appText === null ? null : parseAppLog(appText);
  const sidecarText = await readIfPresent('--sidecar-log', options.sidecarLog);
  const sidecarLog = sidecarText === null ? null : parseSidecarLog(sidecarText);

  const idleRun = `npm run storage:idle -- --data-root ${dataRoot} --duration 600 --out /tmp/storage-idle.json && npm run storage:gate -- --root ${dataRoot} --idle-report /tmp/storage-idle.json`;
  const idleContext: IdleContext = {
    supplied: options.idleReport !== undefined,
    reason: null,
    fatal: null,
    evidence: null,
    run: idleRun,
  };
  const idleText = await readIfPresent('--idle-report', options.idleReport);
  if (options.idleReport !== undefined && idleText === null) {
    idleContext.reason = 'the report could not be read';
  } else if (idleText !== null) {
    try {
      const parsed = parseIdleEvidence(JSON.parse(idleText));
      const binding = bindIdleToRoot(parsed, dataRoot, measured.sessions.length);
      if (binding.ok) {
        idleContext.evidence = parsed;
      } else if (binding.fatal === true) {
        idleContext.fatal = binding.reason;
        
        idleContext.evidence = parsed;
        warnings.push(`--idle-report rejected: ${binding.reason}`);
      } else {
        idleContext.reason = binding.reason;
        warnings.push(`--idle-report ignored: ${binding.reason}`);
      }
    } catch (error) {
      idleContext.reason = `--idle-report is not JSON: ${message(error)}`;
      warnings.push(idleContext.reason);
    }
  }

  const sessions = measured.sessions;
  items.push({
    id: 'layout',
    label: 'v3 会话目录',
    status: sessions.length > 0 ? 'pass' : 'fail',
    summary: sessions.length > 0 ? `v3 · ${sessionsDir}` : `no sessions under ${sessionsDir}`,
    measured: { sessionsDir, sessions: sessions.length },
    threshold: 'completion §2.1：--root 必须是已填充的 v3 根（runtime-sidecar/sessions 至少有一个会话）',
    source: 'completion §2.1（门禁前置条件）',
    note: sessions.length > 0
      ? undefined
      : '分母为 0 时所有派生指标都没有意义，所以空根、写错的路径和 v2 根都判 fail，而不是让一个空报告通过',
  });

  if (sessions.length > 0) {
    const sizes = sessions.map(session => session.bytes);
    const size = distribution(sizes);
    const totalBytes = sizes.reduce((sum, bytes) => sum + bytes, 0);
    const largest = [...sessions]
      .sort((left, right) => right.bytes - left.bytes || left.id.localeCompare(right.id))
      .slice(0, 10)
      .map(session => ({ id: session.id, bytes: session.bytes }));

    const expectMismatch = options.expectSessions !== undefined && options.expectSessions !== sessions.length;
    items.push({
      id: 'sessions',
      label: '会话数',
      status: expectMismatch ? 'fail' : 'info',
      summary: `${formatCount(sessions.length)} sessions · ${formatBytes(totalBytes)} · imported.json ${measured.imported ? 'present' : 'missing'}`,
      measured: {
        sessions: sessions.length,
        bytes: totalBytes,
        imported: measured.imported,
        expected: options.expectSessions ?? null,
      },
      threshold: options.expectSessions === undefined ? 'informational' : `= ${options.expectSessions}`,
      source: 'completion §1',
      note: measured.imported ? undefined : 'imported.json is absent: the conversion may not have finished',
    });

    items.push(infoItem(
      'session-size',
      '会话目录体积',
      `informational — cutover §4.6 targets ${formatBytes(2 * 1024 * 1024)}–${formatBytes(4 * 1024 * 1024)} per session`,
      'cutover §4.6 (reference only)',
      `p50 ${formatBytes(size.p50)} · p90 ${formatBytes(size.p90)} · p95 ${formatBytes(size.p95)} · max ${formatBytes(size.max)} · total ${formatBytes(totalBytes)}`,
      {
        sessions: size.count,
        p50Bytes: size.p50,
        p90Bytes: size.p90,
        p95Bytes: size.p95,
        maxBytes: size.max,
        meanBytes: Math.round(size.mean),
        totalBytes,
        largest: largest.map(entry => `${entry.id} ${formatBytes(entry.bytes)}`).join(' · '),
      },
      'no failure threshold: completion §2 keeps session size as a reference statistic',
    ));

    
    const metaOk = sessions.filter(session => session.metaState === 'ok').length;
    const metaMissing = sessions.filter(session => session.metaState === 'missing').length;
    const metaInvalid = sessions.filter(session => session.metaState === 'invalid').length;
    items.push({
      id: 'meta-read',
      label: 'meta.json 可读取',
      status: metaMissing > 0 || metaInvalid > 0 ? 'fail' : 'pass',
      summary: `readable ${formatCount(metaOk)}/${formatCount(sessions.length)} · missing ${formatCount(metaMissing)} · invalid ${formatCount(metaInvalid)}`,
      measured: { sessions: sessions.length, readable: metaOk, missing: metaMissing, invalid: metaInvalid },
      threshold: 'missing = 0 且 invalid = 0',
      source: 'completion §2.1（会话目录必须有可解析的 meta.json）',
      note: metaMissing + metaInvalid > 0
        ? 'missing: 提交或重建没有写完 meta.json；invalid: meta.json 读不了或不是 JSON 对象。两者都让 rev/row 不可信。'
        : undefined,
    });

    const eligible = sessions.filter(
      session =>
        
        !session.projectsNoRow
        && ((session.frames !== null && session.frames >= CHECKPOINT_FRAME_TRIGGER)
        || (session.logicalBytes !== null && session.logicalBytes >= CHECKPOINT_BYTE_TRIGGER)),
    );
    const eligibleBoth = eligible.filter(session => session.runtimeCheckpoint && session.historyCheckpoint).length;
    const runtimeCount = sessions.filter(session => session.runtimeCheckpoint).length;
    const historyCount = sessions.filter(session => session.historyCheckpoint).length;
    const bothCount = sessions.filter(session => session.runtimeCheckpoint && session.historyCheckpoint).length;
    const checkpointMeasured = {
      sessions: sessions.length,
      runtime: runtimeCount,
      history: historyCount,
      both: bothCount,
      noRow: sessions.filter(session => session.projectsNoRow).length,
      eligible: eligible.length,
      eligibleBoth,
      coverage: eligible.length === 0 ? null : eligibleBoth / eligible.length,
    };
    const checkpointThreshold = `≥ ${formatPercent(minCheckpointCoverage)} of sessions with ≥ ${formatCount(CHECKPOINT_FRAME_TRIGGER)} frames or ≥ ${formatBytes(CHECKPOINT_BYTE_TRIGGER)} logical`;
    if (eligible.length === 0) {
      
      const item = notMeasuredItem(
        'checkpoints',
        'runtime.ckpt / history.ckpt',
        checkpointThreshold,
        'completion §2 派生代理指标（检查点覆盖率）· cutover §4.7',
        undefined,
        '没有会话达到检查点触发条件（帧数或逻辑日志），覆盖率没有分母；分母为 0 不判 100%（completion §2.1）。',
      );
      item.measured = checkpointMeasured;
      items.push(item);
    } else {
      const coverage = eligibleBoth / eligible.length;
      items.push({
        id: 'checkpoints',
        label: 'runtime.ckpt / history.ckpt',
        status: coverage >= minCheckpointCoverage ? 'pass' : 'fail',
        summary: `both ${formatCount(bothCount)}/${formatCount(sessions.length)} · eligible ${formatCount(eligibleBoth)}/${formatCount(eligible.length)} (${formatPercent(coverage)})`,
        measured: checkpointMeasured,
        threshold: checkpointThreshold,
        source: 'completion §2 派生代理指标（检查点覆盖率）· cutover §4.7',
      });
    }

    
    const withRev = sessions.filter(
      session => session.rev !== null && session.rev > 0 && !session.projectsNoRow,
    );
    const rowsPresent = withRev.filter(session => session.hasRow).length;
    const rowMeasured = {
      sessionsWithRev: withRev.length,
      noRow: sessions.filter(session => session.projectsNoRow).length,
      present: rowsPresent,
      missing: withRev.length - rowsPresent,
      coverage: withRev.length === 0 ? null : rowsPresent / withRev.length,
      sessionsWithRow: sessions.filter(session => session.hasRow).length,
    };
    const rowThreshold = `≥ ${formatPercent(minRowCoverage)} of sessions with rev > 0`;
    if (withRev.length === 0) {
      const item = notMeasuredItem(
        'list-rows',
        'meta.json row',
        rowThreshold,
        'completion §2 派生代理指标（列表行覆盖率）· cutover §4.5/§4.7',
        undefined,
        '没有 rev > 0 的会话（空根或所有 meta 都不可用），列表行覆盖率没有分母；分母为 0 不判 100%（completion §2.1）。',
      );
      item.measured = rowMeasured;
      items.push(item);
    } else {
      const coverage = rowsPresent / withRev.length;
      items.push({
        id: 'list-rows',
        label: 'meta.json row',
        status: coverage >= minRowCoverage ? 'pass' : 'fail',
        summary: `row ${formatCount(rowsPresent)}/${formatCount(withRev.length)} with rev>0 (${formatPercent(coverage)}) · missing ${formatCount(withRev.length - rowsPresent)}`,
        measured: rowMeasured,
        threshold: rowThreshold,
        source: 'completion §2 派生代理指标（列表行覆盖率）· cutover §4.5/§4.7',
      });
    }

    const metaSizes = sessions
      .map(sessionMetaBytes)
      .sort((left, right) => right - left);
    const listBytes = metaSizes.reduce((sum, bytes) => sum + bytes, 0);
    const pageBytes = metaSizes.slice(0, pageSize).reduce((sum, bytes) => sum + bytes, 0);
    const rowDistribution = distribution(metaSizes);
    items.push(infoItem(
      'list-page',
      '列表页面体积',
      'informational — completion §2 has no byte threshold for a list page',
      'completion §2 参考统计',
      `${formatBytes(listBytes)} total · page(${pageSize}) upper bound ${formatBytes(pageBytes)} · p95 row ${formatBytes(rowDistribution.p95)}`,
      {
        totalBytes: listBytes,
        pageSize,
        pageBytes,
        p95RowBytes: rowDistribution.p95,
        maxRowBytes: rowDistribution.max,
      },
      'page bytes are an upper bound: the largest rows stand in for the first page; it does not fail the gate',
    ));
  }

  const jsonlSource = 'completion §2 派生代理指标（v3 根下残留的 jsonl 会话）· cutover §10.3';
  if (!measured.imported) {
    const pending = notMeasuredItem(
      'jsonl-sessions',
      '转换后 jsonl 会话读写',
      '= 0（转换完成后）',
      jsonlSource,
      `find ${path.join(dataRoot, 'runtime-sidecar', 'jsonl', 'sessions')} -mindepth 2 -maxdepth 2 -type d | wc -l`,
      `imported.json is missing, so the conversion has not finished; the walk found ${formatCount(measured.jsonlSessions)} jsonl session dirs in ${formatCount(measured.jsonlShards)} shards.`,
    );
    pending.measured = {
      jsonlSessions: measured.jsonlSessions,
      jsonlShards: measured.jsonlShards,
      imported: false,
    };
    items.push(pending);
  } else {
    const ok = measured.jsonlSessions === 0;
    items.push({
      id: 'jsonl-sessions',
      label: '转换后 jsonl 会话读写',
      status: ok ? 'pass' : 'fail',
      summary: `${formatCount(measured.jsonlSessions)} jsonl session dirs left in ${formatCount(measured.jsonlShards)} shards`,
      measured: {
        jsonlSessions: measured.jsonlSessions,
        jsonlShards: measured.jsonlShards,
        imported: true,
      },
      threshold: '= 0 after imported.json exists',
      source: jsonlSource,
    });
  }

  
  const sidecarLogHint = path.join(dataRoot, 'logs', SIDECAR_LOG_NAME);
  const appLogHint = path.join(dataRoot, 'logs', 'api-YYYY-MM-DD.log');

  const sourceBytes = await sourceDiskBytes(dataRoot);
  items.push(...efficiencyItem(
    perfContext,
    evidence,
    baseline,
    sessions.length > 0 ? 'v3' : 'missing',
    sidecarLog?.importPasses ?? [],
    sidecarLogHint,
    idleContext,
    sourceBytes,
  ));

  if (appLog !== null && appLog.samples.length > 0) {
    const warm = distribution(appLog.samples);
    items.push({
      id: 'list-warm',
      label: '热列表一页',
      status: warm.p95 <= LIST_WARM_MAX_MS ? 'pass' : 'fail',
      summary: `${formatCount(warm.count)} served lists · p50 ${formatCount(warm.p50)} ms · p95 ${formatCount(warm.p95)} ms · max ${formatCount(warm.max)} ms`,
      measured: { samples: warm.count, p50Ms: warm.p50, p95Ms: warm.p95, maxMs: warm.max },
      threshold: `p95 ≤ ${formatCount(LIST_WARM_MAX_MS)} ms（零重放由 replay 行单独判定）`,
      source: 'cutover §10.3 / completion §2',
      note: 'durationMs comes from the `Session list served` app log line; feed a window after warm-up. Replay count is a separate row (`replay`) because this line does not carry it.',
    });
  } else {
    items.push(notMeasuredItem(
      'list-warm',
      '热列表一页',
      `≤ ${formatCount(LIST_WARM_MAX_MS)} ms，零重放`,
      'cutover §10.3 / completion §2',
      `grep '"event":"sessions.list"' ${appLogHint}  # then: npm run storage:gate -- --app-log <api log>`,
      appLog === null ? undefined : 'the supplied app log has no `Session list served` line with durationMs',
    ));
  }

  
  const replays = sidecarLog?.listReplays ?? null;
  if (replays !== null) {
    const incomplete = sidecarLog?.incompleteReplayRows ?? 0;
    items.push({
      id: 'replay',
      label: '列表路径重放次数',
      status: replays.replays === 0 ? 'pass' : 'fail',
      summary: `${formatCount(replays.replays)} replays / ${formatCount(replays.lists)} lists over ${formatCount(replays.samples)} storage.list_replays sample(s)`,
      measured: {
        lists: replays.lists,
        replays: replays.replays,
        samples: replays.samples,
        incompleteRows: incomplete,
      },
      threshold: '= 0 replays',
      source: 'cutover §10.3（热列表一页：零重放）· completion §2.1',
      note: incomplete > 0
        ? `另有 ${formatCount(incomplete)} 行提到 storage.list_replays 但不同时带 lists 与 replays，未计入样本。`
        : undefined,
    });
  } else {
    const incomplete = sidecarLog?.incompleteReplayRows ?? 0;
    const item = notMeasuredItem(
      'replay',
      '列表路径重放次数',
      '= 0',
      'cutover §10.3（热列表一页：零重放）· completion §2.1',
      `npm run storage:gate -- --sidecar-log ${sidecarLogHint}`,
      sidecarLog === null
        ? `没有 --sidecar-log。需要 sidecar 上报 storage.list_replays lists=<n> replays=<m>（每个指标采样窗口一行，replays 为窗口内列表路径启动的整份重放次数），gate 才能断言为 0；在此之前该行只能是 not-measured。`
        : incomplete > 0
          ? `有 ${formatCount(incomplete)} 行提到 storage.list_replays，但没有一行同时带 lists 与 replays（字段名拼写或漏写）。半行不是 replays=0，不计入样本，因此该行仍是 not-measured。`
          : '提供的 sidecar 日志里没有 storage.list_replays 事件。列表路径的重放计数尚未上报，不能用日志延迟代替它。',
    );
    if (sidecarLog !== null) item.measured = { incompleteRows: incomplete, samples: 0 };
    items.push(item);
  }

  
  const rebuildReplays = sidecarLog?.rebuildReplays ?? null;
  if (rebuildReplays !== null) {
    const cap = Math.max(sessions.length, rebuildReplays.visits);
    const status = rebuildReplays.replays <= sessions.length ? 'pass' : 'fail';
    items.push({
      id: 'rebuild-replay',
      label: '重建路径重放次数',
      status,
      summary: `${formatCount(rebuildReplays.replays)} replays / ${formatCount(rebuildReplays.visits)} visits over ${formatCount(rebuildReplays.samples)} storage.rebuild_replays sample(s) · ${formatCount(sessions.length)} sessions`,
      measured: {
        visits: rebuildReplays.visits,
        replays: rebuildReplays.replays,
        samples: rebuildReplays.samples,
        sessions: sessions.length,
        cap,
      },
      threshold: `≤ ${formatCount(sessions.length)} replays（启动窗口内每会话至多一次；队列排空后的窗口应为 0）`,
      source: 'completion §2.1（启动重放必须有测量项）· T09',
      note: 'replays > sessions 说明同一次启动里一个会话被重放了不止一次（行与句柄各重放一遍的旧实现）。',
    });
  } else {
    items.push(notMeasuredItem(
      'rebuild-replay',
      '重建路径重放次数',
      '启动窗口内每会话至多一次；排空后为 0',
      'completion §2.1（启动重放必须有测量项）· T09',
      `grep 'storage.rebuild_replays' ${sidecarLogHint}`,
      '需要 sidecar 上报 storage.rebuild_replays visits=<n> replays=<m>（每个指标采样窗口一行）。列表路径的 storage.list_replays 看不到重建任务启动的重放。',
    ));
  }

  const residentMax = sidecarLog === null || sidecarLog.residentTotals.length === 0
    ? null
    : Math.max(...sidecarLog.residentTotals);
  const residentLatest = sidecarLog === null || sidecarLog.residentTotals.length === 0
    ? null
    : sidecarLog.residentTotals[sidecarLog.residentTotals.length - 1] ?? null;
  if (residentLatest !== null && sessions.length > 0) {
    const perSession = residentLatest / sessions.length;
    items.push({
      id: 'resident-per-session',
      label: '每会话常驻',
      status: 'not-measured',
      summary: `latest storage.resident_bytes total=${formatCount(residentLatest)} B · ÷ ${formatCount(sessions.length)} sessions = ${formatBytes(Math.round(perSession))} (process-wide proxy, not per-session detail)`,
      measured: {
        latestTotalBytes: residentLatest,
        peakTotalBytes: residentMax,
        sessions: sessions.length,
        derivedPerSessionBytes: Math.round(perSession),
      },
      threshold: `≤ 3 MB per session`,
      source: 'cutover §10.3 / completion §2',
      note: 'the current event is process-wide (`total=`, layers); W4.2 adds v3_handles/v3_list/v3_history per-session detail, so the derived number is shown but not enforced',
      run: `npm run storage:gate -- --sidecar-log ${sidecarLogHint}`,
    });
  } else {
    items.push(notMeasuredItem(
      'resident-per-session',
      '每会话常驻',
      '≤ 3 MB',
      'cutover §10.3 / completion §2',
      `npm run storage:gate -- --sidecar-log ${sidecarLogHint}`,
      'the current event has no per-session detail (W4.2 adds it)',
    ));
  }

  if (sidecarLog !== null) {
    
    const expected = new Set(measured.failedSessions);
    const attributed = sidecarLog.corruptSessions.filter(id => id !== '');
    
    const unattributed = sidecarLog.corruptSessions.length - attributed.length;
    const excusedUnattributed = Math.min(unattributed, measured.failedSessions.length);
    const newCorrupt = attributed.filter(id => !expected.has(id)).length
      + (unattributed - excusedUnattributed);
    const excused = sidecarLog.corrupt - newCorrupt;
    items.push({
      id: 'corrupt-new',
      label: '新增损坏',
      status: newCorrupt === 0 ? 'pass' : 'fail',
      summary: `${formatCount(newCorrupt)} new storage.corrupt events in ${formatCount(sidecarLog.lines)} log lines` +
        (excused > 0 ? ` · ${formatCount(excused)} attributed to sessions the conversion already recorded as failed` : ''),
      measured: { corrupt: newCorrupt, excused, lines: sidecarLog.lines },
      threshold: '= 0',
      source: 'cutover §10.3 / completion §2',
      note: 'sessions in imported.json failed[] are the v2 source being damaged, not new v3 corruption; the count still covers the supplied log.',
    });
  } else {
    items.push(notMeasuredItem(
      'corrupt-new',
      '新增损坏',
      '= 0',
      'cutover §10.3 / completion §2',
      `grep -c '"event":"storage.corrupt"' ${sidecarLogHint}  # then: npm run storage:gate -- --sidecar-log <runtime log>`,
    ));
  }

  const failed = items.filter(item => item.status === 'fail').map(item => item.id);
  if (strict) {
    for (const item of items) {
      if (item.status === 'not-measured' && !failed.includes(item.id)) failed.push(item.id);
    }
  }
  const report: GateReport = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    root: {
      dataRoot,
      sessionsDir: sessions.length > 0 ? sessionsDir : null,
      layout: sessions.length > 0 ? 'v3' : 'missing',
    },
    imported: measured.imported,
    strict,
    evidence: {
      perfReport: options.perfReport ?? null,
      baselineReport: options.baselineReport ?? null,
      appLog: options.appLog ?? null,
      sidecarLog: options.sidecarLog ?? null,
      idleReport: options.idleReport ?? null,
    },
    items,
    failed,
    notMeasured: items.filter(item => item.status === 'not-measured').map(item => item.id),
    exitCode: failed.length > 0 ? 1 : 0,
    warnings,
  };
  return report;
}


export function formatGateSummary(report: GateReport): string {
  const lines: string[] = [];
  lines.push(`root       ${report.root.dataRoot}`);
  lines.push(`sessions   ${report.root.sessionsDir ?? '(no v3 sessions directory)'} · imported.json ${report.imported ? 'present' : 'missing'}${report.strict ? ' · strict' : ''}`);
  const evidence = [
    report.evidence.perfReport === null ? null : `perf=${report.evidence.perfReport}`,
    report.evidence.baselineReport === null ? null : `baseline=${report.evidence.baselineReport}`,
    report.evidence.appLog === null ? null : `app=${report.evidence.appLog}`,
    report.evidence.sidecarLog === null ? null : `sidecar=${report.evidence.sidecarLog}`,
    report.evidence.idleReport === null ? null : `idle=${report.evidence.idleReport}`,
  ].filter((entry): entry is string => entry !== null);
  if (evidence.length > 0) lines.push(`evidence   ${evidence.join(' · ')}`);
  lines.push('');
  const width = Math.max('item'.length, ...report.items.map(item => item.id.length));
  lines.push(`${'item'.padEnd(width)}  ${'status'.padEnd(12)}  measured`);
  for (const item of report.items) {
    lines.push(`${item.id.padEnd(width)}  ${item.status.padEnd(12)}  ${item.summary}`);
    lines.push(`${''.padEnd(width)}  ${''.padEnd(12)}  threshold ${item.threshold} (${item.source})${item.note === undefined ? '' : ` — ${item.note}`}`);
    if (item.run !== undefined) lines.push(`${''.padEnd(width)}  ${''.padEnd(12)}  run ${item.run}`);
  }
  if (report.warnings.length > 0) {
    lines.push('');
    lines.push(`warnings   ${report.warnings.length}`);
    for (const warning of report.warnings) lines.push(`  ${warning}`);
  }
  lines.push('');
  lines.push(report.exitCode === 0
    ? `gate: pass${report.notMeasured.length > 0 ? ` (${report.notMeasured.length} not-measured; rerun with --strict to require them)` : ''}`
    : `gate: fail (${report.failed.join(', ')})`);
  return lines.join('\n');
}

interface CliArgs {
  root?: string;
  out?: string;
  pageSize: number;
  expectSessions?: number;
  minCheckpointCoverage: number;
  minRowCoverage: number;
  perfReport?: string;
  baselineReport?: string;
  appLog?: string;
  sidecarLog?: string;
  idleReport?: string;
  strict: boolean;
  jsonOnly: boolean;
  help: boolean;
}


function ratio(value: string, flag: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) throw new Error(`${flag} expects a ratio in [0, 1], received "${value}".`);
  return parsed;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    pageSize: DEFAULT_PAGE_SIZE,
    minCheckpointCoverage: DOCUMENTED_MIN_CHECKPOINT_COVERAGE,
    minRowCoverage: DOCUMENTED_MIN_ROW_COVERAGE,
    strict: false,
    jsonOnly: false,
    help: false,
  };
  const help = () => { args.help = true; };
  readStorageFlags(argv, {
    '--root': ({ value }) => { args.root = value(); },
    '--out': ({ value }) => { args.out = value(); },
    '--page-size': ({ flag, value }) => { args.pageSize = positiveInteger(value(), flag); },
    '--expect-sessions': ({ flag, value }) => { args.expectSessions = positiveInteger(value(), flag); },
    '--min-checkpoint-coverage': ({ flag, value }) => {
      args.minCheckpointCoverage = documentedMinimum(ratio(value(), flag), DOCUMENTED_MIN_CHECKPOINT_COVERAGE, flag);
    },
    '--min-row-coverage': ({ flag, value }) => {
      args.minRowCoverage = documentedMinimum(ratio(value(), flag), DOCUMENTED_MIN_ROW_COVERAGE, flag);
    },
    '--perf-report': ({ value }) => { args.perfReport = value(); },
    '--baseline-report': ({ value }) => { args.baselineReport = value(); },
    '--app-log': ({ value }) => { args.appLog = value(); },
    '--sidecar-log': ({ value }) => { args.sidecarLog = value(); },
    '--idle-report': ({ value }) => { args.idleReport = value(); },
    '--strict': () => { args.strict = true; },
    '--json-only': () => { args.jsonOnly = true; },
    '--help': help,
    '-h': help,
  });
  return args;
}

export function usage(): string {
  return [
    'Usage: node --import tsx/esm scripts/storage-gate.ts [options]',
    '',
    'Read-only release gate for a v3 data root (cutover §10.3, completion §2/§2.1).',
    'Measured from the filesystem: session count, meta.json health, checkpoint',
    'coverage, list-row coverage, list/index size, and jsonl sessions left under',
    'the v3 root. A zero denominator is not-measured, never 100% (completion §2.1).',
    'Everything else is listed as not-measured; a command is printed only when a',
    'script actually produces the number.',
    '',
    '  --root <path>                  data root (default: $SYNAX_DATA_ROOT, else DATA_ROOT, else ~/.synax/v3)',
    '  --out <path>                   write the JSON report outside the data root',
    '  --page-size <n>                rows in the list-page reference statistic (default 200)',
    '  --expect-sessions <n>          fail when the session count differs',
    '  --min-checkpoint-coverage <r>  eligible session coverage; may only raise 0.95',
    '  --min-row-coverage <r>         rev>0 session coverage; may only raise 0.99',
    '  --perf-report <path>           session-storage-report --out JSON for this root',
    '                                 (void unless root.dataRoot/sessionsDir match --root)',
    '  --baseline-report <path>       session-storage-report --out JSON for the v2 baseline',
    '  --app-log <path>               API log with `Session list served` lines',
    '  --sidecar-log <path>           sidecar JSONL log, runtime.YYYY-MM-DD.jsonl',
    '                                 (storage.resident_bytes / corrupt / import_pass / list_replays)',
    '  --idle-report <path>           idle-cpu-sample.ts --data-root JSON for this root',
    '                                 (void unless its dataRoot matches --root)',
    '  --strict                       also fail on not-measured items',
    '  --json-only                    print the JSON report without the table',
    '  --help                         this text',
  ].join('\n');
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<GateReport | undefined> {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return undefined;
  }
  const report = await runGate({
    dataRoot: args.root,
    pageSize: args.pageSize,
    expectSessions: args.expectSessions,
    minCheckpointCoverage: args.minCheckpointCoverage,
    minRowCoverage: args.minRowCoverage,
    perfReport: args.perfReport,
    baselineReport: args.baselineReport,
    appLog: args.appLog,
    sidecarLog: args.sidecarLog,
    idleReport: args.idleReport,
    strict: args.strict,
  });
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (args.out) {
    const destination = assertOutOutsideStore(args.out, report.root.dataRoot);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, json, 'utf8');
  } else {
    process.stdout.write(json);
  }
  if (!args.jsonOnly) process.stdout.write(`\n${formatGateSummary(report)}\n`);
  process.exitCode = report.exitCode;
  return report;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry.length > 0 && fileURLToPath(import.meta.url) === entry) {
  main().catch(error => {
    process.stderr.write(`storage-gate failed: ${message(error)}\n`);
    process.exitCode = 1;
  });
}
